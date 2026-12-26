/**
 * The brain's plan as a checklist: folds `todos` events (Claude's TaskCreate /
 * TaskUpdate, Pi's helm-plan) into `Chat.monitor.plan`.
 */
import type { TodoItem } from '@shared/engine'
import type { PlanItem } from './types'

/**
 * - replace: the whole plan (Pi). Items keep their timestamps when the id and text match.
 * - merge: add or update by id (Claude). A plan whose items are all done starts over
 *   when a brand-new item arrives (a new task in the same chat), so old plans never pile up.
 */
export function applyTodos(plan: readonly PlanItem[] | undefined, mode: 'replace' | 'merge', items: readonly TodoItem[], now: number): PlanItem[] {
  const old = plan ?? []
  const byId = new Map(old.map((p) => [p.id, p]))
  if (mode === 'replace') {
    return items
      .filter((i) => i.status !== 'removed' && (i.text ?? '').trim())
      .map((i) => stamp(byId.get(i.id)?.text === i.text ? byId.get(i.id) : undefined, { id: i.id, text: i.text!.trim(), status: i.status === 'removed' ? 'pending' : (i.status ?? 'pending') }, now))
  }
  const finished = old.length > 0 && old.every((p) => p.status === 'done')
  const fresh = items.some((i) => !byId.has(i.id) && i.status !== 'removed')
  let out: PlanItem[] = finished && fresh ? [] : [...old]
  for (const i of items) {
    const at = out.findIndex((p) => p.id === i.id)
    if (i.status === 'removed') {
      if (at >= 0) out = out.filter((_, k) => k !== at)
      continue
    }
    if (at >= 0) {
      const prev = out[at]!
      out[at] = stamp(prev, { ...prev, ...(i.text?.trim() ? { text: i.text.trim() } : {}), ...(i.status ? { status: i.status } : {}) }, now)
    } else if (i.text?.trim()) {
      out.push(stamp(undefined, { id: i.id, text: i.text.trim(), status: i.status ?? 'pending' }, now))
    }
  }
  return out
}

/** Keep / set startedAt + doneAt as the status moves. */
function stamp(prev: PlanItem | undefined, next: PlanItem, now: number): PlanItem {
  const out: PlanItem = { id: next.id, text: next.text, status: next.status }
  const startedAt = prev?.startedAt ?? (next.status !== 'pending' ? now : undefined)
  if (startedAt !== undefined && next.status !== 'pending') out.startedAt = startedAt
  if (next.status === 'done') out.doneAt = prev?.status === 'done' && prev.doneAt !== undefined ? prev.doneAt : now
  return out
}

export function planProgress(plan: readonly PlanItem[]): { done: number; total: number } {
  return { done: plan.filter((p) => p.status === 'done').length, total: plan.length }
}
