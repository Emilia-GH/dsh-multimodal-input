function createPreferences(remote) {
  const namespace = 'multimodal-input'
  const off = Object.freeze({audio:false,video:false})
  const listeners = new Set()
  let snapshot, pending = Promise.resolve()
  function unwrap(response) {
    if (!response.ok) throw new Error(response.error.message)
    return response.value
  }
  function publish(doc) {
    if (!doc) throw new Error('多模态输入配置尚未加载')
    if (snapshot && doc.revision <= snapshot.revision) return
    snapshot = doc
    for (const listener of listeners) listener()
  }
  async function refresh() {
    const result = unwrap(await remote.settings.describe())
    publish(result.namespaces.find(item => item.ns === namespace))
  }
  function set(provider,model,flags) {
    const write = pending.then(async () => {
      if (!provider || !model) throw new Error('请先选择渠道和模型')
      await refresh()
      const routes = (snapshot.value.routes ?? []).filter(r => (r.audio || r.video) && (r.provider !== provider || r.model !== model))
        .map(({provider,model,audio,video})=>({provider,model,audio,video}))
      if (flags.audio || flags.video) routes.push({provider,model,audio:flags.audio===true,video:flags.video===true})
      publish(unwrap(await remote.settings.update(namespace,{routes},snapshot.revision)))
    })
    pending = write.catch(() => {})
    return write
  }
  return { refresh, set, get:(provider,model) => snapshot?.value.routes?.find(r => r.provider===provider && r.model===model) ?? off,
    subscribe(fn){listeners.add(fn); return () => listeners.delete(fn)} }
}

function activate(ctx) {
  const api = createPreferences(ctx.remote)
  let active = true, ready = false
  const load = async () => {
    try {
      await api.refresh()
      if (!active || ready) return
      ready = true
      installSettings(ctx,api)
      installMedia(ctx,api)
    } catch(error) { console.error('[multimodal-input]',error) }
  }
  ctx.effect(() => {
    const unsubscribe = ctx.remote.$on('settings/document-updated',ns => { if(ns==='multimodal-input') void load() })
    window.addEventListener('focus',load)
    void load()
    return () => {active=false; unsubscribe(); window.removeEventListener('focus',load)}
  })
}
