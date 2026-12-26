/**
 * What makes the characters alive, on ONE shared timer however many are on screen. It sleeps until
 * the next thing due. The face lives on a curved surface: a look direction (yaw, pitch) becomes each
 * eye's place, width and spacing, so looking sideways narrows the eyes and slides them toward the
 * edge, where the body's outline cuts them off, like a head turning. Idle: a new look every 3-6 s
 * (a working Helm's a bit more often), a blink every 4-8 s, sometimes a small tilt, each at its own
 * random offset. The pointer: ONE window listener, at most once a frame, only while Helm is focused:
 * a character reacts only while the pointer is on it (plus 12 px): it turns, leans and gives a tiny
 * squash, then eases back. Everyone else keeps their idle life. Transforms only.
 * Nothing runs for a character off screen, while the window is hidden or unfocused, or with reduced motion.
 * Allowed: avatar look-around, blink, wobble, hover.
 */
export interface FaceRest {
  yaw: number
  pitch: number
  spread: number
  tilt: number
}

export interface CharacterParts {
  root: Element
  shell: SVGGElement
  lids: SVGGElement
  eyes: [SVGGElement, SVGGElement]
  rest: FaceRest
  /** What it wears on its face (glasses...): moved along with the eyes. */
  face?: SVGGElement | null
}

interface Entry extends CharacterParts {
  working: boolean
  /** The sidebar footer's own character: slower and smaller moves. */
  calm: boolean
  /** A dot's flat ball: it only blinks (about every 4 s) and breathes (1.5%); no look-around, no hover. */
  ball: boolean
  nextBreath: number
  visible: boolean
  nextLook: number
  nextBlink: number
  tracking: boolean
  /** Where it is on screen, re-read at most a few times a second. */
  rect: DOMRect | null
  rectAt: number
}

/** The pretend head's radius in the 100 x 100 box. */
export const HEAD_R = 46
const rad = (d: number) => (d * Math.PI) / 180
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Where the two eyes go for a look direction, in degrees: left eye, right eye. */
export function eyeTransforms(yaw: number, pitch: number, rest: Pick<FaceRest, 'spread' | 'tilt'>): [string, string] {
  const one = (side: number) => {
    const ey = rad(yaw + side * rest.spread)
    const p = rad(pitch)
    const x = 50 + HEAD_R * Math.sin(ey) * Math.cos(p)
    const y = 50 - HEAD_R * Math.sin(p)
    return `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${(rest.tilt + yaw * 0.22).toFixed(1)}deg) scale(${Math.max(0.22, Math.cos(ey)).toFixed(3)}, ${Math.max(0.4, Math.cos(p)).toFixed(3)})`
  }
  return [one(-1), one(1)]
}

/** How far the eyes' midpoint has moved from where it rests, for the face group's transform. */
export function faceOffset(yaw: number, pitch: number, rest: { yaw: number; pitch: number; spread: number }, headR = HEAD_R): [number, number] {
  const mid = (y: number, p: number): [number, number] => {
    const r = (v: number) => (v * Math.PI) / 180
    return [50 + headR * Math.sin(r(y)) * Math.cos(r(rest.spread)) * Math.cos(r(p)), 50 - headR * Math.sin(r(p))]
  }
  const now = mid(yaw, pitch)
  const at = mid(rest.yaw, rest.pitch)
  return [now[0] - at[0], now[1] - at[1]]
}

/** How far past its edges the pointer still counts as on a character. */
export const HOVER_MARGIN = 12

/** The look toward a pointer dx, dy CSS px from the character's center; full turn at the hover area's edge. */
export function faceTowards(dx: number, dy: number, rest: Pick<FaceRest, 'yaw' | 'pitch'>, reach: number): { yaw: number; pitch: number } {
  return { yaw: clamp(dx / reach, -1, 1) * 46 + rest.yaw * 0.3, pitch: clamp(-dy / reach, -1, 1) * 30 + rest.pitch * 0.3 }
}

/** The lean of the one under the pointer. */
export const leanFor = (dx: number, half: number): string => `rotate(${(clamp(dx / half, -1, 1) * 6).toFixed(1)}deg)`

const BLINK_MS = 180
const MIN_WAKE_MS = 50
const RECT_MS = 400
const between = (a: number, b: number) => a + Math.random() * (b - a)
const lookGap = (e: Pick<Entry, 'working' | 'calm'>) => (e.calm ? between(7000, 13000) : e.working ? between(1800, 3500) : between(3000, 6000))
const blinkGap = (e: Pick<Entry, 'calm' | 'ball'>) => (e.ball ? between(3400, 4800) : e.calm ? between(6000, 12000) : between(4000, 8000))
const BREATH_MS = 2400
/** One slow breath of a dot's ball, from the floor up: the browser plays it, the shared timer starts the next. */
export function breathe(shell: SVGGElement): void {
  shell.animate?.(
    [
      { transform: 'scale(1, 1)', offset: 0 },
      { transform: 'scale(1.015, 0.985)', offset: 0.5 },
      { transform: 'scale(1, 1)', offset: 1 }
    ],
    { duration: BREATH_MS, easing: 'ease-in-out' }
  )
}

const entries = new Set<Entry>()
let timer: ReturnType<typeof setTimeout> | null = null
let observer: IntersectionObserver | null = null
let listening = false
let pointer: { x: number; y: number } | null = null
let frame = 0

export function motionAllowed(): boolean {
  if (typeof document === 'undefined') return false
  if (document.documentElement.dataset.motion === 'reduce') return false
  return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

const paused = (): boolean => typeof document === 'undefined' || document.hidden || !document.hasFocus() || !motionAllowed()

function setFace(e: Pick<Entry, 'eyes' | 'rest' | 'face'>, yaw: number, pitch: number): void {
  const [left, right] = eyeTransforms(yaw, pitch, e.rest)
  e.eyes[0].style.transform = left
  e.eyes[1].style.transform = right
  if (e.face) {
    const [dx, dy] = faceOffset(yaw, pitch, e.rest, HEAD_R)
    e.face.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)`
  }
}

/** A new look: mostly a small glance; sometimes far enough to wrap toward the edge. */
function look(e: Entry): void {
  const far = !e.calm && Math.random() < 0.35
  const yawReach = far ? 52 : e.calm ? 16 : 24
  const pitchReach = far ? 22 : e.calm ? 8 : 14
  setFace(e, e.rest.yaw + between(-yawReach, yawReach), e.rest.pitch + between(-pitchReach, pitchReach))
  if (!e.calm && Math.random() < 0.3) e.shell.style.transform = `rotate(${between(-4, 4).toFixed(1)}deg)`
}

/** Eyes squash to dashes and open again: the browser plays it, no timers here. */
export function blink(lids: SVGGElement): void {
  for (const eye of lids.querySelectorAll('.character-lid'))
    eye.animate?.(
      [
        { transform: 'scaleY(1)', offset: 0 },
        { transform: 'scaleY(0.14)', offset: 0.3 },
        { transform: 'scaleY(0.14)', offset: 0.7 },
        { transform: 'scaleY(1)', offset: 1 }
      ],
      { duration: BLINK_MS, easing: 'ease-in-out' }
    )
}

function tick(): void {
  timer = null
  if (!paused()) {
    const now = performance.now()
    for (const e of entries) {
      if (!e.visible) continue
      if (e.ball) {
        if (now >= e.nextBreath) {
          breathe(e.shell)
          e.nextBreath = now + BREATH_MS
        }
      } else if (now >= e.nextLook) {
        if (!e.tracking) look(e)
        e.nextLook = now + lookGap(e)
      }
      if (now >= e.nextBlink) {
        blink(e.lids)
        e.nextBlink = now + blinkGap(e)
      }
    }
  }
  arm()
}

/** Sleep until the next thing due; no timer at all while paused. */
function arm(): void {
  if (timer) clearTimeout(timer)
  timer = null
  if (paused()) return
  let next = Infinity
  for (const e of entries) if (e.visible) next = Math.min(next, e.ball ? e.nextBreath : e.nextLook, e.nextBlink)
  if (next !== Infinity) timer = setTimeout(tick, Math.max(MIN_WAKE_MS, next - performance.now()))
}

/** Back to its idle life: the face settles and look-around takes over shortly. */
function release(e: Entry, now: number): void {
  e.tracking = false
  e.root.classList.remove('character-tracking')
  e.shell.style.transform = ''
  setFace(e, e.rest.yaw, e.rest.pitch)
  e.nextLook = now + between(800, 2500)
}

/** Only the character under the pointer reacts: it turns, leans and gives a tiny squash on the way in. */
function followPointer(): void {
  frame = 0
  if (!pointer || paused()) return
  const now = performance.now()
  let released = false
  for (const e of entries) {
    if (!e.visible || e.ball) continue
    if (!e.rect || now - e.rectAt > RECT_MS) {
      e.rect = e.root.getBoundingClientRect()
      e.rectAt = now
    }
    const r = e.rect
    const on = pointer.x >= r.left - HOVER_MARGIN && pointer.x <= r.right + HOVER_MARGIN && pointer.y >= r.top - HOVER_MARGIN && pointer.y <= r.bottom + HOVER_MARGIN
    if (!on) {
      if (e.tracking) {
        release(e, now)
        released = true
      }
      continue
    }
    const dx = pointer.x - (r.left + r.width / 2)
    const dy = pointer.y - (r.top + r.height / 2)
    const reach = r.width / 2 + HOVER_MARGIN
    const face = faceTowards(dx, dy, e.rest, reach)
    if (!e.tracking) {
      e.tracking = true
      e.root.classList.add('character-tracking')
      e.shell.animate?.([{ transform: 'scale(1, 1)' }, { transform: 'scale(1.05, 0.95)', offset: 0.4 }, { transform: 'scale(1, 1)' }], { duration: 200, composite: 'add' })
    }
    setFace(e, face.yaw, face.pitch)
    e.shell.style.transform = leanFor(dx, reach)
  }
  if (released) arm()
}

function onPointerMove(ev: PointerEvent): void {
  if (paused()) return
  pointer = { x: ev.clientX, y: ev.clientY }
  frame ||= requestAnimationFrame(followPointer)
}

/** The pointer left the window, or Helm lost focus. */
function stopFollowing(): void {
  pointer = null
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  const now = performance.now()
  for (const e of entries) if (e.tracking) release(e, now)
  arm()
}

/** Back from hidden or unfocused: whatever came due waits a moment, so they do not all move at once. */
function wake(): void {
  if (paused()) stopFollowing()
  else {
    const now = performance.now()
    for (const e of entries) {
      if (e.nextLook < now) e.nextLook = now + between(300, 3000)
      if (e.nextBlink < now) e.nextBlink = now + between(300, 3000)
      if (e.nextBreath < now) e.nextBreath = now + between(0, BREATH_MS)
    }
  }
  arm()
}

function listen(on: boolean): void {
  if (on === listening || typeof window === 'undefined') return
  listening = on
  const verb = on ? 'addEventListener' : 'removeEventListener'
  document[verb]('visibilitychange', wake)
  window[verb]('focus', wake)
  window[verb]('blur', wake)
  window[verb]('pointermove', onPointerMove as EventListener)
  document.documentElement[verb]('pointerleave', stopFollowing)
}

function watching(): IntersectionObserver | null {
  if (observer || typeof IntersectionObserver === 'undefined') return observer
  observer = new IntersectionObserver((seen) => {
    for (const s of seen) for (const e of entries) if (e.root === s.target) e.visible = s.isIntersecting
    arm()
  })
  return observer
}

export function addCharacter(parts: CharacterParts, working: boolean, calm = false, ball = false): { setWorking(on: boolean): void; remove(): void } {
  const now = performance.now()
  const e: Entry = {
    ...parts,
    working,
    calm,
    ball,
    visible: true,
    nextLook: now + between(400, 3500),
    nextBlink: now + between(1000, ball ? 4500 : 8000),
    nextBreath: now + between(0, BREATH_MS),
    tracking: false,
    rect: null,
    rectAt: 0
  }
  entries.add(e)
  watching()?.observe(e.root)
  listen(true)
  arm()
  return {
    setWorking: (on) => {
      e.working = on
    },
    remove: () => {
      entries.delete(e)
      observer?.unobserve(e.root)
      if (entries.size === 0) {
        listen(false)
        stopFollowing()
      }
      arm()
    }
  }
}

/** A pick landed: the preview rocks like jelly, about 8 degrees, settling over 700 ms, and blinks. */
export const WOBBLE_MS = 700
export const WOBBLE_FRAMES = [
  { offset: 0, rotate: 0, sx: 1, sy: 1 },
  { offset: 0.16, rotate: 8, sx: 1.06, sy: 0.93 },
  { offset: 0.38, rotate: -6, sx: 0.96, sy: 1.05 },
  { offset: 0.6, rotate: 4, sx: 1.02, sy: 0.98 },
  { offset: 0.8, rotate: -2, sx: 0.99, sy: 1.01 },
  { offset: 1, rotate: 0, sx: 1, sy: 1 }
] as const

export function wobble(shell: SVGGElement, lids: SVGGElement): void {
  if (!motionAllowed() || !shell.animate) return
  // Only while it moves: at rest the edges stay vector-crisp.
  shell.style.setProperty('will-change', 'transform')
  const run = shell.animate(
    WOBBLE_FRAMES.map((f) => ({ offset: f.offset, transform: `rotate(${f.rotate}deg) scale(${f.sx}, ${f.sy})` })),
    { duration: WOBBLE_MS, easing: 'ease-out' }
  ) as Animation | undefined
  if (run) run.onfinish = () => shell.style.removeProperty('will-change')
  blink(lids)
}

/**
 * A friend just arrived in this row: they wobble in and everyone already here turns to look at them.
 * The eyes stay until the next look-around moves them on.
 */
export function greetArrival(row: Element, arrival: Element): void {
  if (!motionAllowed()) return
  const part = <T extends Element>(el: Element, sel: string) => el.querySelector<T & SVGGElement>(sel)
  const shell = part(arrival, '.character-shell')
  const lids = part(arrival, '[data-character-lids]')
  if (shell && lids) wobble(shell, lids)
  const toX = arrival.getBoundingClientRect().left
  for (const other of row.querySelectorAll('[data-avatar-id]')) {
    if (other === arrival) continue
    for (const e of entries) if (other.contains(e.root)) setFace(e, toX < other.getBoundingClientRect().left ? -40 : 40, 6)
  }
}

/** Tests and the motion proof: how many are registered, and a forced step. */
export const motionDebug = {
  count: () => entries.size,
  running: () => timer !== null,
  step: tick
}
