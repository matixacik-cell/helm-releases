/**
 * A Hero's face (@shared/cape draws and moves it, cape-motion.ts runs the loop). Vector, so it is crisp
 * at any size. `size` is the whole figure's height. `shape` is the head (a look's `body`), round by
 * default. `badge="you"`: a disc with the logo, bottom right, on your own Hero.
 */
import { useEffect, useLayoutEffect, useRef } from 'react'
import { BADGE, BLOB_BADGE, blobColor, blobColorId, blobSeed, botShapeId, type Gaze } from '@shared/blob'
import { PARTS, SMALL_FACE, capePaint, partRound, type CapePlace, type CapePose, type HeroState } from '@shared/cape'
import { cx } from '../ui/cx'
import { HELM_LOGO_SMALL } from '../ui/helmLogoPaths'
import { addCape, paintCape, type CapeHandle } from './cape-motion'

export interface BlobProps {
  /** A colour id (an older look's colour draws as the nearest one). */
  color: string | undefined
  /** Its head (a look's `body`); anything unknown is the round one. */
  shape?: string
  size: number
  state?: HeroState
  /** Its own beat (a Hero's id): a list of them never moves in step. */
  seed?: string
  /** Grows in when it appears. */
  pop?: boolean
  /** Drops in from this high when it appears (one unit = half its size). */
  drop?: number
  /** It stands on something: a flat shade under its feet. */
  ground?: boolean
  /** Where it stands, away from the middle of its box: a new place is walked to (keep the object steady). */
  at?: CapePlace
  badge?: 'you' | null
  /** Off: always a still picture. */
  live?: boolean
  /** In the shape picker: a ring along its live outline. */
  selected?: boolean
  /** The pointer is over it: it turns to look at you. */
  looking?: boolean
  /** Where the pointer is while looking (-1..1 over its tile): the eyes follow it, read each frame (no render). */
  pointer?: { current: Gaze | null }
  /** A fixed pose instead of the motion (proof sheets). */
  pose?: CapePose
  /** Smaller gestures with longer holds. */
  calm?: boolean
  /** A list face: at rest unless it works or is looked at. */
  sidebar?: boolean
  /** At rest unless it works or is looked at, with its full gestures (`sidebar` has the small ones). */
  resting?: boolean
  /** Bump it to make it hop (a message was just sent). */
  hop?: number
  label?: string
  className?: string
}

export function Blob({ color, shape: shapeIn, size, state = 'idle', seed, pop = false, drop, at, ground = false, badge = null, live = true, selected = false, pose, hop = 0, label, className, looking = false, pointer, calm = false, sidebar = false, resting = false }: BlobProps) {
  const shape = botShapeId(shapeIn)
  const root = useRef<SVGSVGElement | null>(null)
  const handle = useRef<CapeHandle | null>(null)
  const fill = blobColor(color)
  const paint = capePaint(fill)
  const white = blobColorId(color) === 'white'
  const small = size < SMALL_FACE
  // A new colour fades in. The transition is there only while it runs: with it, every frame's new path costs a style pass.
  const shownFill = useRef(fill)
  const arrived = useRef(false)
  useLayoutEffect(() => {
    if (shownFill.current === fill) return
    const from = capePaint(shownFill.current)
    shownFill.current = fill
    if (!live) return
    for (const el of root.current?.querySelectorAll<SVGPathElement>('path[data-part][fill]') ?? []) {
      const a = from[PARTS[Number(el.dataset.part)]!], b = paint[PARTS[Number(el.dataset.part)]!]
      el.animate?.([{ fill: a, stroke: a }, { fill: b, stroke: b }], { duration: 300, easing: 'ease-out' })
    }
  })
  useLayoutEffect(() => {
    if (!root.current) return
    if (pose) {
      paintCape(root.current, shape, pose, size)
      return
    }
    handle.current = addCape({ svg: root.current, px: size, shape, state, seed: blobSeed(seed ?? fill), live, resting: sidebar || resting, calm: calm || sidebar, pop, at, ...(drop && !arrived.current ? { drop } : {}) })
    arrived.current = true
    return () => {
      handle.current?.remove()
      handle.current = null
    }
    // A running Hero hears about its state and shape below; a fixed pose repaints.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, calm, sidebar, resting, small, pose, pose ? shape : null])
  // White's hairline and the picker's ring are paths of their own: it goes on moving, now drawing them too.
  const outlined = useRef(`${white} ${selected} ${ground}`)
  useLayoutEffect(() => {
    if (outlined.current === `${white} ${selected} ${ground}`) return
    outlined.current = `${white} ${selected} ${ground}`
    handle.current?.redraw()
  }, [white, selected, ground])
  useEffect(() => { handle.current?.setState(state) }, [state])
  useEffect(() => { handle.current?.setShape(shape) }, [shape])
  useLayoutEffect(() => { handle.current?.setLook(looking, pointer) }, [looking, pointer])
  useEffect(() => { if (at) handle.current?.moveTo(at) }, [at])
  const hops = useRef(hop)
  useEffect(() => {
    if (hop === hops.current) return
    hops.current = hop
    handle.current?.hop()
  }, [hop])
  const unit = 100 / size
  const b = BADGE
  // Behind the figure: a hairline for white on a white window, or the picker's ring with a gap to it.
  const behind = (key: string, className: string, width: number) => PARTS.map((part, i) => part !== 'eyes' && (
    <path key={`${key}${i}`} data-part={i} className={className} strokeWidth={width} strokeLinejoin="round" />
  ))
  return (
    <svg
      ref={root}
      viewBox="0 0 100 100"
      width={size}
      height={size}
      className={cx('shrink-0 overflow-visible', className)}
      role="img"
      aria-label={label ?? 'Character'}
      aria-hidden={label ? undefined : true}
      data-blob={blobColorId(color)}
      data-blob-shape={shape}
      data-blob-state={state}
    >
      <g transform="translate(50 50)">
        {ground && <ellipse data-ground cx={0} cy={1} rx={41} ry={5.5} className="fill-ink/[0.08]" />}
        <g data-figure>
          {selected && behind('ring', 'fill-none stroke-fg4', 10 * unit)}
          {selected && behind('gap', 'fill-app stroke-app', 6 * unit)}
          {white && behind('edge', 'fill-none stroke-line2', 4 + 2 * Math.max(0.6, unit))}
          {PARTS.map((part, i) => (
            <path key={i} data-part={i} fill={paint[part]} stroke={paint[part]} strokeWidth={partRound(part, size)} strokeLinejoin="round" />
          ))}
        </g>
      </g>
      {badge === 'you' && (
        <g data-blob-badge="you">
          <circle cx={b.cx} cy={b.cy} r={b.r + b.ring} className="fill-app" />
          <circle cx={b.cx} cy={b.cy} r={b.r} fill={BLOB_BADGE} />
          <path d={HELM_LOGO_SMALL} fill="#ffffff" transform={`translate(${b.cx - 8.4} ${b.cy - 8.4}) scale(0.7)`} />
        </g>
      )}
    </svg>
  )
}
