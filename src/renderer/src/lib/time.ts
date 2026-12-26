import type { SlowStart } from '@shared/engine'

/** Durations as Helm writes them. */

/** "12s", "1m 40s", "1h 2m" (Codex's "Worked for" style). */
export function formatDuration(ms: number): string {
  const secs = Math.max(1, Math.round(ms / 1000))
  if (secs < 60) return `${secs}s`
  const m = Math.floor(secs / 60)
  if (m < 60) return `${m}m ${secs % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

/** After "Worked for 18s": what a slow plain answer waited on ("" = nothing worth a word). */
export function slowWords(slow: SlowStart | undefined): string {
  if (!slow) return ''
  return slow.on === 'thinking' ? ` · Thought for ${formatDuration(slow.ms)}` : ` · Waited ${formatDuration(slow.ms)} for the model to start`
}

/** The step-group timer: "13.4s" under a minute, then "2m 5s". */
export function formatSeconds(ms: number): string {
  const s = Math.max(0, ms) / 1000
  if (s < 60) return `${(Math.floor(s * 10) / 10).toFixed(1)}s`
  return formatDuration(ms)
}

/** The live line's clock: "0s", "32s", "1m 40s", "1h 2m". */
export function formatElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000))
  if (secs < 60) return `${secs}s`
  const m = Math.floor(secs / 60)
  if (m < 60) return `${m}m ${secs % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

/** A step's time in a step list: whole seconds, so its clock stops on the number it showed. "0.4s" for a quick one. */
export function formatStepTime(ms: number, running = false): string {
  return !running && ms < 1000 ? formatSeconds(ms) : formatElapsed(ms)
}
