import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInThisContext} from 'node:vm'

const source = readFileSync(new URL('media.js',import.meta.url),'utf8')
const load = runInThisContext(`(React,h) => {${source}\nreturn {mediaFiles,installMedia,recoverGifDrafts,findMediaMessage}}`)

test('history resolves the durable message even when its enclosing chat node differs',()=>{
  const {findMediaMessage}=load()
  const nodes=new Map(['first','second'].map(id=>[id,{data:{messageId:id,content:[{type:'file',attachment:{name:'__dsh_mm1__same.gif',attachmentId:id}}]}}]))
  const order=[...nodes.keys()]
  for(const key of [undefined,'first','second']) assert.equal(findMediaMessage(nodes,order,key,'second').content[0].attachment.attachmentId,'second')
  assert.equal(findMediaMessage(nodes,order,'first','missing'),undefined)
  assert.equal(findMediaMessage(nodes,order,'first',undefined).messageId,'first')
})
const {mediaFiles} = load()
const png = new File(['png'],'image.png',{type:'image/png'})
const gif = new File(['GIF89a\0'],'',{type:'image/gif'})
const uri = 'data:image/gif;base64,' + btoa('GIF89a\0')
const paste = transfer => mediaFiles(transfer,true,1024)

test('document paste bypassing editor recovers mislabeled GIF bytes only after successful add',async()=>{
  const {recoverGifDrafts}=load()
  const original=new File([gif],'image.png',{type:'image/png'})
  const drafts=[original,png,gif].map((file,id)=>({file,id,kind:id===2?'file':'image'}))
  const removed=[], released=[]
  const owner={resolveDraftAttachments:ids=>drafts.filter(d=>ids.includes(d.id)),releaseDraftAttachments:ds=>released.push(...ds)}
  const p={input:{attachmentIds:[0,1,2]},inputActions:{removeAttachment:id=>removed.push(id)}}
  await recoverGifDrafts(owner,p,assert.fail,()=>false)
  await recoverGifDrafts(owner,p,()=>false,()=>true)
  assert.deepEqual([removed,released],[[],[]])
  let result
  await recoverGifDrafts(owner,p,files=>{result=files;return true},()=>true)
  assert.deepEqual(removed,[0]); assert.deepEqual(released,[drafts[0]])
  assert.deepEqual(result.map(f=>f.name),['image.gif'])
  assert.equal(await result[0].text(),await gif.text())
})

test('paste uses the original GIF item once and restores missing extensions',async()=>{
  const item = {type:'image/gif',getAsFile:()=>gif}
  for (const files of [[],[png],[gif]]) {
    const result = paste({files,items:[item]})
    assert.equal(result.length,1)
    assert.equal(result[0].name,'clipboard.gif')
    assert.equal(await result[0].text(),await gif.text())
  }
  const named = new File([gif],'animation.GIF')
  assert.equal(paste({files:[named]})[0],named)
})

test('inline GIF overrides the PNG fallback, links and unrelated content stay native',async()=>{
  const html = src=>({files:[png],getData:t=>t==='text/html'?`<img src="${src}">`:''})
  for (const transfer of [html(uri),{getData:t=>t==='text/plain'?uri:''}]) {
    assert.equal(await paste(transfer)[0].text(),await gif.text())
  }
  for (const src of ['https://example.org/a.gif','data:image/gif;base64,!!!!','data:image/gif;base64,YWJj']) {
    assert.equal(paste(html(src))[0],png)
  }
  assert.throws(()=>mediaFiles(html(uri),true,2),/32 MiB/)
  assert.deepEqual(paste({getData:()=> 'hello'}),[])
})

function mountDock(flags) {
  const events = {}, uploads = []
  const seat = {addEventListener:(name,fn)=>{events[name]=fn}}
  const React = {useRef:()=>({current:{closest:()=>seat}}),useSyncExternalStore:(_,get)=>get(),
    useState:()=>['',()=>{}],useEffect:()=>{},useLayoutEffect:fn=>fn()}
  const {installMedia:install} = load(React,(type,props,...children)=>({type,props,children}))
  let render
  const owner = {createDrafts:(_,files)=>{uploads.push(...files);return [{id:'draft'}]}}
  install({get:()=>owner,effect:()=>{},slots:{inject:(_,fn)=>fn(),register:(_,fn)=>{render=fn}}},{get:()=>flags})
  const props = {useProjection:()=>null,session:{},input:{phase:'plain',attachmentIds:[]},inputActions:{addAttachments:ids=>ids[0]==='draft'}}
  render(props).children[0].type(props)
  return {events,uploads,seat}
}

test('paperclip routes MP4 through the plugin only with video enabled',()=>{
  const file = new File(['video'],'video.MP4',{type:'video/mp4'})
  for (const video of [true,false]) {
    const {events,uploads,seat} = mountDock({video})
    const target = {closest:()=>seat,files:[file],value:file.name}
    events.change({type:'change',isTrusted:true,target,preventDefault(){},stopImmediatePropagation(){},stopPropagation(){}})
    assert.equal(target.value,video?'':file.name)
    assert.deepEqual(uploads.map(f=>[f.name,f.type]),video?[['__dsh_mm1__video.MP4','video/mp4']]:[])
  }
})

test('paste creates a generic file draft even with a disabled legacy GIF flag',async()=>{
  const {events,uploads,seat} = mountDock({gif:false})
  const event = {type:'paste',isTrusted:true,target:{closest:()=>seat},clipboardData:{files:[gif]},preventDefault(){this.defaultPrevented=true},stopPropagation(){}}
  events.paste(event)
  assert.equal(event.defaultPrevented,true)
  assert.equal(uploads.length,1)
  assert.equal(uploads[0].name,'__dsh_mm1__clipboard.gif')
  assert.equal(uploads[0].type,'application/octet-stream')
  assert.equal(await uploads[0].text(),await gif.text())
})
