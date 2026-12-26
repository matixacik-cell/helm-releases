/**
 * What waits for the next new-task composer: text + attachments (the Repo Wiki's
 * "Ask about this page"), and optionally an intent chip (Sites / Automation) and
 * the automation fill-in sentence. The composer takes it once, on mount (or at
 * once if a new-task composer is already open); the user still presses Send themselves.
 */
import type { AutomationSentence, ComposerIntent } from '../lib/intent'

export type { ComposerIntent }

export interface ComposerPrefill {
  text: string
  attachments: string[]
  /** The accent chip at the start of the box; adds one hidden line to the message. */
  intent?: ComposerIntent
  /** Automation intent: the "runs every [interval] to [work]" sentence (blanks may be empty). */
  sentence?: AutomationSentence
  /** Sites intent: show the template gallery above the box. */
  gallery?: boolean
}

let pending: ComposerPrefill | null = null
let clearTimer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<(p: ComposerPrefill) => void>()

export function setComposerPrefill(p: ComposerPrefill): void {
  pending = p
  if (clearTimer) clearTimeout(clearTimer)
  clearTimer = null
  // A new-task composer already on screen takes it now (its key may not change).
  for (const l of [...listeners]) l(p)
}

/**
 * The new-task composer's prefill. It stays available for a moment after the
 * first take, so a composer that mounts twice while the view settles (project
 * switch) still gets it; then it is gone.
 */
export function takeComposerPrefill(): ComposerPrefill | null {
  const p = pending
  if (p && !clearTimer) {
    clearTimer = setTimeout(() => {
      pending = null
      clearTimer = null
    }, 1500)
  }
  return p
}

/** Is a prefill waiting (without taking it)? The new-task view then skips its entrance fade. */
export function peekComposerPrefill(): ComposerPrefill | null {
  return pending
}

/** A mounted new-task composer hears prefills set while it is open. */
export function onComposerPrefill(fn: (p: ComposerPrefill) => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
