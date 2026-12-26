/**
 * The Extensions header's shared state, so the Connectors tab (features/connectors/ConnectorsTab.tsx) can use
 * the same header as Skills: the search text, whether Installed is pressed, and the refresh / Add clicks.
 *   const q = useExtensionsQuery(); const installed = useExtensionsInstalled()
 *   useExtensionsAction('mcp', 'add', () => openAddConnector())
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { ExtensionsTab } from '../connectors/route'

type Action = 'add' | 'refresh'
let query = ''
let installed: Record<Exclude<ExtensionsTab, 'plugins'>, boolean> = { skills: false, mcp: false }
const listeners = new Set<() => void>()
const actions = new Set<{ tab: ExtensionsTab; action: Action; run: () => void }>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function setExtensionsQuery(q: string): void {
  query = q
  emit()
}
export function useExtensionsQuery(): string {
  return useSyncExternalStore(subscribe, () => query)
}

export function setExtensionsInstalled(tab: keyof typeof installed, on: boolean): void {
  installed = { ...installed, [tab]: on }
  emit()
}
export function useExtensionsInstalled(tab: keyof typeof installed): boolean {
  return useSyncExternalStore(subscribe, () => installed[tab])
}

/** The header's refresh icon or Add button was clicked on this tab. */
export function useExtensionsAction(tab: ExtensionsTab, action: Action, run: () => void): void {
  useEffect(() => {
    const entry = { tab, action, run }
    actions.add(entry)
    return () => {
      actions.delete(entry)
    }
  }, [tab, action, run])
}
export function runExtensionsAction(tab: ExtensionsTab, action: Action): boolean {
  let ran = false
  for (const a of actions) if (a.tab === tab && a.action === action) (a.run(), (ran = true))
  return ran
}
