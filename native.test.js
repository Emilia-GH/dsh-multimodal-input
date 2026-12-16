import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { decoder } from './video.js'
import { videoFetch } from './native.js'

const event = output => new Response('data: '+JSON.stringify({type:'response.completed',response:{output}})+'\n\n')
const init = {body:JSON.stringify({input:[],tools:[{type:'video_read',execution:'client'}]})}
const base = {video_id:'clip_0',execution:'client',call_id:'c1',id:'v1'}
const read = {...base,type:'video_read_call',status:'completed',call_id:'c2',id:'v2',start_seconds:0.5,end_seconds:1.5,modalities:['frames','audio'],frames:{fps:2,size:{width:80,height:60}}}

test('video_read metadata, requested interval, rescaled frames, WAV and stateless replay',async t=>{
  const exe = await decoder()
  try { execFileSync(exe,['-version']) } catch { return t.skip('FFmpeg unavailable') }
  const data = execFileSync(exe,['-loglevel','error','-f','lavfi','-i','testsrc2=size=160x120:rate=10','-f','lavfi','-i','sine','-t','2','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']).toString('base64')
  const bodies = []
  const send = async (_,req)=>{
    bodies.push(JSON.parse(req.body))
    return event([[{...base,type:'video_metadata_call'}],[read],[{type:'message'}]][bodies.length-1])
  }
  const res = await videoFetch(send,[{data,audio:true,videoId:'clip_0'}],true,assert.fail)('offline',init)
  assert.match(await res.text(),/message/)
  const [,meta,,reply] = bodies[2].input
  assert.equal(meta.output.width,160)
  assert.equal(meta.output.has_audio,true)
  assert.equal(reply.call_id,'c2')
  assert.deepEqual(reply.output.frames.map(f=>f.timestamp_seconds),[0.5,1])
  assert.match(reply.output.audio.audio_url,/^data:audio\/wav;base64,UklG/)
})

test('refusal, ignored input, unknown clip and chat refusal fall back once, rate limiting stays untouched',async()=>{
  for (const [responses,first] of [[true,new Response('video_input_channel_unsupported',{status:400})],[true,event([])],[true,event([read])],[false,new Response('data: {"choices":[{"delta":{"content":"无法查看视频"}}]}\n\n')],[true,new Response('busy',{status:429})]]) {
    let count=0
    const send = async (_,req)=>++count===1 ? first : new Response(req.body)
    const res = await videoFetch(send,[{videoId:'other'}],responses,async()=>({fallback:true}))('offline',init)
    if(first.status===429) { assert.equal(count,1); assert.equal(res.status,429) }
    else { assert.equal(count,2); assert.deepEqual(await res.json(),{fallback:true}) }
  }
})
