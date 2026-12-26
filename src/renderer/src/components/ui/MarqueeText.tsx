/**
 * A long row title while the pointer is on the row: after a short
 * pause it scrolls left at a calm, constant speed and loops seamlessly (a second copy follows a gap behind it),
 * soft fades at both edges; when the pointer leaves it snaps back to the start. One CSS animation, only while
 * active; Reduce Motion: no motion (the caller shows the whole name as a tooltip, `reduceMotionOn`).
 *
 * Nothing about the name changes before that pause is over (sweeping over the list left a trail of half-switched
 * names). The row only tells its `RowHover`, so a pointer passing by renders nothing.
 *
 * The old hover scroll ran its animation once (iteration count 1: out, rest, back) and then stood still, with an
 * ease-in-out curve that peaked at about twice its speed: "scrolls fast, then stops for no reason".
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { cx } from './cx'

/** Pixels a second (Codex: calm and steady), the pause before it moves, and the gap before the copy. */
export const MARQUEE_SPEED = 35
export const MARQUEE_DELAY_MS = 700
export const MARQUEE_GAP = 40

/** A loop for a title `width` wide in `room`: how far one lap goes and how long it takes, or null when it fits. */
export function marqueeRun(width: number, room: number): { dist: number; ms: number } | null {
  if (width - room <= 4) return null
  const dist = Math.ceil(width + MARQUEE_GAP)
  return { dist, ms: Math.round((dist / MARQUEE_SPEED) * 1000) }
}

/** Reduce Motion is on (Helm's own switch or the Mac's): titles never move. */
export function reduceMotionOn(setting: boolean): boolean {
  return setting || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
}

/** Where a row says the pointer (or keyboard focus) came and went, without rendering itself. */
export interface RowHover {
  over: boolean
  enter: () => void
  leave: () => void
  /** Set by the MarqueeText it was given to. */
  name: { rest: () => void; leave: () => void } | null
}

export function createRowHover(): RowHover {
  const hover: RowHover = {
    over: false,
    name: null,
    enter: () => {
      hover.over = true
      hover.name?.rest()
    },
    leave: () => {
      hover.over = false
      hover.name?.leave()
    }
  }
  return hover
}

export const useRowHover = (): RowHover => useState(createRowHover)[0]

/** Puts the one name that moves now back at once: a hovered row and a focused one never scroll together. */
let stopMoving: (() => void) | null = null

export function MarqueeText({ text, hover, reduce = false, reserve, className, clipClassName }: {
  text: string
  hover: RowHover
  reduce?: boolean
  /** Pixels at the right the title cannot be read under (the row's hover buttons), asked when it starts to move. */
  reserve?: () => number
  className?: string
  clipClassName?: string
}) {
  const clip = useRef<HTMLSpanElement | null>(null)
  const track = useRef<HTMLSpanElement | null>(null)
  const first = useRef<HTMLSpanElement | null>(null)
  const room = useRef(reserve)
  room.current = reserve
  const [run, setRun] = useState<{ dist: number; ms: number } | null>(null)

  useLayoutEffect(() => {
    const t = track.current
    if (reduce || !t) return
    let pause: number | undefined
    const still = () => {
      if (stopMoving !== still) return
      stopMoving = null
      t.style.animation = ''
      setRun(null)
    }
    const move = () => {
      pause = undefined
      const next = marqueeRun(first.current?.scrollWidth ?? 0, (clip.current?.clientWidth ?? 0) - (room.current?.() ?? 0))
      if (!next) return
      stopMoving?.()
      stopMoving = still
      // The copy and the animation reach the screen in one frame.
      flushSync(() => setRun(next))
      t.style.animation = `marquee-loop ${next.ms}ms linear infinite`
    }
    const rest = () => {
      if (pause !== undefined || stopMoving === still) return
      pause = window.setTimeout(move, MARQUEE_DELAY_MS)
    }
    const leave = () => {
      window.clearTimeout(pause)
      pause = undefined
      if (stopMoving === still) flushSync(still)
    }
    const name = { rest, leave }
    hover.name = name
    if (hover.over) rest()
    return () => {
      window.clearTimeout(pause)
      still()
      if (hover.name === name) hover.name = null
    }
  }, [hover, reduce, text])

  const looping = !!run
  return (
    <span ref={clip} className={cx('marquee-clip', clipClassName, looping && 'is-marquee')} style={run ? ({ ['--marquee-dist' as string]: `${run.dist}px` }) : undefined} data-marquee={looping ? '' : undefined}>
      <span ref={track} className="marquee-track">
        <span ref={first} className={cx('marquee-text', className)}>{text}</span>
        {looping && <span aria-hidden className={cx('marquee-text marquee-copy', className)}>{text}</span>}
      </span>
    </span>
  )
}
