/**
 * Edit and resend + Branch from here, the renderer side: which turns go, which
 * file changes are put back, where the brain's session is cut, and the timeline
 * a branch starts with. Pure functions (tested in rewind.test.ts).
 */
import type { FileChange, TurnMark } from '@shared/engine'
import { cutFor, summaryNote, type Cut, type SummaryLine } from '@shared/rewind'
import type { UndoPlan } from '@shared/ipc'
import type { Chat, TimelineItem } from '../types'

type UserItem = Extract<TimelineItem, { kind: 'user' }>

/** A message that started a turn (a message steered into a running turn with ⌘Enter did not). */
export const isTurnStart = (i: TimelineItem): i is UserItem => i.kind === 'user' && !i.steer

/** Each user turn's mark, oldest first; marks from an older epoch are useless (undefined). */
export function turnMarks(chat: Chat): (TurnMark | undefined)[] {
  const epoch = chat.epoch ?? 0
  return chat.timeline
    .filter(isTurnStart)
    .map((u) => ((u.epoch ?? 0) === epoch ? u.mark : undefined))
}

export interface RewindPlan {
  /** The message being edited. */
  item: UserItem
  /** Where it sits in the timeline. */
  index: number
  /** Turns kept before it. */
  keep: number
  /** Later messages (the user's and the brain's) that will disappear, not counting the edited one. */
  laterTurns: number
  /** Turn ids whose file changes must be put back, newest first. */
  undoTurns: string[]
  cut: Cut
}

export function planRewind(chat: Chat, userItemId: string): RewindPlan | null {
  const index = chat.timeline.findIndex((i) => i.id === userItemId && isTurnStart(i))
  if (index < 0) return null
  const item = chat.timeline[index] as UserItem
  const keep = chat.timeline.slice(0, index).filter(isTurnStart).length
  const dropped = chat.timeline.slice(index)
  const laterTurns = dropped.filter(isTurnStart).length - 1
  const undoTurns = dropped
    .filter((i) => i.kind === 'changes' && i.saved && i.files.length > 0 && !i.undone)
    .map((i) => i.id)
    .reverse()
  return { item, index, keep, laterTurns, undoTurns, cut: cutFor(chat.brain, turnMarks(chat), keep, !!chat.sessionId) }
}

/**
 * The files a rewind will put back, from each turn's Undo plan (newest turn first).
 * The newest turn that touched a file decides: if it can restore the file, the older
 * turns can too once it has; if it must keep the file (changed since), so must they.
 */
export function mergeUndoPlans(plans: readonly UndoPlan[]): { restore: FileChange[]; kept: FileChange[] } {
  const seen = new Set<string>()
  const restore: FileChange[] = []
  const kept: FileChange[] = []
  for (const plan of plans) {
    for (const f of plan.restore) if (!seen.has(f.path)) (seen.add(f.path), restore.push(f))
    for (const f of plan.skip) if (!seen.has(f.path)) (seen.add(f.path), kept.push(f))
  }
  return { restore, kept }
}

/** The text a summary fallback tells the brain about these timeline items. */
export function summaryLines(items: readonly TimelineItem[]): SummaryLine[] {
  const out: SummaryLine[] = []
  for (const i of items) {
    if (i.kind === 'user') out.push({ who: 'user', text: i.text })
    else if (i.kind === 'text' && i.text.trim()) out.push({ who: 'assistant', text: i.text })
    else if (i.kind === 'plan') out.push({ who: 'assistant', text: `(plan) ${i.text}` })
  }
  return out
}

/** Summary note for a cut that could not be made exactly ('' when there is nothing to tell). */
export function fallbackNote(cut: Cut, kept: readonly TimelineItem[], reason: 'edit' | 'branch'): string | undefined {
  if (cut.kind !== 'summary') return undefined
  return summaryNote(summaryLines(kept), reason) || undefined
}

/** Ids of the items that end a turn (after them goes the reply action row). */
export function turnEndIds(chat: Chat): Set<string> {
  const ends = new Set<string>()
  const t = chat.timeline
  for (let i = 0; i < t.length; i++) {
    const item = t[i]!
    const next = t[i + 1]
    const last = i === t.length - 1
    if (isTurnStart(item)) continue
    if ((next && isTurnStart(next)) || (last && !chat.running)) {
      // A turn's answer: only when the brain said or did something after the user's message.
      ends.add(item.id)
    }
  }
  return ends
}

/** The items a branch starts with: everything up to and including `endItemId`, minus Undo cards and old approvals. */
export function branchItems(chat: Chat, endItemId: string): { items: TimelineItem[]; keep: number } | null {
  const end = chat.timeline.findIndex((i) => i.id === endItemId)
  if (end < 0) return null
  const slice = chat.timeline.slice(0, end + 1)
  return {
    // Changes cards point at the other chat's save points, and old approval cards cannot be answered.
    items: slice.filter((i) => i.kind !== 'changes' && i.kind !== 'approval').map((i) => (i.kind === 'plan' && i.state === 'open' ? { ...i, state: 'revised' as const } : i)),
    keep: slice.filter(isTurnStart).length
  }
}

/** The text a reply's Copy / Branch acts on: the turn's assistant text, in order. */
export function turnText(chat: Chat, endItemId: string): string {
  const end = chat.timeline.findIndex((i) => i.id === endItemId)
  let start = end
  while (start > 0 && !isTurnStart(chat.timeline[start - 1]!)) start--
  return chat.timeline
    .slice(start, end + 1)
    .map((i) => (i.kind === 'text' ? i.text : i.kind === 'plan' ? i.text : ''))
    .filter(Boolean)
    .join('\n\n')
}

/** The model its server said answered this turn (its last reply that named one), or undefined. */
export function turnServedBy(chat: Chat, endItemId: string): string | undefined {
  const end = chat.timeline.findIndex((i) => i.id === endItemId)
  for (let i = end; i >= 0; i--) {
    const item = chat.timeline[i]!
    if (item.kind === 'text' && item.servedBy) return item.servedBy
    if (isTurnStart(item)) return undefined
  }
  return undefined
}
