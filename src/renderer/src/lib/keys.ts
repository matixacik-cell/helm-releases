/**
 * Shortcut labels and the "command" key per platform. Shortcuts are written
 * Mac-style in the code ('⌘,', '⌘Enter', '⇧Tab'); on Windows they are shown as
 * 'Ctrl+,', 'Ctrl+Enter', 'Shift+Tab'.
 */
import { isWin } from './platform'

/** The main modifier's name: '⌘' on Mac, 'Ctrl' on Windows. */
export const modKey = (): string => (isWin() ? 'Ctrl' : '⌘')

const WIN_NAMES: Record<string, string> = { '⌘': 'Ctrl', '⇧': 'Shift', '⌥': 'Alt', '⌃': 'Ctrl' }

/** '⌘,' -> 'Ctrl+,' on Windows ('⌘,' on Mac). Works inside longer text too: 'Paste (⌘V)'. */
export function shortcut(mac: string): string {
  if (!isWin()) return mac
  // A run of modifier symbols followed by a key (letter, word like Enter/Tab, or one symbol).
  return mac.replace(/([⌘⇧⌥⌃]+)\s?(Enter|Tab|Return|Backspace|Delete|Esc|[A-Za-z0-9]|\[\s*\]|[^\s⌘⇧⌥⌃)])/g, (_m, mods: string, key: string) => {
    const names = [...mods].map((c) => WIN_NAMES[c] ?? c)
    // Ctrl first, like Windows writes it (Ctrl+Shift+N).
    names.sort((a, b) => (a === 'Ctrl' ? -1 : b === 'Ctrl' ? 1 : 0))
    return `${[...new Set(names)].join('+')}+${key}`
  })
}

/** A shortcut as the workspace look writes it: '⌘N' -> '⌘+N' ('Ctrl+N' on Windows). */
export const keyHint = (mac: string): string => (isWin() ? shortcut(mac) : mac.replace(/^([⌘⇧⌥⌃]+)/, '$1+'))

/** Key caps for Settings > Keyboard shortcuts / menus: ['⌘', ','] -> ['Ctrl', ','] on Windows. */
export function keyCaps(keys: readonly string[]): string[] {
  return isWin() ? keys.map((k) => WIN_NAMES[k] ?? k) : [...keys]
}

/** The platform's "command" modifier is held (⌘ on Mac, Ctrl on Windows). */
export function modHeld(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isWin() ? e.ctrlKey : e.metaKey
}

/** Closes transient controls when the window changes location. */
export const NAVIGATE_EVENT = 'helm:app-navigating'
