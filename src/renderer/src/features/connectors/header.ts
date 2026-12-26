/**
 * What the Extensions header (fm/helm-skill-market's page shell) tells the Connectors tab while that
 * tab is showing: the search text, the Installed toggle, Refresh and Add connector. One tiny store,
 * so the shell's buttons and this tab stay apart:
 *
 *   const h = useConnectorsHeader()          // { query, installed }
 *   setConnectorsQuery(text)                 // the header's search field
 *   setConnectorsInstalled(on)               // the Installed button (pressed = on)
 *   requestConnectorsRefresh()               // the refresh icon
 *   requestAddConnector()                    // the blue "Add connector" button (opens Add custom)
 */
import { useSyncExternalStore } from 'react'

interface HeaderState {
  query: string
  installed: boolean
  /** Bumped by each press; the tab acts on a change. */
  refresh: number
  add: number
}

let state: HeaderState = { query: '', installed: false, refresh: 0, add: 0 }
const listeners = new Set<() => void>()
const set = (next: Partial<HeaderState>) => {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

export const setConnectorsQuery = (query: string) => set({ query })
export const setConnectorsInstalled = (installed: boolean) => set({ installed })
export const requestConnectorsRefresh = () => set({ refresh: state.refresh + 1 })
export const requestAddConnector = () => set({ add: state.add + 1 })

export function useConnectorsHeader(): HeaderState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state
  )
}
