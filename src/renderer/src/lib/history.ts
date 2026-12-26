/** Back/forward through the chats the user opened, like a browser. */
export interface NavHistory {
  stack: string[]
  index: number
}

export const EMPTY_HISTORY: NavHistory = { stack: [], index: -1 }

export function visit(h: NavHistory, id: string): NavHistory {
  if (h.stack[h.index] === id) return h
  const stack = [...h.stack.slice(0, h.index + 1), id].slice(-50)
  return { stack, index: stack.length - 1 }
}

export const canGoBack = (h: NavHistory) => h.index > 0
export const canGoForward = (h: NavHistory) => h.index < h.stack.length - 1

export function go(h: NavHistory, delta: -1 | 1): NavHistory {
  const index = Math.min(h.stack.length - 1, Math.max(0, h.index + delta))
  return index === h.index ? h : { ...h, index }
}

export const current = (h: NavHistory): string | undefined => h.stack[h.index]

/** Drop a deleted chat from history. */
export function forget(h: NavHistory, id: string): NavHistory {
  const stack = h.stack.filter((x) => x !== id)
  const kept = h.stack.slice(0, h.index + 1).filter((x) => x !== id).length
  return { stack, index: stack.length === 0 ? -1 : Math.min(stack.length - 1, Math.max(0, kept - 1)) }
}
