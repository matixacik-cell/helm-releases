export interface SavedDotChat {
  /** The chat's JSON with an empty timeline as its last field. */
  head: string
  parts: string[]
}

const CHUNK_ITEMS = 32
export const LONG_DOT_TIMELINE = 128

const cached = new WeakMap<object, { items: readonly object[]; json: string }>()

/** Timeline updates preserve existing item objects. Only encode pieces whose items changed. */
export function packDotChat<T extends { timeline: readonly object[] }>(chat: T): SavedDotChat {
  const { timeline, ...head } = chat
  const parts: string[] = []
  for (let at = 0; at < timeline.length; at += CHUNK_ITEMS) {
    const first = timeline[at]!
    const end = Math.min(at + CHUNK_ITEMS, timeline.length)
    const before = cached.get(first)
    if (before?.items.length === end - at && before.items.every((item, i) => timeline[at + i] === item)) {
      parts.push(before.json)
      continue
    }
    const items = timeline.slice(at, end)
    const json = JSON.stringify(items)
    cached.set(first, { items, json })
    parts.push(json)
  }
  return { head: JSON.stringify({ ...head, timeline: [] }), parts }
}
