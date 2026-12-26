/**
 * Edit-and-resend and "Branch from here": where to cut a conversation.
 *
 * Every turn reports a TurnMark (engine-specific). To keep the first `keep`
 * turns of a chat and drop the rest, each engine needs a different mark:
 * - Claude resumes AT a message: the `after` mark of the last kept turn.
 *   Keeping nothing = a fresh session.
 * - Pi forks BEFORE a user message: the `before` mark of the first dropped turn.
 *   Dropping nothing = a plain copy.
 * When the needed mark is missing (a turn that never reached the brain, a brain
 * switch, an old chat) the cut cannot be made exactly; Helm then starts a fresh
 * session and tells the brain a short summary of the kept history.
 *
 * Pure, no Node or DOM imports.
 */
import type { BrainId, CutPoint, TurnMark } from './engine'

export type Cut =
  /** Start from the old session, cut here (a new session). */
  | { kind: 'cut'; at: CutPoint }
  /** Nothing to keep: a brand new session. */
  | { kind: 'fresh' }
  /** The exact cut is not possible: fresh session + a summary of the kept turns. */
  | { kind: 'summary' }

/**
 * @param marks one entry per user turn of the chat, oldest first (undefined = no usable mark)
 * @param keep how many turns to keep (0..marks.length)
 */
export function cutFor(brain: BrainId, marks: readonly (TurnMark | undefined)[], keep: number, hasSession: boolean): Cut {
  const n = marks.length
  const k = Math.max(0, Math.min(keep, n))
  if (k === 0) return { kind: 'fresh' }
  if (!hasSession) return { kind: 'summary' }
  if (brain === 'claude') {
    const after = marks[k - 1]?.after
    return after ? { kind: 'cut', at: { after } } : { kind: 'summary' }
  }
  if (k === n) return { kind: 'cut', at: {} }
  const before = marks[k]?.before
  return before ? { kind: 'cut', at: { before } } : { kind: 'summary' }
}

export interface SummaryLine {
  who: 'user' | 'assistant'
  text: string
}

/** The words every summary note carries (a switch of AI then adds no second recap: src/shared/handoff.ts). */
export const SUMMARY_MARK = 'Here is a short summary of what was said before'

/**
 * The note a fresh session gets when the exact cut was not possible: the last
 * messages of the kept history, each cut short. Kept small on purpose (lean context).
 */
export function summaryNote(lines: readonly SummaryLine[], reason: 'edit' | 'branch', maxLines = 12, maxChars = 400): string {
  const picked = lines.filter((l) => l.text.trim()).slice(-maxLines)
  if (picked.length === 0) return ''
  const body = picked
    .map((l) => {
      const t = l.text.replace(/\s+/g, ' ').trim()
      const cut = t.length > maxChars ? `${t.slice(0, maxChars - 1).trimEnd()}…` : t
      return `- ${l.who === 'user' ? 'User' : 'You'}: ${cut}`
    })
    .join('\n')
  const why =
    reason === 'edit'
      ? 'The user edited an earlier message, so this conversation starts again from there.'
      : 'The user branched this chat from an earlier one.'
  return `(Note from Tinihero: ${why} ${SUMMARY_MARK}, oldest first:\n${body}\nCarry on from there.)`
}
