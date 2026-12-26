import { useSyncExternalStore } from 'react'
import { HELPER_APP_NAME, type ComputerSetupState } from '@shared/computer'

let current: ComputerSetupState = { phase: 'idle' }
const subs = new Set<() => void>()

// Listen even when no chat is mounted (a first Live request can create the chat).
export function listenForSetup() {
  if (typeof window === 'undefined') return
  return window.helm?.computer?.onSetup?.(s => {
    current = s
    for (const f of subs) f()
  })
}

function subscribe(f: () => void) {
  subs.add(f)
  return () => { subs.delete(f) }
}

export function useComputerSetup() {
  return useSyncExternalStore(subscribe, () => current, () => current)
}

export function startSetup(): void {
  void window.helm?.computer?.setup().catch(() => undefined)
}

export function cancelSetup(): void {
  void window.helm?.computer?.setupCancel().catch(() => undefined)
}

export const setupRunning = (s: ComputerSetupState) => s.phase === 'waiting'

/** Said once more only to people who had allowed the helper under its old name. */
export const RENAMED_WHY = "Tinihero's helper has a new name, so your Mac needs your OK once more."

export function setupStepText(s: ComputerSetupState): string {
  const pane = s.step === 'screen' ? 'Screen Recording' : 'Accessibility'
  return `Turn on ${HELPER_APP_NAME} in ${pane}.`
}
