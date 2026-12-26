/**
 * Helm's own cursor while it uses the Mac: drawn in Helm's theme.
 * Allowed: computer-use cursor animation.
 * Allowed: soft cursor glow.
 * Allowed: screen-edge glow + Helm name tag.
 * Allowed: premium cursor shadows/sheen.
 *
 * A small rounded navigation arrow (no tail, no label) in the theme's accent with a thin
 * outline in the theme's background, over a soft round glow of the accent (about 2.5x the
 * arrow). It travels on a gentle arc, turning to point the way it goes, then settles back
 * to its up-left rest heading. A click blooms the glow to about 5x and back (~300 ms).
 * Between actions it stays where it acted; when Helm lets go it fades out where it is.
 * A small upright "Helm" name tag rides below-right of the arrow, and while Helm is in control a very soft glow of the accent hugs all four
 * edges of every display (static gradients, only its opacity animates; nothing mid-screen).
 * The arrow: an accent body lighter at the top with a 1 px inner
 * highlight, a white outline and lift shadows, a vector redrawn at the display's pixels. One
 * requestAnimationFrame loop plays it at the display's refresh rate (a spring with a hair of overshoot,
 * a press on clicks, the tag trailing by a few ms) and stops when nothing moves.
 * Transforms and opacity only (the compositor moves it). The geometry here is pure
 * (Electron-free) and unit-tested; main computes every path, the page only plays it.
 */
import { COLORWAYS, type Colorway } from '@shared/colorways'

/** The cursor's color: the palette's accent (--color-action). */
export interface CursorTheme {
  accent: string
  ink: string
}

export function cursorTheme(colorway: Colorway | undefined, dark: boolean): CursorTheme {
  if (!colorway) return { accent: dark ? '#3c6fd8' : '#2f6fe4', ink: '#ffffff' }
  const tokens = COLORWAYS[colorway][dark ? 'dark' : 'light']
  return { accent: tokens.accent, ink: tokens.accentText }
}

/** Glides last 140-200 ms, longer for longer trips. */
export const GLIDE_MIN_MS = 140
export const GLIDE_MAX_MS = 200
/** The action starts when the cursor is this far along its glide (it lands as the app reacts). */
export const LEAD = 0.8
/** A click: the glow blooms in this fast, then eases back over BLOOM_OUT_MS. */
export const BLOOM_IN_MS = 80
export const BLOOM_OUT_MS = 300
/** After arriving, the arrow keeps pointing the way it came through the click, then eases back to rest (never a snap). */
export const SETTLE_DELAY_MS = 120
export const SETTLE_MS = 300
/** When Helm lets go, the cursor fades out where it is. */
export const FADE_MS = 200
/** The Surprise: as Helm lets go, its name tag says so ("✓ Done" / "Stopped") this long before it fades. */
export const FAREWELL_MS = 650
export const FAREWELL_TEXT = { done: '✓ Done', stopped: 'Stopped' } as const
export type Farewell = keyof typeof FAREWELL_TEXT
/** The screen-edge glow fades in / out over this long when Helm takes / gives back control. */
export const EDGE_FADE_MS = 300
/** It hugs the edges and is fully clear this far in (CSS px). */
export const EDGE_PX = 110
/** Its strength right at the edge (share of the accent); it falls off smoothly from there. */
export const EDGE_ALPHA = 30
/** Rest heading: up-left, like a normal pointer (degrees; 0 = up, clockwise). */
export const REST_HEADING = -45
/** A click presses the arrow: scale to this and back within PRESS_MS (with the bloom). */
export const PRESS_SCALE = 0.88
export const PRESS_MS = 140
/** The name tag trails the arrow by this time constant, at most TAG_LAG_MAX_PX behind. */
export const TAG_LAG_MS = 12
export const TAG_LAG_MAX_PX = 10
/** The arrow's box (CSS px) and the glow while moving / on a click (times the arrow). */
export const POINTER_PX = 20
export const GLOW_X = 2.5
export const BLOOM_X = 5
/** Share of a glide in which the arrow turns from its heading into the way it travels. */
export const TURN = 0.35
/** Samples per glide path (keyframes; the compositor interpolates between them). */
export const PATH_STEPS = 16
/** The arc's bow: this share of the distance off the straight line, at most ARC_MAX_PX. */
export const ARC = 0.16
export const ARC_MAX_PX = 80

export interface Point {
  x: number
  y: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** One sample of a glide: where the arrow is and where it points (degrees). */
export interface PathPoint {
  x: number
  y: number
  a: number
}

/** How long a glide from `a` to `b` takes (ms). */
export function glideMs(a: Point | null, b: Point): number {
  if (!a) return GLIDE_MIN_MS
  const d = Math.hypot(b.x - a.x, b.y - a.y)
  return Math.round(Math.min(GLIDE_MAX_MS, Math.max(GLIDE_MIN_MS, GLIDE_MIN_MS + d / 16)))
}

/** How long Helm waits before acting (the cursor is LEAD of the way there). */
export function leadMs(glide: number): number {
  return Math.round(glide * LEAD)
}

/** The heading (degrees, 0 = up, clockwise) of a direction on screen (y grows down). */
export function headingOf(dx: number, dy: number): number {
  return (Math.atan2(dx, -dy) * 180) / Math.PI
}

/** `a` turned by whole turns to be nearest `near` (so it never spins the long way round). */
export function nearestAngle(a: number, near: number): number {
  return a + 360 * Math.round((near - a) / 360)
}

/** The arc's bend point: off the middle of the straight line, bowing up (right on a vertical trip). */
export function arcControl(from: Point, to: Point): Point {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const d = Math.hypot(dx, dy)
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
  if (d < 1) return mid
  let nx = dy / d
  let ny = -dx / d
  if (ny > 0.05 || (Math.abs(ny) <= 0.05 && nx < 0)) {
    nx = -nx
    ny = -ny
  }
  const bow = Math.min(d * ARC, ARC_MAX_PX)
  return { x: mid.x + nx * bow, y: mid.y + ny * bow }
}

const smooth = (t: number) => t * t * (3 - 2 * t)

/**
 * A glide as samples along the arc (a quadratic curve that ends exactly on `to`). The
 * heading eases from `startHeading` into the travel direction over the first TURN of the
 * glide, then follows the curve; angles are unwrapped so it never spins.
 */
export function glidePath(from: Point, to: Point, startHeading: number, steps = PATH_STEPS): PathPoint[] {
  const c = arcControl(from, to)
  const d = Math.hypot(to.x - from.x, to.y - from.y)
  const out: PathPoint[] = []
  let prev = startHeading
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const u = 1 - t
    const x = u * u * from.x + 2 * u * t * c.x + t * t * to.x
    const y = u * u * from.y + 2 * u * t * c.y + t * t * to.y
    let a = startHeading
    if (d >= 2) {
      // The curve's direction here (its derivative).
      const tx = 2 * u * (c.x - from.x) + 2 * t * (to.x - c.x)
      const ty = 2 * u * (c.y - from.y) + 2 * t * (to.y - c.y)
      const travel = nearestAngle(headingOf(tx, ty), prev)
      const w = smooth(Math.min(1, t / TURN))
      a = nearestAngle(startHeading, travel) * (1 - w) + travel * w
      a = nearestAngle(a, prev)
    }
    prev = a
    out.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, a: Math.round(a * 10) / 10 })
  }
  out[out.length - 1] = { ...out[out.length - 1]!, x: to.x, y: to.y }
  return out
}

/** Where the arrow points `ms` after a glide that ended pointing `endHeading` (it holds, then settles to rest). */
export function headingAfter(endHeading: number, ms: number): number {
  const t = ms - SETTLE_DELAY_MS
  if (t <= 0) return endHeading
  if (t >= SETTLE_MS) return REST_HEADING
  const rest = nearestAngle(REST_HEADING, endHeading)
  const w = smooth(t / SETTLE_MS)
  return endHeading + (rest - endHeading) * w
}

/** The display a point is on (else the nearest one). */
export function displayFor<D extends { bounds: Rect }>(p: Point, displays: readonly D[]): D | undefined {
  const inside = displays.find((d) => p.x >= d.bounds.x && p.x < d.bounds.x + d.bounds.width && p.y >= d.bounds.y && p.y < d.bounds.y + d.bounds.height)
  if (inside) return inside
  let best: D | undefined
  let dist = Infinity
  for (const d of displays) {
    const cx = Math.min(Math.max(p.x, d.bounds.x), d.bounds.x + d.bounds.width)
    const cy = Math.min(Math.max(p.y, d.bounds.y), d.bounds.y + d.bounds.height)
    const dd = Math.hypot(p.x - cx, p.y - cy)
    if (dd < dist) {
      dist = dd
      best = d
    }
  }
  return best
}

/** A screen point -> the overlay page's own coordinates on that display. */
export function toLocal(p: Point, bounds: Rect): Point {
  return { x: Math.round(p.x - bounds.x), y: Math.round(p.y - bounds.y) }
}

/** The middle of an element's frame [x, y, w, h] (screen points). */
export function centerOf(frame: readonly number[] | undefined): Point | null {
  if (!frame || frame.length < 4 || !(frame[2]! > 0) || !(frame[3]! > 0)) return null
  return { x: Math.round(frame[0]! + frame[2]! / 2), y: Math.round(frame[1]! + frame[3]! / 2) }
}

/**
 * Where a glide is at time `t` of a glide planned for `T` ms (0 to 1): a critically damped feel with a
 * hair of overshoot (damping 0.85: about 0.6% of the trip), reaching 1 exactly at T, settled by 3T.
 * Self-contained: its text is put into the overlay page as is.
 */
export function springProgress(t: number, T: number): number {
  if (T <= 1 || t >= T * 3) return 1
  if (t <= 0) return 0
  const zeta = 0.85
  const root = Math.sqrt(1 - zeta * zeta)
  const wn = (Math.PI - Math.acos(zeta)) / (T * root)
  const wd = wn * root
  return 1 - Math.exp(-zeta * wn * t) * (Math.cos(wd * t) + (zeta / root) * Math.sin(wd * t))
}

/** The press on a click: `t` ms in, the arrow's scale (down fast, back softly; 1 by 140 ms). Self-contained. */
export function pressScale(t: number): number {
  if (t <= 0 || t >= 140) return 1
  if (t < 45) {
    const u = t / 45
    return 1 - 0.12 * (1 - (1 - u) * (1 - u))
  }
  const u = (t - 45) / 95
  return 0.88 + 0.12 * (1 - Math.pow(1 - u, 3))
}

/** A navigation arrow pointing up, centered in a 24 x 24 box: tip, back corners, the notch between them. */
export const ARROW_PATH = 'M12 2.6 L19.4 20.2 L12 16.4 L4.6 20.2 Z'

const round = 'stroke-linejoin="round" stroke-linecap="round"'
/** The arrow: an accent body lighter at the top, a soft 1 px inner highlight, a white outline. */
export const ARROW_ART = `<defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:color-mix(in srgb,var(--accent) 70%,#ffffff)"/><stop offset="1" style="stop-color:color-mix(in srgb,var(--accent) 92%,#000000)"/></linearGradient><clipPath id="c"><path d="${ARROW_PATH}"/></clipPath></defs><path d="${ARROW_PATH}" fill="#ffffff" stroke="#ffffff" stroke-width="4.8" ${round}/><path d="${ARROW_PATH}" fill="url(#b)" stroke="url(#b)" stroke-width="1.2" ${round}/><path d="${ARROW_PATH}" fill="none" stroke="rgba(255,255,255,.3)" stroke-width="1.6" ${round} clip-path="url(#c)"/>`
/** The name tag's top-left from the arrow's middle (CSS px): snug against the notch. */
export const TAG_OFFSET = [8, 9] as const

/** The edge glow's falloff: share of EDGE_ALPHA at `x` (0 = the edge, 1 = EDGE_PX in). Smooth into nothing, so no band. */
export function edgeFalloff(x: number): number {
  return Math.pow(Math.max(0, 1 - x), 2.6)
}

export function cursorHtml(theme: CursorTheme): string {
  const P = POINTER_PX
  // The disc's soft edge fades out early: drawn a quarter bigger, the glow you see is ~2.5x / ~5x the arrow.
  const G = Math.round(POINTER_PX * BLOOM_X * 1.25)
  const glowAt = GLOW_X / BLOOM_X
  const mix = (pct: number) => `color-mix(in srgb,var(--accent) ${pct}%,transparent)`
  const stops = Array.from({ length: 15 }, (_, i) => i / 14)
  const side = (dir: string) => `linear-gradient(to ${dir},${stops.map((x) => `${mix(Math.round(EDGE_ALPHA * edgeFalloff(x) * 100) / 100)} ${Math.round(EDGE_PX * x * 10) / 10}px`).join(',')})`
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
:root{--accent:${theme.accent};--accent-ink:${theme.ink}}
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;-webkit-user-select:none;pointer-events:none}
#edge{position:fixed;left:0;top:0;right:0;bottom:0;opacity:0;transition:opacity ${EDGE_FADE_MS}ms ease;will-change:opacity;background:${side('right')},${side('left')},${side('bottom')},${side('top')}}
#edge.on{opacity:1}
#wrap{opacity:0;transition:opacity ${FADE_MS}ms ease}
#wrap.on{opacity:1}
#pos{position:absolute;left:0;top:0;will-change:transform}
#glow{position:absolute;left:${-G / 2}px;top:${-G / 2}px;width:${G}px;height:${G}px;border-radius:50%;background:radial-gradient(circle closest-side,${mix(66)} 0%,${mix(54)} 30%,${mix(32)} 56%,${mix(12)} 79%,${mix(0)} 100%);transform:scale(${glowAt});opacity:.85;will-change:transform,opacity}
#art{position:absolute;left:${-P / 2}px;top:${-P / 2}px;width:${P}px;height:${P}px;overflow:visible;display:block;shape-rendering:geometricPrecision;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35)) drop-shadow(0 3px 8px rgba(0,0,0,.14))}
#tag{position:absolute;left:0;top:0;padding:3px 7px;border-radius:6px;background:var(--accent);color:var(--accent-ink);font:600 11px/13px -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",sans-serif;letter-spacing:.01em;white-space:nowrap;will-change:transform;box-shadow:inset 0 1px 0 rgba(255,255,255,.28),0 1px 2px rgba(0,0,0,.32),0 2px 6px rgba(0,0,0,.12)}
</style></head><body>
<div id="edge"></div>
<div id="wrap"><div id="pos"><div id="glow"></div>
<svg id="art" viewBox="0 0 24 24" aria-hidden="true"><g id="g" transform="rotate(${REST_HEADING} 12 12)">${ARROW_ART}</g></svg>
</div><div id="tag">Tinihero</div></div>
<script>
const $ = (id) => document.getElementById(id)
const wrap = $('wrap'), pos = $('pos'), shape = $('g'), glow = $('glow'), edge = $('edge'), tag = $('tag')
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const SETTLE = ${SETTLE_MS}, HOLD = ${SETTLE_DELAY_MS}, IN = ${BLOOM_IN_MS}, OUT = ${BLOOM_OUT_MS}, GLOW = ${glowAt}
const TX = ${TAG_OFFSET[0]}, TY = ${TAG_OFFSET[1]}, LAG = ${TAG_LAG_MS}, LAG_MAX = ${TAG_LAG_MAX_PX}, PRESS = ${PRESS_MS}
const near = (a, b) => a + 360 * Math.round((b - a) / 360)
const spring = ${springProgress.toString()}
const press = ${pressScale.toString()}
const REST = ${REST_HEADING}
const drawn = { x: 0, y: 0, a: REST }
let scale = 1, flight = null, pressAt = -1, trail = null, raf = 0, last = 0, bloomTimer = 0, byeTimer = 0
function hello() { clearTimeout(byeTimer); tag.textContent = 'Tinihero' }
function paint() {
  pos.style.transform = 'translate3d(' + drawn.x + 'px,' + drawn.y + 'px,0)'
  shape.setAttribute('transform', 'translate(12 12) rotate(' + drawn.a + ') scale(' + scale + ') translate(-12 -12)')
  if (trail) tag.style.transform = 'translate3d(' + trail.x + 'px,' + trail.y + 'px,0)'
}
function wake() { if (!raf) { last = 0; raf = requestAnimationFrame(tick) } }
function tick(now) {
  raf = 0
  const dt = last ? Math.min(40, now - last) : 16
  last = now
  let busy = false
  if (flight) {
    if (flight.t0 < 0) flight.t0 = now
    const t = now - flight.t0, f = flight, n = f.pts.length - 1, end = f.pts[n]
    const s = spring(t, f.ms)
    const at = Math.min(n, Math.max(0, s) * n), i = Math.min(n - 1, Math.floor(at))
    const p = f.pts[i], q = f.pts[i + 1], k = s > 1 ? 1 + (s - 1) * n : at - i
    drawn.x = p.x + (q.x - p.x) * k
    drawn.y = p.y + (q.y - p.y) * k
    const since = t - f.ms - HOLD
    if (since > 0) { const w = Math.min(1, since / SETTLE), e = 1 - Math.pow(1 - w, 3); drawn.a = end.a + (f.rest - end.a) * e }
    else drawn.a = p.a + (q.a - p.a) * Math.min(1, k)
    if (t >= Math.max(f.ms * 3, f.ms + HOLD + SETTLE)) { drawn.x = end.x; drawn.y = end.y; drawn.a = f.rest; flight = null }
    else busy = true
  }
  if (pressAt >= 0) {
    const t = now - pressAt
    scale = press(t)
    if (t >= PRESS) { pressAt = -1; scale = 1 } else busy = true
  }
  const tx = drawn.x + TX, ty = drawn.y + TY
  if (!trail) trail = { x: tx, y: ty }
  const pull = 1 - Math.exp(-dt / LAG)
  trail.x += (tx - trail.x) * pull
  trail.y += (ty - trail.y) * pull
  let dx = trail.x - tx, dy = trail.y - ty
  const d = Math.hypot(dx, dy)
  if (d > LAG_MAX) { trail.x = tx + dx / d * LAG_MAX; trail.y = ty + dy / d * LAG_MAX }
  if (d < 0.05) { trail.x = tx; trail.y = ty } else busy = true
  paint()
  if (busy) raf = requestAnimationFrame(tick)
}
window.cursor = {
  theme(accent, ink) {
    document.documentElement.style.setProperty('--accent', accent)
    document.documentElement.style.setProperty('--accent-ink', ink)
  },
  edge(on) { edge.classList.toggle('on', !!on) },
  jump(x, y, a) {
    hello()
    flight = null
    drawn.x = x; drawn.y = y; drawn.a = a
    trail = { x: x + TX, y: y + TY }
    paint()
    wrap.classList.add('on')
  },
  glide(pts, ms) {
    hello()
    // It starts exactly where it is drawn now (a glide may begin before the last one settled).
    const next = pts[1] || pts[0]
    pts[0] = { x: drawn.x, y: drawn.y, a: near(drawn.a, next.a) }
    const end = pts[pts.length - 1]
    wrap.classList.add('on')
    if (still()) { drawn.x = end.x; drawn.y = end.y; drawn.a = REST; flight = null; trail = null; wake(); return }
    flight = { pts, ms, rest: near(REST, end.a), t0: -1 }
    wake()
  },
  click(delay) {
    clearTimeout(bloomTimer)
    bloomTimer = setTimeout(() => {
      if (!still()) { pressAt = performance.now(); wake() }
      glow.getAnimations().forEach((an) => an.cancel())
      glow.animate([
        { transform: 'scale(' + GLOW + ')', opacity: 0.85, easing: 'cubic-bezier(.2,.8,.3,1)' },
        { transform: 'scale(1)', opacity: 1, offset: IN / (IN + OUT), easing: 'cubic-bezier(.4,0,.2,1)' },
        { transform: 'scale(' + GLOW + ')', opacity: 0.85 }
      ], { duration: IN + OUT })
    }, Math.max(0, delay))
  },
  farewell(text) {
    // The tag says it, a quick dip so the words change softly; then the cursor fades where it is.
    clearTimeout(byeTimer)
    if (!still()) tag.animate([{ opacity: 1 }, { opacity: 0.2, offset: 0.5 }, { opacity: 1 }], { duration: 160 })
    setTimeout(() => { tag.textContent = text }, still() ? 0 : 80)
    byeTimer = setTimeout(() => {
      wrap.classList.remove('on')
      // Back to its name once it has faded.
      byeTimer = setTimeout(() => { tag.textContent = 'Tinihero' }, ${FADE_MS} + 60)
    }, ${FAREWELL_MS})
  },
  hide() { clearTimeout(byeTimer); wrap.classList.remove('on') }
}
</script></body></html>`
}
