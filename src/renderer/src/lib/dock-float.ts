/**
 * Is the dock floating outside the window right now (src/main/dock-window.ts decides: not full
 * screen, room on the left, a view published)? While it is, the window has no dock gutter.
 */
import { useSyncExternalStore } from 'react'
import type { DockHostApi } from '@shared/dock-float'

declare global {
  interface Window {
    helmDock?: DockHostApi
  }
}

let floating = false
const listeners = new Set<() => void>()
let wired = false

function wire(): void {
  if (wired || typeof window === 'undefined' || !window.helmDock) return
  wired = true
  window.helmDock.onMode((on) => {
    floating = on
    for (const l of listeners) l()
  })
}

export function useDockFloating(): boolean {
  wire()
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => floating
  )
}
