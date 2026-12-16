import { AsyncLocalStorage } from 'node:async_hooks'
import { Buffer } from 'node:buffer'
import { pathToFileURL } from 'node:url'
import { videoParts, gifParts } from './video.js'
import { videoFetch } from './native.js'

const prefix = '__dsh_mm1__'
const limit = 32 * 1024 * 1024
const mime = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', gif: 'image/gif' }
const unsupported = '当前 DSH 渠道不支持此多模态插件，需要兼容的 pi-ai Responses 或 Chat Completions 适配器。'

function collect(options, flags, llm) {
  const media = []
  let total = 0
  // DSH appends reminders with role=user after the actual user message. Keep
  // older attachments as native file references, even after a failed turn.
  const latest = options.messages.findLast(m => m.role === 'user' && (!m.source?.kind || m.source.kind === 'user'))
  if (Array.isArray(latest?.content)) {
    for (const block of latest.content) {
      if (block.type !== 'file' || !block.attachment?.name?.startsWith(prefix)) continue
      const ref = block.attachment
      const name = ref.name.slice(prefix.length)
      const format = /\.(mp3|wav|ogg|mp4|gif)$/i.exec(name)?.[1].toLowerCase()
      if (!format || (format !== 'gif' && !flags?.[format === 'mp4' ? 'video' : 'audio'])) continue
      if (!Number.isSafeInteger(ref.bytes) || ref.bytes <= 0 || (total += ref.bytes) > limit) {
        throw new Error('本条消息的音视频或 GIF 为空或总量超过 32 MiB。请缩短媒体后重试。')
      }
      media.push({ ref, name, format, audio: flags.audio, handle: llm.fileRequestText(ref) })
    }
  }
  return media
}

async function encode(store, item, signal) {
  const { ref, format } = item
  signal?.throwIfAborted()
  const bytes = Buffer.alloc(ref.bytes)
  let offset = 0
  for await (const chunk of store.readFileStream(ref, signal)) {
    signal?.throwIfAborted()
    if (offset + chunk.byteLength > bytes.length) throw new Error('媒体文件长度异常。')
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  const head = bytes.toString('latin1', 0, 12)
  const valid = format === 'gif' ? head.startsWith('GIF87a') || head.startsWith('GIF89a')
    : format === 'mp4' ? head.slice(4, 8) === 'ftyp'
    : format === 'wav' ? head.startsWith('RIFF') && head.slice(8) === 'WAVE'
    : format === 'ogg' ? head.startsWith('OggS') && /OpusHead|\x01vorbis/.test(bytes.toString('latin1', 27, 300))
    : head.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224)
  if (offset !== ref.bytes || !valid) throw new Error('媒体文件不完整或内容与扩展名不符。')
  return bytes.toString('base64')
}

function wirePart({ format, data, parts, videoId }, responses) {
  if (responses && format === 'mp4' && !parts) return {type:'input_video_reference',execution:'client',video_id:videoId}
  if (format === 'gif' || parts) {
    if (!parts) throw new Error('GIF 尚未解码。')
    // Never forward the original GIF as a single image: only frame one would
    // be understood. parts holds JPEG snapshots sampled across the animation.
    if (responses) return parts
    return parts.map(part => part.type === 'input_image'
      ? { type: 'image_url', image_url: { url: part.image_url } }
      : part.type === 'input_audio' ? {type:'input_audio',input_audio:{data:part.audio_url,format:'mp3'}}
      : { type: 'text', text: part.text })
  }
  const uri = `data:${mime[format]};base64,${data}`
  if (responses) return { type: 'input_audio', audio_url: uri }
  // The previous Chat Completions gateway uses data URIs for both modalities.
  if (format === 'mp4') return { type: 'video_url', video_url: { url: uri } }
  return { type: 'input_audio', input_audio: { data: uri, format } }
}

function convert(payload, api, media) {
  const responses = api === 'openai-responses'
  const key = responses ? 'input' : 'messages'
  const textType = responses ? 'input_text' : 'text'
  if (!Array.isArray(payload?.[key])) throw new Error(unsupported)
  // Match backwards so reattaching the same file decorates its newest occurrence.
  let index = media.length - 1
  const rows = payload[key].toReversed().map(row => {
    if (row.role !== 'user') return row
    const parts = typeof row.content === 'string' ? [{ type: textType, text: row.content }] : row.content
    if (!Array.isArray(parts)) return row
    const before = index
    const content = parts.toReversed().map(part => {
      if (part.type !== textType || !part.text || index < 0) return part
      // Older pi-ai joins adjacent text blocks, including multiple file handles.
      let end = part.text.length
      const pieces = []
      while (index >= 0 && media[index].handle) {
        const handle = media[index].handle
        const start = part.text.slice(0, end).lastIndexOf(handle)
        if (start < 0) break
        const after = start + handle.length
        if (after < end) pieces.push({ ...part, text: part.text.slice(after, end) })
        pieces.push(wirePart(media[index--], responses))
        end = start
      }
      if (!pieces.length) return part
      if (end) pieces.push({ ...part, text: part.text.slice(0, end) })
      return pieces.reverse().flat()
    }).reverse()
    return index === before ? row : { ...row, content: content.flat() }
  }).reverse()
  if (index !== -1) throw new Error('媒体附件与请求不匹配，已中止发送。')
  return { ...payload, [key]: rows }
}

// In DSH 0.2.3-alpha.4 file blocks become plain text after llm/stream. The
// pi-ai adapter does not expose its SDK onPayload option through Cordis. Wrap
// just this adapter instance and supply a per-dispatch copy of its snapshot.
// No global network hook, shared snapshot mutation or credential resolution.
export function installTransport(ctx, get) {
  const active = new AsyncLocalStorage()
  const patches = new Map()
  function attach(adapter) {
    if (patches.has(adapter)) return
    const original = adapter?.streamWithSnapshot
    if (typeof original !== 'function') throw new Error(unsupported)
    const descriptor = Object.getOwnPropertyDescriptor(adapter, 'streamWithSnapshot')
    function wrapped(options, snapshot) {
      const request = active.getStore()
      if (!request || request.options.provider !== options.provider || request.options.model !== options.model ||
          request.options.sessionId !== options.sessionId || options.purpose) return original.call(this, options, snapshot)
      const { models } = snapshot
      const scoped = {
        getModel: (...args) => models.getModel(...args),
        streamSimple(model, context, settings) {
          if (!['openai-responses', 'openai-completions'].includes(model.api)) throw new Error(unsupported)
          const responses = model.api === 'openai-responses'
          const videos = request.media.filter(item=>item.format==='mp4').map((item,i)=>({...item,videoId:`clip_${i}`}))
          const media = request.media.map(item=>videos.find(v=>v.ref===item.ref) ?? item)
          let prepared
          const fallback = async () => {
            try {
              for (const item of videos) item.parts ??= await videoParts(item.data,item.audio,request.options.signal)
              return convert(prepared,model.api,media)
            } catch (error) { request.decodeError = error; throw error }
          }
          return models.streamSimple(model, context, {
            ...settings,
            ...(videos.length ? {fetch:videoFetch(settings.fetch ?? globalThis.fetch,videos,responses,fallback),maxRetries:0} : {}),
            async onPayload(payload, target) {
              prepared = await settings.onPayload?.(payload, target) ?? payload
              if (model.input && !model.input.includes('image') && media.some(item=>item.format==='gif')) {
                request.decodeError = new Error('当前模型未启用图片输入，无法识别 GIF。')
                throw request.decodeError
              }
              for (const item of request.media) if (item.format === 'gif') {
                try { item.parts ??= await gifParts(item.data,request.options.signal) }
                catch (error) { request.decodeError = error; throw error }
              }
              const body = convert(prepared, model.api, media)
              if (videos.length && responses) body.tools = [...(body.tools ?? []),{type:'video_read',execution:'client'}]
              request.audio = request.media.some(item => !['mp4','gif'].includes(item.format) || item.parts?.some(p=>p.type==='input_audio'))
              request.video = videos.length > 0
              request.gif = request.media.some(item => item.format === 'gif')
              return body
            },
          })
        },
      }
      return original.call(this, options, { ...snapshot, models: scoped })
    }
    adapter.streamWithSnapshot = wrapped
    patches.set(adapter, () => {
      if (adapter.streamWithSnapshot !== wrapped) return
      if (descriptor) Object.defineProperty(adapter, 'streamWithSnapshot', descriptor)
      else delete adapter.streamWithSnapshot
    })
  }
  const off = ctx.on('llm/stream', function (options, next) {
    if (!options.sessionId || options.purpose) return next()
    const media = collect(options, get(options.provider, options.model), ctx.llm)
    if (!media.length) return next()
    const adapter = ctx.llm.adapters?.get(options.provider)?.adapter
    attach(adapter)
    return (async function* () {
      for (const item of media) item.data = await encode(ctx.attachments, item, options.signal)
      const request = { options, media, audio: false }
      const run = fn => active.run(request, fn)
      const iterator = run(() => next()[Symbol.asyncIterator]())
      try {
        for (;;) {
          const step = await run(() => iterator.next())
          if (request.decodeError) throw request.decodeError
          if (step.done) return
          // DSH 0.2.3 retries terminal error chunks under the always policy.
          // Throw at the outer stream boundary so the loop settles this attempt
          // and surfaces the original provider failure without entering recovery.
          const chunk = step.value
          let failure = chunk?.type === 'finish' && chunk.reason?.kind === 'error' && chunk.reason.failure
          // DSH 0.2.2 reports HTTP status only in the provider error prefix.
          if (failure && failure.status == null) {
            const match = /^(?:provider API error \((400|502)\)|(400|502)):/.exec(failure.message)
            if (match) failure = { ...failure, status: Number(match[1] ?? match[2]) }
          }
          if (((request.audio || request.video || request.gif) && failure?.status === 400 && failure.code === 'INVALID_REQUEST') ||
              (request.video && failure?.status === 502)) {
            const root = process.env.DSH_INSTALL_DIR || (process.resourcesPath && `${process.resourcesPath}/app.asar`)
            if (root) {
              const sdk = await import(pathToFileURL(`${root}/node_modules/@deepseek-ai/dsh-llm/lib/index.js`)).catch(() => null)
              if (sdk?.LlmError?.fromFailure) throw sdk.LlmError.fromFailure(failure)
            }
            throw Object.assign(new Error(failure.message), { code: failure.code, failure })
          }
          yield step.value
        }
      } finally {
        await run(() => iterator.return?.())
      }
    })()
  })
  function restore() {
    for (const undo of patches.values()) undo()
    patches.clear()
    active.disable()
  }
  ctx.on('dispose', restore)
  return () => { off(); restore() }
}
