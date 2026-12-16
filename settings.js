// DSH 0.2.3-alpha.4 has no per-model input slot. Narrowly enhance the
// existing rows of saved providers, leaving React's own controls untouched.
function installSettings(ctx, api) {
  return ctx.effect(() => {
    // 0.2.2 has no open class, and places a drag button before the ID.
    const cardSelector = 'li[class*="_rowCard"]'
    const actionsSelector = '[class*="_editorActions"]'
    const idSelector = '[data-expanded] > label:first-of-type input[type="text"], [class*="_modelRow"] > label:first-of-type input[type="text"]'
    const editorOf = actions => actions.parentElement.matches('[class$="_editor"], [class*="_editor "]')
      ? actions.parentElement : actions.parentElement.parentElement
    const selector = '[data-mm-input]'
    const drafts = new Map()
    const style = document.createElement('style')
    style.textContent = `fieldset > [class*="_modelInputChoices"]:has(> [data-mm-input]) {flex-wrap:nowrap; overflow-x:auto; gap:clamp(6px, 1.5vw, 16px)}
      fieldset > [class*="_modelInputChoices"]:has(> [data-mm-input]) > label {flex:none; white-space:nowrap}`
    document.head.append(style)
    let writes = Promise.resolve()
    let disposed = false

    function commit(state) {
      for (const [row, draft] of state.changes) {
        if (!state.editor.contains(row)) continue
        const id = row.querySelector(idSelector)?.value.trim()
          ?? row.querySelector('[class*="_modelSummaryId"]:not([data-unnamed])')?.textContent.trim()
        if (!id || id !== draft.id) continue
        const { audio, video } = draft
        writes = writes.then(() => api.set(state.provider, id, { audio, video })).catch(() => {
          if (!disposed) window.alert(`音视频输入设置保存失败，请重新打开模型设置并重试。\n${state.provider} / ${id}`)
        })
      }
    }

    function renderRow(state, row) {
      const field = row.querySelector(idSelector)
      const choices = row.querySelector('fieldset > [class*="_modelInputChoices"]')
      const native = choices?.querySelectorAll(':scope > label:not([data-mm-input]) input[type="checkbox"]')
      if (!field || native?.length !== 2) return
      const id = field.value.trim()
      let draft = state.changes.get(row)
      if (draft && draft.id !== id) {
        state.changes.delete(row)
        draft = null
      }
      const flags = draft || (id && api.get(state.provider, id)) || {}
      const zh = choices.closest('fieldset').querySelector('legend')?.textContent.includes('输入')
      for (const key of ['audio', 'video']) {
        let label = choices.querySelector(`[data-mm-input="${key}"]`)
        if (!label) {
          // Cloning the native primitive preserves the theme and focus ring.
          label = native[1].closest('label').cloneNode(true)
          label.dataset.mmInput = key
          label.removeAttribute('title')
          label.lastElementChild.textContent = key === 'audio' ? (zh ? '音频' : 'Audio')
            : (zh ? '视频' : 'Video')
          label.addEventListener('change', () => {
            const selected = name => choices.querySelector(`[data-mm-input="${name}"] input`).checked
            state.changes.set(row, { id: field.value.trim(), audio: selected('audio'), video: selected('video') })
          })
          choices.append(label)
        }
        const input = label.querySelector('input')
        input.checked = !!flags[key]
        const disabled = !id || field.disabled || (native[0].disabled && native[1].disabled)
        if (input.disabled !== disabled) input.disabled = disabled
      }
    }

    function refresh() {
      for (const [editor, state] of drafts) {
        if (editor.isConnected) continue
        // onClose(true) unmounts the editor, then asynchronously reloads
        // the directory before publishing savedNotice. Cancel discards drafts.
        if (state.saving && state.changes.size && state.section.isConnected) {
          if (state.section.querySelector(':scope > [class*="_savedNotice"][role="status"]')) commit(state)
          else if (!state.section.querySelector(`${cardSelector} ${actionsSelector}`)) continue
        }
        drafts.delete(editor)
      }
      for (const card of document.querySelectorAll(cardSelector)) {
        const actions = card.querySelector(actionsSelector)
        const editor = actions && editorOf(actions)
        if (!editor || !card.parentElement?.parentElement) continue
        let state = drafts.get(editor)
        if (!state) {
          const provider = (card.querySelector('[class*="_editorRoute"]') || card.querySelector('[class*="_rowName"]'))?.textContent.trim()
          if (!provider) continue
          state = { editor, provider, section: card.parentElement.parentElement, changes: new Map(), saving: false }
          drafts.set(editor, state)
        }
        for (const row of editor.querySelectorAll('[data-row-key]')) renderRow(state, row)
      }
    }

    function click(event) {
      const button = event.target.closest?.('button')
      if (!button || button.disabled || !button.parentElement?.matches('[class*="_editorActions"]')) return
      const state = drafts.get(editorOf(button.parentElement))
      if (state) state.saving = button.matches('[class*="_primaryButton"]')
    }
    function edit(event) {
      if (event.target.closest?.('[data-row-key]') && event.target.matches(idSelector)) refresh()
    }
    const observer = new MutationObserver(records => {
      if (drafts.size || records.some(r => Array.from(r.addedNodes).some(n => n.nodeType === 1 &&
        (n.closest(cardSelector) || n.querySelector(cardSelector))))) refresh()
    })
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] })
    document.addEventListener('click', click, true)
    document.addEventListener('input', edit)
    const unsubscribe = api.subscribe(refresh)
    refresh()
    return () => {
      unsubscribe()
      style.remove()
      disposed = true
      observer.disconnect()
      document.removeEventListener('click', click, true)
      document.removeEventListener('input', edit)
      for (const editor of drafts.keys()) editor.querySelectorAll(selector).forEach(label => label.remove())
      drafts.clear()
    }
  })
}
