/*
 * Annotate overlay, injected into the built-in browser's page in an ISOLATED
 * world (the page's own scripts cannot see or call it). While on:
 * - hovering outlines the element under the pointer (snapped to the nearest
 *   button / link / field / image when inside one);
 * - a click is swallowed (the page never sees it) and opens a tiny comment box
 *   at that spot; "Add" (or Enter) queues the annotation, Esc / Cancel closes it.
 * Main polls `__helmAnnotate.take()` for queued annotations, crops a screenshot
 * of each element, and hands them to the composer.
 * Everything Helm draws lives in one shadow root, so page CSS cannot touch it.
 */
;(() => {
  if (window.__helmAnnotate) return

  const ACCENT = '#3c6fd8'
  let host = null
  let root = null
  let outline = null
  let tag = null
  let box = null
  let hovered = null
  let picked = null
  let queue = []
  let seq = 0
  let on = false

  const INTERESTING = 'button, a, [role="button"], [role="link"], input, select, textarea, img, svg, label, summary, h1, h2, h3, h4, h5, h6'

  const isOurs = (el) => !!el && (el === host || (host && host.contains(el)))

  function target(el) {
    if (!el || el.nodeType !== 1 || isOurs(el)) return null
    if (el === document.documentElement || el === document.body) return null
    const near = el.closest(INTERESTING)
    // An <svg> inside a button: the button is what the user means.
    const outer = near && near.closest('button, a, [role="button"], [role="link"]')
    return outer || near || el
  }

  const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
  const squash = (s) => (s || '').replace(/\s+/g, ' ').trim()

  function visibleText(el) {
    const t = squash(el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title')))
    if (t) return t
    if ('value' in el && typeof el.value === 'string' && el.value && el.type !== 'password') return squash(el.value)
    if (el.getAttribute && el.getAttribute('placeholder')) return squash(el.getAttribute('placeholder'))
    return squash(el.innerText || el.textContent || '')
  }

  const LANDMARKS = [
    ['header, [role="banner"]', 'Header'],
    ['nav, [role="navigation"]', 'Nav'],
    ['footer, [role="contentinfo"]', 'Footer'],
    ['aside, [role="complementary"]', 'Sidebar'],
    ['dialog, [role="dialog"]', 'Dialog'],
    ['form', 'Form'],
    ['main, [role="main"]', 'Main'],
    ['section', 'Section']
  ]

  function kindOf(el) {
    const tagName = el.tagName.toLowerCase()
    const role = el.getAttribute('role')
    if (tagName === 'button' || role === 'button' || (tagName === 'input' && /^(button|submit|reset)$/.test(el.type))) return 'button'
    if (tagName === 'a' || role === 'link') return 'link'
    if (tagName === 'img' || tagName === 'picture') return 'image'
    if (tagName === 'svg') return 'icon'
    if (tagName === 'input' || tagName === 'textarea') return 'field'
    if (tagName === 'select') return 'menu'
    if (/^h[1-6]$/.test(tagName)) return 'heading'
    if (tagName === 'label') return 'label'
    if (tagName === 'li') return 'list item'
    if (tagName === 'p' || tagName === 'span') return 'text'
    if (tagName === 'video') return 'video'
    return tagName === 'div' ? 'box' : tagName
  }

  /** "Header button · 'Book now'" */
  function labelOf(el) {
    let landmark = ''
    for (const [sel, name] of LANDMARKS) {
      const m = el.closest(sel)
      if (m && m !== el) {
        landmark = name
        break
      }
      if (m === el) {
        landmark = ''
        break
      }
    }
    const kind = kindOf(el)
    const head = landmark ? `${landmark} ${kind}` : kind.charAt(0).toUpperCase() + kind.slice(1)
    const text = clip(visibleText(el), 32)
    return text ? `${head} · '${text}'` : head
  }

  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, '\\$&'))
  const unique = (sel) => {
    try {
      return document.querySelectorAll(sel).length === 1
    } catch {
      return false
    }
  }

  /** A CSS selector that matches only this element. */
  function selectorOf(el) {
    if (el.id && unique(`#${esc(el.id)}`)) return `#${esc(el.id)}`
    const parts = []
    let node = el
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part = node.tagName.toLowerCase()
      if (node !== el && node.id && unique(`#${esc(node.id)}`)) {
        parts.unshift(`#${esc(node.id)}`)
        const sel = parts.join(' > ')
        if (unique(sel)) return sel
        break
      }
      const classes = [...node.classList].filter((c) => /^[a-zA-Z_][\w-]{0,40}$/.test(c)).slice(0, 2)
      if (classes.length) part += classes.map((c) => `.${esc(c)}`).join('')
      const parent = node.parentElement
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === node.tagName)
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`
      }
      parts.unshift(part)
      const sel = parts.join(' > ')
      if (unique(sel)) return sel
      node = parent
    }
    return parts.join(' > ')
  }

  /** outerHTML, long attributes and children cut short. */
  function htmlOf(el) {
    const copy = el.cloneNode(true)
    const all = [copy, ...copy.querySelectorAll('*')]
    for (const n of all) {
      for (const a of [...n.attributes]) {
        if (a.name === 'style' || a.name.startsWith('on')) n.removeAttribute(a.name)
        else if (a.value.length > 120) n.setAttribute(a.name, `${a.value.slice(0, 100)}…`)
      }
    }
    let html = copy.outerHTML.replace(/\n\s*\n/g, '\n')
    if (html.length > 800) html = `${html.slice(0, 780)}…`
    return html
  }

  function build() {
    host = document.createElement('helm-annotate')
    host.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;'
    root = host.attachShadow({ mode: 'closed' })
    root.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif; }
        .outline { position: fixed; border: 1.5px solid ${ACCENT}; background: rgba(60,111,216,0.10); border-radius: 3px; pointer-events: none; display: none; }
        .tag { position: fixed; display: none; max-width: 320px; padding: 2px 7px; border-radius: 5px; background: #191a1b; border: 1px solid #37393c; color: #d9dadc; font-size: 12px; line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
        .box { position: fixed; width: 272px; pointer-events: auto; background: #232425; border: 1px solid #424448; border-radius: 10px; padding: 10px; color: #d9dadc; animation: in 0.14s cubic-bezier(0.2, 0.8, 0.2, 1) both; }
        @keyframes in { from { opacity: 0; transform: translateY(3px) scale(0.98); } to { opacity: 1; transform: none; } }
        .label { font-size: 12px; line-height: 16px; color: #8c8f94; margin: 0 2px 7px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        textarea { display: block; width: 100%; min-height: 52px; max-height: 120px; resize: none; padding: 7px 9px; border-radius: 7px; border: 1px solid #37393c; background: #191a1b; color: #d9dadc; font-size: 13px; line-height: 19px; outline: none; }
        textarea:focus { border-color: #53565a; }
        textarea::placeholder { color: #626468; }
        .row { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
        button { height: 26px; padding: 0 10px; border-radius: 7px; font-size: 12.5px; cursor: default; transition: background-color 0.15s; }
        .cancel { border: 1px solid #37393c; background: transparent; color: #d9dadc; }
        .cancel:hover { background: rgba(255,255,255,0.05); }
        .add { border: 0; background: ${ACCENT}; color: #ffffff; font-weight: 500; }
        .add:hover { background: #4a7be3; }
      </style>
      <div class="outline"></div><div class="tag"></div>`
    outline = root.querySelector('.outline')
    tag = root.querySelector('.tag')
    document.documentElement.appendChild(host)
  }

  function showOutline(el) {
    if (!el) {
      outline.style.display = 'none'
      tag.style.display = 'none'
      return
    }
    const r = el.getBoundingClientRect()
    Object.assign(outline.style, { display: 'block', left: `${r.left - 2}px`, top: `${r.top - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` })
    tag.textContent = labelOf(el)
    tag.style.display = 'block'
    const top = r.top - 26 >= 4 ? r.top - 26 : r.bottom + 6
    Object.assign(tag.style, { left: `${Math.max(4, Math.min(r.left - 2, innerWidth - 330))}px`, top: `${Math.min(top, innerHeight - 24)}px` })
  }

  function closeBox() {
    if (box) box.remove()
    box = null
    picked = null
  }

  function openBox(el, x, y) {
    closeBox()
    picked = el
    showOutline(el)
    box = document.createElement('div')
    box.className = 'box'
    box.innerHTML = `<div class="label"></div><textarea placeholder="What should change here?"></textarea><div class="row"><button class="cancel" type="button">Cancel</button><button class="add" type="button">Add</button></div>`
    box.querySelector('.label').textContent = labelOf(el)
    root.appendChild(box)
    const w = 272
    const h = box.offsetHeight || 130
    const left = Math.max(8, Math.min(x + 8, innerWidth - w - 8))
    const top = y + 12 + h <= innerHeight - 8 ? y + 12 : Math.max(8, y - h - 12)
    Object.assign(box.style, { left: `${left}px`, top: `${top}px` })
    const ta = box.querySelector('textarea')
    const stop = (e) => e.stopPropagation()
    for (const type of ['mousedown', 'mouseup', 'click', 'keydown', 'keyup', 'keypress', 'input', 'pointerdown', 'pointerup']) box.addEventListener(type, stop)
    box.querySelector('.cancel').addEventListener('click', () => {
      closeBox()
      showOutline(null)
    })
    box.querySelector('.add').addEventListener('click', () => add(ta.value))
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeBox()
        showOutline(null)
      } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault()
        add(ta.value)
      }
    })
    setTimeout(() => ta.focus(), 0)
  }

  function add(comment) {
    const el = picked
    if (!el || !el.isConnected) return closeBox()
    const r = el.getBoundingClientRect()
    const pad = 6
    const x = Math.max(0, Math.floor(r.left - pad))
    const y = Math.max(0, Math.floor(r.top - pad))
    const rect = {
      x,
      y,
      width: Math.max(1, Math.min(innerWidth, Math.ceil(r.right + pad)) - x),
      height: Math.max(1, Math.min(innerHeight, Math.ceil(r.bottom + pad)) - y)
    }
    const item = {
      id: `a${Date.now().toString(36)}${(++seq).toString(36)}`,
      url: location.href,
      label: labelOf(el),
      comment: squash(comment).slice(0, 1000),
      selector: selectorOf(el),
      html: htmlOf(el),
      text: clip(visibleText(el), 300),
      rect,
      ready: false
    }
    closeBox()
    showOutline(null)
    hovered = null
    queue.push(item)
    // Ready once the outline is gone from the screen, so the crop shows the page as it is.
    requestAnimationFrame(() => requestAnimationFrame(() => (item.ready = true)))
  }

  const swallow = (e) => {
    if (isOurs(e.target) || isOurs(e.composedPath && e.composedPath()[0])) return
    e.preventDefault()
    e.stopPropagation()
    e.stopImmediatePropagation()
  }

  function onMove(e) {
    if (box) return
    const el = target(e.target)
    if (el === hovered) return
    hovered = el
    showOutline(el)
  }

  function onClick(e) {
    if (isOurs(e.target)) return
    swallow(e)
    const el = target(e.target)
    if (el) openBox(el, e.clientX, e.clientY)
  }

  function onKey(e) {
    if (e.key === 'Escape' && box) {
      closeBox()
      showOutline(null)
    }
  }

  const onScroll = () => {
    if (picked) showOutline(picked)
    else if (hovered) showOutline(hovered)
  }

  const BLOCK = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'auxclick', 'contextmenu', 'submit']

  window.__helmAnnotate = {
    on() {
      if (on) return true
      on = true
      build()
      document.addEventListener('mousemove', onMove, true)
      document.addEventListener('click', onClick, true)
      for (const t of BLOCK) document.addEventListener(t, swallow, true)
      document.addEventListener('keydown', onKey, true)
      addEventListener('scroll', onScroll, true)
      return true
    },
    off() {
      if (!on) return false
      on = false
      closeBox()
      document.removeEventListener('mousemove', onMove, true)
      document.removeEventListener('click', onClick, true)
      for (const t of BLOCK) document.removeEventListener(t, swallow, true)
      document.removeEventListener('keydown', onKey, true)
      removeEventListener('scroll', onScroll, true)
      if (host) host.remove()
      host = root = outline = tag = null
      hovered = null
      return false
    },
    isOn: () => on,
    /** Annotations ready to crop (removed from the queue). */
    take() {
      const ready = queue.filter((q) => q.ready)
      queue = queue.filter((q) => !q.ready)
      return ready.map(({ ready: _r, ...rest }) => rest)
    }
  }
})()
