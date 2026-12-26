/**
 * The workspace look's sidebar can be dragged wider or narrower by its edge.
 * The strip counts in: the panel is 232 to 420 pt wide, 280 at first, and starts 4 pt in from the window; the
 * page beside it always keeps 320. Dragged to less than half its minimum it folds away. The width is remembered;
 * the Settings list (208 to 420, 248 at first) is not.
 */
import { useSyncExternalStore } from 'react'

export type SidebarKind = 'tasks' | 'settings'
export const SIDEBAR_LIMITS = {
  tasks: { min: 232, max: 420, first: 280 },
  settings: { min: 208, max: 420, first: 248 }
} as const
/** The gap between the window's edge and the panel. */
export const SHELL_GAP = 4
/** The page beside the sidebar never gets narrower than this. */
export const PAGE_MIN = 320
const KEY = 'helm.workspace.sidebarWidth'

/** The width shown in a window this wide. */
export function fitSidebar(kind: SidebarKind, width: number, windowWidth: number): number {
  const { min, max } = SIDEBAR_LIMITS[kind]
  return Math.round(Math.max(min, Math.min(width, max, windowWidth - 2 * SHELL_GAP - PAGE_MIN)))
}

/** Dragged this far in, the sidebar folds away instead of stopping at its minimum. */
export const foldsAway = (kind: SidebarKind, width: number): boolean => width < SIDEBAR_LIMITS[kind].min / 2

function load(): number {
  const { min, max, first } = SIDEBAR_LIMITS.tasks
  try {
    const n = Number(window.localStorage.getItem(KEY))
    return Number.isInteger(n) && n >= min && n <= max ? n : first
  } catch {
    return first
  }
}

const now: Record<SidebarKind, number | null> = { tasks: null, settings: null }
const listeners = new Set<() => void>()

export const sidebarWidth = (kind: SidebarKind): number => (now[kind] ??= kind === 'tasks' ? load() : SIDEBAR_LIMITS.settings.first)

export function setSidebarWidth(kind: SidebarKind, width: number): void {
  const { min, max } = SIDEBAR_LIMITS[kind]
  now[kind] = Math.round(Math.max(min, Math.min(width, max)))
  if (kind === 'tasks') {
    try {
      window.localStorage.setItem(KEY, String(now.tasks))
    } catch {
      // Not remembered this time: the sidebar still has the new width.
    }
  }
  for (const l of listeners) l()
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const useSidebarWidth = (kind: SidebarKind): number => useSyncExternalStore(subscribe, () => sidebarWidth(kind))
