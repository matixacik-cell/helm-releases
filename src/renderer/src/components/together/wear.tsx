/**
 * What a character wears (a dot's `look.extra`, "+"-joined): nine things,
 * drawn flat (the renderer's
 * design rules keep SVG gradients to the shared character defs). Coordinates are the character's
 * 100 x 100 box. Things on the face (glasses, shades, monocle) sit in their own group that the
 * motion loop moves with the eyes (`faceOffset`); the rest sit on the body.
 */
import type { ReactElement } from 'react'
import { toAvatarWear } from '@shared/avatar'

type Pt = [number, number]
export interface WearBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

const INK = '#1b1d22'
const FRAME = '#24272e'
const GOLD = '#d4a72c'
const ON_FACE = new Set(['glasses', 'shades', 'monocle'])

/** The body's outline box once turned by `deg` about the center (its M/C points: close enough for placing). */
export function outlineBox(d: string, deg: number): WearBox {
  const nums = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
  const a = (deg * Math.PI) / 180
  const box = { minX: 100, minY: 100, maxX: 0, maxY: 0 }
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = nums[i]! - 50
    const y = nums[i + 1]! - 50
    const rx = 50 + x * Math.cos(a) - y * Math.sin(a)
    const ry = 50 + x * Math.sin(a) + y * Math.cos(a)
    box.minX = Math.min(box.minX, rx)
    box.maxX = Math.max(box.maxX, rx)
    box.minY = Math.min(box.minY, ry)
    box.maxY = Math.max(box.maxY, ry)
  }
  return box
}

export function wornItems(extra: string | undefined): string[] {
  return toAvatarWear(extra)?.split('+') ?? []
}

const q = (from: Pt, to: Pt, c: Pt) => `M${from[0]} ${from[1]}Q${c[0]} ${c[1]} ${to[0]} ${to[1]}`

/** The things on the face, at the eyes' resting places. */
export function FaceWear({ items, eyes, eyeH }: { items: string[]; eyes: [Pt, Pt]; eyeH: number }): ReactElement | null {
  const on = items.filter((i) => ON_FACE.has(i))
  if (!on.length) return null
  const [l, r] = eyes
  const mid: Pt = [(l[0] + r[0]) / 2, (l[1] + r[1]) / 2]
  const dist = Math.hypot(r[0] - l[0], r[1] - l[1])
  const lens = Math.min(eyeH * 0.42, dist * 0.44)
  const parts: ReactElement[] = []
  for (const item of on) {
    if (item === 'glasses') {
      parts.push(
        <g key={item} fill="none" stroke={FRAME} strokeLinecap="round" data-wear="glasses">
          {[l, r].map((e, i) => (
            <circle key={i} cx={e[0]} cy={e[1]} r={lens} strokeWidth={2.2} />
          ))}
          <path d={q([l[0] + lens, mid[1] - 1], [r[0] - lens, mid[1] - 1], [mid[0], mid[1] - 4])} strokeWidth={2} />
          <path d={`M${l[0] - lens} ${l[1] - 2}L${l[0] - lens - 6} ${l[1] - 4}M${r[0] + lens} ${r[1] - 2}L${r[0] + lens + 6} ${r[1] - 4}`} strokeWidth={2} />
        </g>
      )
    } else if (item === 'shades') {
      const w = dist * 0.94
      const h = lens * 1.45
      parts.push(
        <g key={item} data-wear="shades">
          {[l, r].map((e, i) => (
            <g key={i}>
              <rect x={e[0] - w / 2} y={e[1] - h / 2 + 1} width={w} height={h} rx={h * 0.45} fill={INK} />
              <rect x={e[0] - w / 2 + w * 0.18} y={e[1] - h / 2 + 1 + h * 0.2} width={w * 0.28} height={h * 0.16} rx={2} fill="#ffffff" fillOpacity={0.5} />
            </g>
          ))}
          <path d={`M${l[0]} ${mid[1] - h * 0.25}L${r[0]} ${mid[1] - h * 0.25}`} stroke={INK} strokeWidth={3} />
        </g>
      )
    } else if (item === 'monocle') {
      const rr = lens * 1.05
      parts.push(
        <g key={item} data-wear="monocle">
          <circle cx={r[0]} cy={r[1]} r={rr} fill="#ffffff" fillOpacity={0.12} stroke={GOLD} strokeWidth={2.4} />
          <path d={q([r[0] + rr - 2, r[1] + 4], [r[0] + rr + 4, r[1] + rr + 22], [r[0] + rr + 8, r[1] + rr + 6])} fill="none" stroke={GOLD} strokeWidth={1.4} strokeDasharray="2.5 2" />
        </g>
      )
    }
  }
  return <>{parts}</>
}

/** The things on the body (head, neck, ears), placed from its outline box. */
export function BodyWear({ items, box, eyeY }: { items: string[]; box: WearBox; eyeY: number }): ReactElement | null {
  const parts: ReactElement[] = []
  for (const item of items) {
    if (item === 'bowtie') {
      const c: Pt = [50, box.maxY - 9]
      const wing = (s: number) =>
        `M${c[0]} ${c[1]}Q${c[0] + s * 6} ${c[1] - 7} ${c[0] + s * 15} ${c[1] - 8}Q${c[0] + s * 18} ${c[1]} ${c[0] + s * 15} ${c[1] + 8}Q${c[0] + s * 6} ${c[1] + 7} ${c[0]} ${c[1]}Z`
      parts.push(
        <g key={item} data-wear="bowtie">
          <path d={wing(-1)} fill={INK} />
          <path d={wing(1)} fill={INK} />
          <rect x={c[0] - 4} y={c[1] - 4.5} width={8} height={9} rx={2.5} fill="#30343c" />
        </g>
      )
    } else if (item === 'beret') {
      parts.push(
        <g key={item} transform={`translate(54 ${box.minY + 3}) rotate(-12)`} data-wear="beret">
          <ellipse cx={0} cy={-1} rx={26} ry={10} fill="#2c3140" />
          <rect x={-1.6} y={-17} width={3.2} height={8} rx={1.6} fill={INK} />
        </g>
      )
    } else if (item === 'headphones') {
      const y = eyeY + 2
      const rad = (box.maxX - box.minX) / 2 + 3
      const at = (deg: number): Pt => [50 + rad * Math.cos((deg * Math.PI) / 180), y + rad * Math.sin((deg * Math.PI) / 180)]
      const [a, b] = [at(200), at(340)]
      parts.push(
        <g key={item} data-wear="headphones">
          <path d={`M${a[0]} ${a[1]}A${rad} ${rad} 0 0 1 ${b[0]} ${b[1]}`} fill="none" stroke={INK} strokeWidth={4.5} strokeLinecap="round" />
          {[box.minX - 2, box.maxX + 2].map((x, i) => (
            <rect key={i} x={x - 6} y={y - 11} width={12} height={22} rx={6} fill="#30343c" />
          ))}
        </g>
      )
    } else if (item === 'sprout') {
      const base: Pt = [50, box.minY + 3]
      const s: Pt = [51, base[1] - 15]
      const leaf = (side: number) => `M${s[0]} ${s[1]}Q${s[0] + side * 6} ${s[1] - 16} ${s[0] + side * 20} ${s[1] - 9}Q${s[0] + side * 15} ${s[1] + 3} ${s[0]} ${s[1]}Z`
      parts.push(
        <g key={item} data-wear="sprout">
          <path d={q(base, [51, base[1] - 16], [47, base[1] - 8])} fill="none" stroke="#3f5c8f" strokeWidth={3.2} strokeLinecap="round" />
          <path d={leaf(-1)} fill="#5f82bf" />
          <path d={leaf(1)} fill="#4c6eaa" />
        </g>
      )
    } else if (item === 'crown') {
      const y = box.minY + 4
      parts.push(
        <g key={item} data-wear="crown">
          <path d={`M36 ${y}L34 ${y - 15}L42 ${y - 8}L50 ${y - 18}L58 ${y - 8}L66 ${y - 15}L64 ${y}Z`} fill="#f2bb3a" strokeLinejoin="round" />
          <circle cx={50} cy={y - 6.5} r={2.5} fill="#e8413f" />
        </g>
      )
    } else if (item === 'bow') {
      const c: Pt = [64, box.minY + 6]
      const loop = (side: number) => `M${c[0]} ${c[1]}Q${c[0] + side * 4} ${c[1] - 12} ${c[0] + side * 13} ${c[1] - 9}Q${c[0] + side * 15} ${c[1] + 4} ${c[0]} ${c[1]}Z`
      parts.push(
        <g key={item} data-wear="bow">
          <path d={loop(-1)} fill="#f06aa8" />
          <path d={loop(1)} fill="#f06aa8" />
          <circle cx={c[0]} cy={c[1]} r={3.5} fill="#d94b8e" />
        </g>
      )
    }
  }
  return parts.length ? <>{parts}</> : null
}
