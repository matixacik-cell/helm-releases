/**
 * Profile avatars: small characters (Helm's own drawings). A soft flat body in the shape and color
 * the person picked, two dark slit eyes that look around and blink (avatar-motion.ts), no mouth,
 * no letters: the name is written next to it. A small dot on the corner while their Helm works,
 * a play glyph while they play-test. Hover = "Parker · making the boss slower · 2 min ago".
 */
import { useEffect, useId, useRef, useState } from 'react'
import { AVATAR_EYE, AVATAR_PALETTE, type AvatarColorId, type AvatarLook } from '@shared/avatar'
import { Tooltip } from '../ui/Tooltip'
import { Blob } from '../dots/Blob'
import { cx } from '../ui/cx'
import { HEAD_R, addCharacter, clamp, eyeTransforms, faceOffset, greetArrival, wobble as playWobble, type FaceRest } from './avatar-motion'
import { CHARACTER_BODY } from './character-shapes'
import { BodyWear, FaceWear, outlineBox, wornItems } from './wear'
import { CHAR_EYE, CHAR_HIGHLIGHT, CHAR_PILLOW, CHAR_RIM, CHAR_SHADOW, bodyFill, ensureCharacterDefs } from './character-defs'
import { avatarPeople, avatarTooltip, type AvatarPerson, type Person } from './people'

/** Below this the eyes are simpler and thicker so they stay visible (the sidebar's 15-20 px). */
const SMALL = 24
/** The picker's preview: nearly upright, eyes centered and larger. */
const BIG = 90

/**
 * One character. `wobbleKey`: when it changes the body rocks like jelly (the picker).
 * `calm`: the sidebar footer's slower idle life. `live={false}` draws it still; `pose` freezes it at a moment (the animation strip).
 */
export function Character({ look, size, working = false, ring = false, wobbleKey, live = true, pose, calm = false }: { look: AvatarLook; size: number; working?: boolean; ring?: boolean; wobbleKey?: string; live?: boolean; calm?: boolean; pose?: { shell?: string; face?: { yaw: number; pitch: number }; lids?: string } }) {
  const body = CHARACTER_BODY[look.shape]
  const big = size >= BIG
  const small = size < SMALL
  // Long stadium slits: small sizes get thicker ones, the big preview sits centered, the rest high and looking up-right.
  const eyeW = big ? 13 : small ? 15 : 10.5
  const eyeH = big ? 35 : small ? 30 : 27
  const gap = big ? 14 : small ? 13 : 11
  const tilt = big ? -4 : 18
  const [cx, cy]: [number, number] = big ? [50, 58] : body.eye
  const deg = (v: number) => (Math.asin(clamp(v, -1, 1)) * 180) / Math.PI
  const rest: FaceRest = { yaw: deg((cx - 50) / HEAD_R), pitch: deg((50 - cy) / HEAD_R), spread: deg(gap / HEAD_R), tilt }
  const faceNow = pose?.face ?? rest
  const [leftEye, rightEye] = eyeTransforms(faceNow.yaw, faceNow.pitch, rest)
  ensureCharacterDefs()
  const root = useRef<SVGSVGElement | null>(null)
  const shell = useRef<SVGGElement | null>(null)
  const eyeL = useRef<SVGGElement | null>(null)
  const eyeR = useRef<SVGGElement | null>(null)
  const lids = useRef<SVGGElement | null>(null)
  const face = useRef<SVGGElement | null>(null)
  const handle = useRef<ReturnType<typeof addCharacter> | null>(null)
  useEffect(() => {
    if (!live || !root.current || !shell.current || !eyeL.current || !eyeR.current || !lids.current) return
    handle.current = addCharacter({ root: root.current, shell: shell.current, lids: lids.current, eyes: [eyeL.current, eyeR.current], rest, face: face.current }, working, calm)
    return () => {
      handle.current?.remove()
      handle.current = null
    }
    // Registers once per mount; `working` is passed on below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])
  useEffect(() => handle.current?.setWorking(working), [working])
  const maskId = useId().replace(/:/g, '')
  const clipId = `${maskId}c`
  const firstKey = useRef(wobbleKey)
  useEffect(() => {
    if (wobbleKey === firstKey.current) return
    firstKey.current = wobbleKey
    if (shell.current && lids.current) playWobble(shell.current, lids.current)
  }, [wobbleKey])

  const white = look.color === 'white'
  const turnDeg = big ? body.rest2 : body.rest
  const turn = `rotate(${turnDeg} 50 50)`
  // What it wears (a dot's look): never in the tiny sizes, where it would only be a smudge.
  const worn = small ? [] : wornItems(look.extra)
  const restEyes = ([-1, 1] as const).map((side): [number, number] => {
    const r = (v: number) => (v * Math.PI) / 180
    return [50 + HEAD_R * Math.sin(r(rest.yaw + side * rest.spread)) * Math.cos(r(rest.pitch)), 50 - HEAD_R * Math.sin(r(rest.pitch))]
  }) as [[number, number], [number, number]]
  const faceNowOffset = worn.length && pose?.face ? faceOffset(pose.face.yaw, pose.face.pitch, rest, HEAD_R) : null
  const px = 100 / size
  const ringGap = 3 * px
  const ringW = 1.6 * px
  return (
    <svg ref={root} viewBox="0 0 100 100" width={size} height={size} className="overflow-visible" shapeRendering="geometricPrecision" aria-hidden data-avatar-shape={look.shape} data-avatar-color={look.color}>
      <clipPath id={clipId} clipPathUnits="userSpaceOnUse">
        <path d={body.d} transform={turn} />
      </clipPath>
      {ring && (
        // The ring follows the shape's own outline at an even gap: a wide stroke with its inner part masked away.
        <g data-character-ring>
          <mask id={maskId} maskUnits="userSpaceOnUse" x="-40" y="-40" width="180" height="180">
            <rect x="-40" y="-40" width="180" height="180" fill="white" />
            <path d={body.d} transform={turn} fill="black" stroke="black" strokeWidth={ringGap * 2} strokeLinejoin="round" />
          </mask>
          <g mask={`url(#${maskId})`}>
            <path d={body.d} transform={turn} fill="none" className="stroke-fg4" strokeWidth={(ringGap + ringW) * 2} strokeLinejoin="round" />
          </g>
        </g>
      )}
      {!small && <ellipse cx="53" cy="93" rx="33" ry="6.5" fill={CHAR_SHADOW} data-character-shadow />}
      <g ref={shell} className="character-shell" style={pose?.shell ? { transform: pose.shell } : undefined}>
        {/* White must still read on a white page: a hairline around the body. */}
        {white && <path d={body.d} transform={turn} className="fill-line3 stroke-line3" strokeWidth={3} strokeLinejoin="round" />}
        <path d={body.d} transform={turn} fill={bodyFill(look.color)} />
        {/* The light stays where it is: only the face below turns. */}
        <g clipPath={`url(#${clipId})`} data-character-light>
          {!small && <path d={body.d} transform={`${turn} translate(50 50) scale(0.8) translate(-50 -50)`} fill={CHAR_PILLOW} />}
          <ellipse cx="37" cy="29" rx="24" ry="16" transform="rotate(-26 37 29)" fill={CHAR_HIGHLIGHT} />
          {!small && <path d={body.d} transform={turn} fill="none" stroke={CHAR_RIM} strokeWidth={2.6} />}
        </g>
        {/* The face wraps around the body: an eye turning past the edge is cut off by the outline. */}
        <g clipPath={`url(#${clipId})`}>
          <g ref={lids} className="character-lids" data-character-lids>
            {([leftEye, rightEye] as const).map((t, i) => (
              <g key={i} ref={i === 0 ? eyeL : eyeR} className="character-eye" style={{ transform: t }} data-character-eye>
                <g className="character-lid" style={{ transformBox: 'fill-box', transformOrigin: 'center', ...(pose?.lids ? { transform: pose.lids } : {}) }}>
                  <rect x={-eyeW / 2} y={-eyeH / 2} width={eyeW} height={eyeH} rx={eyeW / 2} fill={CHAR_EYE} stroke={AVATAR_EYE} strokeOpacity={0.28} strokeWidth={small ? 0 : 1.1} />
                  {!small && <circle cx={-eyeW * 0.14} cy={-eyeH * 0.28} r={eyeW * 0.2} fill="#ffffff" fillOpacity={0.82} data-character-spark />}
                </g>
              </g>
            ))}
          </g>
        </g>
        {worn.length > 0 && <BodyWear items={worn} box={outlineBox(body.d, turnDeg)} eyeY={restEyes[0][1]} />}
        {worn.length > 0 && (
          <g ref={face} data-character-face-wear style={faceNowOffset ? { transform: `translate(${faceNowOffset[0]}px, ${faceNowOffset[1]}px)` } : undefined}>
            <FaceWear items={worn} eyes={restEyes} eyeH={eyeH} />
          </g>
        )}
      </g>
    </svg>
  )
}

/**
 * A dot: one smooth flat ball in its colour with two black
 * pill eyes (9% of it wide, 28% tall, 13% apart centre to centre, just above the middle). No
 * gradient, gloss, highlight, outline, shadow or glints, and no shapes or things to wear. It
 * blinks about every 4 s and breathes (1.5%) on the shared motion timer; still with reduced
 * motion or `live={false}`.
 */
export function DotBall({ color, size, working = false, ring = false, live = true }: { color: string; size: number; working?: boolean; ring?: boolean; live?: boolean }) {
  const root = useRef<SVGSVGElement | null>(null)
  const shell = useRef<SVGGElement | null>(null)
  const lids = useRef<SVGGElement | null>(null)
  const eyeL = useRef<SVGGElement | null>(null)
  const eyeR = useRef<SVGGElement | null>(null)
  const handle = useRef<ReturnType<typeof addCharacter> | null>(null)
  useEffect(() => {
    if (!live || !root.current || !shell.current || !lids.current || !eyeL.current || !eyeR.current) return
    handle.current = addCharacter({ root: root.current, shell: shell.current, lids: lids.current, eyes: [eyeL.current, eyeR.current], rest: { yaw: 0, pitch: 0, spread: 0, tilt: 0 } }, working, false, true)
    return () => {
      handle.current?.remove()
      handle.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])
  useEffect(() => handle.current?.setWorking(working), [working])
  const fill = AVATAR_PALETTE[color as AvatarColorId] ?? AVATAR_PALETTE.sky
  const eye = ballEye(fill)
  const px = 100 / size
  const eyeW = Math.max(9, 1.6 * px)
  const eyeH = 28
  return (
    <svg ref={root} viewBox="0 0 100 100" width={size} height={size} className="overflow-visible" shapeRendering="geometricPrecision" aria-hidden data-dot-ball={color}>
      {ring && <circle data-character-ring cx="50" cy="50" r={50 + 4.6 * px} fill="none" className="stroke-fg4" strokeWidth={1.6 * px} />}
      <g ref={shell} style={{ transformBox: 'view-box', transformOrigin: '50px 100px' }}>
        <circle cx="50" cy="50" r="50" fill={fill} />
        {/* White must still read on a light page: the faintest edge there (the dark theme hides it). */}
        {color === 'white' && <circle cx="50" cy="50" r={50 - 0.4 * px} fill="none" className="stroke-ink/[0.1]" strokeWidth={0.8 * px} />}
        <g ref={lids} data-character-lids>
          {[50 - 6.5, 50 + 6.5].map((x, i) => (
            <g key={i} ref={i === 0 ? eyeL : eyeR}>
              <rect className="character-lid" style={{ transformBox: 'fill-box', transformOrigin: 'center' }} x={x - eyeW / 2} y={45 - eyeH / 2} width={eyeW} height={eyeH} rx={eyeW / 2} fill={eye} />
            </g>
          ))}
        </g>
      </g>
    </svg>
  )
}

/** Black eyes on light colours; on the darker ones a near-black that still reads. */
export function ballEye(fill: string): string {
  const n = parseInt(fill.slice(1), 16)
  const l = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)
  return l < 140 ? '#0e0e10' : '#000000'
}

export function Avatar({ person, size = 28, now, tabbable = true, arrive = false, pose, live = true }: { person: AvatarPerson; size?: number; now: number; tabbable?: boolean; arrive?: boolean; pose?: { face?: { yaw: number; pitch: number } }; live?: boolean }) {
  const label = avatarTooltip(person, now)
  return (
    <Tooltip label={label} delay={200}>
      <span
        className={cx('relative inline-flex shrink-0 cursor-default', arrive && 'avatar-arrive')}
        style={{ width: size, height: size }}
        aria-label={label}
        role="img"
        tabIndex={tabbable ? 0 : undefined}
        data-avatar={person.name}
        data-avatar-id={person.id}
        data-avatar-me={person.me ? '' : undefined}
        data-avatar-working={person.working ? '' : undefined}
      >
        <Blob color={person.look.color} shape={person.look.body} size={size} seed={person.id} state={person.working ? 'thinking' : 'idle'} badge={person.me && size >= SMALL ? 'you' : null} live={live} />
        {person.working && (
          <svg viewBox="0 0 8 8" width={Math.max(7, size * 0.3)} height={Math.max(7, size * 0.3)} className="absolute -top-[1px] -right-[1px] overflow-visible" aria-hidden data-avatar-dot>
            <circle cx="4" cy="4" r="3.2" className="fill-action stroke-raised" strokeWidth={1.4} />
          </svg>
        )}
      </span>
    </Tooltip>
  )
}

/** "now", ticking every 20 s so "2 min ago" stays true. */
export function useNow(every = 20_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(id)
  }, [every])
  return now
}

/** The row of avatars (me first); `max` = at most that many, then "+N". Big enough rows write the name next to each. */
export function AvatarsRow(props: { people: readonly Person[]; size?: number; className?: string; max?: number; tabbable?: boolean; names?: boolean }) {
  const { people, size = 28, className, max, tabbable = true, names = size >= SMALL } = props
  const now = useNow()
  const list = avatarPeople(people)
  // Who was here when the row first drew stays put; anyone who arrives later fades in once.
  const seen = useRef<Map<string, number> | null>(null)
  const rowRef = useRef<HTMLDivElement | null>(null)
  const known = useRef<Set<string> | null>(null)
  const ids = list.map((p) => p.id).join('|')
  // Someone new while we are looking: they wobble in and the others turn to see who came.
  useEffect(() => {
    const now_ = new Set(ids ? ids.split('|') : [])
    const before = known.current
    known.current = now_
    if (!before || !rowRef.current) return
    for (const id of now_) {
      if (before.has(id)) continue
      const el = [...rowRef.current.querySelectorAll('[data-avatar-id]')].find((x) => x.getAttribute('data-avatar-id') === id)
      if (el) greetArrival(rowRef.current, el)
    }
  }, [ids])
  if (list.length === 0) return null
  const shown = max && list.length > max ? list.slice(0, max) : list
  const more = list.length - shown.length
  const t = performance.now()
  if (seen.current === null) seen.current = new Map(list.map((p) => [p.id, 0]))
  for (const p of list) if (!seen.current.has(p.id)) seen.current.set(p.id, t)
  const fresh = new Set(list.filter((p) => t - (seen.current!.get(p.id) ?? 0) < 400).map((p) => p.id))
  return (
    <div ref={rowRef} className={cx('flex items-center', size < 22 ? 'gap-[3px]' : 'gap-[12px]', className)} data-avatars aria-label="People here">
      {shown.map((p) => (
        <span key={p.id} className="inline-flex min-w-0 items-center gap-[10px]">
          <Avatar person={p} size={size} now={now} tabbable={tabbable} arrive={fresh.has(p.id)} />
          {names && (
            <span className="truncate text-[12.5px] leading-[18px] text-fg2" data-avatar-name>
              {p.me ? `${p.name} (you)` : p.name}
            </span>
          )}
        </span>
      ))}
      {more > 0 && (
        <span className="text-[11px] leading-none text-fg3 tabular-nums" data-avatars-more>
          +{more}
        </span>
      )}
    </div>
  )
}
