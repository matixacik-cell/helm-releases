/**
 * The characters' bodies, drawn by Helm in a 100 x 100 box. Every outline is one closed cubic
 * B-spline, so the curvature is continuous all the way round: no sharp tip, kink or flat spot
 * anywhere. Each shape has its own resting angle and a little asymmetry so it reads as a soft
 * thing with a personality, and its eyes sit where that shape looks best.
 */
import type { AvatarShape } from '@shared/avatar'

type Pt = [number, number]

const n = (v: number) => Math.round(v * 100) / 100

/** A closed uniform cubic B-spline through control points, as Beziers (C2: no visible joins). */
function spline(points: Pt[]): string {
  const at = (i: number): Pt => points[(i + points.length * 2) % points.length]!
  const third = (a: Pt, b: Pt): Pt => [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3]
  const knot = (i: number): Pt => [(at(i - 1)[0] + 4 * at(i)[0] + at(i + 1)[0]) / 6, (at(i - 1)[1] + 4 * at(i)[1] + at(i + 1)[1]) / 6]
  const start = knot(0)
  let d = `M${n(start[0])} ${n(start[1])}`
  for (let i = 0; i < points.length; i++) {
    const c1 = third(at(i), at(i + 1))
    const c2 = third(at(i + 1), at(i))
    const end = knot(i + 1)
    d += `C${n(c1[0])} ${n(c1[1])} ${n(c2[0])} ${n(c2[1])} ${n(end[0])} ${n(end[1])}`
  }
  return `${d}Z`
}

/** Evenly spaced points on a soft lobed outline: round tips, concave sides, each lobe its own size. */
function lobed(o: { count: number; base: number; amp: number; p: number; turn: number; sizes: number[] }): Pt[] {
  const samples = 120
  return Array.from({ length: samples }, (_, i) => {
    const phase = (i / samples) * o.count
    const lobe = Math.floor(phase + 0.5) % o.count
    const wave = (0.5 + 0.5 * Math.cos(2 * Math.PI * phase)) ** o.p
    const r = o.base + o.amp * (o.sizes[lobe % o.sizes.length] ?? 1) * wave
    const a = ((o.turn + (i / samples) * 360 - 90) * Math.PI) / 180
    return [50 + r * Math.cos(a), 50 + r * Math.sin(a)] as Pt
  })
}

/** A polygon with truly round corners of radius r, as dense points for the spline. */
function roundPoly(verts: Pt[], r: number): Pt[] {
  const out: Pt[] = []
  verts.forEach((v, i) => {
    const prev = verts[(i + verts.length - 1) % verts.length]!
    const next = verts[(i + 1) % verts.length]!
    const u = [prev[0] - v[0], prev[1] - v[1]]
    const w = [next[0] - v[0], next[1] - v[1]]
    const lu = Math.hypot(u[0]!, u[1]!)
    const lw = Math.hypot(w[0]!, w[1]!)
    const ux = [u[0]! / lu, u[1]! / lu]
    const wx = [w[0]! / lw, w[1]! / lw]
    const angle = Math.acos(Math.max(-1, Math.min(1, ux[0]! * wx[0]! + ux[1]! * wx[1]!)))
    const t = r / Math.tan(angle / 2)
    const center: Pt = [v[0] + ((ux[0]! + wx[0]!) / Math.hypot(ux[0]! + wx[0]!, ux[1]! + wx[1]!)) * (r / Math.sin(angle / 2)), v[1] + ((ux[1]! + wx[1]!) / Math.hypot(ux[0]! + wx[0]!, ux[1]! + wx[1]!)) * (r / Math.sin(angle / 2))]
    const a0 = Math.atan2(v[1] + ux[1]! * t - center[1], v[0] + ux[0]! * t - center[0])
    let a1 = Math.atan2(v[1] + wx[1]! * t - center[1], v[0] + wx[0]! * t - center[0])
    while (a1 - a0 > Math.PI) a1 -= 2 * Math.PI
    while (a1 - a0 < -Math.PI) a1 += 2 * Math.PI
    const steps = 9
    for (let k = 0; k <= steps; k++) {
      const a = a0 + ((a1 - a0) * k) / steps
      out.push([center[0] + r * Math.cos(a), center[1] + r * Math.sin(a)])
    }
    // Along the side to the next corner.
    const end: Pt = [next[0] - wx[0]! * (r / Math.tan(cornerAngle(verts, i + 1) / 2)), next[1] - wx[1]! * (r / Math.tan(cornerAngle(verts, i + 1) / 2))]
    const from = out[out.length - 1]!
    for (let k = 1; k < 8; k++) out.push([from[0] + ((end[0] - from[0]) * k) / 8, from[1] + ((end[1] - from[1]) * k) / 8])
  })
  return out
}

function cornerAngle(verts: Pt[], i: number): number {
  const v = verts[i % verts.length]!
  const prev = verts[(i + verts.length - 1) % verts.length]!
  const next = verts[(i + 1) % verts.length]!
  const u = [prev[0] - v[0], prev[1] - v[1]]
  const w = [next[0] - v[0], next[1] - v[1]]
  return Math.acos(Math.max(-1, Math.min(1, (u[0]! * w[0]! + u[1]! * w[1]!) / (Math.hypot(u[0]!, u[1]!) * Math.hypot(w[0]!, w[1]!)))))
}

const ROUND = (verts: Pt[], r: number) => spline(roundPoly(verts, r))

export interface CharacterBody {
  d: string
  /** The resting angle in small sizes and the picker's grid (each shape has its own). */
  rest: number
  /** The big preview stands nearly upright. */
  rest2: number
  /** Where the eyes sit at rest in small sizes: high and toward where it looks. */
  eye: Pt
}

export const CHARACTER_BODY: Record<AvatarShape, CharacterBody> = {
  // Still called 'circle' (saved looks keep working), drawn as a soft mochi: wider than tall, a
  // settled bottom, a little tuft curling up off its crown. The plain ball read as a featureless disc.
  circle: { d: spline([[44, 17], [52, 8], [62, 0], [70, 4], [64, 15], [81, 20], [95, 37], [97, 61], [90, 88], [72, 97], [50, 98], [28, 97], [10, 88], [3, 61], [5, 37], [21, 21]]), rest: -6, rest2: 0, eye: [57, 50] },
  cloud: { d: spline(lobed({ count: 5, base: 38, amp: 10, p: 0.45, turn: 14, sizes: [1.2, 0.75, 1.3, 0.8, 1.0] })), rest: -8, rest2: 0, eye: [60, 37] },
  tilted: { d: ROUND([[15, 14], [86, 12], [88, 85], [13, 88]], 15), rest: -20, rest2: -5, eye: [56, 41] },
  star4: { d: spline(lobed({ count: 4, base: 31, amp: 23, p: 1.05, turn: 7, sizes: [1.05, 0.82, 1.1, 0.86] })), rest: 8, rest2: 4, eye: [56, 42] },
  clover: { d: spline(lobed({ count: 4, base: 35, amp: 13, p: 0.45, turn: 42, sizes: [1.1, 0.8, 1.2, 0.9] })), rest: 10, rest2: 2, eye: [55, 42] },
  heart: { d: spline([[50, 31], [61, 16], [84, 15], [97, 37], [88, 62], [63, 86], [49, 91], [26, 76], [6, 54], [8, 26], [30, 13]]), rest: -16, rest2: -4, eye: [58, 42] },
  flower: { d: spline(lobed({ count: 6, base: 36, amp: 11, p: 0.6, turn: 6, sizes: [1, 0.8, 1.2, 0.85, 1.1, 0.75] })), rest: 10, rest2: 0, eye: [55, 42] },
  pill: { d: ROUND([[4, 25], [96, 22], [97, 77], [3, 78]], 26), rest: -14, rest2: -6, eye: [63, 41] },
  triangle: { d: ROUND([[51, -7], [104, 90], [-4, 96]], 17), rest: 86, rest2: 3, eye: [47, 42] },
  pentagon: { d: ROUND([[50, 2], [98, 37], [81, 95], [20, 96], [3, 38]], 15), rest: -20, rest2: -6, eye: [58, 42] },
  star6: { d: spline(lobed({ count: 6, base: 32, amp: 18, p: 0.95, turn: 12, sizes: [1.05, 0.78, 1.15, 0.85, 1.1, 0.8] })), rest: 14, rest2: 4, eye: [56, 42] },
  hexagon: { d: ROUND([[50, 1], [93, 26], [94, 75], [50, 99], [7, 75], [6, 25]], 13), rest: 18, rest2: 4, eye: [56, 42] }
}
