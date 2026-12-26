/*
 * Helm page agent. Plain JavaScript on purpose: it is injected as source text into
 * an ISOLATED world of the browser view (the page's own scripts cannot see it or
 * tamper with it) and unit-tested in jsdom. Defines `globalThis.__helmAgent` once
 * per document; running it again is a no-op (an older version left in a live page is replaced).
 *
 * Refs ("e1", "e2", ...) are stable for the life of the document: the same element
 * keeps its ref across snapshots, new elements get new numbers. Kept in a WeakMap,
 * so the page's DOM is never modified.
 */
;(function install(g) {
  var VERSION = 3
  if (g.__helmAgent && g.__helmAgent.version >= VERSION) return

  var INTERACTIVE =
    'a[href],button,input:not([type="hidden"]),select,textarea,summary,' +
    '[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="tab"],[role="menuitem"],' +
    '[role="switch"],[role="option"],[role="combobox"],[role="textbox"],[role="searchbox"],[role="slider"],' +
    '[contenteditable=""],[contenteditable="true"],[onclick],[tabindex]:not([tabindex="-1"])'
  var MAX_ELEMENTS = 250
  var MAX_TEXT = 8000
  /** page_text: the whole page in one step (a long program or listing); longer pages come in parts. */
  var PAGE_TEXT_MAX = 40000
  var MAX_NAME = 100

  var state = { next: 1, refOf: new WeakMap(), byRef: new Map() }

  function doc() {
    return g.document
  }

  function hasLayout() {
    var b = doc().body
    if (!b || typeof b.getBoundingClientRect !== 'function') return false
    var r = doc().documentElement.getBoundingClientRect()
    return r.width > 0 || r.height > 0
  }

  function clean(s, max) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
    return max && s.length > max ? s.slice(0, max - 1) + '…' : s
  }

  function isVisible(el, layout) {
    if (el.closest && el.closest('[hidden],[aria-hidden="true"]')) return false
    if (typeof el.checkVisibility === 'function') {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    } else {
      for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
        var cs = g.getComputedStyle(n)
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false
      }
    }
    if (layout) {
      var r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) return false
    }
    return true
  }

  function inViewport(el, layout) {
    if (!layout) return true
    var r = el.getBoundingClientRect()
    return r.bottom > 0 && r.right > 0 && r.top < g.innerHeight && r.left < g.innerWidth
  }

  function roleOf(el) {
    var explicit = el.getAttribute('role')
    if (explicit) return explicit
    var tag = el.tagName.toLowerCase()
    if (tag === 'a') return 'link'
    if (tag === 'button' || tag === 'summary') return 'button'
    if (tag === 'select') return 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'input') {
      var t = (el.getAttribute('type') || 'text').toLowerCase()
      if (t === 'checkbox' || t === 'radio') return t
      if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return 'button'
      if (t === 'search') return 'searchbox'
      if (t === 'range') return 'slider'
      if (t === 'file') return 'file-picker'
      return 'textbox'
    }
    if (el.isContentEditable || el.getAttribute('contenteditable') === '' || el.getAttribute('contenteditable') === 'true') return 'textbox'
    return 'clickable'
  }

  function textOf(el) {
    var t = typeof el.innerText === 'string' ? el.innerText : el.textContent
    return clean(t, MAX_NAME)
  }

  function nameOf(el) {
    var aria = el.getAttribute('aria-label')
    if (aria && aria.trim()) return clean(aria, MAX_NAME)
    var by = el.getAttribute('aria-labelledby')
    if (by) {
      var parts = by.split(/\s+/).map(function (id) {
        var n = doc().getElementById(id)
        return n ? n.textContent : ''
      })
      var joined = clean(parts.join(' '), MAX_NAME)
      if (joined) return joined
    }
    var tag = el.tagName.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (el.labels && el.labels.length) {
        var l = clean(el.labels[0].textContent, MAX_NAME)
        if (l) return l
      }
      var type = (el.getAttribute('type') || '').toLowerCase()
      if (type === 'submit' || type === 'button' || type === 'reset') return clean(el.value || type, MAX_NAME)
      if (el.getAttribute('placeholder')) return clean(el.getAttribute('placeholder'), MAX_NAME)
      if (el.getAttribute('name')) return clean(el.getAttribute('name'), MAX_NAME)
    }
    var txt = textOf(el)
    if (txt) return txt
    var img = el.querySelector && el.querySelector('img[alt]')
    if (img) return clean(img.getAttribute('alt'), MAX_NAME)
    if (el.getAttribute('title')) return clean(el.getAttribute('title'), MAX_NAME)
    return ''
  }

  function refFor(el) {
    var ref = state.refOf.get(el)
    if (!ref) {
      ref = 'e' + state.next++
      state.refOf.set(el, ref)
    }
    state.byRef.set(ref, el)
    return ref
  }

  function describe(el, layout) {
    var role = roleOf(el)
    var item = { ref: refFor(el), role: role, name: nameOf(el) }
    var tag = el.tagName.toLowerCase()
    if (tag === 'a' && el.getAttribute('href')) item.href = el.getAttribute('href')
    if (role === 'checkbox' || role === 'radio' || role === 'switch') {
      item.checked = typeof el.checked === 'boolean' ? el.checked : el.getAttribute('aria-checked') === 'true'
    } else if (tag === 'input' || tag === 'textarea') {
      var type = (el.getAttribute('type') || '').toLowerCase()
      item.value = secretElement(el) ? (el.value ? '••••' : '') : clean(el.value, 200)
    } else if (tag === 'select') {
      var opt = el.options && el.options[el.selectedIndex]
      item.value = opt ? clean(opt.textContent, 100) : ''
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') item.disabled = true
    if (layout && !inViewport(el, layout)) item.offscreen = true
    return item
  }

  function collect() {
    var layout = hasLayout()
    var out = []
    var all = doc().querySelectorAll(INTERACTIVE)
    var total = 0
    for (var i = 0; i < all.length; i++) {
      var el = all[i]
      if (!isVisible(el, layout)) continue
      total++
      if (out.length < MAX_ELEMENTS) out.push(describe(el, layout))
    }
    return { elements: out, total: total }
  }

  function visibleText() {
    var b = doc().body
    if (!b) return ''
    var t = typeof b.innerText === 'string' ? b.innerText : b.textContent || ''
    t = t
      .replace(/[ \t\f\v ]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    return t
  }

  function snapshot() {
    var c = collect()
    var text = visibleText()
    var truncated = text.length > MAX_TEXT
    return {
      title: doc().title || '',
      url: String(g.location && g.location.href),
      text: truncated ? text.slice(0, MAX_TEXT) + '\n…(cut off here: page_text reads the whole page in one step)' : text,
      textTruncated: truncated,
      elements: c.elements,
      totalElements: c.total
    }
  }

  /**
   * All of the page's text at once, not only what is on screen: reading a listing never needs
   * scrolling. Cut at a line end near `max`; `next` is where to go on.
   */
  function pageText(from, max) {
    var text = visibleText()
    var start = Math.max(0, Math.min(text.length, Math.floor(from || 0)))
    var limit = Math.max(1000, Math.min(PAGE_TEXT_MAX, Math.floor(max || PAGE_TEXT_MAX)))
    var end = Math.min(text.length, start + limit)
    if (end < text.length) {
      var line = text.lastIndexOf('\n', end - 1)
      if (line > start + limit / 2) end = line + 1
    }
    return {
      ok: true,
      title: doc().title || '',
      url: String(g.location && g.location.href),
      text: text.slice(start, end),
      from: start,
      to: end,
      total: text.length,
      next: end < text.length ? end : null
    }
  }

  function byRef(ref) {
    var el = state.byRef.get(ref)
    if (!el || !el.isConnected) return null
    return el
  }

  /** target = {ref} | {text}. Returns {ok:true, ref, name, role} or {ok:false, error}. */
  function resolve(target) {
    if (target && target.ref) {
      var el = byRef(target.ref)
      if (!el) {
        return { ok: false, error: 'No element "' + target.ref + '" on the page now. Take a new snapshot and use a ref from it.' }
      }
      return { ok: true, ref: target.ref, name: nameOf(el), role: roleOf(el) }
    }
    var want = clean(target && target.text).toLowerCase()
    if (!want) return { ok: false, error: 'Empty element text' }
    var c = collect().elements
    var exact = c.filter(function (e) {
      return e.name.toLowerCase() === want
    })
    var pool = exact.length ? exact : c.filter(function (e) {
      return e.name.toLowerCase().indexOf(want) !== -1
    })
    if (!pool.length) {
      return { ok: false, error: 'Nothing clickable called "' + target.text + '". Take a snapshot to see what is on the page.' }
    }
    var pick = pool.filter(function (e) {
      return !e.offscreen && !e.disabled
    })[0] || pool[0]
    return { ok: true, ref: pick.ref, name: pick.name, role: pick.role, matches: pool.length }
  }

  /** Scrolls the element into view and says where to click (view coordinates). */
  function point(ref) {
    var el = byRef(ref)
    if (!el) return { ok: false, error: 'No element "' + ref + '" on the page now. Take a new snapshot.' }
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' })
    var r = el.getBoundingClientRect()
    var x = Math.round(r.left + r.width / 2)
    var y = Math.round(r.top + r.height / 2)
    var hit = typeof doc().elementFromPoint === 'function' ? doc().elementFromPoint(x, y) : null
    var clear = !!hit && (hit === el || el.contains(hit) || hit.contains(el))
    return { ok: true, x: x, y: y, clear: clear, width: r.width, height: r.height, disabled: isDisabled(el) }
  }

  /** A disabled control (or one inside a disabled fieldset): a click does nothing there. */
  function isDisabled(el) {
    try {
      return typeof el.matches === 'function' && el.matches(':disabled')
    } catch (e) {
      return el.disabled === true
    }
  }

  /** Fallback when a real mouse click cannot reach the element (covered by something). */
  function domClick(ref) {
    var el = byRef(ref)
    if (!el) return { ok: false, error: 'No element "' + ref + '" on the page now.' }
    // A click on a disabled control does nothing: say so instead of "clicked".
    if (isDisabled(el)) return { ok: false, error: '"' + nameOf(el) + '" is disabled right now, so a click does nothing.' }
    el.click()
    return { ok: true }
  }

  var CLICK_EVENTS = ['pointerdown', 'mousedown', 'click']
  var watch = null

  function endWatch() {
    if (!watch) return
    for (var i = 0; i < CLICK_EVENTS.length; i++) g.removeEventListener(CLICK_EVENTS[i], watch.seen, true)
    watch = null
  }

  /**
   * Before a real mouse click: note whether it reaches the page, and whether it lands on the element.
   * Listens on the window in the capture phase, so it hears the click before anything on the page can stop it.
   */
  function watchClick(ref) {
    var el = byRef(ref)
    if (!el) return { ok: false, error: 'No element "' + ref + '" on the page now. Take a new snapshot.' }
    endWatch()
    var w = { got: false, on: false, other: '' }
    w.seen = function (e) {
      if (e.isTrusted === false) return
      w.got = true
      var path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target]
      var hit = path[0] || e.target
      if (path.indexOf(el) !== -1 || (hit && typeof hit.contains === 'function' && hit.contains(el))) w.on = true
      else if (!w.other && hit && hit.nodeType === 1) w.other = nameOf(hit) || hit.tagName.toLowerCase()
    }
    for (var i = 0; i < CLICK_EVENTS.length; i++) g.addEventListener(CLICK_EVENTS[i], w.seen, true)
    watch = w
    return { ok: true }
  }

  /** After the click. armed:false = this is a new document (the click went somewhere), so there is nothing to tell. */
  function clickSeen() {
    var w = watch
    if (!w) return { ok: true, armed: false }
    endWatch()
    return { ok: true, armed: true, got: w.got, on: w.on, other: w.other }
  }

  var PICKERS = { date: 'YYYY-MM-DD', time: 'HH:MM', 'datetime-local': 'YYYY-MM-DDTHH:MM', month: 'YYYY-MM', week: 'YYYY-Www', color: '#rrggbb', range: 'a number' }

  /** Sets a drop-down or a picker field (date, time, color, slider) the way a choice does: keys cannot fill these. */
  function setChoice(el, tag, text) {
    var value = text
    var shown = text
    if (tag === 'select') {
      var want = clean(text).toLowerCase()
      var options = Array.prototype.filter.call(el.options, function (o) { return !o.disabled })
      var label = function (o) { return clean(o.label || o.textContent) }
      var exact = options.filter(function (o) { return label(o).toLowerCase() === want || o.value.toLowerCase() === want })
      var hits = exact.length ? exact : options.filter(function (o) { return want && label(o).toLowerCase().indexOf(want) !== -1 })
      if (hits.length !== 1 && !exact.length) {
        return { ok: false, error: '"' + clean(nameOf(el), 40) + '" has ' + (hits.length ? 'more than one' : 'no') + ' option like "' + text + '". Its options: ' + options.slice(0, 40).map(label).join(', ') }
      }
      value = hits[0].value
      shown = label(hits[0])
      el.selectedIndex = hits[0].index
    } else {
      var type = el.getAttribute('type').toLowerCase()
      var old = el.value
      var set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set
      set.call(el, text)
      // The browser empties a value it cannot read (a slider moves to its nearest step instead).
      if (text && (type === 'range' ? isNaN(Number(text)) : el.value.toLowerCase() !== text.toLowerCase())) {
        set.call(el, old)
        return { ok: false, error: '"' + nameOf(el) + '" is a ' + type + ' field: give it as ' + PICKERS[type] + '.' }
      }
      shown = el.value
    }
    el.dispatchEvent(new g.Event('input', { bubbles: true }))
    el.dispatchEvent(new g.Event('change', { bubbles: true }))
    return { ok: true, done: true, value: shown }
  }

  /**
   * Focuses a field and selects its contents so the next typed text replaces them. With `text`, a drop-down or a
   * picker field is set right here (`done`: nothing is left to type).
   */
  function focusField(ref, text) {
    var el = byRef(ref)
    if (!el) return { ok: false, error: 'No element "' + ref + '" on the page now. Take a new snapshot.' }
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center' })
    var tag = el.tagName.toLowerCase()
    var pick = typeof text === 'string' && (tag === 'select' || (tag === 'input' && PICKERS.hasOwnProperty((el.getAttribute('type') || '').toLowerCase())))
    if (pick && !el.disabled && !el.readOnly) {
      el.focus()
      return setChoice(el, tag, text)
    }
    var editable = tag === 'input' || tag === 'textarea' || el.isContentEditable || roleOf(el) === 'textbox'
    if (!editable) return { ok: false, error: '"' + nameOf(el) + '" is not a text field (it is a ' + roleOf(el) + ').' }
    if (el.disabled || el.readOnly) return { ok: false, error: '"' + nameOf(el) + '" cannot be typed into right now (disabled).' }
    el.focus()
    if (typeof el.select === 'function') {
      try {
        el.select()
      } catch (e) {
        /* some input types refuse select(); selectAll below covers them */
      }
    }
    if (doc().execCommand) doc().execCommand('selectAll', false)
    return { ok: true, focused: doc().activeElement === el }
  }

  /**
   * A field nobody but the user may fill: a password, a card number or code, a one-time code
   * (the dots computer's dots hand these to the user, src/runner/computer/).
   */
  function secret(ref) {
    return secretElement(byRef(ref))
  }

  function secretElement(el) {
    if (!el || !el.getAttribute) return false
    var type = (el.getAttribute('type') || '').toLowerCase()
    var auto = (el.getAttribute('autocomplete') || '').toLowerCase()
    var named = (el.getAttribute('name') || '') + ' ' + (el.id || '')
    return type === 'password' || /\bcc-|one-time-code|-password\b/.test(auto) || /cvv|cvc|card.?num|cc.?num|security.?code/i.test(named)
  }

  function readValue(ref) {
    var el = byRef(ref)
    if (!el || secretElement(el)) return null
    if ('value' in el) return String(el.value)
    return clean(el.textContent)
  }

  function scrollable(el) {
    for (var n = el; n && n !== doc().body && n !== doc().documentElement; n = n.parentElement) {
      var cs = g.getComputedStyle(n)
      if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth)) return n
    }
    return doc().scrollingElement || doc().documentElement
  }

  function scroll(direction, amount, ref) {
    if (ref) {
      var el = byRef(ref)
      if (!el) return { ok: false, error: 'No element "' + ref + '" on the page now.' }
      el.scrollIntoView({ block: 'center' })
      return { ok: true }
    }
    var center = typeof doc().elementFromPoint === 'function' ? doc().elementFromPoint(g.innerWidth / 2, g.innerHeight / 2) : null
    var box = scrollable(center || doc().body)
    // A whole screen at a time (less a strip a sticky header may cover), never a small step.
    var h = box === doc().scrollingElement ? g.innerHeight : box.clientHeight
    var w = box === doc().scrollingElement ? g.innerWidth : box.clientWidth
    var page = Math.max(Math.round(h * 0.85), h - 60)
    var pageX = Math.max(Math.round(w * 0.85), w - 60)
    var a = amount || 0
    if (direction === 'down') box.scrollBy(0, a || page)
    else if (direction === 'up') box.scrollBy(0, -(a || page))
    else if (direction === 'right') box.scrollBy(a || pageX, 0)
    else if (direction === 'left') box.scrollBy(-(a || pageX), 0)
    else if (direction === 'top') box.scrollTo(box.scrollLeft, 0)
    else if (direction === 'bottom') box.scrollTo(box.scrollLeft, box.scrollHeight)
    return {
      ok: true,
      scrollY: Math.round(box.scrollTop),
      scrollHeight: box.scrollHeight,
      viewHeight: box.clientHeight,
      atBottom: box.scrollTop + box.clientHeight >= box.scrollHeight - 2
    }
  }

  /** wait_for check: is this text visible / does this selector match a visible element? */
  function find(text, selector) {
    if (selector) {
      var nodes
      try {
        nodes = doc().querySelectorAll(selector)
      } catch (e) {
        return { ok: false, error: 'Bad CSS selector: ' + selector }
      }
      var layout = hasLayout()
      for (var i = 0; i < nodes.length; i++) if (isVisible(nodes[i], layout)) return { ok: true, found: true }
      return { ok: true, found: false }
    }
    var want = clean(text).toLowerCase()
    return { ok: true, found: visibleText().replace(/\s+/g, ' ').toLowerCase().indexOf(want) !== -1 }
  }

  g.__helmAgent = {
    version: VERSION,
    snapshot: snapshot,
    pageText: pageText,
    resolve: resolve,
    point: point,
    domClick: domClick,
    watchClick: watchClick,
    clickSeen: clickSeen,
    focusField: focusField,
    readValue: readValue,
    secret: secret,
    secretFocused: function () { return secretElement(document.activeElement) },
    scroll: scroll,
    find: find
  }
})(globalThis)
