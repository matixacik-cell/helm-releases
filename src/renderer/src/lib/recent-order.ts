/**
 * The user's own order of "Recent tasks" (drag a chat to the top or the middle).
 *
 * It is a list of chat ids, top first, and nothing else: no chat record is read into it or changed
 * by it. The list is only a wish on top of today's order (newest first):
 *  - a chat the user placed keeps its place among the other placed ones,
 *  - a chat that is not in the list (a new one) sits above them, newest first,
 *  - an id whose chat is gone is skipped,
 *  - no list, or one that is not a list of ids, gives today's order unchanged.
 */

export type DropEdge = 'before' | 'after'

/** A saved value as a list of ids: only strings, each once. Anything else is no order at all. */
export function cleanOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const id of value) if (typeof id === 'string' && id) seen.add(id)
  return [...seen]
}

/** `chats` come in today's order; the ones the user placed follow the user's order, under the ones the user never
* placed. */
export function applyOrder<T extends { id: string }>(chats: readonly T[], order: readonly string[] | undefined): T[] {
  if (!order?.length) return [...chats]
  const place = new Map(order.map((id, i) => [id, i]))
  const placed = chats.filter((c) => place.has(c.id)).sort((a, b) => place.get(a.id)! - place.get(b.id)!)
  if (!placed.length) return [...chats]
  return [...chats.filter((c) => !place.has(c.id)), ...placed]
}

/**
 * The list after `id` was dropped on `target`'s upper or lower half. `ids` is the whole list as it is
 * shown now, so the result places every chat of today (the order then holds whatever is added later
 * on top). Null when the drop changes nothing or names a chat that is not in the list.
 */
export function moveInOrder(ids: readonly string[], id: string, target: string, edge: DropEdge): string[] | null {
  if (id === target || !ids.includes(id) || !ids.includes(target)) return null
  const rest = ids.filter((x) => x !== id)
  const at = rest.indexOf(target) + (edge === 'after' ? 1 : 0)
  const next = [...rest.slice(0, at), id, ...rest.slice(at)]
  return next.every((x, i) => x === ids[i]) ? null : next
}

/** Which half of a row the pointer is on. */
export const edgeAt = (clientY: number, row: { top: number; height: number }): DropEdge => (clientY < row.top + row.height / 2 ? 'before' : 'after')
