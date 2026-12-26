/** The model menu's search: words in any order, spaces and dashes forgiven ("glm5.4", "deep seek"). Pure. */
const SEPARATORS = /[\s\-_/:()~]+/

/** 0 = no match, 1 = every word is somewhere in the text, 2 = every word starts one ("mini" finds MiniMax before Gemini). */
export function matchModel(query: string, text: string): 0 | 1 | 2 {
  const words = query.toLowerCase().split(/\s+/).map((w) => w.split(SEPARATORS).join('')).filter(Boolean)
  if (!words.length) return 0
  const parts = text.toLowerCase().split(SEPARATORS).filter(Boolean)
  const all = parts.join('')
  if (!words.every((w) => all.includes(w))) return 0
  const starts = parts.map((_, i) => parts.slice(i).join(''))
  return words.every((w) => starts.some((s) => s.startsWith(w))) ? 2 : 1
}

/** The items that match, best first, their own order kept otherwise. */
export function searchModels<T>(query: string, items: readonly T[], text: (item: T) => string): T[] {
  const hits = items.map((item) => ({ item, rank: matchModel(query, text(item)) }))
  return [2, 1].flatMap((rank) => hits.filter((h) => h.rank === rank).map((h) => h.item))
}
