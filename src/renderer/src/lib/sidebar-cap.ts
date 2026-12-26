/**
 * "Show more" in the sidebar.
 * Recent tasks shows the newest 10, a workspace 5; each "Show more" reveals 15
 * more. Pinned chats sit on top and do not count. Chats that matter (selected,
 * running, waiting for the user, unread) always show, in their normal place, even
 * past the cap. Pure: the sidebar and the tests share it.
 */
export const RECENT_CAP = 10
export const WORKSPACE_CAP = 5
export const SHOW_MORE_STEP = 15

export interface CapRow<T> {
  item: T
  /** 0 = always in the list; n = shown once "Show more" was pressed n times. */
  chunk: number
  /** Shown whatever the cap (pinned, or it matters right now). */
  keep: boolean
}

export interface Capped<T> {
  rows: CapRow<T>[]
  /** How many "Show more" presses reveal everything. */
  chunks: number
}

export function capRows<T>(items: readonly T[], opts: { base: number; step?: number; pinned: (t: T) => boolean; keep: (t: T) => boolean }): Capped<T> {
  const step = opts.step ?? SHOW_MORE_STEP
  let n = 0
  let chunks = 0
  const rows = items.map((item) => {
    if (opts.pinned(item)) return { item, chunk: 0, keep: true }
    const i = n++
    const chunk = i < opts.base ? 0 : 1 + Math.floor((i - opts.base) / step)
    chunks = Math.max(chunks, chunk)
    return { item, chunk, keep: chunk === 0 || opts.keep(item) }
  })
  return { rows, chunks }
}

/** The rows on screen after `opened` presses of "Show more". */
export function visibleRows<T>(c: Capped<T>, opened: number): T[] {
  return c.rows.filter((r) => r.keep || r.chunk <= opened).map((r) => r.item)
}

/** How many are still tucked away (the muted count on "Show more"). */
export function hiddenCount<T>(c: Capped<T>, opened: number): number {
  return c.rows.filter((r) => !r.keep && r.chunk > opened).length
}

/** Per list (Recent tasks, each workspace): how many times "Show more" was pressed. Memory only: a restart starts folded. */
const opened = new Map<string, number>()
export const openedOf = (list: string): number => opened.get(list) ?? 0
export const setOpened = (list: string, n: number): void => void (n > 0 ? opened.set(list, n) : opened.delete(list))

/**
 * "Fill the space":
 * how many sidebar rows Recent tasks may use in `availablePx`. Everything fits = no
 * limit (Infinity). Otherwise one row is kept for "Show more", so it is the last row
 * right above the bottom nav. Never fewer than `min` chat rows (a tiny window scrolls).
 */
export function fillSlots(availablePx: number, rowPx: number, totalRows: number, min = 3): number {
  if (!(rowPx > 0)) return Math.max(min, RECENT_CAP)
  const fit = Math.floor(Math.max(0, availablePx) / rowPx)
  if (totalRows <= fit) return Infinity
  return Math.max(min, fit - 1)
}

/**
 * Recent tasks in "fill the space" mode: `slots` rows on screen. Pinned chats and the ones that matter (`keep`)
 * always show and take their slots first; plain chats fill what is left, newest first,
 * in their normal order; the rest come 15 at a time with Show more.
 */
export function fillCap<T>(items: readonly T[], opts: { slots: number; step?: number; pinned: (t: T) => boolean; keep: (t: T) => boolean }): Capped<T> {
  const step = opts.step ?? SHOW_MORE_STEP
  const must = (t: T) => opts.pinned(t) || opts.keep(t)
  let room = opts.slots - items.filter(must).length
  let full = false
  let k = 0
  let chunks = 0
  const rows = items.map((item) => {
    if (must(item)) return { item, chunk: 0, keep: true }
    if (!full && room >= 1) {
      room--
      return { item, chunk: 0, keep: true }
    }
    full = true
    const chunk = 1 + Math.floor(k++ / step)
    chunks = Math.max(chunks, chunk)
    return { item, chunk, keep: false }
  })
  return { rows, chunks }
}
