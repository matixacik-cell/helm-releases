/**
 * The Automations page's data: one snapshot of main's AutomationsState, shared by
 * the page and the sidebar group (no React context needed). The real app fills it
 * from `window.helm.automations`; screenshot scenarios set it directly.
 */
import { useSyncExternalStore } from 'react'
import type { AutomationsApi, AutomationsState } from '@shared/automations'

let snapshot: AutomationsState | null = null
const listeners = new Set<() => void>()

export function setAutomationsSnapshot(next: AutomationsState | null): void {
  // A dot's schedules belong to the dot (its Schedules page and chat), never to this page.
  const dots = new Set(next?.automations.filter((a) => a.dot).map((a) => a.id) ?? [])
  snapshot = next && dots.size ? { ...next, automations: next.automations.filter((a) => !dots.has(a.id)), runs: next.runs.filter((r) => !dots.has(r.automationId)) } : next
  for (const l of listeners) l()
}

export function useAutomations(): AutomationsState | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => snapshot
  )
}

let override: AutomationsApi | null = null
/** Screenshot scenarios: a pretend API (nothing reaches main). */
export function setAutomationsApi(api: AutomationsApi | null): void {
  override = api
}

/** The API, or null where there is none (unit tests). */
export function automationsApi(): AutomationsApi | null {
  if (override) return override
  const h = (globalThis as { helm?: { automations?: AutomationsApi } }).helm
  return h?.automations ?? null
}

/** Strip Electron's "Error invoking remote method ..." prefix. */
export function plainError(e: unknown, fallback = 'Something went wrong.'): string {
  return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : fallback
}
