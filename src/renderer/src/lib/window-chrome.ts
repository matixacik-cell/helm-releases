/**
 * Windows-only window chrome helpers (no-ops on Mac):
 * - syncTitleBar: Windows draws its own caption buttons (minimise, maximise,
 *   close) over the top-right corner, on a transparent overlay; their symbols
 *   take the theme's colour.
 * - drawBadge: Windows has no Dock badge; the taskbar button gets a small
 *   overlay icon instead, drawn here (a red circle with the count).
 */
import { isWin } from './platform'

function token(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

/** Normalise any CSS color to #rrggbb (Electron's overlay wants a plain color). */
function toHex(color: string): string {
  const c = document.createElement('canvas').getContext('2d')
  if (!c) return color
  c.fillStyle = color
  return c.fillStyle
}

export function syncTitleBar(): void {
  if (!isWin()) return
  // Transparent: the window's edge, the inset card's corner (or Mica) show through; only the symbols are painted.
  const color = '#00000000'
  const symbolColor = toHex(token('--color-fg2', '#c7c8c9'))
  void window.helm.app.setTitleBar?.({ color, symbolColor }).catch(() => undefined)
}

/** A 32x32 PNG (data: URL) with the count, for the taskbar button's overlay icon. */
export function drawBadge(count: number): string | undefined {
  try {
    const size = 32
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const g = canvas.getContext('2d')
    if (!g) return undefined
    g.fillStyle = token('--color-red', '#e5484d')
    g.beginPath()
    g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2)
    g.fill()
    const text = count > 99 ? '99+' : String(count)
    g.fillStyle = '#ffffff'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.font = `600 ${text.length > 2 ? 12 : text.length > 1 ? 16 : 20}px "Segoe UI Variable Text", "Segoe UI", sans-serif`
    g.fillText(text, size / 2, size / 2 + 1)
    return canvas.toDataURL('image/png')
  } catch {
    return undefined
  }
}
