/**
 * A Dot's live caption and work summary share the first row of the reply.
 */
import { visiblyRunning } from './auto-compact'
import { lastTurnItems, quietShort, quietWho } from './live-status'
import { shownBySentence } from './markdown-blocks'
import type { ActivityRow } from './chat-activity'
import type { ChatRow } from './virtual-rows'
import { guessRowHeight } from './row-height'
import { isTurnStart, lastTurnStart, waitingApproval } from './timeline'
import type { Chat, TimelineItem, ToolStep } from '../types'
import { holdWorkingLine, WORKING_LINE_MIN_MS, type HeldWorkingLine } from './working-line'

/** A dot's reply is drawn as a bubble only once it has words to read (Markdown holds an unfinished word back): never an empty grey bubble. */
export function dotReplyShown(item: TimelineItem): boolean {
  if (item.kind !== 'text') return true
  return !!(item.done ? item.text : shownBySentence(item.text)).trim()
}

export interface DotWorkingLine {
  label: string
  /** The step it is on, if any. */
  step: ToolStep | undefined
  /** Its answer is being written: the bot types. */
  typing: boolean
  /** The model went quiet: the bot stops moving. */
  quiet: boolean
  /** The row above it is the user's message: an answer's gap, not a step's. */
  afterUser: boolean
}

export function dotWorking(chat: Chat): DotWorkingLine | null {
  // A quiet compact in the background is not work the user should see.
  if (!visiblyRunning(chat) || waitingApproval(chat)) return null
  const turn = lastTurnItems(chat)
  // A checkpoint or a message steered into a reply can land below it while it is still growing.
  const tail = turn.findLast((item) => item.kind !== 'changes' && !(item.kind === 'user' && item.steer))
  const quiet = !!chat.waiting
  // The answer itself is on screen and growing: it is the indicator now. After a finished
  // part only real work (thinking, a tool call being written) brings the line back, as in Code chats.
  if (!quiet && tail?.kind === 'text' && dotReplyShown(tail)) {
    if (!tail.done) return null
    if (chat.activity?.thinkingSince === undefined && !chat.activity?.writing) return null
  }
  const step = tail?.kind === 'tools' ? tail.steps.findLast((item) => item.status === 'running') : undefined
  const typing = turn.some((item) => item.kind === 'text' && !item.done && item.text.trim())
  const planning = lastTurnStart(chat)?.plan || chat.monitor?.plan?.some((s) => s.status === 'in_progress')
  const label = quiet ? quietShort(chat.waiting!, quietWho(chat.brain))
    : step ? step.title
    // No separate "Typing…" step: the line keeps saying what it does until a sentence lands.
    : planning ? 'Planning the next steps'
    : chat.activity?.thinkingSince !== undefined ? 'Mulling it over'
    : 'Working on it'
  // Dots draw no step rows: the row above is the last message or card that is drawn.
  const above = turn.findLast((item) => item.kind !== 'tools' && dotReplyShown(item))
  return { label, step: quiet ? undefined : step, typing, quiet, afterUser: above?.kind === 'user' }
}

/** The line the user saw, and since when. */
export type HeldDotLine = HeldWorkingLine<DotWorkingLine>

/** Each working line stays at least this long once shown (a quick web search flashed). */
export const DOT_LINE_MIN_MS = WORKING_LINE_MIN_MS

const sameLine = (a: DotWorkingLine, b: DotWorkingLine): boolean =>
  a.label === b.label && a.step?.id === b.step?.id && a.typing === b.typing && a.quiet === b.quiet && a.afterUser === b.afterUser

/**
 * What the working line shows now. A line stays at least DOT_LINE_MIN_MS: a step that ends sooner, or a gap between
 * steps, keeps the line and only its words change when that time is up (never a pop in and out). The turn's end
 * takes it away at once. `wakeAt`: look again then. Pure.
 */
export function holdDotLine(prev: HeldDotLine | null, next: DotWorkingLine | null, running: boolean, now: number, min = DOT_LINE_MIN_MS): { held: HeldDotLine | null; wakeAt?: number } {
  if (!running) return { held: null }
  return holdWorkingLine(prev, next, now, (line) => line.label, sameLine, { min })
}

/**
 * A Dot folds only tools. Reserve the summary row from the start, keyed to
 * the turn, so finishing a step or receiving more prose cannot move a message.
 * Even a very long reply stays one row when it finishes.
 */
export function dotRows(items: readonly TimelineItem[], floor: number, running: boolean): ActivityRow<ChatRow>[] {
  const rows: ActivityRow<ChatRow>[] = []
  const row = (item: TimelineItem, index: number): ChatRow =>
    ({ key: item.id, index, item, guess: guessRowHeight(item), partIndex: 0, lastPart: true })
  for (let from = floor; from < items.length;) {
    const start = items[from]!
    const body = isTurnStart(start) ? from + 1 : from
    if (body > from) rows.push(row(start, from))
    const slot = rows.length
    const folded: TimelineItem[] = []
    const foldedAt: number[] = []
    let worked: ChatRow | undefined
    let i = body
    for (; i < items.length && !isTurnStart(items[i]!); i++) {
      const item = items[i]!
      // Pi sends its final error just before turn-done. Paint it with the
      // folded summary and enabled Retry button, never beside a live spinner.
      if (item.kind === 'error' && running && i === items.length - 1) continue
      if (item.kind === 'tools') {
        folded.push(item)
        foldedAt.push(i)
      } else if (item.kind === 'worked') worked = row(item, i)
      else if (dotReplyShown(item)) rows.push(row(item, i))
    }
    const key = 'dot-work:' + start.id
    if (!worked && running && i === items.length) worked = row({ kind: 'worked', id: key, ms: 0 }, -1)
    if (worked) rows.splice(slot, 0, { ...worked, key, folded, foldedAt })
    from = i
  }
  return rows
}
