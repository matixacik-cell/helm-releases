/**
 * The Terminal panel's own little state: open or not, and its height (kept between
 * launches). ⌘J / Ctrl+J, the header's bottom-panel button and the app-wide
 * `helm:toggle-terminal` event all go through `toggleTerminal()`.
 */
import { useSyncExternalStore } from 'react'

const KEY = 'helm.terminal.v1'
export const TERMINAL_MIN = 120
export const TERMINAL_DEFAULT = 260

interface TermUi {
  open: boolean
  height: number
}

function load(): TermUi {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<TermUi> | null
    return { open: false, height: typeof v?.height === 'number' && v.height >= TERMINAL_MIN ? v.height : TERMINAL_DEFAULT }
  } catch {
    return { open: false, height: TERMINAL_DEFAULT }
  }
}

let state: TermUi = load()
const listeners = new Set<() => void>()

function set(patch: Partial<TermUi>): void {
  state = { ...state, ...patch }
  try {
    localStorage.setItem(KEY, JSON.stringify({ height: state.height }))
  } catch {
    // private window
  }
  for (const l of listeners) l()
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useTerminalUi(): TermUi {
  return useSyncExternalStore(subscribe, () => state)
}

export function terminalOpen(): boolean {
  return state.open
}

export function setTerminalOpen(open: boolean): void {
  if (state.open !== open) set({ open })
}

export function toggleTerminal(): void {
  set({ open: !state.open })
}

export function setTerminalHeight(height: number): void {
  set({ height: Math.round(Math.max(TERMINAL_MIN, height)) })
}

/** Screenshots: open at a given height without touching the saved one. */
export function presetTerminal(open: boolean, height?: number): void {
  state = { open, height: height ?? state.height }
  for (const l of listeners) l()
}
