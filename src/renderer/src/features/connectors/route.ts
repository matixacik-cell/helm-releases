/**
 * Which tab Extensions shows. One tiny shared store, so /mcp, /connectors,
 * /skills, the composer's "Manage connectors…" and Settings' pointer can open the right one.
 * The Skills page keeps its tab here (`useExtensionsTab`); everyone else calls `useOpenExtensions`.
 */
import { useCallback, useSyncExternalStore } from 'react'
import { useOpenPage } from '../open'
import { setExtensionsInstalled } from '../skills/header-state'

export type ExtensionsTab = 'skills' | 'mcp' | 'plugins'
/** Skills and MCP each have two views. */
export type ConnectorsView = 'yours' | 'browse'

let tab: ExtensionsTab = 'skills'
let view: ConnectorsView | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function setExtensionsTab(next: ExtensionsTab, nextView?: ConnectorsView): void {
  tab = next
  if (nextView) view = nextView
  emit()
}

/** The Skills page's tab, kept across visits. */
export function useExtensionsTab(): [ExtensionsTab, (t: ExtensionsTab) => void] {
  const current = useSyncExternalStore(subscribe, () => tab)
  return [current, setExtensionsTab]
}

/** A view the MCP tab was asked to show (consumed once). */
export function takeRequestedView(): ConnectorsView | null {
  const v = view
  view = null
  return v
}

export function useRequestedView(): ConnectorsView | null {
  return useSyncExternalStore(subscribe, () => view)
}

/** Open the Skills page on a tab (and Skills or MCP on Yours or Browse). */
export function useOpenExtensions(): (tab: ExtensionsTab, view?: ConnectorsView) => void {
  const open = useOpenPage()
  return useCallback(
    (t, v) => {
      if (t === 'skills') {
        setExtensionsTab(t)
        if (v) setExtensionsInstalled(t, v === 'yours')
      } else setExtensionsTab(t, v)
      open('skills')
    },
    [open]
  )
}
