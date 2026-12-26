/**
 * Keys for the DevTools protocol's Input.dispatchKeyEvent: the AI's key names (browser/keys.ts
 * parseKey: "Enter", "Meta+A") and a viewer's real key presses ("a", "Backspace") both become the
 * DOM key, its code and the Windows virtual key code Chromium needs to act on it (Enter submits,
 * Backspace deletes, arrows move).
 */
import { parseKey } from '../../main/browser/keys'
import { MOD } from '@shared/dot-screen'

export interface CdpKey {
  key: string
  code: string
  keyCode: number
  /** What it types (none for Tab, arrows, shortcuts). */
  text?: string
  modifiers: number
}

const NAMED: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  Up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  Down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  Left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  Right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 }
}

const MOD_BITS: Record<string, number> = { shift: MOD.shift, control: MOD.ctrl, alt: MOD.alt, meta: MOD.meta }

/** One printable character's key, code and virtual key code. */
function charKey(ch: string, modifiers: number): CdpKey {
  const upper = ch.toUpperCase()
  if (/^[a-z]$/i.test(ch)) return { key: ch, code: `Key${upper}`, keyCode: upper.charCodeAt(0), modifiers }
  if (/^[0-9]$/.test(ch)) return { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), modifiers }
  return { key: ch, code: '', keyCode: 0, modifiers }
}

/**
 * The dots computer is Linux: shortcuts there use Ctrl. A Mac's ⌘A / ⌘C / ⌘Z are sent as Ctrl, so
 * they do what the user meant.
 */
export function linuxShortcut(modifiers: number, key: string): number {
  if (!(modifiers & MOD.meta) || key.length !== 1) return modifiers
  return (modifiers & ~MOD.meta) | MOD.ctrl
}

/** The AI's key name ("Enter", "Shift+Tab", "Meta+A", "a"), or null for a name nobody knows. */
export function aiKey(name: string): CdpKey | null {
  const p = parseKey(name)
  if (!p) return null
  const modifiers = p.modifiers.reduce((m, x) => m | (MOD_BITS[x] ?? 0), 0)
  const named = NAMED[p.keyCode]
  if (named) {
    const { text, ...rest } = named
    return { ...rest, ...(text && p.char !== null ? { text } : {}), modifiers }
  }
  if (/^F\d+$/.test(p.keyCode)) return { key: p.keyCode, code: p.keyCode, keyCode: 111 + Number(p.keyCode.slice(1)), modifiers }
  const k = charKey(p.char ?? p.keyCode.toLowerCase(), modifiers)
  return p.char !== null ? { ...k, key: p.char, text: p.char } : k
}

/** A viewer's key press (the DOM's own `key` and `code`, as the user's Mac's browser reported them). */
export function viewerKey(key: string, code: string | undefined, text: string | undefined, mods: number): CdpKey {
  const modifiers = linuxShortcut(mods, key)
  const named = NAMED[key]
  if (named) {
    const { text: typed, ...rest } = named
    return { ...rest, code: code || named.code, ...(typed && !(modifiers & (MOD.ctrl | MOD.meta | MOD.alt)) ? { text: typed } : {}), modifiers }
  }
  const k = charKey(key, modifiers)
  const types = key.length === 1 && !(modifiers & (MOD.ctrl | MOD.meta | MOD.alt))
  return { ...k, code: code || k.code, ...(types ? { text: text || key } : {}) }
}
