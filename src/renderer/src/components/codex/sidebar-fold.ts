/**
 * The workspace look's sidebar folds in one movement: the sidebar, the main panel's left and top edge and the drag
 * edge all follow one number, --sidebar-open (1 shown, 0 folded), which only moves while `data-sidebar-moving` is on
 * the shell (workspace.css). A drag of the width changes other numbers, so it is never slowed down, and pressing
 * again mid-way turns the number around from where it is.
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'

/** Longer than the movement itself (300 ms in workspace.css), so it is never cut short. */
const MOVING_MS = 360
/** The chat column's gap to the panel on each side. */
const COLUMN_GAP = 21

/** True while the sidebar folds or unfolds. Only his own fold moves: a page that brings or hides the list does not. */
export function useSidebarFold(shell: RefObject<HTMLElement | null>, open: boolean, enabled: boolean): boolean {
  const [fold, setFold] = useState({ open, moving: false, turn: 0 })
  // While rendering, so the first frame with the new state already knows that it moves.
  if (fold.open !== open) setFold({ open, moving: enabled, turn: fold.turn + 1 })
  const moving = fold.moving && enabled
  useLayoutEffect(() => {
    if (moving && shell.current) return holdColumns(shell.current, open)
  }, [moving, fold.turn])
  useEffect(() => {
    if (!moving) return
    const t = window.setTimeout(() => setFold((f) => ({ ...f, moving: false })), MOVING_MS)
    return () => window.clearTimeout(t)
  }, [moving, fold.turn])
  return moving
}

/** Chat text that will wrap differently takes its last width at once, so it wraps one time and not on every frame. */
function holdColumns(shell: HTMLElement, open: boolean): () => void {
  const sidebar = shell.querySelector<HTMLElement>('[data-sidebar-fold]')
  const area = shell.querySelector<HTMLElement>('[data-chat-area]')
  const list = sidebar?.firstElementChild as HTMLElement | null | undefined
  if (!sidebar || !list || !area?.offsetWidth) return () => {}
  const now = area.offsetWidth
  const last = now + sidebar.offsetWidth - (open ? list.offsetWidth : 0)
  const held = [...area.querySelectorAll<HTMLElement>('[data-chat-scroller]')].flatMap((box) => {
    const column = box.firstElementChild as HTMLElement | null
    if (!column) return []
    const most = parseFloat(getComputedStyle(column).maxWidth) || Infinity
    const width = Math.min(most, (box.offsetWidth * last) / now - 2 * COLUMN_GAP)
    return Math.abs(width - column.offsetWidth) < 1 ? [] : [{ box, width, most, gutter: (box.offsetWidth - box.clientWidth) / 2 }]
  })
  for (const { box, width, most, gutter } of held) {
    box.style.setProperty('--held-width', `${width}px`)
    box.style.setProperty('--held-most', `${Math.min(most, 99_999)}px`)
    box.style.setProperty('--held-gap', `${COLUMN_GAP - gutter}px`)
    box.dataset.columnHeld = ''
  }
  return () => {
    for (const { box } of held) {
      delete box.dataset.columnHeld
      for (const name of ['--held-width', '--held-most', '--held-gap']) box.style.removeProperty(name)
    }
  }
}

/** For what is slow to resize (the terminal): the sidebar is on its way, wait until it is there. */
export const sidebarMoving = (): boolean => !!document.querySelector('[data-sidebar-moving]')
