import type { Chat, TimelineItem, ToolStep } from '../types'
import { isSubagentGroup, isTurnStart } from './timeline'

/** Empty deltas, including a goal's hidden verdict, have no line to hand off to yet. */
export function visibleActivityItem(item: TimelineItem): boolean {
  return item.kind !== 'text' || !!item.text.trim()
}

type WritingActivity = NonNullable<NonNullable<Chat['activity']>['writing']>

type CodeTurnActivity =
  | { kind: 'step'; step: ToolStep }
  | { kind: 'writing'; writing: WritingActivity }
  | { kind: 'answer' }
  | { kind: 'thinking'; lastToolEnd: number }

/** Project the shared timeline and streaming activity onto the chat's one live caption. */
export function codeTurnActivity(chat: Chat, floor: number): CodeTurnActivity {
  let lastWork: TimelineItem | undefined
  let lastToolEnd = 0
  for (let i = chat.timeline.length - 1; i >= floor; i--) {
    const item = chat.timeline[i]!
    if (isTurnStart(item)) break
    if (item.kind === 'tools') {
      lastWork ??= item
      const step = item.steps.findLast((step) => step.status === 'running')
      if (step) return { kind: 'step', step }
      for (const finished of item.steps) lastToolEnd = Math.max(lastToolEnd, finished.endedAt ?? 0)
    } else if (item.kind === 'text' && visibleActivityItem(item)) {
      lastWork ??= item
    }
  }
  const writing = chat.activity?.writing
  // An isolated argument fragment without a file or line count is usually followed by the tool itself.
  if (writing && (writing.file || writing.lines > 1)) return { kind: 'writing', writing }
  if (lastWork?.kind === 'text' && (!lastWork.done || chat.activity?.thinkingSince === undefined)) return { kind: 'answer' }
  return { kind: 'thinking', lastToolEnd }
}

/** Kinds a finished turn folds under "Worked for" (Codex): its notes and its steps. Cards stay out. */
const FOLDS = new Set<TimelineItem['kind']>(['text', 'tools'])

interface FoldableRow {
  key: string
  index: number
  item: TimelineItem
  partIndex: number
}

export type ActivityRow<R extends FoldableRow> = R & {
  /** "Worked for": what the turn did before its answer, folded under this row. */
  folded?: readonly TimelineItem[]
  /** Where the folded items sit in the timeline (find in chat). */
  foldedAt?: readonly number[]
  /** The reply row (Copy, Branch) goes under this row, for the turn that ended at this item id. */
  replyFor?: string
}

// Code keeps its live caption outside the list. Dots use dotRows instead.
export function compactLiveTurn<R extends FoldableRow>(rows: readonly R[], revealItem: string | null): R[] {
  const head = Math.max(0, rows.findLastIndex((row) => isTurnStart(row.item)))
  return rows.filter(({ item }, i) => i < head || item.id === revealItem || item.kind !== 'tools' || isSubagentGroup(item.steps))
}

/** Present adjacent groups as one list without changing stored step IDs or times. */
export function joinAdjacentTools(items: readonly TimelineItem[]): TimelineItem[] {
  const joined: TimelineItem[] = []
  for (const item of items) {
    const prior = joined.at(-1)
    if (item.kind === 'tools' && prior?.kind === 'tools') {
      joined[joined.length - 1] = { ...prior, steps: [...prior.steps, ...item.steps] }
    } else joined.push(item)
  }
  return joined
}

/**
 * Codex's finished turn: "Worked for 1m 1s ›" right above the final answer, with the notes and
 * steps before that answer folded under it. Turns without a "Worked for" (running, stopped,
 * failed) and turns with no answer stay as they are. `ends` = the items a turn ended at.
 *
 * `watched` = the first items of turns that ran while this view was open. The user read their notes as they came, so
 * ending such a turn takes none of them away and puts nothing above them: "Worked for" takes
 * the live line's place under the answer. The chat opens in Codex's shape the next time.
 */
export function foldFinishedTurns<R extends FoldableRow>(rows: readonly R[], ends: ReadonlySet<string>, watched?: ReadonlySet<string>): ActivityRow<R>[] {
  const out: ActivityRow<R>[] = []
  let from = 0
  while (from < rows.length) {
    let to = from + 1
    while (to < rows.length && !isTurnStart(rows[to]!.item)) to++
    const turn = rows.slice(from, to)
    out.push(...(watched?.has(turn[0]!.item.id) ? settleTurn(turn, ends) : foldTurn(turn, ends)))
    from = to
  }
  return out
}

/** A turn the user watched: its text stays in place, its steps go under "Worked for", or under the text when it was cut
* short. */
function settleTurn<R extends FoldableRow>(turn: readonly R[], ends: ReadonlySet<string>): ActivityRow<R>[] {
  const steps = turn.filter((r) => r.item.kind === 'tools' && !isSubagentGroup(r.item.steps))
  const rest: ActivityRow<R>[] = turn.filter((r) => !steps.includes(r))
  const worked = rest.findIndex((r) => r.item.kind === 'worked')
  if (worked >= 0) {
    const workedId = rest[worked]!.item.id
    rest[worked] = { ...rest[worked]!, folded: steps.map((r) => r.item), foldedAt: steps.map((r) => r.index) }
    if (ends.has(workedId)) rest[rest.length - 1] = { ...rest.at(-1)!, replyFor: workedId }
    return rest
  }
  const lastText = rest.findLastIndex((r) => r.item.kind === 'text')
  if (lastText < 0) return [...turn]
  return [...rest.slice(0, lastText + 1), ...steps, ...rest.slice(lastText + 1)]
}

function foldTurn<R extends FoldableRow>(turn: readonly R[], ends: ReadonlySet<string>): ActivityRow<R>[] {
  const worked = turn.findIndex((r) => r.item.kind === 'worked')
  let answer = -1
  for (let i = turn.length - 1; i >= 0; i--) {
    if (turn[i]!.item.kind === 'text') {
      answer = turn.findIndex((r) => r.item === turn[i]!.item)
      break
    }
  }
  if (worked < 0) return [...turn]
  const answerItem = turn[answer]?.item
  const head = isTurnStart(turn[0]!.item) ? 1 : 0
  const folded: TimelineItem[] = []
  const foldedAt: number[] = []
  const kept: ActivityRow<R>[] = []
  for (let i = 0; i < turn.length; i++) {
    const r = turn[i]!
    if (i === (answer < 0 ? worked : answer)) kept.push({ ...turn[worked]!, folded, foldedAt })
    if (i === worked) continue
    const agent = r.item.kind === 'tools' && isSubagentGroup(r.item.steps)
    if (!agent && i >= head && r.item !== answerItem && FOLDS.has(r.item.kind)) {
      if (r.partIndex === 0) {
        folded.push(r.item)
        foldedAt.push(r.index)
      }
      continue
    }
    kept.push(r)
  }
  // The turn ended at "Worked for": its reply row now goes under the last row still shown.
  const workedId = turn[worked]!.item.id
  if (ends.has(workedId)) {
    const last = kept.at(-1)!
    kept[kept.length - 1] = { ...last, replyFor: workedId }
  }
  return kept
}
