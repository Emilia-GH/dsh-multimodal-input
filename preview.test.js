import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {previewResponse} from './preview.js'

test('history replay requires matching session, message, filename and attachment; verifies byte count',async()=>{
  const data=process.env.TEST_OGG ? readFileSync(process.env.TEST_OGG) : Buffer.from('OggS')
  const ref={attachmentId:'audio',name:'__dsh_mm1__sample.ogg',bytes:data.length}
  const session={snapshotEvents:()=>[{type:'user/message',data:{id:'m',content:[{type:'file',attachment:ref}]}}]}
  let reads=0
  const ctx={sessions:{get:id=>id==='s'?session:null},attachments:{async *readFileStream(r){reads++;assert.equal(r,ref);yield data}}}
  const get=changes=>previewResponse(ctx,new Request('https://local.invalid/api/multimodal-preview?'+new URLSearchParams({session:'s',message:'m',id:'audio',name:ref.name,...changes})))
  for (const key of ['session','message','id','name']) assert.equal((await get({[key]:'other'})).status,404)
  assert.equal(reads,0)
  const response=await get()
  assert.equal(response.headers.get('content-type'),'audio/ogg')
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(data))
  ref.bytes++
  assert.equal((await get()).status,404)
})
