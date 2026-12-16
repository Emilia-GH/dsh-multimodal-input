import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { installTransport } from './transport.js'

import {readFileSync} from 'node:fs'
const fixtures = { mp3: 'ID3abcdef', wav: 'RIFF0000WAVE', mp4: process.env.TEST_MP4 ? readFileSync(process.env.TEST_MP4) : '0000ftypisom',
  ogg: process.env.TEST_OGG ? readFileSync(process.env.TEST_OGG) : 'OggS'+'\0'.repeat(24)+'\x01vorbis' }
const file = format => ({ type: 'file', attachment: { name: `__dsh_mm1__clip.${format}`, bytes: fixtures[format].length, attachmentId: 'sha256:' + '1'.repeat(64) } })
const text = { type: 'text', text: 'test' }
const user = (...content) => ({ role: 'user', content })
const opts = (...content) => ({ provider: 'provider', model: 'model', sessionId: 'session', messages: [user(text, ...content)] })
function setup(adapter, fileRequestText = ref => `file ${ref.name}`) {
  const events = {}
  const ctx = {
    on(name, callback) { events[name] = callback; return () => delete events[name] },
    llm: { fileRequestText, adapters: new Map([['provider', { adapter }]]) },
    attachments: { async *readFileStream(ref) { yield Buffer.from(fixtures[ref.name.split('.').pop()]) } },
  }
  const dispose = installTransport(ctx, () => ({ audio: true, video: true }))
  function stream(options, next) { return events['llm/stream'](options, next) }
  return { stream, dispose, ctx }
}

test('isolates parallel sessions, retries, preserves images and tools, restores adapter', async () => {
  const tools = [{ type: 'function' }]
  const image = { type: 'image_url', image_url: { url: 'fixture' } }
  const adapter = { async *streamWithSnapshot(options, snapshot) {
    const content = [text, image, { type: 'text', text: 'file ' + options.messages[0].content[1].attachment.name }]
    yield await snapshot.models.streamSimple({ api: 'openai-completions' }, { messages: [user(...content)], tools }, {})
  } }
  const original = adapter.streamWithSnapshot
  const { stream, dispose } = setup(adapter)
  const models = { streamSimple: (model, payload, settings) => settings.onPayload(payload, model) }
  const run = async format => {
    const options = { ...opts(file(format)), sessionId: format }
    const [body] = await Array.fromAsync(stream(options, () => adapter.streamWithSnapshot(options, { models })))
    const [first, second, media] = body.messages[0].content
    assert.equal(first, text)
    assert.equal(second, image)
    assert.equal(body.tools, tools)
    assert.equal(media.type, format === 'mp4' ? 'video_url' : 'input_audio')
    assert.equal(options.messages[0].content[1].type, 'file')
  }
  await Promise.all(['wav', 'mp4', 'mp3'].map(run))
  await run('mp4')
  dispose()
  assert.equal(adapter.streamWithSnapshot, original)
})

test('ordinary files, tools, titles and compaction are left untouched', () => {
  const { stream } = setup({})
  for (const options of [opts(text), opts({ type: 'file', attachment: { name: 'old.mp3' } }),
    { ...opts(file('mp4')), purpose: 'session-title' }, { ...opts(file('wav')), purpose: 'compaction' },
    { ...opts(), messages: [{ role: 'tool', content: [file('mp3')] }] }]) {
    assert.equal(stream(options, () => options), options)
  }
})

test('audio rate limits, server errors, unrelated errors and unconverted requests retain normal recovery', async () => {
  const adapter = {async *streamWithSnapshot(options,snapshot) {
    if (options.convert) await snapshot.models.streamSimple({api:'openai-responses'},null,{})
    yield options.outcome
  }}
  const models = {streamSimple: (model, context, settings) => settings.onPayload({input:[user({type:'input_text',text:'file __dsh_mm1__clip.ogg'})]},model)}
  const {stream,dispose} = setup(adapter)
  for (const [status,code,convert] of [[429,'RATE_LIMIT',true],[503,'SERVER_ERROR',true],[400,'CONTEXT_WINDOW_EXCEEDED',true],[400,'INVALID_REQUEST',false]]) {
    const outcome = {type:'finish',reason:{kind:'error',failure:{status,code,message:'original'}}}
    const options = {...opts(file('ogg')),convert,outcome}
    const chunks = await Array.fromAsync(stream(options,()=>adapter.streamWithSnapshot(options,{models})))
    assert.equal(chunks[0],outcome)
  }
  dispose()
})

test('rejects oversize, truncated and aborted media before dispatch', async () => {
  const { stream } = setup({ streamWithSnapshot() {} })
  const block = file('mp4')
  block.attachment.bytes = 34_000_000
  assert.throws(() => stream(opts(block), assert.fail), /32 MiB/)
  block.attachment.bytes = fixtures.mp4.length + 1
  await assert.rejects(Array.fromAsync(stream(opts(block), assert.fail)), /不完整/)
  await assert.rejects(Array.fromAsync(stream({ ...opts(file('mp4')), signal: AbortSignal.abort() }, assert.fail)), { name: 'AbortError' })
})

// Run under the DSH Electron executable with ELECTRON_RUN_AS_NODE=1 for the installed SDK checks.
for (const api of ['openai-responses', 'openai-completions']) test(`installed DSH and SDK (${api}), intercepted offline`, {
  skip: !process.env.DSH_INSTALL_DIR || (!process.versions.electron && /\.asar[\\/]?$/.test(process.env.DSH_INSTALL_DIR)),
}, async () => {
  const load = name => import(pathToFileURL(`${process.env.DSH_INSTALL_DIR}/node_modules/${name}`))
  const { PiAiAdapter } = await load('@deepseek-ai/dsh-llm-pi-ai/lib/index.js')
  const { fileHandleText, projectFilesToText, LlmError } = await load('@deepseek-ai/dsh-llm/lib/index.js')
  const sdk = await load(`@earendil-works/pi-ai/dist/api/${api}.js`)
  const { normalizeContext } = await load('@earendil-works/pi-ai/dist/utils/transcript.js')
  const adapter = new PiAiAdapter({ resolveApiKey: async () => 'offline' })
  const { stream, dispose } = setup(adapter, ref => fileHandleText(ref, undefined))
  const video = api==='openai-completions' || !!process.env.TEST_MP4
  const options = opts(file('wav'), ...(video?[file('mp4')]:[]), file('ogg'))
  options.tools = [{ name: 'offline', description: 'demo', parameters: { type: 'object', properties: {} } }]
  const model = { api, id: 'model', provider: 'provider', name: 'test', baseUrl: 'https://offline.invalid/v1', input: ['text'],
    contextWindow: 32000, maxTokens: 1024, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
  let body, calls = 0, reject = false
  const snapshot = {
    profiles: new Map([['provider', { modelErrors: new Map(), headers: {}, streamIdleTimeoutMs: 5000 }]]),
    models: { getModel: () => model, streamSimple: (m, c, settings) => sdk.streamSimple(m, normalizeContext(c), {
      ...settings, fetch: settings.fetch ?? offline,
    }) },
  }
  async function offline(_, init) {
        calls++
        body = JSON.parse(init.body)
        if (reject===502) return new Response(JSON.stringify({error:{message:'upstream unavailable',code:'upstream_unavailable'}}),{status:502,headers:{'content-type':'application/json'}})
        if (reject) return new Response(JSON.stringify({error:{message:'invalid media request_id:offline400',type:'invalid_request',code:'invalid_request'}}),{status:400,headers:{'content-type':'application/json'}})
        return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  }
  const savedFetch = globalThis.fetch
  globalThis.fetch = offline
  try {
  const run = input => Array.fromAsync(stream(input, () => adapter.streamWithSnapshot({
    ...input, messages: projectFilesToText(input.messages, () => undefined),
  }, snapshot)))
  const result = await run(options)
  assert.ok(body, JSON.stringify(result))
  assert.equal(body.tools?.length, 1)
  const parts = (body.input ?? body.messages).find(row => row.role === 'user').content
  if(api==='openai-responses') {
    assert.equal(parts[1].type,'input_audio')
    assert.ok(!parts.some(p=>p.type==='input_file'))
    if(video){
      const frames=parts.filter(p=>p.type==='input_image')
      assert.ok(frames.length>0 && frames.length<=24)
      assert.ok(frames.every(p=>p.image_url.startsWith('data:image/jpeg;base64,/9j/')))
      console.log('Video frames:',frames.length,'audio tracks:',parts.filter(p=>p.audio_url?.startsWith('data:audio/mpeg')).length,'body bytes:',Buffer.byteLength(JSON.stringify(body)))
    }
  } else assert.deepEqual(parts.map(p=>p.type),['text','input_audio','video_url','input_audio'])
  const uri = parts.at(-1).audio_url ?? parts.at(-1).input_audio.data
  assert.ok(uri.startsWith('data:audio/ogg;base64,'))
  assert.ok(Buffer.from(uri.split(',')[1],'base64').equals(Buffer.from(fixtures.ogg)))
  if(api==='openai-completions') assert.ok(JSON.stringify(parts).includes(Buffer.from(fixtures.mp4).toString('base64')))
  assert.ok(!JSON.stringify(body).includes('__dsh_mm1__'))
  reject = true
  const audio = {...user(text,file('ogg')),source:{kind:'user'}}
  const reminder = {...user(text),source:{kind:'runtime-context'}}
  calls = 0
  await assert.rejects(run({...options,messages:[audio, audio, reminder]}), error => {
    assert.ok(error instanceof LlmError)
    assert.equal(error.failure.status,400)
    assert.equal(error.failure.code,'INVALID_REQUEST')
    assert.match(error.message,/request_id:offline400/)
    return true
  })
  assert.equal(calls,1)
  const rows = (body.input ?? body.messages).filter(row=>row.role==='user')
  assert.match(JSON.stringify(rows[0]),/__dsh_mm1__/)
  assert.match(JSON.stringify(rows[1]),/data:audio\/ogg/)
  for (const current of [user(text)]) {
    const chunks = await run({...options,messages:[audio,current,reminder]})
    const failure = chunks.at(-1).reason.failure
    if (failure.status == null) assert.match(failure.message, /^(?:provider API error \(400\)|400):/)
    else assert.equal(failure.status,400)
    assert.doesNotMatch(JSON.stringify(body),/data:audio\/ogg/)
  }
  if(api==='openai-responses' && process.env.TEST_MP4){
    reject=502
    calls=0
    await assert.rejects(run(opts(file('mp4'))),e=>e.failure?.status===502)
    assert.equal(calls,1)
    const current=body.input.find(row=>row.role==='user').content
    assert.ok(current.some(p=>p.type==='input_video_reference'))
    assert.ok(!current.some(p=>p.type==='input_file'))
  }
  } finally { globalThis.fetch = savedFetch; dispose() }
})
