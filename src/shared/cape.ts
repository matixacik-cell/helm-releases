/**
 * A Hero: a tiny figure looking out of a big cape. Its collar and the cape's opening are the logo's T.
 * Pure. drawCape() turns a pose into paths; CapeMotion moves the pose. The app's painter is
 * components/dots/cape-motion.ts, the iPhone's port is mobile/ios/Helm/Cape.swift.
 *
 * Nothing here is a keyframe. Every part hangs on a spring that is pulled toward where the state wants
 * it, so a change halfway through another one keeps place and speed and cannot jump. The eyes go first,
 * the head follows, and the cloth comes last on its own, softer springs.
 *
 * Units: the box is -1..1 both ways (y down); paths are written in a -50..50 box.
 */
import { BOT_SHAPES, type BotShapeId } from './blob-shapes'

export type HeroState = 'idle' | 'thinking' | 'typing' | 'done' | 'asleep'
export type Pt = readonly [number, number]

// ---- small maths ----

const TAU = Math.PI * 2
const clamp = (v: number, a = 0, b = 1): number => (v < a ? a : v > b ? b : v)
const mix = (a: number, b: number, k: number): number => a + (b - a) * k
/** 0 at both ends, 1 in the middle, and it starts and stops softly. */
const bump = (t: number, from: number, to: number): number => (t <= from || t >= to ? 0 : Math.sin(((t - from) / (to - from)) * Math.PI) ** 2)

/** A steady random number 0..1 for a seed and two counters. */
function dice(seed: number, a: number, b: number): number {
  const s = Math.sin((seed % 9973) * 12.9898 + a * 78.233 + b * 37.719) * 43758.5453
  return s - Math.floor(s)
}

// ---- heads ----

const STEPS = 48
/**
 * A soft polygon: sides given by the direction they face (degrees, 90 = down) and their distance from
 * the middle. `p` is how firm the corners are; four sides at p = 2 are exactly a circle.
 */
function softPolygon(sides: readonly Pt[], p: number): Pt[] {
  const pts: Pt[] = []
  for (let i = 0; i < STEPS; i++) {
    const a = (i / STEPS) * TAU
    let sum = 0
    for (const [deg, d] of sides) sum += Math.max(0, Math.cos(a - (deg * Math.PI) / 180) / d) ** p
    const r = sum ** (-1 / p)
    pts.push([Math.cos(a) * r, Math.sin(a) * r])
  }
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1])
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
  // Every head looks as big as the round one, and stays in the box.
  let area = 0
  pts.forEach((q, i) => { const n = pts[(i + 1) % STEPS]!; area += (q[0] * n[1] - n[0] * q[1]) / 2 })
  const k = Math.min(Math.sqrt((0.97 * Math.PI) / area), 2 / Math.max(x1 - x0, y1 - y0))
  return pts.map(([x, y]): Pt => [(x - (x0 + x1) / 2) * k, (y - (y0 + y1) / 2) * k])
}
const every = (n: number, from: number, d = 1): Pt[] => Array.from({ length: n }, (_, i): Pt => [from + (i * 360) / n, d])

/** One head per saved shape id, so every look saved before still opens. */
const SIDES: Record<BotShapeId, readonly [readonly Pt[], number]> = {
  circle: [every(4, 0), 2],
  cloud: [[[0, 1.16], [180, 1.16], [90, 0.88], [270, 0.88]], 2.8],
  tilted: [every(4, 0), 5],
  star4: [every(4, 45), 3.6],
  flower: [[[270, 1], [225, 1], [315, 1], [0, 0.94], [180, 0.94], [90, 0.84]], 7],
  heart: [[[270, 0.8], [0, 0.96], [180, 0.96], [48, 0.86], [132, 0.86]], 7],
  scallop: [every(8, 0), 15],
  egg: [[[232, 0.86], [308, 0.86], [0, 1], [180, 1], [90, 0.94], [45, 1.04], [135, 1.04]], 6],
  pill: [[[0, 0.84], [180, 0.84], [90, 1.14], [270, 1.14]], 3],
  triangle: [every(3, 90, 0.8), 3.4],
  pentagon: [every(5, 90), 7],
  splat: [[[14, 0.9], [194, 0.9], [90, 0.94], [270, 0.94]], 5],
  hexagon: [every(6, 0), 9]
}
/** An outline and how much room it has for the eyes, each side of the middle. */
export interface Head { points: readonly Pt[]; room: number }
const roomOf = (points: readonly Pt[]): number => {
  // The narrowest of the band the eyes move in.
  const band = points.filter((q) => q[1] > -0.12 && q[1] < 0.24)
  return Math.min(...band.filter((q) => q[0] > 0).map((q) => q[0]), ...band.filter((q) => q[0] < 0).map((q) => -q[0]))
}
export const HEADS = Object.fromEntries(BOT_SHAPES.map((id) => {
  const points = softPolygon(...SIDES[id])
  return [id, { points, room: roomOf(points) }]
})) as unknown as Record<BotShapeId, Head>
export const mixHead = (a: Head, b: Head, k: number): Head => ({
  points: a.points.map((p, i): Pt => [mix(p[0], b.points[i]![0], k), mix(p[1], b.points[i]![1], k)]),
  room: mix(a.room, b.room, clamp(k))
})

// ---- colour ----

const rgb = (c: string): number[] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
const toHex = (c: readonly number[]): string => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`
const INK = [13, 16, 19] as const
/** Everything a Hero is painted with, from its one saved colour. */
export interface CapePaint { head: string; cape: string; eyes: string }
export function capePaint(color: string): CapePaint {
  const c = rgb(color), white = Math.min(...c) > 235
  const ink = (from: readonly number[], k: number) => toHex(from.map((v, i) => mix(v, INK[i]!, k)))
  return {
    head: color,
    // Deeper by its own hue (yellow goes amber, not olive); white has no hue, so it goes grey.
    cape: white ? '#c3c8cc' : ink(c.map((v) => 255 * (v / 255) ** 1.75), 0.08),
    eyes: ink(c, white ? 0.88 : 0.82)
  }
}

// ---- pose ----

export interface CapePose {
  /** Where the eyes and the head point, -1..1 (x right, y down). */
  eyeX: number
  eyeY: number
  headX: number
  headY: number
  /** Eyelids, 0 shut .. 1 open; 0 plain .. 1 happy eyes; 0 awake .. 1 asleep. */
  open: number
  smile: number
  sleep: number
  /** The whole figure: turned (degrees), off the ground, squashed. */
  tilt: number
  lift: number
  squash: number
  /** The cloth: how hard the wind blows, the moment of its wave, and how far it lags behind the body. */
  wind: number
  flow: number
  swing: number
  drag: number
  /** Each half of the cape raised while typing, 0..1. */
  tapL: number
  tapR: number
  scale: number
  opacity: number
  /** Where it stands, away from the middle of its box (one unit = half the box). */
  x: number
  y: number
}

// ---- movement ----

/** Left alone this long (seconds), it nods off for a while, wakes, and nods off again. */
export const DOZE_AFTER = 75
const NAP = 15, AWAKE = 11
const DONE_FOR = 1.4
const HOP_FOR = 0.76, WAKE_FOR = 0.62
/** An entrance: the fall is the first quarter of this spring's swing, then it looks at you for a moment. */
const FALL = 3.7, GREET_FOR = 1.5
/** Longest step: after a pause it goes on from where it was. */
const MAX_STEP = 0.05

export type Spring = [x: number, v: number]
/** One exact step of a damped spring, so any frame rate gives the same path. */
export function pull(s: Spring, to: number, omega: number, zeta: number, dt: number): void {
  const d = s[0] - to, e = Math.exp(-zeta * omega * dt)
  if (zeta >= 1) {
    const b = s[1] + omega * d
    s[0] = to + e * (d + b * dt)
    s[1] = e * (b - omega * (d + b * dt))
    return
  }
  const w = omega * Math.sqrt(1 - zeta * zeta), c = Math.cos(w * dt), n = Math.sin(w * dt), b = (s[1] + zeta * omega * d) / w
  const x = d * c + b * n
  s[0] = to + e * x
  s[1] = e * (w * (b * c - d * n) - zeta * omega * x)
}

/** Where a state wants everything to be. */
interface Aim { x: number; y: number; tilt: number; lift: number; open: number; smile: number; sleep: number; wind: number; gust: number; think: number; type: number }
const HOME: Aim = { x: 0.16, y: 0, tilt: 0, lift: 0, open: 1, smile: 0, sleep: 0, wind: 0.3, gust: 0, think: 0, type: 0 }
/** The pose that says a state without moving (Reduce motion, a picture, a window in the back). */
const STILL: Record<HeroState, Aim> = {
  idle: HOME,
  thinking: { ...HOME, x: 0.6, y: -0.6, tilt: -4, wind: 0.9 },
  typing: { ...HOME, x: -0.35, y: 0.6, wind: 0.5 },
  done: { ...HOME, x: 0, smile: 1, wind: 0.5 },
  asleep: { ...HOME, x: 0, y: 0.35, tilt: 5, open: 0, sleep: 1, wind: 0.06 }
}
const asleepAim = (t: number): Aim => ({
  ...STILL.asleep,
  // Nods, catches itself, then drops off.
  sleep: t < 0.75 ? 0.5 : t < 1.3 ? 0.22 : 1,
  open: t < 0.75 ? 0.3 : t < 1.3 ? 0.55 : 0
})
/** Is a Hero that has been idle for `t` seconds napping, and since when? */
function napping(t: number): number | null {
  const u = (t - DOZE_AFTER) % (NAP + AWAKE)
  return t >= DOZE_AFTER && u < NAP ? u : null
}

function aimOf(state: HeroState, t: number, c: number, seed: number, calm: boolean): Aim {
  switch (state) {
    case 'thinking': {
      // Looks up to one side, then the other, never twice for the same time.
      const slot = calm ? 2.1 : 1.45, k = Math.floor(c / slot), side = k % 2 ? 1 : -1, x = side * mix(0.4, 0.95, dice(seed, 11, k))
      return { ...HOME, x, y: mix(-1, -0.35, dice(seed, 12, k)), tilt: x * (calm ? 4 : 7), wind: calm ? 0.65 : 0.9, gust: calm ? 1.2 : 1.6, think: calm ? 0.6 : 1 }
    }
    case 'typing': {
      // The eyes run along a line and come back for the next one.
      const u = (c / 1.6) % 1
      return { ...HOME, x: u < 0.8 ? mix(-0.65, 0.65, u / 0.8) : -0.65, y: 0.62, wind: 0.5, gust: 1.1, type: 1 }
    }
    case 'done':
      return t < DONE_FOR ? { ...HOME, x: 0, smile: 1, wind: 0.5, gust: 1.2 } : aimOf('idle', t - DONE_FOR, c, seed, calm)
    case 'asleep':
      return asleepAim(t)
    default: {
      const nap = napping(t)
      if (nap !== null) return asleepAim(nap)
      const slot = 3.1, k = Math.floor(c / slot), u = c / slot - k, r = dice(seed, 1, k)
      const breeze = dice(seed, 4, Math.floor(c / 3.4)) < 0.6
      const a: Aim = { ...HOME, wind: breeze ? 0.42 : 0.26, gust: breeze ? 1.05 : 0 }
      if (r < 0.38) return a
      // A look around, or one glance.
      const around = r < 0.55
      const x = around ? (u < 0.42 ? -0.8 : u < 0.84 ? 0.8 : HOME.x) : (dice(seed, 2, k) - 0.5) * 1.8
      return { ...a, x, y: around ? -0.05 : (dice(seed, 3, k) - 0.6) * 0.9, tilt: around ? x * 3 : dice(seed, 5, k) < 0.5 ? 0 : x * 7 }
    }
  }
}

/** A blink now and then, sometimes two; 1 = open. */
function lids(c: number, seed: number): number {
  const slot = 3.7, k = Math.floor(c / slot), at = 0.3 + dice(seed, 6, k) * (slot - 1.1), u = c - k * slot - at
  const one = (v: number) => (v <= 0 || v >= 0.22 ? 0 : v < 0.09 ? Math.sin((v / 0.09) * Math.PI * 0.5) ** 2 : Math.cos(((v - 0.09) / 0.13) * Math.PI * 0.5) ** 2)
  return 1 - Math.max(one(u), dice(seed, 7, k) < 0.22 ? one(u - 0.3) : 0)
}

export interface CapeOptions {
  seed: number
  /** Smaller gestures with longer holds (a list, a status line). */
  calm?: boolean
  /** Grows in when it appears. */
  pop?: boolean
  /** Drops in from this high (one unit = half its box), lands, and its cape settles. */
  drop?: number
  /** Where it stands from the start (see moveTo). */
  at?: CapePlace
}
/** Where a Hero stands in its box and how big it is there (0, 0, 1 = the middle, its own size). */
export interface CapePlace { x: number; y: number; size: number }

/** One Hero's movement. step() it once a frame, then read pose(). */
export class CapeMotion {
  state: HeroState
  private readonly seed: number
  private readonly calm: boolean
  private since: number
  private last: number
  private hopAt = -9
  private wokeAt = -9
  private napped = false
  private flow = 0.2
  private quiet = false
  private lid = 1
  private breath = 0
  private place: CapePlace
  /** Dropping in; then when it landed. */
  private falling = false
  private landedAt = -9
  private readonly dropped: boolean
  private readonly s = {
    eyeX: [0, 0] as Spring, eyeY: [0, 0] as Spring, headX: [0, 0] as Spring, headY: [0, 0] as Spring,
    open: [1, 0] as Spring, smile: [0, 0] as Spring, sleep: [0, 0] as Spring, tilt: [0, 0] as Spring,
    wind: [0, 0] as Spring, gust: [0, 0] as Spring, think: [0, 0] as Spring, type: [0, 0] as Spring,
    hemX: [0, 0] as Spring, hemY: [0, 0] as Spring, grow: [1, 0] as Spring,
    x: [0, 0] as Spring, y: [0, 0] as Spring, size: [1, 0] as Spring,
    /** An entrance: how far off the ground, and how much the landing pushes it down. */
    air: [0, 0] as Spring, give: [0, 0] as Spring,
    /** 1 while it lives, 0 while it is a picture: blinks and breath fade with it. */
    alive: [0, 0] as Spring
  }

  constructor(state: HeroState, now: number, o: CapeOptions) {
    this.state = state
    this.seed = o.seed
    this.calm = !!o.calm
    this.since = this.last = now
    this.place = o.at ?? { x: 0, y: 0, size: 1 }
    this.dropped = !!o.drop
    this.rest()
    if (o.pop) this.s.grow = [0.35, 0]
    if (o.drop) {
      this.falling = true
      this.quiet = false
      this.s.air = [o.drop, 0]
      this.s.hemY[0] = this.body().lift
    }
  }

  set(state: HeroState, now: number): void {
    if (state === this.state) return
    this.state = state
    this.since = now
    if (state === 'done' && this.s.alive[0] > 0.5) this.hop(now)
  }
  /** Walk over to another place: the body leans that way and the cape trails behind. */
  moveTo(place: CapePlace): void {
    this.place = place
    this.quiet = false
  }
  /** One small jump. A second one waits until it has landed. */
  hop(now: number): void {
    if (now - this.hopAt >= HOP_FOR) this.hopAt = now
  }

  /**
   * Move on to `now`. `life` off: it glides to the state's still pose and stays there.
   * `gaze`: the pointer is over it, so it looks there (-1..1 each way).
   */
  step(now: number, life: boolean, gaze: { x: number; y: number } | null = null): void {
    const dt = clamp(now - this.last, 0, MAX_STEP), c = now + (this.seed % 1000) / 37, t = now - this.since, s = this.s
    this.last = now
    let a = life ? aimOf(this.state, t, c, this.seed, this.calm) : STILL[this.state]
    if (gaze) {
      const d = Math.max(1, Math.hypot(gaze.x, gaze.y)), x = gaze.x / d
      a = { ...a, x: x * 1.15, y: (gaze.y / d) * 1.05, tilt: x * 5, open: 1, sleep: 0 }
    }
    if (this.falling) a = { ...a, x: 0, y: 0.7, tilt: 0, open: 1, smile: 0, sleep: 0, wind: 0.9 }
    else if (now - this.landedAt < GREET_FOR && !gaze) a = { ...a, x: 0, y: 0, tilt: 0, open: 1, sleep: 0 }
    const nap = a.sleep > 0
    if (this.napped && !nap) this.wokeAt = now
    this.napped = nap

    pull(s.eyeX, a.x, 21, 1, dt)
    pull(s.eyeY, a.y, 21, 1, dt)
    pull(s.headX, a.x, 10, 0.85, dt)
    pull(s.headY, a.y, 10, 0.85, dt)
    pull(s.tilt, a.tilt, 7.5, 0.72, dt)
    pull(s.open, a.open, nap ? 6 : 15, 1, dt)
    pull(s.smile, a.smile, 15, 1, dt)
    pull(s.sleep, a.sleep, nap ? 4.2 : 8.5, 1, dt)
    pull(s.wind, a.wind, 5, 1, dt)
    pull(s.gust, a.gust, 4, 1, dt)
    pull(s.think, a.think, 5, 1, dt)
    pull(s.type, a.type, 9, 1, dt)
    pull(s.grow, 1, 14, 0.66, dt)
    pull(s.x, this.place.x, 8, 0.82, dt)
    pull(s.y, this.place.y, 8, 0.86, dt)
    pull(s.size, this.place.size, 8, 0.82, dt)
    if (this.falling) {
      pull(s.air, 0, FALL, 0, dt)
      if (s.air[0] <= 0) {
        // The ground takes the fall's speed: it goes into the squash, which springs back up.
        s.give[1] = Math.min(5.4, -s.air[1] * 0.42)
        s.air = [0, 0]
        this.falling = false
        this.landedAt = now
      }
    }
    pull(s.give, 0, 15, 0.4, dt)
    this.flow += s.gust[0] * dt
    pull(s.alive, life ? 1 : 0, 12, 1, dt)
    this.lid = 1 - (1 - lids(c, this.seed)) * clamp(s.alive[0])
    this.breath = bump((c / 4.4) % 1, 0, 0.62) * clamp(s.alive[0])
    // The hem is where the body was a moment ago: it trails, swings past and settles.
    const body = this.body()
    pull(s.hemX, body.hemX, 9.5, 0.36, dt)
    pull(s.hemY, body.hemY, 12, 0.42, dt)

    const near = (q: Spring, to: number) => Math.abs(q[0] - to) < 0.002 && Math.abs(q[1]) < 0.01
    this.quiet = !this.falling && near(s.give, 0) && near(s.x, this.place.x) && near(s.y, this.place.y) && near(s.size, this.place.size) && s.gust[0] < 0.004 && s.think[0] < 0.004 && s.type[0] < 0.004 && this.breath * s.sleep[0] < 0.002 && this.lid > 0.998 &&
      now - this.hopAt > HOP_FOR && now - this.wokeAt > WAKE_FOR && Math.abs(s.tilt[0] - a.tilt) < 0.04 && Math.abs(s.tilt[1]) < 0.2 && near(s.alive, life ? 1 : 0) &&
      near(s.eyeX, a.x) && near(s.eyeY, a.y) && near(s.headX, a.x) && near(s.headY, a.y) && near(s.open, a.open) && near(s.smile, a.smile) &&
      near(s.sleep, a.sleep) && near(s.wind, a.wind) && near(s.grow, 1) && near(s.hemX, body.hemX) && near(s.hemY, body.hemY)
  }
  /** Nothing moves right now: the last picture is still right. */
  get still(): boolean { return this.quiet }
  /** Nothing to do: idle, or its little cheer after the work is over. */
  get free(): boolean { return this.state === 'idle' || (this.state === 'done' && this.last - this.since >= DONE_FOR) }

  /** Go straight to the state's still pose. */
  rest(looking = false): void {
    const a = looking ? { ...STILL[this.state], x: 0, y: 0, tilt: 0, open: 1, sleep: 0 } : STILL[this.state], s = this.s
    const to = { eyeX: a.x, eyeY: a.y, headX: a.x, headY: a.y, open: a.open, smile: a.smile, sleep: a.sleep, tilt: a.tilt, wind: a.wind, gust: 0, think: 0, type: 0, hemX: 0, hemY: 0, grow: 1, alive: 0, x: this.place.x, y: this.place.y, size: this.place.size, air: 0, give: 0 }
    for (const k of Object.keys(to) as (keyof typeof to)[]) s[k] = [to[k], 0]
    this.hopAt = this.wokeAt = this.landedAt = -9
    this.falling = false
    this.lid = 1
    this.breath = 0
    this.napped = a.sleep > 0
    s.hemX[0] = this.body().hemX
    s.hemY[0] = this.body().hemY
    this.quiet = true
  }

  /** The body itself: the springs plus the small moves that ride on them. */
  private body(): { tilt: number; lift: number; squash: number; hemX: number; hemY: number } {
    const s = this.s, now = this.last, c = now + (this.seed % 1000) / 37, h = now - this.hopAt, w = now - this.wokeAt
    const tilt = s.tilt[0] + s.think[0] * 1.6 * Math.sin(c * 1.9) + 3.4 * bump(w, 0, 0.34) - 3 * bump(w, 0.24, WAKE_FOR) + clamp(s.x[1] * 3.2, -11, 11)
    const lift = 0.25 * bump(h, 0.1, 0.56) + s.think[0] * 0.028 * (1 + Math.sin(c * 2.5)) + s.air[0]
    // Crouch before the jump, give on landing, stretch on waking, breathe in asleep.
    const squash = 0.11 * bump(h, 0, 0.24) - 0.05 * bump(h, 0.12, 0.46) + 0.12 * bump(h, 0.46, HOP_FOR) - 0.09 * bump(w, 0, WAKE_FOR) +
      s.sleep[0] * (0.055 - 0.05 * this.breath) + s.type[0] * 0.018 * (1 + Math.sin(this.tap() * 2)) + s.give[0] - 0.12 * clamp(-s.air[1] / 12)
    // Where it stands counts too, so the cloth trails when it walks.
    return { tilt, lift, squash, hemX: -0.95 * Math.sin((tilt * Math.PI) / 180) + 0.12 * s.headX[0] + 0.45 * s.x[0], hemY: lift - 0.45 * s.y[0] }
  }
  private tap(): number { return (this.last + (this.seed % 1000) / 37) * 6.4 }

  pose(): CapePose {
    const s = this.s, b = this.body(), beat = (off: number) => clamp(s.type[0]) * Math.max(0, Math.sin(this.tap() + off)) ** 2
    return {
      eyeX: s.eyeX[0], eyeY: s.eyeY[0], headX: s.headX[0], headY: s.headY[0],
      open: clamp(s.open[0]) * this.lid, smile: clamp(s.smile[0]), sleep: clamp(s.sleep[0]),
      tilt: b.tilt, lift: b.lift, squash: b.squash, wind: s.wind[0], flow: this.flow,
      swing: clamp((s.hemX[0] - b.hemX) * 1.7, -0.34, 0.34), drag: clamp((b.hemY - s.hemY[0]) * 0.9, this.dropped ? -0.4 : -0.15, 0.15),
      tapL: beat(0), tapR: beat(Math.PI),
      scale: s.grow[0] * s.size[0], opacity: clamp((s.grow[0] - 0.35) * 2.6), x: s.x[0], y: s.y[0]
    }
  }
}
/** A state as a picture: at rest, or `t` seconds into its movement from idle. */
export function capeStill(state: HeroState = 'idle'): CapePose { return new CapeMotion(state, 0, { seed: 0 }).pose() }

// ---- drawing ----

const n2 = (v: number): string => String(Math.round(v * 5000) / 100)
const at = (p: Pt): string => `${n2(p[0])} ${n2(p[1])}`
/** A smooth line through a run of points: it starts and ends exactly on the first and the last. */
function run(pts: readonly Pt[]): string {
  let d = at(pts[0]!)
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!, q = pts[i + 1]!, last = i === pts.length - 2
    d += `Q${at(p)} ${last ? at(q) : at([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])}`
  }
  return pts.length === 2 ? `${d}L${at(pts[1]!)}` : d
}

/** The logo's waving line as a height at x, about 0. `lean` slides the wave along. */
const logoWave = (x: number, lean: number): number => 0.2 * Math.sin((Math.PI * x) / 1.1 + lean) - 0.13 * x * x * x

/** The part of the head above the collar, closed along it. */
function headPath(points: readonly Pt[], x: number, y: number, collar: (x: number) => number): string {
  const n = points.length, k = 0.61
  const pt = (i: number): Pt => { const p = points[((i % n) + n) % n]!; return [p[0] * k + x, p[1] * k + y] }
  const over = (p: Pt): number => collar(p[0]) - p[1]
  let from = 0
  while (from < n && !(over(pt(from)) >= 0 && over(pt(from - 1)) < 0)) from++
  if (from === n) return `M${run([...points.map((_, i) => pt(i)), pt(0)])}Z`
  const cross = (a: Pt, b: Pt): Pt => { const u = over(a) / (over(a) - over(b)); return [mix(a[0], b[0], u), mix(a[1], b[1], u)] }
  const arc: Pt[] = [cross(pt(from - 1), pt(from))]
  let i = from
  while (over(pt(i)) >= 0 && i < from + n) arc.push(pt(i++))
  arc.push(cross(pt(i - 1), pt(i)))
  const a = arc[arc.length - 1]![0], b = arc[0]![0], line: Pt[] = []
  for (let j = 0; j <= 7; j++) { const q = mix(a, b, j / 7); line.push([q, collar(q)]) }
  return `M${run(arc)}L${run(line)}Z`
}

/**
 * An eye is two curves on one line, over it and under it. Happy bends both up into a crescent, sleep
 * bends both down, a blink closes them; all of it blends.
 */
function eyePath(cx: number, cy: number, w: number, r: number, p: CapePose): string {
  const wake = 1 - p.sleep, big = 0.72, K = 1.33
  const top = mix(r * p.open, 0.2 * big, p.smile) * wake - 0.045 * big * p.sleep
  const under = mix(r * p.open, -0.085 * big, p.smile) * wake + 0.12 * big * p.sleep
  const y = cy + (p.smile * 0.05 - p.sleep * 0.02) * big
  return `M${n2(cx - w)} ${n2(y)}C${n2(cx - w)} ${n2(y - top * K)} ${n2(cx + w)} ${n2(y - top * K)} ${n2(cx + w)} ${n2(y)}C${n2(cx + w * 0.86)} ${n2(y + under * K)} ${n2(cx - w * 0.86)} ${n2(y + under * K)} ${n2(cx - w)} ${n2(y)}Z`
}

/** Below this many pixels the cuts and the eyes are wider, like the logo's small sizes. */
export const SMALL_FACE = 24
/** The parts, back to front: the cape (two halves), the head, the eyes. `round` = stroke width that softens their corners. */
export const PARTS = ['cape', 'head', 'eyes'] as const satisfies readonly (keyof CapePaint)[]
export interface CapeDrawing { paths: [string, string, string]; figure: string; opacity: number }
export const partRound = (part: keyof CapePaint, px: number): number => (part === 'eyes' ? (px < SMALL_FACE ? 2.5 : 2) : 4)

export function drawCape(head: Head, p: CapePose, px: number): CapeDrawing {
  const small = px < SMALL_FACE, gap = small ? 0.14 : 0.085, soft = 0.08, neck = 0.5
  const blow = p.wind * (0.13 + 0.05 * Math.sin(p.flow * 2.2)), sink = 0.22 * p.sleep
  const flare = 0.12 * p.smile + 0.05 * p.wind - Math.min(0, p.drag) * 0.9
  const lean = 0.3 * p.wind * Math.sin(p.flow * 2)
  const collar = (x: number): number => 0.1 + 0.5 * sink + 0.5 * logoWave(x * 1.6, lean) * (1 - 0.6 * p.sleep)
  // One side of the cape, `u` 0 at the neck .. 1 at its tip; the cloth lags most at the tip.
  const side = (s: number, u: number): Pt => [
    s * (neck + (0.3 + flare + 0.1 * p.sleep) * u ** 1.3) + (blow * 1.2 + p.swing) * u * u,
    mix(collar(s * neck), 0.88 - 0.14 * u * (s > 0 ? p.wind : 0) + p.drag, u)
  ]
  const tipR = side(1, 1), tipL = side(-1, 1)
  const hem = (u: number): Pt => [mix(tipR[0], tipL[0], u), mix(tipR[1], tipL[1], u) + (0.03 + 0.055 * p.wind) * Math.sin(u * 13 + p.flow * 4) * Math.sqrt(Math.sin(u * Math.PI))]
  const half = (s: 1 | -1, tap: number): string => {
    const x0 = blow * 0.2 + s * (gap + soft) / 2, x1 = x0 + 0.3 * p.swing, u1 = (tipR[0] - x1) / (tipR[0] - tipL[0]), u0 = s > 0 ? 0 : 1
    const turn = (-s * 8 * tap * Math.PI) / 180, co = Math.cos(turn), si = Math.sin(turn)
    const put = ([x, y]: Pt): Pt => [x * co - y * si + s * 0.07 * tap, x * si + y * co - 0.02 * tap]
    const top: Pt[] = [], edge: Pt[] = [], low: Pt[] = []
    for (let i = 0; i <= 4; i++) { const x = mix(x0, s * neck, i / 4); top.push(put([x, collar(x)])) }
    for (let i = 0; i <= 4; i++) edge.push(put(side(s, i / 4)))
    for (let i = 0; i <= 7; i++) low.push(put(hem(mix(u0, u1, i / 7))))
    return `M${run(top)}L${run(edge)}L${run(low)}Z`
  }
  const hx = 0.06 * p.headX, hy = -0.34 + sink * 1.35 + 0.035 * p.headY
  const w = small ? 0.115 : 0.085, r = small ? 0.13 : 0.1
  // On a narrow head the eyes stand closer and travel less, so they never leave it.
  const room = head.room * 0.61 - w - 0.05, apart = Math.min(small ? 0.25 : 0.235, room - 0.07), travel = Math.min(0.15, room - apart)
  const eye = (s: 1 | -1): string => {
    const turned = 1 - 0.16 * Math.max(0, s * p.eyeX)
    return eyePath(hx + s * apart + travel * p.eyeX, hy + 0.035 + 0.125 * p.eyeY - 0.09 * p.sleep, w * turned, r, p)
  }
  return {
    paths: [half(-1, p.tapL) + half(1, p.tapR), headPath(head.points, hx, hy, (x) => collar(x) - gap - soft / 2), eye(-1) + eye(1)],
    // Squash and stretch stand on the ground; the lean turns about the middle.
    figure: `translate(${n2(p.x)} ${n2(1 + p.y - p.lift)}) scale(${(p.scale * (1 + p.squash * 0.6)).toFixed(4)} ${(p.scale * (1 - p.squash)).toFixed(4)}) translate(0 -50) rotate(${p.tilt.toFixed(2)})`,
    opacity: Math.round(p.opacity * 100) / 100
  }
}

/** The face as a one-colour icon for `currentColor`, eyes left open (viewBox -60 -60 120 120, evenodd). */
export function capeGlyph(): string { return drawCape(HEADS.circle, { ...capeStill(), eyeX: 0, headX: 0 }, 16).paths.join('') }

/** A Hero at rest as SVG markup, for pages without React. */
export function capeSvg(color: string, shape: BotShapeId, size: number): string {
  const paint = capePaint(color), g = drawCape(HEADS[shape], capeStill(), size)
  const body = g.paths.map((d, i) => `<path d="${d}" fill="${paint[PARTS[i]!]}" stroke="${paint[PARTS[i]!]}" stroke-width="${partRound(PARTS[i]!, size)}" stroke-linejoin="round"/>`).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100" width="${size}" height="${size}" aria-hidden="true">${body}</svg>`
}
