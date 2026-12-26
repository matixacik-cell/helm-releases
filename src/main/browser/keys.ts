/**
 * Turns a key name from the AI ("Enter", "ArrowDown", "Meta+A", "Shift+Tab", "a")
 * into an Electron keyboard event. Returns null for names we do not know.
 */
type Modifier = 'shift' | 'control' | 'alt' | 'meta'

export interface ParsedKey {
  /** Electron accelerator-style key code, e.g. "Enter", "Down", "A". */
  keyCode: string
  modifiers: Modifier[]
  /** Character to send as a `char` event (makes Enter submit forms, letters type), or null. */
  char: string | null
}

const MODIFIERS: Record<string, Modifier> = {
  shift: 'shift',
  ctrl: 'control',
  control: 'control',
  alt: 'alt',
  option: 'alt',
  meta: 'meta',
  cmd: 'meta',
  command: 'meta'
}

const NAMED: Record<string, { keyCode: string; char: string | null }> = {
  enter: { keyCode: 'Enter', char: '\r' },
  return: { keyCode: 'Enter', char: '\r' },
  tab: { keyCode: 'Tab', char: null },
  escape: { keyCode: 'Escape', char: null },
  esc: { keyCode: 'Escape', char: null },
  backspace: { keyCode: 'Backspace', char: null },
  delete: { keyCode: 'Delete', char: null },
  space: { keyCode: 'Space', char: ' ' },
  arrowup: { keyCode: 'Up', char: null },
  arrowdown: { keyCode: 'Down', char: null },
  arrowleft: { keyCode: 'Left', char: null },
  arrowright: { keyCode: 'Right', char: null },
  up: { keyCode: 'Up', char: null },
  down: { keyCode: 'Down', char: null },
  left: { keyCode: 'Left', char: null },
  right: { keyCode: 'Right', char: null },
  home: { keyCode: 'Home', char: null },
  end: { keyCode: 'End', char: null },
  pageup: { keyCode: 'PageUp', char: null },
  pagedown: { keyCode: 'PageDown', char: null }
}

export function parseKey(input: string): ParsedKey | null {
  const raw = input.trim()
  if (!raw) return null
  // "+" alone is the plus key; "Meta++" is meta + plus.
  const parts = raw === '+' ? ['+'] : raw.endsWith('++') ? [...raw.slice(0, -2).split('+'), '+'] : raw.split('+')
  const keyName = parts.pop() ?? ''
  const modifiers: Modifier[] = []
  for (const p of parts) {
    const m = MODIFIERS[p.trim().toLowerCase()]
    if (!m) return null
    if (!modifiers.includes(m)) modifiers.push(m)
  }
  const named = NAMED[keyName.trim().toLowerCase()]
  if (named) return { keyCode: named.keyCode, modifiers, char: modifiers.some((m) => m !== 'shift') ? null : named.char }
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(keyName)) return { keyCode: keyName.toUpperCase(), modifiers, char: null }
  if ([...keyName].length === 1) {
    const typesText = !modifiers.some((m) => m !== 'shift')
    return { keyCode: keyName.length === 1 && /[a-z]/i.test(keyName) ? keyName.toUpperCase() : keyName, modifiers, char: typesText ? keyName : null }
  }
  return null
}
