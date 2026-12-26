/**
 * xterm colors from Helm's theme tokens (background = the main panel, text = fg),
 * with an ANSI palette tuned for dark and for light. Re-read whenever the
 * appearance changes so the terminal always matches.
 */
import type { ITheme } from '@xterm/xterm'

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function luminance(color: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(color)
  if (!m?.[1]) return 0
  const n = parseInt(m[1], 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

const DARK_ANSI = {
  black: '#2b2c2f',
  red: '#ec6a64',
  green: '#7c95bf',
  yellow: '#e2b85a',
  blue: '#6f9fe6',
  magenta: '#c08ae0',
  cyan: '#63c1c7',
  white: '#c8c9cc',
  brightBlack: '#6b6e72',
  brightRed: '#f48d87',
  brightGreen: '#98aed3',
  brightYellow: '#efcb7a',
  brightBlue: '#94b9f0',
  brightMagenta: '#d3a9ec',
  brightCyan: '#89d5da',
  brightWhite: '#ebecee'
}

const LIGHT_ANSI = {
  black: '#1f2022',
  red: '#c8322c',
  green: '#2f4c7d',
  yellow: '#9a6a00',
  blue: '#2a5fc0',
  magenta: '#8a3fb5',
  cyan: '#13808a',
  white: '#8a8c90',
  brightBlack: '#5d5f63',
  brightRed: '#d9473f',
  brightGreen: '#3c5b91',
  brightYellow: '#b07c00',
  brightBlue: '#3a71d4',
  brightMagenta: '#9c52c6',
  brightCyan: '#1993a0',
  brightWhite: '#3a3b3e'
}

export function terminalTheme(): ITheme {
  const bg = cssVar('--color-app') || '#191a1b'
  const fg = cssVar('--color-fg') || '#f6f6f7'
  const light = luminance(bg) > 0.5
  return {
    background: bg,
    foreground: fg,
    cursor: fg,
    cursorAccent: bg,
    selectionBackground: light ? 'rgba(0, 0, 0, 0.16)' : 'rgba(255, 255, 255, 0.2)',
    selectionInactiveBackground: light ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.1)',
    scrollbarSliderBackground: light ? 'rgba(0, 0, 0, 0.14)' : 'rgba(255, 255, 255, 0.14)',
    scrollbarSliderHoverBackground: light ? 'rgba(0, 0, 0, 0.24)' : 'rgba(255, 255, 255, 0.24)',
    scrollbarSliderActiveBackground: light ? 'rgba(0, 0, 0, 0.3)' : 'rgba(255, 255, 255, 0.3)',
    ...(light ? LIGHT_ANSI : DARK_ANSI)
  }
}

/** A real font name for xterm (it measures glyphs, so no `ui-monospace`). */
export function terminalFont(windows: boolean): string {
  return windows ? '"Cascadia Mono", "Cascadia Code", Consolas, monospace' : '"SF Mono", Menlo, Monaco, monospace'
}
