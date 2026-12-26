/**
 * Runs in Helm's page (scripts/e2e-steady-text.mjs): after every painted frame it reads where each word of the chat
 * is, how visible it is and how it is drawn, and compares it with the frame before. Both functions are sent to the
 * page as text, so they may use nothing from outside themselves.
 *
 * Helm's own reveal is wanted: a new word fades in, once, and never moves. So a word may only get
 * clearer; anything else is a bad frame.
 * Status lines, step rows and buttons are not words of the chat, but what they do to its words counts. The user's own
 * message slides up when the user sends it (8 px, once).
 */
export function startWatching() {
  const s = (window.__steady = { sentAt: performance.now(), ended: 0, frames: 0, badFrames: 0, kinds: {}, causes: {}, samples: [], arrivals: [], seen: [], stop: false, firstFrame: 0, old: new Set([...document.querySelectorAll('[data-item-id]')].map((el) => el.dataset.itemId)) })
  window.helm.chat.onEvent((e) => {
    const at = performance.now()
    if (e.type === 'text-delta') s.arrivals.push([at, e.messageId, e.text])
    if (e.type === 'turn-done') s.ended = at
  })
  const SKIP = '.activity-line, [data-live-line], [data-reply-slot], [data-tool-group], [data-find-skip] *, [data-find-skip], [data-dot-work-row], [data-worked], time'
  const ENTRANCE_MS = 330 // the user's own message's slide, plus a few late frames
  const range = document.createRange()
  let prev = []
  let lastScroll = null

  const read = () => {
    const content = document.querySelector('[data-chat-content]')
    const scroller = document.querySelector('[data-chat-scroller]')
    if (!content || !scroller) return null
    const base = content.getBoundingClientRect()
    const view = scroller.getBoundingClientRect()
    const styles = new Map()
    const styleOf = (el) => {
      let v = styles.get(el)
      if (v) return v
      const c = getComputedStyle(el)
      const up = el === content ? { o: 1, shown: true } : styleOf(el.parentElement)
      v = { o: up.o * Number(c.opacity), shown: up.shown && c.visibility !== 'hidden', look: `${c.fontWeight} ${c.fontSize} ${c.fontStyle} ${c.fontFamily.slice(0, 12)} ${c.color}` }
      styles.set(el, v)
      return v
    }
    const walk = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
    const words = []
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const el = node.parentElement
      if (el.closest(SKIP)) continue
      const style = styleOf(el)
      if (!style.shown) continue
      const mine = !!el.closest('[data-user-message]')
      for (const m of node.data.matchAll(/\S+/gu)) {
        range.setStart(node, m.index)
        range.setEnd(node, m.index + m[0].length)
        const r = range.getClientRects()[0]
        if (!r) continue
        words.push({ mine, w: m[0], x: r.left - base.left, y: r.top - base.top, o: style.o, look: style.look, el, on: r.bottom > view.top && r.top < view.bottom })
      }
    }
    return { words, scroll: scroller.scrollTop }
  }

  /** What part of the answer a word sits in, for naming the cause. */
  const place = (el) => {
    const md = el.isConnected ? el.closest('.md') : null
    if (!md) return el.isConnected ? 'outside an answer' : 'gone'
    const block = el.closest('pre, table, li, h1, h2, h3, blockquote, p')
    return block ? { PRE: 'code block', TABLE: 'table', LI: 'list', H1: 'heading', H2: 'heading', H3: 'heading', BLOCKQUOTE: 'quote', P: 'paragraph' }[block.tagName] : 'plain'
  }

  /** Which word now is which word before: the longest run of words both frames have in the same order. */
  const compare = (before, now) => {
    const pairs = []
    let a = 0
    while (a < before.length && a < now.length && before[a].w === now[a].w) pairs.push([before[a], now[a++]])
    let endB = before.length
    let endN = now.length
    const tail = []
    while (endB > a && endN > a && before[endB - 1].w === now[endN - 1].w) tail.push([before[--endB], now[--endN]])
    const B = endB - a
    const N = endN - a
    if (B && N) {
      const width = N + 1
      const best = new Uint16Array((B + 1) * width)
      for (let b = B - 1; b >= 0; b--)
        for (let n = N - 1; n >= 0; n--)
          best[b * width + n] = before[a + b].w === now[a + n].w ? best[(b + 1) * width + n + 1] + 1 : Math.max(best[(b + 1) * width + n], best[b * width + n + 1])
      let n = 0
      for (let b = 0; b < B; b++) {
        while (n < N && before[a + b].w !== now[a + n].w && best[b * width + n + 1] >= best[(b + 1) * width + n]) n++
        if (n < N && before[a + b].w === now[a + n].w) pairs.push([before[a + b], now[a + n++]])
        else pairs.push([before[a + b], null])
      }
    } else for (let b = a; b < endB; b++) pairs.push([before[b], null])
    return pairs.concat(tail)
  }

  const frame = () => {
    if (s.stop) return
    const got = read()
    const t = performance.now()
    if (got) {
      s.frames++
      s.firstFrame ||= t
      const kinds = new Map()
      const add = (kind, cause, word) => {
        const k = kinds.get(kind) ?? { n: 0, causes: new Set(), word }
        k.n++
        k.causes.add(cause)
        kinds.set(kind, k)
      }
      for (const [was, is] of compare(prev, got.words)) {
        if (is) (is.born = was.born), (is.top = was.top), (is.first = was.first), (is.dimmed = was.dimmed || is.o < was.o - 0.02)
        if (!was.on) continue
        const from = was.place
        if (!is) { add('vanished', `vanished: ${from}`, was.w); continue }
        const to = place(is.el)
        const shape = from === to ? `in a ${to}` : `${from} became ${to}`
        const dx = is.x - was.x
        const dy = is.y - was.y
        // The user's own message slides up once: only upwards, never past where it settles.
        const rise = is.mine && t - is.born < ENTRANCE_MS && Math.abs(dx) <= 0.6 && dy <= 0 && is.top - is.y <= 9
        // Getting clearer is its entrance, unless it was clearer before: then it is coming in a second time.
        const clearer = !is.dimmed && is.o >= was.o
        if (!rise && (Math.abs(dx) > 0.6 || Math.abs(dy) > 0.6)) add('moved', `moved ${Math.abs(dy) > 6 || Math.abs(dx) > 6 ? 'far' : 'a little'}: ${shape}`, `${was.w} ${dx.toFixed(1)},${dy.toFixed(1)}`)
        if (!clearer && Math.abs(is.o - was.o) > 0.02) add('fades again', `${is.o < was.o ? 'goes away and fades in again' : 'a second fade in'}: ${shape}`, `${was.w} ${was.o.toFixed(2)} -> ${is.o.toFixed(2)}`)
        if (is.look !== was.look) add('changed look', `changed look: ${shape}`, `${was.w} ${was.look} -> ${is.look}`)
      }
      if (lastScroll !== null && got.scroll < lastScroll - 0.6) add('view jumped back', 'the view jumped back', `${(got.scroll - lastScroll).toFixed(1)} px`)
      lastScroll = got.scroll
      for (const w of got.words) {
        w.place = place(w.el)
        if (w.born === undefined) {
          w.born = t
          const answer = w.el.closest('.md') && w.el.closest('[data-item-id]')
          if (answer && !s.old.has(answer.dataset.itemId)) s.seen.push((w.first = { word: w.w, at: 0 }))
        }
        // Readable for the first time.
        if (w.first && !w.first.at && w.o >= 0.5) w.first.at = t
        w.top ??= w.y
      }
      if (kinds.size) {
        s.badFrames++
        for (const [kind, k] of kinds) {
          s.kinds[kind] = (s.kinds[kind] ?? 0) + 1
          for (const c of k.causes) s.causes[c] = (s.causes[c] ?? 0) + 1
          if (s.samples.length < 400) s.samples.push({ ms: Math.round(t - s.sentAt), kind, words: k.n, causes: [...k.causes], first: k.word })
        }
      }
      prev = got.words
    }
    requestAnimationFrame(tick)
  }
  // After the frame is painted: styles, layout and Helm's own scrolling (a ResizeObserver) are all done by then.
  const channel = new MessageChannel()
  channel.port1.onmessage = frame
  const tick = () => channel.port2.postMessage(0)
  requestAnimationFrame(tick)
}

export function stopWatching() {
  const s = window.__steady
  s.stop = true
  // Every drawn word against the moment its last letter arrived (a dot's messages can share one bubble).
  let raw = ''
  const times = []
  for (const [at, , text] of s.arrivals) {
    raw += text
    for (let i = 0; i < text.length; i++) times.push(at)
  }
  const waits = []
  let from = 0
  for (const { word, at } of s.seen) {
    if (!at) continue
    const i = raw.indexOf(word, from)
    if (i < 0 || i - from > 160) continue
    from = i + word.length
    waits.push(Math.max(0, at - times[from - 1]))
  }
  const sorted = [...waits].sort((a, b) => a - b)
  const at = (q) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? -1)
  return {
    frames: s.frames, badFrames: s.badFrames, kinds: s.kinds, causes: s.causes, words: waits.length,
    fps: Math.round((s.frames * 1000) / (performance.now() - s.firstFrame)),
    firstWordMs: Math.round(waits[0] ?? -1), waitMedianMs: at(0.5), wait95Ms: at(0.95), waitMaxMs: at(1), samples: s.samples
  }
}
