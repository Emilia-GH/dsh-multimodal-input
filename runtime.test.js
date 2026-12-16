import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInThisContext} from 'node:vm'
const createPreferences = runInThisContext(`(() => {${readFileSync(new URL('runtime.js',import.meta.url),'utf8')}\nreturn createPreferences})()`)
test('settings persist per route, merge concurrent edits, surface refusals', async () => {
  let doc = {ns:'multimodal-input',revision:1,value:{routes:[{provider:'old',model:'m',audio:false,video:false,gif:true}]}}
  let refuse = false
  const settings = {
    describe: async () => ({ok:true,value:{namespaces:[doc]}}),
    update: async (ns,value,rev) => {
      assert.equal(ns,doc.ns)
      assert.equal(rev,doc.revision)
      if (refuse) return {ok:false,error:{message:'conflict'}}
      doc = {ns,value,revision:rev+1}
      return {ok:true,value:doc}
    }
  }
  const api = createPreferences({settings})
  await api.refresh()
  let updates=0
  const remove=api.subscribe(()=>updates++)
  assert.equal(api.get('a','m').audio,false)
  await Promise.all([api.set('a','m',{audio:true}),api.set('b','m',{video:true})])
  assert.equal(updates,2)
  assert.equal(doc.value.routes.length,2)
  assert.ok(doc.value.routes.every(r=>!('gif' in r)))
  remove()
  assert.equal(api.get('a','m').audio,true)
  assert.equal(api.get('b','m').audio,false)
  refuse=true
  await assert.rejects(api.set('b','m',{}),/conflict/)
  assert.equal(api.get('b','m').video,true)
  refuse=false
  await api.set('b','m',{})
  assert.equal(doc.value.routes.length,1)
  assert.equal(updates,2)
})
