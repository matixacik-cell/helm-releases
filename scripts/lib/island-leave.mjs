/**
 * Plays exact pointer paths at the Dynamic Island and times the fold (hidden runs only; scripts/island-leave.mjs
 * and step l of scripts/e2e-island.mjs). The path runs from the main process so its timing is not at the mercy
 * of the test driver. The page records the first animation frame on which the shape has really moved (>= 1 px).
 * A step with `event: false` is past the window's edge: the page gets nothing, as on a real Mac.
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Runs in the page: "inset(0px 3px calc(40% + 2px) 3px round ...)" -> how far it has moved in from the card. */
export function installProbe(ip) {
  return ip.evaluate(() => {
    const root = document.querySelector('[data-island]')
    const shape = document.querySelector('[data-island-shape]')
    const px = (tok, h) => {
      const pct = /(-?[\d.]+)%/.exec(tok)
      // calc(40% - 12.8px): the sign may be its own word.
      const abs = /(-\s*)?([\d.]+)px/.exec(tok)
      return (pct ? (Number(pct[1]) / 100) * h : 0) + (abs ? (abs[1] ? -1 : 1) * Number(abs[2]) : 0)
    }
    const read = () => {
      const s = getComputedStyle(shape).clipPath
      const body = s.slice(s.indexOf('(') + 1, s.includes(' round') ? s.indexOf(' round') : s.lastIndexOf(')'))
      const toks = []
      let depth = 0
      let cur = ''
      for (const ch of body) {
        if (ch === '(') depth++
        if (ch === ')') depth--
        if (ch === ' ' && depth === 0) {
          if (cur) toks.push(cur)
          cur = ''
        } else cur += ch
      }
      if (cur) toks.push(cur)
      const h = shape.getBoundingClientRect().height
      const t = toks.map((x) => px(x, h))
      // inset(a) / (a b) / (a b c) / (a b c d), as computed style shortens them.
      return { bottom: t[2] ?? t[0] ?? 0, side: t[1] ?? t[0] ?? 0 }
    }
    window.__leave?.stop()
    const rec = { flips: [], frames: [], on: true, stop: () => (rec.on = false), read }
    new MutationObserver(() => rec.flips.push({ t: Date.now(), open: root.dataset.expanded === 'true' })).observe(root, { attributes: true, attributeFilter: ['data-expanded'] })
    const loop = () => {
      if (!rec.on) return
      rec.frames.push({ t: Date.now(), ...read() })
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
    window.__leave = rec
  })
}

/** Clear what was recorded so far. */
export const resetProbe = (ip) => ip.evaluate(() => { window.__leave.flips.length = 0; window.__leave.frames.length = 0 })
export const readProbe = (ip) => ip.evaluate(() => ({ flips: window.__leave.flips.slice(), frames: window.__leave.frames.slice() }))

/** Plays `steps` ([{ at, x, y, event }] in window points) and returns when each one really happened (Date.now()). */
export function play(app, steps) {
  return app.evaluate(
    ({ BrowserWindow }, steps) =>
      new Promise((resolve) => {
        const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('island.html'))
        const t = globalThis.__helmTest.island.test
        const b = win.getBounds()
        const start = Date.now()
        const stamps = []
        let i = 0
        const tick = () => {
          const s = steps[i]
          t.setCursor?.({ x: b.x + s.x, y: b.y + s.y })
          if (s.event !== false) win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(s.x), y: Math.round(s.y) })
          stamps.push(Date.now())
          i++
          if (i < steps.length) setTimeout(tick, Math.max(0, start + steps[i].at - Date.now()))
          else resolve(stamps)
        }
        tick()
      }),
    steps
  )
}

const line = (from, to, dt, stepMs, event = true) => {
  const n = Math.max(1, Math.round(dt / stepMs))
  return Array.from({ length: n + 1 }, (_, i) => ({ at: i * stepMs, x: from.x + ((to.x - from.x) * i) / n, y: from.y + ((to.y - from.y) * i) / n, event }))
}

/** The pointer paths, from the open card's real rectangle. `exit` = index of the first step truly off the card. */
export function paths(card, win) {
  const mid = card.x + card.width / 2
  const bottom = card.y + card.height
  const y = (card.y + bottom) / 2
  const down = (from, to, ms) => {
    const steps = line({ x: mid, y: from }, { x: mid, y: to }, ms, 8)
    return { steps, exit: steps.findIndex((s) => s.y >= bottom) }
  }
  const edge = (a, b) => {
    const inside = line(a, b, 32, 8)
    const out = line({ x: b.x + (b.x - a.x) / 4, y: b.y + (b.y - a.y) / 4 }, { x: b.x + (b.x - a.x) * 3, y: b.y + (b.y - a.y) * 3 }, 200, 8, false).map((s) => ({ ...s, at: s.at + 40 }))
    return { steps: [...inside, ...out], exit: inside.length }
  }
  return {
    // A calm exit: 120 points a second, straight down through the bottom of the card.
    slow: down(bottom - 12, bottom + 60, 600),
    // A flick: ~3700 points a second, still inside the (transparent) window for a few steps.
    flick: down(bottom - 30, Math.min(win.height - 2, bottom + 300), 88),
    // Up through the top edge (the screen above): once past it the page hears nothing.
    top: edge({ x: mid - 120, y: 14 }, { x: mid - 120, y: 2 }),
    // Sideways out of the window: the card is the window's full width, so the same.
    side: edge({ x: card.x + card.width - 20, y }, { x: card.x + card.width - 2, y })
  }
}

/** The first frame where the shape has moved at least 1 point from fully open, or null. */
const firstVisible = (frames, after) => frames.find((f) => f.t >= after && (f.bottom >= 1 || f.side >= 1)) ?? null

/**
 * Opens the card, plays one path, returns the timing.
 * `leaveEvent` = also tell the page the pointer left (what a real window may send when it held the mouse).
 */
export async function measureExit(app, ip, name, { leaveEvent = false, timeoutMs = 1500 } = {}) {
  const win = (await app.evaluate(() => globalThis.__helmTest.island.test.windows()))[0]
  const pill = { x: win.bounds.width / 2 - 185 / 2 - 30, y: 14 }
  await play(app, [{ at: 0, ...pill }])
  await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'true', null, { polling: 'raf', timeout: 3000 })
  await sleep(320)
  const card = await ip.evaluate(() => {
    const r = document.querySelector('[data-island-shape]').getBoundingClientRect()
    return { x: r.left, y: r.top, width: r.width, height: r.height }
  })
  const p = paths(card, win.bounds)[name]
  await resetProbe(ip)
  const stamps = await play(app, p.steps)
  let left = stamps[p.exit]
  if (leaveEvent) left = await ip.evaluate(() => (document.documentElement.dispatchEvent(new MouseEvent('mouseleave')), Date.now()))
  const end = Date.now() + timeoutMs
  let flip
  let seen
  while (Date.now() < end) {
    const r = await readProbe(ip)
    flip = r.flips.find((f) => !f.open)
    seen = firstVisible(r.frames, left)
    if (flip && seen) break
    await sleep(15)
  }
  const out = { path: name, flipMs: flip ? flip.t - left : null, visibleMs: flip && seen ? seen.t - left : null }
  // Leave it closed for the next round, wherever that pointer ended up.
  if (!flip) {
    await play(app, [{ at: 0, x: win.bounds.width / 2, y: win.bounds.height - 2 }])
    await ip.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent('mouseleave')))
    await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'false', null, { timeout: 3000 }).catch(() => undefined)
  }
  await play(app, [{ at: 0, x: win.bounds.width / 2, y: win.bounds.height + 40, event: false }])
  await sleep(320)
  return out
}

/** Median + worst of several rounds (a round that never folded counts as null). */
export function summarize(rounds, key) {
  const v = rounds.map((r) => r[key])
  const ok = v.filter((x) => x !== null).sort((a, b) => a - b)
  return { median: ok.length ? ok[Math.floor(ok.length / 2)] : null, max: ok.length ? ok[ok.length - 1] : null, neverFolded: v.length - ok.length, rounds: v.length }
}

/**
 * Leaves mid-fold and comes back: the shape must turn around from where it is (no jump to open).
 * Returns the frames around the turn, as a share of the whole travel.
 */
export async function measureReverse(app, ip) {
  const win = (await app.evaluate(() => globalThis.__helmTest.island.test.windows()))[0]
  const pill = { x: win.bounds.width / 2 - 185 / 2 - 30, y: 14 }
  await play(app, [{ at: 0, ...pill }])
  await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'true', null, { polling: 'raf', timeout: 3000 })
  await sleep(320)
  const card = await ip.evaluate(() => {
    const r = document.querySelector('[data-island-shape]').getBoundingClientRect()
    return { x: r.left, y: r.top, width: r.width, height: r.height }
  })
  const mid = card.x + card.width / 2
  await resetProbe(ip)
  // Well out of the card (folds at once), then back onto the pill area while it is still folding.
  await play(app, [{ at: 0, x: mid, y: card.height + 120 }])
  await ip.waitForFunction(() => window.__leave.flips.some((f) => !f.open), null, { polling: 'raf', timeout: 2000 }).catch(() => undefined)
  await sleep(45)
  await play(app, [{ at: 0, x: mid - 120, y: 16 }])
  await sleep(420)
  const r = await readProbe(ip)
  const close = r.flips.find((f) => !f.open)
  const open = r.flips.find((f) => f.open && (!close || f.t >= close.t))
  const travel = card.height - (win.geometry.pill.height ?? 32)
  const frames = close ? r.frames.filter((f) => f.t >= close.t) : []
  const share = frames.map((f) => Math.round((f.bottom / travel) * 1000) / 1000)
  let peak = 0
  for (const v of share) peak = Math.max(peak, v)
  const jumps = share.slice(1).map((v, i) => Math.abs(v - share[i]))
  return {
    reversed: !!open,
    turnedAtMs: open && close ? open.t - close.t : null,
    peakShare: peak,
    maxFrameJump: jumps.length ? Math.max(...jumps) : 0,
    endsOpen: await ip.evaluate(() => document.querySelector('[data-island]').dataset.expanded === 'true'),
    finalBottom: frames.length ? frames[frames.length - 1].bottom : null,
    share
  }
}
