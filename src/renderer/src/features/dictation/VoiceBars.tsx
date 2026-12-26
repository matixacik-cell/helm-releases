import { useEffect, useRef } from 'react'
import type { DictationApi, DictationPhase } from './useDictation'

/** Tallest bar in the middle, like a voice. */
const SHAPE = [0.5, 0.82, 1, 0.74, 0.46]
const FULL = 14
const DOT = 2.5
const SILENCE = 0.035
/** The voice reaches the outer bars a moment after the middle one. */
const LAG_MS = 38

/** Five tiny bars in the mic button that follow the user's voice. Clipped, never resized, so nothing is laid out while the
* user talks. */
export function VoiceBars({ phase, reduceMotion, subscribeLevel }: { phase: DictationPhase; reduceMotion: boolean; subscribeLevel: DictationApi['subscribeLevel'] }) {
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (phase === 'idle') return // they fade out as they are
    const bars = [...(ref.current?.children ?? [])] as HTMLElement[]
    const osMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const still = () => reduceMotion || osMotion.matches
    const draw = (i: number, share: number) => {
      const gap = (FULL - DOT - (FULL - DOT) * Math.min(1, share) * SHAPE[i]!) / 2
      bars[i]!.style.clipPath = `inset(${gap.toFixed(2)}px 0 round 1px)`
    }
    const drawAll = (share: number) => bars.forEach((_, i) => draw(i, share))
    let frame = 0
    let previous = 0
    let heard = 0
    let heardAt = 0
    let level = 0
    const past: [at: number, level: number][] = []
    const tick = (now: number) => {
      frame = 0
      const dt = Math.min(now - (previous || now), 50)
      previous = now
      if (phase === 'listening') {
        const target = now - heardAt < 160 ? heard : 0
        level += (target - level) * (1 - Math.exp(-dt / (target > level ? 45 : 130)))
        past.push([now, level])
        while (past[1] && past[1][0] < now - LAG_MS * 2) past.shift()
        bars.forEach((_, i) => {
          const then = now - Math.abs(i - 2) * LAG_MS
          const was = past.findLast(([at]) => at <= then)?.[1] ?? 0
          draw(i, was * (0.86 + 0.14 * Math.sin(now / 120 + i * 2.1)))
        })
        // Quiet: they rest as dots and nothing runs until the next sound.
        if (level < 0.004 && target === 0) { previous = 0; past.length = 0; return drawAll(0) }
      } else bars.forEach((_, i) => draw(i, 0.42 * Math.max(0, Math.sin(now / 170 - i * 0.85))))
      frame = requestAnimationFrame(tick)
    }
    const run = () => { if (!frame && !still()) frame = requestAnimationFrame(tick) }

    drawAll(0)
    if (phase !== 'listening') run()
    const off = subscribeLevel((v) => {
      if (phase !== 'listening') return
      heard = Number.isFinite(v) ? Math.min(1, Math.max(0, (v - SILENCE) / (1 - SILENCE))) ** 0.7 : 0
      heardAt = performance.now()
      if (still()) drawAll(heard)
      else if (heard > 0) run()
    })
    return () => {
      off()
      cancelAnimationFrame(frame)
    }
  }, [phase, reduceMotion, subscribeLevel])

  return <span ref={ref} aria-hidden className="mic-bars" data-dictation-meter>{SHAPE.map((_, i) => <i key={i} />)}</span>
}
