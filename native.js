import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decoder } from './video.js'

const run = promisify(execFile)
const check = ok => { if (!ok) throw new Error('无法满足视频读取请求') }
const dimension = n => Number.isSafeInteger(n) && n > 0 && n <= 8192

async function readVideo(item, call, signal) {
  check(item && call.execution === 'client' && call.call_id)
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-read-'))
  try {
    const exe = await decoder()
    const options = { cwd, signal, timeout: 60000, windowsHide: true, maxBuffer: 512 * 1024 }
    await writeFile(join(cwd, 'video.mp4'), item.data, { encoding: 'base64', signal })
    const input = ['-nostdin','-hide_banner','-protocol_whitelist','file','-f','mov','-i','video.mp4']
    if (!item.meta) {
      const { stderr } = await run(exe, [...input,'-map','0:V:0','-frames:v','1','-f','null','-'], options)
      const t = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr)
      const v = /Video: .*?\b([1-9]\d*)x([1-9]\d*)\b.*?([\d.]+) fps/.exec(stderr)
      check(t && v && +v[3] > 0)
      const duration = +t[1]*3600 + +t[2]*60 + +t[3]
      check(duration > 0 && duration <= 1200)
      const rotated = /rotation of -?(?:90|270)\.00/.test(stderr)
      item.meta = { duration_seconds: duration, source_fps: +v[3], width: +v[rotated?2:1], height: +v[rotated?1:2],
        has_audio: !!item.audio && /Stream #0:\d+.*Audio:/.test(stderr) }
    }
    if (call.type === 'video_metadata_call') return item.meta
    const { start_seconds: start, end_seconds, modalities, frames } = call
    const end = Math.min(end_seconds, item.meta.duration_seconds)
    check(Number.isFinite(start) && Number.isFinite(end_seconds) && start >= 0 && end > start && Array.isArray(modalities))
    const args = ['-loglevel','error','-ss',String(start),'-t',String(end-start),...input]
    const output = {}
    if (modalities.includes('frames')) {
      const { fps, crop, size } = frames ?? {}
      const count = Math.ceil((end-start)*fps)
      check(Number.isFinite(fps) && fps > 0 && fps <= 120 && count <= 64)
      const filters = [`fps=${fps}:round=up`]
      if (crop) {
        const { x,y,width,height } = crop
        check([x,y].every(n=>Number.isSafeInteger(n) && n>=0) && dimension(width) && dimension(height) &&
          x+width<=item.meta.width && y+height<=item.meta.height)
        filters.push(`crop=${width}:${height}:${x}:${y}:exact=1`)
      }
      const { width, height } = size ?? crop ?? item.meta
      check(dimension(width) && dimension(height) && width*height*count <= 80000000)
      if (size) filters.push(`scale=${width}:${height}`)
      await run(exe,[...args,'-map','0:V:0','-vf',filters.join(','),'-frames:v',String(count),'-q:v','4','frame%03d.jpg'],options)
      output.frames = []
      for (const name of (await readdir(cwd)).filter(n=>/^frame\d+\.jpg$/.test(n)).sort()) {
        const timestamp_seconds = start + output.frames.length/fps
        if (timestamp_seconds >= end) break
        const jpeg = await readFile(join(cwd,name),{encoding:'base64',signal})
        output.frames.push({ timestamp_seconds, image_url: 'data:image/jpeg;base64,'+jpeg })
      }
      check(output.frames.length)
    }
    if (modalities.includes('audio') && item.meta.has_audio) {
      check(end-start <= 180)
      await run(exe,[...args,'-map','0:a:0','-ac','1','-ar','24000','sound.wav'],options)
      output.audio = { start_seconds:start, audio_url:'data:audio/wav;base64,'+await readFile(join(cwd,'sound.wav'),{encoding:'base64',signal}) }
    }
    check(output.frames || output.audio)
    return output
  } finally { await rm(cwd,{recursive:true,force:true,maxRetries:3}) }
}

// Hold tentative responses until the model actually reads the video. Only the
// final stream reaches pi-ai, so discarded tool calls never run in DSH.
export function videoFetch(send, videos, responses, fallback) {
  return async (url, init) => {
    const { signal } = init
    const post = body => {
      signal?.throwIfAborted()
      const headers = new Headers(init.headers)
      headers.delete('content-length')
      return send(url, { ...init, headers, body: JSON.stringify(body) })
    }
    const body = JSON.parse(init.body)
    const seen = new Set()
    let budget = 32 * 1024 * 1024
    for (let round=0; round<7; round++) {
      const result = round ? await post(body) : await send(url, init)
      if (![200,400,413,415,422,502].includes(result.status)) return result
      const raw = await result.text()
      const replay = () => new Response(raw,{ status:result.status, headers:result.headers })
      const unsupported = /video_input_channel_unsupported|video_read|input_video_reference|video_url|unsupported.{0,40}video|video.{0,40}(?:unsupported|not supported)/i
      if (!result.ok) {
        if (result.status===502 && !unsupported.test(raw) || /context_length_exceeded|content_policy_violation/.test(raw)) return replay()
        break
      }
      const events = []
      for (const line of raw.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue
        try { events.push(JSON.parse(line.slice(5))) } catch { /* SSE terminator */ }
      }
      if (events.some(e=>e.type==='response.failed'||e.type==='error'||e.error)) {
        if (unsupported.test(raw)) break
        return replay()
      }
      if (!responses) {
        // This route accepts video_url but silently drops its content.
        if (/(?:^|\/)deepseek-flash$/i.test(body.model)) break
        const answer = events.map(e=>e.choices?.[0]?.delta?.content).join('')
        if (!/无法(?:直接)?(?:查看|观看|读取|处理|访问|识别).{0,12}视频|没有收到.{0,8}视频|(?:cannot|can't|unable to) (?:directly )?(?:view|watch|access|process|see).{0,20}video/i.test(answer) &&
            (answer || events.some(e=>e.choices?.[0]?.delta?.tool_calls))) return replay()
        break
      }
      const completed = events.findLast(e=>e.type==='response.completed')?.response
      const output = completed?.output ?? events.filter(e=>e.type==='response.output_item.done').map(e=>e.item)
      const calls = output.filter(o=>['video_read_call','video_metadata_call'].includes(o?.type))
      if (!calls.length) {
        if (seen.size===videos.length) return replay()
        break
      }
      if (calls.length>8 || round===6 || output.some(o=>o.type==='function_call')) break
      body.input = [...body.input,...output]
      try {
        for (const call of calls) {
          const item = videos.find(v=>v.videoId===call.video_id)
          const media = await readVideo(item,call,signal)
          budget -= JSON.stringify(media).length
          check(budget>=0)
          if (media.frames) seen.add(item.videoId)
          body.input.push({type:call.type+'_output', execution:'client',call_id:call.call_id,output:media,
            ...(call.type==='video_read_call'?{status:'completed'}:{})})
        }
      } catch { signal?.throwIfAborted(); break }
    }
    signal?.throwIfAborted()
    return post(await fallback())
  }
}
