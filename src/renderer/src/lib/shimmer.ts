/**
 * The "Thinking" shimmer, ported from the open-source Codex
 * CLI. Only brightness changes: resting letters are the text color
 * blended halfway into the background; a cosine-shaped band of full text color
 * sweeps left to right. Timing: wait 600 ms, sweep for 1 s, every 4 s.
 */
export const START_DELAY_MS = 600
export const SWEEP_MS = 1000
export const INTERVAL_MS = 4000

/** When the band runs: wait `delay`, cross in `sweep`, start again every `interval`; `band` = half its width / the text. */
export interface ShimmerTiming {
  delay: number
  sweep: number
  interval: number
  band: number
}
export const CODEX_TIMING: ShimmerTiming = { delay: START_DELAY_MS, sweep: SWEEP_MS, interval: INTERVAL_MS, band: 0.1 }

/** Per-letter blend factor (0.5 = resting, 1 = full text color) at `elapsedMs` after the label appeared. */
export function shimmerAlphas(length: number, elapsedMs: number, t: ShimmerTiming = CODEX_TIMING): number[] {
  const width = length
  const halfWidth = Math.max(width * t.band, 3)
  const since = Math.max(0, elapsedMs - t.delay)
  const sweep = Math.min(since % t.interval, t.sweep) / t.sweep
  const position = sweep * (width + 2 * halfWidth) - halfWidth
  const out: number[] = []
  for (let i = 0; i < length; i++) {
    const center = i + 0.5
    const distance = Math.min(Math.abs(center - position) / halfWidth, 1)
    const intensity = 0.5 * (1 + Math.cos(Math.PI * distance))
    out.push(0.5 + 0.5 * intensity)
  }
  return out
}

/** True while a sweep is on screen (outside it every letter rests). */
export function sweeping(elapsedMs: number, t: ShimmerTiming = CODEX_TIMING): boolean {
  if (elapsedMs < t.delay) return false
  return (elapsedMs - t.delay) % t.interval < t.sweep
}

/** Ms until the next sweep starts. */
export function untilNextSweep(elapsedMs: number, t: ShimmerTiming = CODEX_TIMING): number {
  if (elapsedMs < t.delay) return t.delay - elapsedMs
  const phase = (elapsedMs - t.delay) % t.interval
  return t.interval - phase
}

export type Rgb = readonly [number, number, number]

/** Codex's blend(fg, bg, alpha): alpha of the foreground over the background. */
export function blend(fg: Rgb, bg: Rgb, alpha: number): string {
  const c = (i: 0 | 1 | 2) => Math.round(fg[i] * alpha + bg[i] * (1 - alpha))
  return `rgb(${c(0)} ${c(1)} ${c(2)})`
}
