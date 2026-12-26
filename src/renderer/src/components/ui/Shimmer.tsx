/**
 * The "AI is working" text shimmer: ported from the open-source Codex CLI (see
 * lib/shimmer.ts). Each letter gets its own color every frame (~30 fps)
 * during the 1 s sweep; between sweeps nothing runs. No gradient, no glow.
 * A new label restarts the 600 ms delay (Codex behaviour); the same label
 * keeps its phase. Reduced motion = plain text. With `tint` (a color token) the
 * letters rest in that color and the band lightens toward the text color.
 */
import { useEffect, useRef } from 'react'
import { blend, CODEX_TIMING, shimmerAlphas, sweeping, untilNextSweep, type Rgb, type ShimmerTiming } from '../../lib/shimmer'

/** Helm's dark Forest text (#f6f6f7) over the main panel (#191a1b); the live theme's tokens win when readable. */
const FG_DARK: Rgb = [0xf7, 0xf7, 0xf6]
const BG_DARK: Rgb = [0x19, 0x1b, 0x1a]

function hexRgb(v: string): Rgb | null {
  const m = /^#([0-9a-f]{6})$/i.exec(v.trim())
  if (!m) return null
  const n = parseInt(m[1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** Text + panel colors of the current theme (Settings > Appearance). */
export function themeColors(): { fg: Rgb; bg: Rgb } {
  const css = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null
  return {
    fg: (css && hexRgb(css.getPropertyValue('--color-fg'))) || FG_DARK,
    bg: (css && hexRgb(css.getPropertyValue('--color-app'))) || BG_DARK
  }
}

/** How much of the text colour a resting letter keeps: Codex's half in dark; on a light page half is too faint to read. */
export const restAlpha = (fg: Rgb, bg: Rgb): number => (fg[0] + fg[1] + fg[2] < bg[0] + bg[1] + bg[2] ? 0.66 : 0.5)

const reducedMotion = () =>
  !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce'

declare global {
  interface Window {
    /** Screenshot runs only: freeze every shimmer at this many ms after it appeared. */
    __helmShimmerAt?: number
  }
}

/** The two ends of a tinted sweep: full tint at rest, partway to the text color at the band's peak. */
export function tintEnds(tint: Rgb, fg: Rgb): { peak: Rgb; rest: Rgb } {
  const mix = (i: 0 | 1 | 2) => Math.round(tint[i] * 0.45 + fg[i] * 0.55)
  return { peak: [mix(0), mix(1), mix(2)], rest: tint }
}

/** `timing`: another band; default Codex's, painted every 32 ms. */
export function Shimmer({ text, active = true, tint, className = '', timing }: { text: string; active?: boolean; tint?: string; className?: string; timing?: ShimmerTiming }) {
  if (!active) return <span className={className}>{text}</span>
  return <Sweep key={text} text={text} {...(tint ? { tint } : {})} className={className} timing={timing ?? CODEX_TIMING} />
}

/** A letter's colour by its brightness, in the theme the page shows right now. */
function sweepColor(tint?: string): (a: number) => string {
  const theme = themeColors()
  const tintRgb = tint ? hexRgb(getComputedStyle(document.documentElement).getPropertyValue(tint)) : null
  const ends = tintRgb ? tintEnds(tintRgb, theme.fg) : null
  // Tinted letters rest in the full tint (halfway to the panel would be too faint to read in blue).
  const low = restAlpha(theme.fg, theme.bg)
  return (a) => (ends ? blend(ends.peak, ends.rest, (a - 0.5) * 2) : blend(theme.fg, theme.bg, low + (a - 0.5) * 2 * (1 - low)))
}

const shownTheme = () => `${document.documentElement.dataset.theme} ${document.documentElement.dataset.colorway}`

function Sweep({ text, tint, className, timing }: { text: string; tint?: string; className: string; timing: ShimmerTiming }) {
  // Codex redraws every 32 ms while the band moves; any other timing paints every frame (smooth at 60 fps).
  const every = timing === CODEX_TIMING ? 32 : 0
  const chars = [...text]
  const box = useRef<HTMLSpanElement | null>(null)
  const REST = sweepColor(tint)(0.5)

  useEffect(() => {
    const el = box.current
    if (!el) return
    if (reducedMotion()) {
      el.dataset.reduced = '1'
      return
    }
    const spans = [...el.querySelectorAll<HTMLSpanElement>('span[aria-hidden]')]
    const start = performance.now()
    let raf = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastFrame = -1
    let theme = shownTheme()
    let color = sweepColor(tint)
    const paint = (elapsed: number) => {
      // The theme can change while the words are up: without this they keep the old theme's grey.
      if (theme !== shownTheme()) {
        theme = shownTheme()
        color = sweepColor(tint)
      }
      const a = shimmerAlphas(spans.length, elapsed, timing)
      for (let i = 0; i < spans.length; i++) spans[i]!.style.color = color(a[i]!)
    }
    const tick = (now: number) => {
      const frozen = window.__helmShimmerAt
      const elapsed = frozen ?? now - start
      if (frozen !== undefined) {
        paint(frozen)
        raf = requestAnimationFrame(tick)
        return
      }
      if (sweeping(elapsed, timing)) {
        if (now - lastFrame >= every) {
          lastFrame = now
          paint(elapsed)
        }
        raf = requestAnimationFrame(tick)
      } else {
        paint(elapsed) // settle every letter at rest
        timer = setTimeout(() => (raf = requestAnimationFrame(tick)), untilNextSweep(elapsed, timing))
      }
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <span ref={box} className={`shimmer ${className}`} data-shimmer style={{ color: REST }}>
      <span className="sr-only">{text}</span>
      {chars.map((c, i) => (
        <span aria-hidden key={i} style={{ color: REST }}>
          {c}
        </span>
      ))}
    </span>
  )
}
