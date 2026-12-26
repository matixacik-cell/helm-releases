/**
 * One animation loop for every Hero on screen (@shared/cape says how each one moves). A frame writes
 * path data and one transform per Hero: no layout, no React render. It sleeps whenever nothing moves:
 * a Hero off screen, a hidden window or reduced motion costs nothing, and between two glances it only
 * looks a few times a second whether the next one is due. Idle life waits for the window to be in
 * front; a Hero under the pointer always follows it.
 */
import { CapeMotion, HEADS, PARTS, drawCape, mixHead, type CapePlace, type CapePose, type Head, type HeroState } from '@shared/cape'
import type { Gaze } from '@shared/blob'
import type { BotShapeId } from '@shared/blob-shapes'
import { motionAllowed } from '../together/avatar-motion'

/** Each part's own path, and its copies in the edge or the picker's ring. */
export interface CapeEls { parts: SVGPathElement[][]; figure: SVGGElement; ground?: SVGElement | null }
export interface CapeOptions {
  svg: SVGSVGElement
  px: number
  shape: BotShapeId
  state: HeroState
  seed: number
  live: boolean
  /** A list face: at rest unless it works or is looked at. */
  resting?: boolean
  calm?: boolean
  pop?: boolean
  /** Drops in from above; that also plays while the window is not in front yet (a first start). */
  drop?: number
  at?: CapePlace
}
interface Entry extends CapeOptions {
  els: CapeEls
  motion: CapeMotion
  head: Head
  /** Changing shape: the head it left, and when. */
  was: { head: Head; at: number } | null
  hovered: boolean
  pointer: { current: Gaze | null } | null
  visible: boolean
  drawn: string[]
}
export interface CapeHandle {
  setState(s: HeroState): void
  setShape(s: BotShapeId): void
  setLook(on: boolean, pointer?: { current: Gaze | null }): void
  hop(): void
  moveTo(place: CapePlace): void
  /** Its drawing got or lost an outline: draw into the parts that are there now. */
  redraw(): void
  remove(): void
}

const MORPH = 0.42
/** How often a resting Hero looks whether its next move is due. */
const PEEK_MS = 60

const entries = new Set<Entry>()
let frame: number | null = null
let nap: ReturnType<typeof setTimeout> | null = null
let watcher: IntersectionObserver | null = null
let listening = false

const now = (): number => performance.now() / 1000
const stopped = (): boolean => typeof document === 'undefined' || document.hidden || !motionAllowed()
const inFront = (): boolean => !stopped() && document.hasFocus()
const CENTRE: Gaze = { x: 0, y: 0 }

function headOf(e: Entry, t: number): Head {
  if (!e.was) return e.head
  const u = (t - e.was.at) / MORPH
  if (u >= 1) { e.was = null; return e.head }
  // Out fast, a little past the new shape, and back onto it.
  return mixHead(e.was.head, e.head, 1 - (1 - u) ** 3 * Math.cos(u * 2.6))
}

const write = (e: Pick<Entry, 'els' | 'drawn'>, i: number, el: Element | Element[], name: string, value: string): void => {
  if (e.drawn[i] === value) return
  e.drawn[i] = value
  if (Array.isArray(el)) for (const x of el) x.setAttribute(name, value)
  else el.setAttribute(name, value)
}
function paint(e: Pick<Entry, 'els' | 'drawn' | 'px'>, head: Head, pose: CapePose): void {
  const g = drawCape(head, pose, e.px)
  for (let i = 0; i < PARTS.length; i++) write(e, i, e.els.parts[i]!, 'd', g.paths[i]!)
  write(e, 3, e.els.figure, 'transform', g.figure)
  write(e, 4, e.els.figure, 'opacity', String(g.opacity))
  if (!e.els.ground) return
  // What it stands on: smaller and fainter the higher it is.
  const near = 1 / (1 + Math.max(0, pose.lift) * 1.6)
  write(e, 5, e.els.ground, 'transform', `translate(${(pose.x * 50).toFixed(2)} ${((1 + pose.y) * 50).toFixed(2)}) scale(${(pose.scale * near).toFixed(4)})`)
  write(e, 6, e.els.ground, 'opacity', (near * near).toFixed(3))
}
const partsOf = (svg: SVGSVGElement): CapeEls => ({
  parts: PARTS.map((_, i) => [...svg.querySelectorAll<SVGPathElement>(`[data-part="${i}"]`)]),
  figure: svg.querySelector<SVGGElement>('[data-figure]')!,
  ground: svg.querySelector<SVGElement>('[data-ground]')
})
/** A fixed pose, painted once (pictures and proof sheets). */
export function paintCape(svg: SVGSVGElement, shape: BotShapeId, pose: CapePose, px: number): void {
  paint({ els: partsOf(svg), drawn: [], px }, HEADS[shape], pose)
}

/** Has its own life right now; otherwise it glides to its still pose and stays there. */
const lives = (e: Entry, front: boolean): boolean => e.live && front && !(e.resting && e.motion.free)

/** Move one Hero on and draw it if anything changed. True while it moves. */
function advance(e: Entry, t: number, front: boolean): boolean {
  e.motion.step(t, lives(e, front), e.hovered ? e.pointer?.current ?? CENTRE : null)
  const morphing = e.was !== null
  // The frame in which it comes to rest is drawn too; after that there is nothing new to draw.
  paint(e, headOf(e, t), e.motion.pose())
  return morphing || !e.motion.still
}
/** Straight to the still picture, without a glide. */
function settle(e: Entry): void {
  e.was = null
  e.motion.rest(e.hovered)
  paint(e, e.head, e.motion.pose())
}

function tick(): void {
  frame = null
  if (stopped()) { for (const e of entries) settle(e); return }
  run(now())
}
function run(t: number): void {
  const front = inFront()
  let moving = false, waiting = false
  for (const e of entries) {
    if (!e.visible) continue
    if (advance(e, t, front)) moving = true
    else if (lives(e, front) || e.hovered) waiting = true
  }
  if (moving) frame ??= requestAnimationFrame(tick)
  else if (waiting) nap ??= setTimeout(peek, PEEK_MS)
}
function peek(): void {
  nap = null
  if (stopped()) { for (const e of entries) settle(e); return }
  if (frame === null) run(now())
}
/** Something changed: look at it in the next frame. */
function wake(): void {
  if (stopped()) { for (const e of entries) settle(e); return }
  if (nap !== null) { clearTimeout(nap); nap = null }
  for (const e of entries) if (e.visible) { frame ??= requestAnimationFrame(tick); return }
}

export function addCape(o: CapeOptions): CapeHandle {
  const t = now(), front = inFront()
  const e: Entry = {
    ...o, els: partsOf(o.svg), head: HEADS[o.shape], was: null, hovered: false, pointer: null, visible: true, drawn: [],
    motion: new CapeMotion(o.state, t, { seed: o.seed, calm: o.calm, pop: o.pop && o.live && front, at: o.at, ...(o.drop && o.live && !stopped() ? { drop: o.drop } : {}) })
  }
  entries.add(e)
  paint(e, e.head, e.motion.pose())
  if (typeof IntersectionObserver !== 'undefined') {
    watcher ??= new IntersectionObserver((list) => {
      for (const it of list) for (const x of entries) if (x.svg === it.target) x.visible = it.isIntersecting
      wake()
    })
    watcher.observe(e.svg)
  }
  if (!listening && typeof window !== 'undefined') {
    listening = true
    window.addEventListener('focus', wake)
    window.addEventListener('blur', wake)
    document.addEventListener('visibilitychange', wake)
    window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', wake)
  }
  if (o.live) wake()
  /** A Hero that never moves shows its new picture at once. */
  const changed = () => { if (!e.live && !e.hovered) settle(e); else wake() }
  return {
    setState(state) {
      if (state === e.motion.state) return
      e.motion.set(state, now())
      changed()
    },
    setShape(shape) {
      const next = HEADS[shape]
      if (next === e.head) return
      const at = now(), from = headOf(e, at)
      e.head = next
      e.was = e.live && !stopped() ? { head: from, at } : null
      changed()
    },
    setLook(on, pointer) {
      if (pointer) e.pointer = pointer
      if (e.hovered === on) return
      e.hovered = on
      wake()
    },
    hop() {
      if (!e.live || !inFront()) return
      e.motion.hop(now())
      wake()
    },
    moveTo(place) {
      e.motion.moveTo(place)
      changed()
    },
    redraw() {
      e.els = partsOf(e.svg)
      e.drawn = []
      paint(e, headOf(e, now()), e.motion.pose())
    },
    remove() {
      entries.delete(e)
      watcher?.unobserve(e.svg)
      if (entries.size) return
      if (frame !== null) cancelAnimationFrame(frame)
      if (nap !== null) clearTimeout(nap)
      frame = nap = null
    }
  }
}

/** Test hook: is a frame coming, and how many Heroes the loop looks after. */
export const capeMotionDebug = { count: (): number => entries.size, running: (): boolean => frame !== null, resting: (): boolean => frame === null && nap !== null }
