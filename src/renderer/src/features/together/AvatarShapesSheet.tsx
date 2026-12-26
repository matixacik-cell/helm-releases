/** The proof sheet for screenshots only (scenario together-avatars): all 12 shapes in four colors, one with the working dot. */
import { AVATAR_SHAPES, type AvatarColorId } from '@shared/avatar'
import { Avatar, Character } from '../../components/together/Avatars'
import { MousePointer2 } from 'lucide-react'
import { WOBBLE_FRAMES, WOBBLE_MS, clamp, faceTowards, leanFor } from '../../components/together/avatar-motion'

const COLORS: AvatarColorId[] = ['blue', 'pink', 'lavender']
const NOW = 1_800_000_000_000

export function AvatarShapesSheet() {
  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-app" data-avatar-sheet>
      <div className="grid grid-cols-12 gap-[22px]">
        {COLORS.flatMap((color, row) =>
          AVATAR_SHAPES.map((shape, col) => (
            <Avatar key={`${color}-${shape}`} size={56} now={NOW} tabbable={false} person={{ id: `${row}-${col}`, name: 'Parker', initial: 'P', me: false, working: row === 0 && col === 1, activity: '', at: NOW, look: { color, shape } }} />
          ))
        )}
      </div>
    </div>
  )
}

/** A wobble moment, ms in: the same frames and ease-out the app plays. */
function wobbleAt(ms: number): string {
  const p = 1 - (1 - Math.min(1, ms / WOBBLE_MS)) ** 2
  const i = Math.max(0, WOBBLE_FRAMES.findIndex((f) => f.offset >= p) - 1)
  const [a, b] = [WOBBLE_FRAMES[i]!, WOBBLE_FRAMES[Math.min(i + 1, WOBBLE_FRAMES.length - 1)]!]
  const t = b.offset === a.offset ? 1 : (p - a.offset) / (b.offset - a.offset)
  const mix = (x: number, y: number) => (x + (y - x) * t).toFixed(3)
  return `rotate(${mix(a.rotate, b.rotate)}deg) scale(${mix(a.sx, b.sx)}, ${mix(a.sy, b.sy)})`
}

const LOOK: [number, number, number][] = [[0, 13, 13], [60, 2, 8], [130, -18, 2], [250, -38, -6]]
const BLINK: [number, string][] = [[0, 'none'], [30, 'scaleY(0.5)'], [60, 'scaleY(0.14)'], [120, 'scaleY(0.14)'], [180, 'none']]
const WOBBLE = [0, 110, 230, 350, 470, 590, 700]

/** One screenshot of the three animations, frame by frame, each labelled with its ms. */
export function AvatarMotionStage() {
  const look = { color: 'pink', shape: 'tilted' } as const
  const row = (title: string, frames: { ms: number; pose: { shell?: string; face?: { yaw: number; pitch: number }; lids?: string } }[]) => (
    <div>
      <div className="mb-[10px] text-[13px] text-fg2">{title}</div>
      <div className="flex gap-[18px]">
        {frames.map((f) => (
          <div key={f.ms} className="flex flex-col items-center gap-[6px]">
            <Character look={look} size={118} live={false} pose={f.pose} />
            <span className="text-[11.5px] text-fg4 tabular-nums">{f.ms} ms</span>
          </div>
        ))}
      </div>
    </div>
  )
  return (
    <div className="fixed inset-0 z-[90] flex flex-col items-start justify-center gap-[26px] bg-app px-[70px]" data-avatar-sheet>
      {row('Look around (every 3-6 s)', LOOK.map(([ms, yaw, pitch]) => ({ ms, pose: { face: { yaw, pitch } } })))}
      {row('Blink (every 4-8 s)', BLINK.map(([ms, lids]) => ({ ms, pose: { lids } })))}
      {row('Pick a shape or color: jelly wobble', WOBBLE.map((ms) => ({ ms, pose: { shell: wobbleAt(ms) } })))}
    </div>
  )
}

/** The pointer on and off a character: it only reacts while the pointer is on it. Same math as the app. */
export function AvatarHoverStage() {
  const size = 118
  const rest = { yaw: 12, pitch: 16 }
  const reach = size / 2 + 12
  const moments: { label: string; dx: number; dy: number; on?: boolean }[] = [
    { label: 'pointer far away: idle', dx: 200, dy: -40 },
    { label: 'pointer close, not on it: idle', dx: 84, dy: -30 },
    { label: 'on it: turns right', dx: 46, dy: -6, on: true },
    { label: 'on it: leans', dx: 20, dy: 8, on: true },
    { label: 'on it, left side', dx: -44, dy: -18, on: true },
    { label: 'pointer gone: eases back', dx: -120, dy: 0 }
  ]
  return (
    <div className="fixed inset-0 z-[90] flex flex-col items-start justify-center bg-app px-[50px]" data-avatar-sheet>
      <div className="mb-[14px] text-[13px] text-fg2">It only reacts while the pointer is on it</div>
      <div className="flex gap-[18px]">
        {moments.map((m, i) => (
          <div key={i} className="flex w-[200px] flex-col items-center gap-[8px]">
            <div className="relative grid h-[170px] w-[200px] place-items-center overflow-hidden rounded-[12px] bg-raised">
              <Character look={{ color: 'blue', shape: 'circle' }} size={size} live={false} pose={{ face: m.on ? faceTowards(m.dx, m.dy, rest, reach) : rest, ...(m.on ? { shell: leanFor(m.dx, reach) } : {}) }} />
              <MousePointer2 size={18} className="absolute fill-fg stroke-app" style={{ left: clamp(100 + m.dx * 0.5, 6, 176), top: clamp(76 + m.dy * 0.5, 6, 140) }} />
            </div>
            <span className="text-[11.5px] text-fg4">{m.label}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
