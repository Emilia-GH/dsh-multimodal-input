function mediaFiles(transfer, paste, limit) {
  const files = Array.from(transfer?.files ?? [])
  const isGif = f => f.type === 'image/gif' || /\.gif$/i.test(f.name)
  if (paste && !files.some(isGif)) {
    const gifs = Array.from(transfer?.items ?? []).filter(i=>i.kind==='file' || i.type==='image/gif')
      .map(i=>i.getAsFile?.()).filter(f=>f && isGif(f))
    // Clipboard HTML can carry the original animation alongside a flattened PNG.
    // Read only embedded data, without parsing a document or fetching URLs.
    if (!gifs.length && (!files.length || (files.length===1 && files[0].type==='image/png'))) {
      const html = transfer?.getData?.('text/html') ?? ''
      const data = /<img\b[^>]*?\ssrc\s*=\s*["']data:image\/gif;base64,([^"']+)["']/i.exec(html)?.[1]
        ?? /^data:image\/gif;base64,(.+)$/i.exec(transfer?.getData?.('text/plain') ?? '')?.[1]
      if (data) {
        if (data.length > 4*Math.ceil(limit/3)) throw new Error('本次音视频和 GIF 合计不能超过 32 MiB')
        let bytes
        try { bytes = atob(data) } catch { return files }
        if (/^GIF8[79]a/.test(bytes)) {
          const binary = new Uint8Array(bytes.length)
          for (let i=0; i<bytes.length; i++) binary[i]=bytes.charCodeAt(i)
          gifs.push(new File([binary],'clipboard.gif',{type:'image/gif'}))
        }
      }
    }
    if (gifs.length) {
      if (files.length===1 && files[0].type==='image/png') files.pop()
      files.push(...gifs)
    }
  }
  return files.map(f=>f.type==='image/gif' && !/\.gif$/i.test(f.name)
    ? new File([f],(f.name || 'clipboard')+'.gif',{type:f.type,lastModified:f.lastModified}) : f)
}

// Desktop can route a paste directly to an image draft outside the editor.
// Inspect bytes, since the clipboard may label the GIF as image.png.
async function recoverGifDrafts(owner, p, add, active) {
  const drafts = owner.resolveDraftAttachments(p.input.attachmentIds).filter(d=>d.kind==='image')
  const gifs = []
  for (const draft of drafts) {
    if (!active()) return
    try {
      if (/^GIF8[79]a$/.test(await draft.file.slice(0,6).text())) gifs.push(draft)
    } catch { /* Leave unreadable drafts with the native retry control. */ }
  }
  if (!active() || !gifs.length) return
  const live = gifs.filter(d=>owner.resolveDraftAttachments([d.id])[0]===d)
  if (!live.length) return
  const files = live.map(({file})=>new File([file],/\.gif$/i.test(file.name)?file.name:
    (file.name.replace(/\.[^.]+$/,'') || 'clipboard')+'.gif',{type:'image/gif',lastModified:file.lastModified}))
  if (!add(files)) return
  for (const d of live) p.inputActions.removeAttachment(d.id)
  owner.releaseDraftAttachments(live)
}

function findMediaMessage(nodes, order, key, id) {
  const direct=key && nodes.get(key)?.data
  if (id==null || direct?.messageId===id) return direct
  for (const candidate of order) {
    const data=nodes.get(candidate)?.data
    if (data?.messageId===id) return data
  }
}

function installMedia(ctx, api) {
  const owner = ctx.get('conversation')
  const marker = '__dsh_mm1__', limit = 32 * 1024 * 1024
  const cache = new Map()
  let bytes = 0
  const kind = name => /\.mp4$/i.test(name) ? 'video' : /\.gif$/i.test(name) ? 'gif' : /\.(mp3|wav|ogg)$/i.test(name) ? 'audio' : null
  const marked = file => file?.name?.startsWith(marker) && kind(file.name)
  const keyOf = (session, ref) => JSON.stringify([session, ref.attachmentId, ref.name])
  const button = {background:'transparent',color:'inherit',font:'inherit',cursor:'pointer',border:'1px solid color-mix(in srgb,currentColor 20%,transparent)',borderRadius:12,padding:'4px 9px'}
  function decorate(card,body,ref,source) {
    const doc = card.ownerDocument, tag = kind(ref.name), title = ref.name.slice(marker.length)
    const el = name=>doc.createElement(name)
    const wrap=el('span'), header=el('span'), label=el('span'), meta=el('small'), player=el(tag==='gif'?'img':tag), retry=el('button')
    const svg = name=>doc.createElementNS('http://www.w3.org/2000/svg',name)
    const icon=svg('svg'), path=svg('path')
    icon.setAttribute('viewBox','0 0 24 24')
    icon.setAttribute('aria-hidden','true')
    path.setAttribute('d',tag==='audio'?'M4 10v4m4-9v14m4-16v18m4-14v10m4-7v4':tag==='gif'?'M4 5h16v14H4ZM4 16l5-5 4 4 3-3 4 4':'M4 5h16v14H4ZM10 9l5 3-5 3Z')
    icon.append(path)
    label.textContent=wrap.title=title
    // Browser File inherits Blob.bytes(), whereas stored references have numeric bytes.
    const size=typeof ref.bytes==='number' ? ref.bytes : ref.size
    const format=title.split('.').pop().toUpperCase()
    meta.textContent=Number.isFinite(size) ? format+' · '+(size>=1048576?(size/1048576).toFixed(1)+' MB':Math.ceil(size/1024)+' KB') : format
    header.append(icon,label,meta)
    if (tag==='gif') {
      player.alt=title
      player.decoding='async'
    } else {
      player.tabIndex=0
      player.controls=true
      player.playsInline=true
      player.preload='metadata'
    }
    player.setAttribute('aria-label',title)
    retry.type='button'
    retry.hidden=true
    retry.textContent=tag==='gif'?'无法预览，点此重试':'无法播放，点此重试'
    wrap.dataset.mmPreview=card.dataset.mmCard=tag
    wrap.append(header,player,retry)
    body.append(wrap)
    let url, ticket, observer
    function failed(){player.hidden=true;retry.hidden=false}
    async function load(){
      ticket?.abort()
      const controller = ticket = new AbortController()
      retry.hidden=true;player.hidden=false
      try {
        const blob=await source(controller.signal)
        if (controller.signal.aborted) return
        if(url) URL.revokeObjectURL(url)
        url=URL.createObjectURL(tag==='gif' ? blob.slice(0,blob.size,'image/gif') : blob)
        player.src=url
      } catch {if (!controller.signal.aborted) failed()}
    }
    retry.onclick=load
    player.onerror=failed
    if (body===card && typeof IntersectionObserver==='function') {
      observer=new IntersectionObserver(entries=>{
        if(entries.some(e=>e.isIntersecting)){observer.disconnect();load()}
      },{rootMargin:'160px'})
      observer.observe(card)
    } else load()
    return {file:ref,wrap,dispose(){
      observer?.disconnect();ticket?.abort();player.onerror=null;player.pause?.()
      wrap.remove();delete card.dataset.mmCard
      if (url) URL.revokeObjectURL(url)
    }}
  }
  // Decorate only ready FileCards. The rail owns placement, scrolling and removal.
  function previewCards(seat, files) {
    const mounted = new Map()
    function sync() {
      const pending = files.slice()
      const live = new Map()
      for (const card of seat.querySelectorAll('[data-composer-card] div[title^="__dsh_mm1__"]')) {
        const index = pending.findIndex(d=>d.file.name===card.title)
        if (index<0) continue
        const {file} = pending.splice(index,1)[0]
        const [icon,body,remove,progress] = card.children
        if (icon?.tagName!=='SPAN' || body?.tagName!=='SPAN' || remove?.tagName!=='BUTTON' || progress || body.firstElementChild?.textContent!==file.name) continue
        live.set(card,{file,body})
      }
      for (const [card,item] of mounted) {
        const current = live.get(card)
        if (current?.file===item.file && item.wrap.parentNode===current.body) continue
        item.dispose()
        mounted.delete(card)
      }
      for (const [card,{file,body}] of live) {
        if (mounted.has(card)) continue
        mounted.set(card,decorate(card,body,file,()=>file))
      }
    }
    const observer = new MutationObserver(sync)
    sync()
    observer.observe(seat,{childList:true,subtree:true,attributes:true,attributeFilter:['title']})
    return ()=>{ observer.disconnect(); for (const item of mounted.values()) item.dispose() }
  }
  const previewCSS = `
    [data-composer-card] div:has(> [data-mm-card]), [data-composer-card] div[data-mm-card] {height:auto}
    [data-composer-card] div[data-mm-card], [data-message-attachments] span[data-mm-card] {
      width:min(328px,72vw); max-width:100%; height:auto; flex:0 1 auto; padding:10px; vertical-align:top;
      border-radius:var(--dsw-radius-xl); text-align:left; color:var(--dsw-alias-label-primary);
      background:var(--dsw-specific-input-major); box-sizing:border-box; align-self:flex-start
    }
    [data-message-attachments] [data-mm-card] > :not([data-mm-preview]),
    div[data-mm-card] > span:first-child, div[data-mm-card] > span:nth-child(2) > span:not([data-mm-preview]) {display:none}
    div[data-mm-card] > span:nth-child(2) {padding:0}
    [data-mm-preview] {display:flex; flex-direction:column; min-width:0; width:100%; gap:8px}
    [data-mm-preview] > span {display:grid; grid-template-columns:34px minmax(0,1fr); column-gap:9px; padding:0 19px 0 3px; align-items:center}
    [data-mm-preview] svg {grid-row:span 2; width:22px; height:22px; padding:6px; box-sizing:content-box; border-radius:var(--dsw-radius-lg); background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-brand-primary); stroke:currentColor; stroke-width:1.9; stroke-linecap:round; stroke-linejoin:round; fill:none}
    [data-mm-preview] > span > span {font-size:14px; font-weight:500; line-height:20px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis}
    [data-mm-preview] small {color:var(--dsw-alias-label-tertiary); font-size:12px; line-height:16px}
    [data-mm-preview] > :is(audio,video,img):not([hidden]) {display:block; width:100%; min-width:0; height:36px; border-radius:var(--dsw-radius-lg)}
    [data-mm-preview] > video:not([hidden]) {height:auto; aspect-ratio:16/9}
    [data-mm-preview] > img:not([hidden]) {height:auto; max-height:260px; object-fit:contain; background:var(--dsw-alias-interactive-bg-hover)}
    [data-mm-preview] > button {cursor:pointer; font-size:12px; color:var(--dsw-alias-state-error-primary); background:transparent; border:0; height:36px}
  `
  function Dock(p) {
    const projection = p.useProjection('modelSelection')
    const current = projection?.next ?? projection?.lastUsed
    const route = React.useSyncExternalStore(api.subscribe,()=>api.get(current?.provider,current?.model))
    // The host checks model.input. The client catalog omits this capability.
    const flags = {...route,gif:true}
    const [error,report] = React.useState('')
    const anchor = React.useRef(null)
    const files = (owner.resolveDraftAttachments?.(p.input.attachmentIds) ?? []).filter(d=>marked(d.file))
    const busy = p.input.phase !== 'plain' || p.session.removed || p.session.subagent != null
    const formats = [flags.audio && '.mp3,.wav,.ogg',flags.video && '.mp4','.gif'].filter(Boolean).join(',')
    React.useEffect(()=>{
      if (!files.length || !owner.fileUploads) return
      const remember = () => {
        const statuses = owner.fileUploads.getSnapshot()
        for (const draft of files) {
          const ref = statuses[draft.id]?.file
          if (!ref) continue
          const key = keyOf(p.sessionId,ref)
          if (cache.has(key)) continue
          cache.set(key,draft.file)
          bytes += draft.file.size
          while (bytes > limit * 2 || cache.size > 64) {
            const first = cache.keys().next().value
            bytes -= cache.get(first).size
            cache.delete(first)
          }
        }
      }
      const dispose = owner.fileUploads.subscribe(remember)
      remember()
      return dispose
    },[p.sessionId,p.input.attachmentIds])
    function add(list) {
      if (!list.length || busy) return
      report('')
      if (list.some(f=>!flags[kind(f.name)] || !f.size)) return report('请选择非空的已启用媒体文件 '+formats)
      if ([...list,...files.map(d=>d.file)].reduce((n,f)=>n+f.size,0)>limit) return report('本次音视频和 GIF 合计不能超过 32 MiB')
      let drafts
      try {
        // GIF must stay a generic file upload: DSH's image pipeline
        // normalizes GIFs to a single still frame. The transport samples the
        // stored animation into frames when the message is sent.
        const tagged = list.map(f=>new File([f],marker+f.name,{type:kind(f.name)==='gif'?'application/octet-stream':f.type,lastModified:f.lastModified}))
        drafts = owner.createDrafts(p.sessionId,tagged,true)
        if (!p.inputActions.addAttachments(drafts.map(d=>d.id))) throw new Error('当前无法添加附件，请稍后重试')
        return true
      } catch (e) {
        if (drafts) owner.releaseDraftAttachments(drafts)
        report(e.message)
      }
    }
    React.useLayoutEffect(()=>{
      if (busy || !p.input.attachmentIds.length) return
      let active=true
      void recoverGifDrafts(owner,p,add,()=>active).catch(e=>{if(active) report(e.message)})
      return ()=>{active=false}
    },[p.sessionId,busy,JSON.stringify(p.input.attachmentIds)])
    React.useLayoutEffect(()=>{
      const seat = anchor.current?.closest('[data-composer-seat]')
      if (!seat || busy) return
      const receive = e => {
        if (e.defaultPrevented || !e.isTrusted || e.target.closest?.('[data-composer-seat]') !== seat) return
        if (e.type === 'change') {
          // Paperclip, /file and the action menu all use this hidden input.
          // React listens for change at the root, so capture and stop it here
          // when the selection contains a GIF or an enabled MP4.
          const list = mediaFiles(e.target,false,limit)
          if (!list.some(f=>kind(f.name)==='gif' || (flags.video && kind(f.name)==='video'))) return
          e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation()
          e.target.value = ''
          // Native images/docs cannot be mixed into a plugin draft. Refuse
          // explicitly instead of letting DSH store a GIF through its image
          // pipeline, which would silently strip the animation to frame one.
          if (!list.every(f=>kind(f.name) && flags[kind(f.name)]))
            report('GIF 或视频不能与不支持的附件一起添加，请分开选择')
          else add(list)
          return
        }
        if (!e.target.closest(e.type==='paste'?'[data-composer-input]':'[data-composer-card]')) return
        const transfer = e.clipboardData ?? e.dataTransfer
        if (Array.from(transfer?.items ?? []).some(i=>i.webkitGetAsEntry?.()?.isDirectory)) return
        let list
        try { list = mediaFiles(transfer,e.type==='paste',limit) }
        catch (error) { e.preventDefault(); e.stopPropagation(); report(error.message); return }
        const mixed = !list.every(f=>flags[kind(f.name)])
        if (!list.length || (mixed && !list.some(f=>kind(f.name)==='gif'))) return
        e.preventDefault(); e.stopPropagation()
        if (e.type==='drop') seat.ownerDocument.defaultView.dispatchEvent(new Event('dragend'))
        if (mixed) report('GIF 不能与不支持的附件一起添加，请分开选择')
        else add(list)
      }
      seat.addEventListener('paste',receive,true)
      seat.addEventListener('drop',receive,true)
      seat.addEventListener('change',receive,true)
      return ()=>{
        seat.removeEventListener('paste',receive,true)
        seat.removeEventListener('drop',receive,true)
        seat.removeEventListener('change',receive,true)
      }
    })
    React.useLayoutEffect(()=>{
      const seat = anchor.current?.closest('[data-composer-seat]')
      if (seat && files.length) return previewCards(seat,files)
    },[p.sessionId,JSON.stringify(files.map(d=>d.id))])
    if (p.session.subagent != null) return null
    const warning = error || (files.some(d=>!flags[kind(d.file.name)]) && '当前模型未启用此类附件，请移除或切换模型')
    if (!warning) return h('span',{hidden:true,ref:anchor},files.length>0 && h('style',null,previewCSS))
    return h('div',{ref:anchor,style:{display:'flex',alignItems:'center',gap:8,overflowX:'auto',padding:'3px 6px',fontSize:12}},
      h('style',null,previewCSS),h('span',{role:'alert'},warning),
      error && h('button',{type:'button',style:button,onClick:()=>report('')},'关闭'))
  }
  // Bind durable messages locally, retaining the dock for steering and older clients.
  const rowIds=new WeakMap()
  function MessageAnchor(p) {
    const anchor=React.useRef(null)
    React.useLayoutEffect(()=>{
      const mark=anchor.current
      let row=mark?.parentElement
      while(row && !row.matches('[data-conversation-session]')) {
        const group=row.querySelector('[data-message-attachments]')
        if(group) {
          if(row.querySelectorAll('[data-message-attachments]').length!==1) return
          rowIds.set(group,p.messageId)
          group.dataset.mmBound=''
          return ()=>{rowIds.delete(group);delete group.dataset.mmBound}
        }
        if(row.matches('[data-chat-node-key]')) break
        row=row.parentElement
      }
    },[p.messageId])
    return h('span',{hidden:true,ref:anchor})
  }
  function History(p) {
    const nodes = p.useChat(s=>s.nodes)
    const order = p.useChat(s=>s.order)
    const orderRef=React.useRef(order)
    React.useLayoutEffect(()=>{orderRef.current=order},[order])
    const anchor = React.useRef(null)
    React.useLayoutEffect(()=>{
      const host=anchor.current
      const root=host?.closest('[data-conversation-session]')
      if(!root || root.dataset.conversationSession!==String(p.sessionId)) return
      const mounted=new Map()
      const subscriptions=new Map()
      const style=root.ownerDocument.createElement('style')
      style.textContent=previewCSS
      function mount(card,ref,messageId){
        return decorate(card,card,ref,async signal=>{
          const file=cache.get(keyOf(p.sessionId,ref))
          if(file) return file
          const query=new URLSearchParams({session:p.sessionId,message:messageId,id:ref.attachmentId,name:ref.name})
          const response=await fetch(new URL('api/multimodal-preview?'+query,card.ownerDocument.baseURI),{signal,mode:'same-origin'})
          if(!response.ok) throw new Error('预览不可用')
          const blob=await response.blob()
          if(blob.size!==ref.bytes) throw new Error('附件长度异常')
          return blob
        })
      }
      function sync(){
        const live=new Map()
        const keys=new Set()
        for(const group of root.querySelectorAll('[data-message-attachments]')) {
          if(group.closest('[data-conversation-session]')!==root) continue
          const key=group.closest('[data-chat-node-key]')?.dataset.chatNodeKey
          if(!group.querySelector('span[title^="__dsh_mm1__"]')) continue
          if(key) {
            keys.add(key)
            if(!subscriptions.has(key)) subscriptions.set(key,nodes.source(key).subscribe(sync))
          }
          const message=findMediaMessage(nodes,orderRef.current,key,rowIds.get(group))
          if(message?.messageId==null) continue
          const pending=(message.content ?? []).filter(b=>b.type==='file' && marked(b.attachment)).map(b=>b.attachment)
          for(const card of group.querySelectorAll(':scope > span[title]')) {
            const i=pending.findIndex(ref=>ref.name===card.title)
            if(i>=0) live.set(card,{ref:pending.splice(i,1)[0],messageId:message.messageId})
          }
        }
        for(const [key,off] of subscriptions) if(!keys.has(key)){off();subscriptions.delete(key)}
        if(live.size && !style.parentNode) host.append(style)
        for(const [card,item] of mounted){
          const {ref,messageId}=live.get(card) ?? {}
          if(ref && messageId===item.messageId && ref.attachmentId===item.file.attachmentId && ref.name===item.file.name && item.wrap.parentNode===card) continue
          item.dispose();mounted.delete(card)
        }
        for(const [card,{ref,messageId}] of live) if(!mounted.has(card)) mounted.set(card,{...mount(card,ref,messageId),messageId})
      }
      const selector='[data-message-attachments]'
      const observer=new MutationObserver(records=>{
        if(records.some(r=>r.target.closest?.(selector) || r.attributeName==='data-chat-node-key' ||
          [...r.addedNodes,...r.removedNodes].some(n=>n.matches?.(selector)||n.querySelector?.(selector)))) sync()
      })
      sync()
      observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['title','data-chat-node-key','data-mm-bound']})
      return ()=>{observer.disconnect();for(const off of subscriptions.values()) off();style.remove();for(const item of mounted.values()) item.dispose()}
    },[nodes,p.sessionId])
    return h('span',{hidden:true,ref:anchor})
  }
  ctx.effect(()=>()=>{cache.clear();bytes=0})
  const actions='conversation.chat.user-actions'
  ctx.slots.inject(actions,()=>ctx.slots.register({name:actions,id:'multimodal-preview',order:30},MessageAnchor))
  const name='conversation.input.dock'
  ctx.slots.inject(name,()=>ctx.slots.register({name,id:'multimodal-input',order:30},
    p=>h(React.Fragment,null,h(Dock,p),h(History,p))))
}
