/**
 * What a chat row must not forget when it scrolls off and is taken out of the page:
 * its measured height, what the user opened, whether it already played its entrance.
 * Outside the chat list (the task monitor, a saved page) these act like plain React state.
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { TimelineItem } from '../types'

export interface RowMemory {
  /** Measured height of each row, by row key. */
  px: Map<string, number>
  /** The item each height was measured for: a row that changed while away may have grown. */
  of: Map<string, TimelineItem>
  /** What the user opened or changed in rows. A height is only true together with the folds it was measured with. */
  ui: Map<string, unknown>
  scroll?: { top: number; users: number; cleared: string | undefined }
}

const remembered = new Map<string, RowMemory>()
const KEEP_CHATS = 24

/** Kept across a chat switch, so coming back to a chat has an exact scrollbar and the same things open. */
export function rowMemoryFor(chatId: string): RowMemory {
  const hit = remembered.get(chatId) ?? { px: new Map(), of: new Map(), ui: new Map() }
  remembered.delete(chatId)
  remembered.set(chatId, hit)
  if (remembered.size > KEEP_CHATS) remembered.delete(remembered.keys().next().value as string)
  return hit
}

export interface RowView {
  shownAt: number
  /** Rows that were already in the chat when it opened: they just show. */
  openRows: ReadonlySet<string>
  /** Entrances already played (row key + slot). */
  played: Set<string>
  /** See RowMemory.ui. */
  ui: Map<string, unknown>
  /** This row must stay in the page, even off screen (the user is editing it, say). */
  keep: (key: string, on: boolean) => void
}

export const RowViewContext = createContext<RowView | null>(null)
export const RowKeyContext = createContext('')

/**
 * Should this just-mounted part play its entrance? Only the first time, and only if it arrived
 * while the user was watching: a row coming back from off screen, or an old one seen for the first time, just shows.
 */
export function useFresh(slot = ''): boolean {
  const view = useContext(RowViewContext)
  const key = useContext(RowKeyContext)
  return useState(() => {
    if (!view) return true
    const id = `${key}:${slot}`
    if (view.played.has(id)) return false
    view.played.add(id)
    return !view.openRows.has(key) && performance.now() - view.shownAt > 400
  })[0]
}

/** useState whose value comes back when the row scrolls away and returns. `name` is unique within its row. */
export function useRowState<T>(name: string, initial: T): [T, (next: T) => void] {
  const view = useContext(RowViewContext)
  const key = useContext(RowKeyContext)
  const id = `${key}:${name}`
  const [value, setValue] = useState<T>(() => (view?.ui.has(id) ? (view.ui.get(id) as T) : initial))
  const set = useCallback(
    (next: T) => {
      view?.ui.set(id, next)
      setValue(next)
    },
    [view, id]
  )
  return [value, set]
}

/** While `active`, this row stays in the page: for state that cannot simply be put back (a half-written edit). */
export function useKeepRow(active: boolean): void {
  const view = useContext(RowViewContext)
  const key = useContext(RowKeyContext)
  useEffect(() => {
    if (!active || !view) return
    view.keep(key, true)
    return () => view.keep(key, false)
  }, [active, view, key])
}
