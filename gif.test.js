import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { gifParts } from './video.js'
import { installTransport } from './transport.js'
import { previewResponse } from './preview.js'

const run = promisify(execFile)

async function findFfmpeg() {
  if (process.platform !== 'win32') return 'ffmpeg'
  const dir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'bin', 'ffmpeg')
  try {
    const { readdir } = await import('node:fs/promises')
    const name = (await readdir(dir)).find(n => /^ffmpeg(?:-win-x86_64-v[\d.]+)?\.exe$/i.test(n))
    if (name) return join(dir, name)
  } catch {}
  return 'ffmpeg'
}

let dir, ffmpeg, gif, ready = false
try {
  ffmpeg = await findFfmpeg()
  dir = await mkdtemp(join(tmpdir(), 'dsh-mmtest-'))
  const out = join(dir, 'spin.gif')
  await run(ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc=size=160x120:rate=10:duration=1.2', '-vf', 'split[a][b];[a]palettegen[p];[b][p]paletteuse', out])
  gif = await readFile(out)
  ready = gif.length > 0 && gif.toString('latin1', 0, 6) === 'GIF89a'
} catch { ready = false }

test.after(async () => { if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 }) })

test('GIF sampling uses real animation frames across the timeline, not frame one', { skip: !ready && 'FFmpeg and GIF fixture unavailable' }, async () => {
  const parts = await gifParts(gif.toString('base64'))
  const frames = parts.filter(p => p.type === 'input_image')
  const texts = parts.filter(p => p.type === 'input_text')
  assert.ok(frames.length >= 2 && frames.length <= 24, `frames ${frames.length}`)
  assert.equal(parts[0], texts[0])
  assert.match(parts[0].text, new RegExp(`GIF 动图.*${frames.length} 帧`))
  assert.ok(frames.every(p => p.image_url.startsWith('data:image/jpeg;base64,/9j/')))
  assert.ok(new Set(frames.map(p => p.image_url)).size >= 2, 'sampled animation frames should differ')
  assert.ok(!JSON.stringify(parts).includes('data:image/gif'))
  // One timestamp label before each frame, strictly increasing.
  let last = -1
  for (const part of parts.slice(1)) {
    if (part.type === 'input_text') {
      const t = Number(/约 ([\d.]+) 秒/.exec(part.text)?.[1])
      assert.ok(t > last, `timestamp ${t} after ${last}`)
      last = t
    }
  }
})

test('GIF transport: Responses sends sampled JPEG frames, never the raw animation', { skip: !ready && 'FFmpeg and GIF fixture unavailable' }, async () => {
  const events = {}
  const ref = { name: '__dsh_mm1__spin.gif', bytes: gif.length, attachmentId: 'sha256:' + '2'.repeat(64) }
  const options = { provider: 'p', model: 'm', sessionId: 's', messages: [{ role: 'user', content: [{ type: 'file', attachment: ref }] }] }
  let adapter
  const ctx = {
    on(name, cb) { events[name] = cb; return () => delete events[name] },
    llm: { fileRequestText: r => `handle ${r.name}`, adapters: new Map([['p', { get adapter() { return adapter } }]]) },
    attachments: { async *readFileStream() { yield gif } },
  }
  const dispose = installTransport(ctx, () => ({ audio: false, video: false }))
  adapter = { async *streamWithSnapshot(options, snapshot) {
    yield await snapshot.models.streamSimple({ api: options.api }, {}, {})
  } }
  const models = { streamSimple: (model, _context, settings) => settings.onPayload(model.api === 'openai-completions'
    ? { messages: [{ role: 'user', content: [{ type: 'text', text: 'look at handle __dsh_mm1__spin.gif please' }] }] }
    : { input: [{ role: 'user', content: [{ type: 'input_text', text: 'look at handle __dsh_mm1__spin.gif please' }] }] }, model) }
  const runStream = async (api) => {
    const o = { ...options, api, messages: [{ role: 'user', content: [{ type: 'file', attachment: ref }] }] }
    const chunks = await Array.fromAsync(events['llm/stream'](o, () => adapter.streamWithSnapshot(o, { models: { ...models, streamSimple: (m, c, s) => models.streamSimple({ ...m, api }, c, s) } })))
    return chunks[0]
  }
  const responses = await runStream('openai-responses')
  const parts = responses.input[0].content
  const frames = parts.filter(p => p.type === 'input_image')
  assert.ok(frames.length >= 2 && frames.length <= 24)
  assert.ok(frames.every(p => p.image_url.startsWith('data:image/jpeg;base64,/9j/')))
  assert.ok(!JSON.stringify(responses).includes('data:image/gif'))
  assert.ok(!JSON.stringify(responses).includes('__dsh_mm1__'))
  assert.equal(parts.find(p => p.type === 'input_image').image_url, frames[0].image_url)
  const chat = await runStream('openai-completions')
  const chatParts = chat.messages[0].content
  assert.equal(chatParts[0].text, 'look at ')
  assert.match(chatParts[1].text, /GIF 动图/)
  assert.equal(chatParts.at(-1).text, ' please')
  assert.ok(chatParts.length > 2)
  assert.ok(chatParts.filter(p => p.type === 'image_url').every(p => p.image_url.url.startsWith('data:image/jpeg;base64,/9j/')))
  assert.ok(!JSON.stringify(chat).includes('data:image/gif'))
  dispose()
})

test('legacy GIF flag is ignored, image capability controls decoding and errors stop retry', { skip: !ready && 'FFmpeg and GIF fixture unavailable' }, async () => {
  const events = {}
  const ref = { name: '__dsh_mm1__spin.gif', bytes: gif.length, attachmentId: 'sha256:' + '3'.repeat(64) }
  const options = { provider: 'p', model: 'm', sessionId: 's', messages: [{ role: 'user', content: [{ type: 'file', attachment: ref }] }] }
  let adapter
  const ctx = {
    on(name, cb) { events[name] = cb; return () => delete events[name] },
    llm: { fileRequestText: r => `handle ${r.name}`, adapters: new Map([['p', { get adapter() { return adapter } }]]) },
    attachments: { async *readFileStream() { yield gif } },
  }
  const dispose = installTransport(ctx, () => ({ gif:false }))
  const outcome = { type: 'finish', reason: { kind: 'error', failure: { status: 400, code: 'INVALID_REQUEST', message: 'original' } } }
  adapter = { async *streamWithSnapshot(o, snapshot) {
    await snapshot.models.streamSimple({ api: 'openai-responses', input:o.input }, null, {})
    yield outcome
  } }
  const models = { streamSimple: (model, _c, settings) => settings.onPayload({ input: [{ role: 'user', content: [{ type: 'input_text', text: 'handle __dsh_mm1__spin.gif' }] }] }, model) }
  const o = { ...options, outcome, input:['text'] }
  await assert.rejects(Array.fromAsync(events['llm/stream'](o, () => adapter.streamWithSnapshot(o, { models }))), /图片输入/)
  o.input.push('image')
  await assert.rejects(Array.fromAsync(events['llm/stream'](o, () => adapter.streamWithSnapshot(o, { models }))), error => {
    assert.equal(error.failure?.status, 400)
    return true
  })
  dispose()
})

test('history GIF preview is served as image/gif with the original bytes', { skip: !ready && 'FFmpeg and GIF fixture unavailable' }, async () => {
  const ref = { attachmentId: 'gif', name: '__dsh_mm1__spin.gif', bytes: gif.length }
  const session = { snapshotEvents: () => [{ type: 'user/message', data: { id: 'm', content: [{ type: 'file', attachment: ref }] } }] }
  const ctx = { sessions: { get: id => id === 's' ? session : null }, attachments: { async *readFileStream() { yield gif } } }
  const response = await previewResponse(ctx, new Request('https://local.invalid/api/multimodal-preview?' + new URLSearchParams({ session: 's', message: 'm', id: 'gif', name: ref.name })))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/gif')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.ok(bytes.equals(gif))
})
