/**
 * How big Helm's window is: it opens at 1320 x 800 in the middle of the
 * display the pointer is on, never goes below 720 x 540, and comes back at the size and place it was left.
 * Pure rules plus one small file, `<userData>/window.json`; the wiring to Electron's window is `rememberWindow`.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { BrowserWindow } from 'electron'

export const DEFAULT_WINDOW = { width: 1320, height: 800 }
export const MIN_WINDOW = { width: 720, height: 540 }
/** How long after the last move or resize the size is saved. */
const SAVE_AFTER_MS = 400

/**
 * Which default a saved size belongs to. A file from another edition is ignored once, so every install opens at the
 * default above the first time; from then on the user's own size is kept. Raise it only when the default itself
 * changes.
 */
export const WINDOW_EDITION = 1

export interface Rect { x: number; y: number; width: number; height: number }
export interface SavedWindow extends Rect { maximized: boolean }

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** The size the user left, or null: nothing saved, unreadable, or saved under an older default. */
export function parseSavedWindow(text: string | null): SavedWindow | null {
  if (!text) return null
  try {
    const v = JSON.parse(text) as Partial<SavedWindow> & { edition?: unknown } | null
    if (!v || v.edition !== WINDOW_EDITION || !num(v.x) || !num(v.y) || !num(v.width) || !num(v.height)) return null
    return {
      x: Math.round(v.x),
      y: Math.round(v.y),
      width: Math.max(MIN_WINDOW.width, Math.round(v.width)),
      height: Math.max(MIN_WINDOW.height, Math.round(v.height)),
      maximized: v.maximized === true
    }
  } catch {
    return null
  }
}

/** A window kept whole inside a display (it shrinks only when the display is smaller). */
export function fitWindow(want: Rect, area: Rect): Rect {
  const width = Math.min(want.width, area.width)
  const height = Math.min(want.height, area.height)
  return {
    x: Math.min(Math.max(want.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(want.y, area.y), area.y + area.height - height),
    width,
    height
  }
}

/** The first window's place: where the user left it, else the default size centred. */
export function firstWindow(saved: SavedWindow | null, area: Rect): Rect {
  if (saved) return fitWindow({ x: saved.x, y: saved.y, width: saved.width, height: saved.height }, area)
  const { width, height } = fitWindow({ x: area.x, y: area.y, ...DEFAULT_WINDOW }, area)
  return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height }
}

/** The smallest window: MIN_WINDOW, or the whole display when that is smaller still. */
export function minimumWindow(area: Rect): { width: number; height: number } {
  return { width: Math.min(MIN_WINDOW.width, area.width), height: Math.min(MIN_WINDOW.height, area.height) }
}

export function readSavedWindow(file: string): SavedWindow | null {
  try {
    return parseSavedWindow(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function writeSavedWindow(file: string, w: SavedWindow): void {
  try {
    writeFileSync(`${file}.tmp`, JSON.stringify({ edition: WINDOW_EDITION, ...w }))
    renameSync(`${file}.tmp`, file)
  } catch {
    // A size that cannot be saved is not worth a message: the next start uses the last one.
  }
}

/** Save the window's size and place shortly after it changes, and at once when it hides or closes. */
export function rememberWindow(win: BrowserWindow, file: string): void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const save = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return
    writeSavedWindow(file, { ...win.getNormalBounds(), maximized: win.isMaximized() })
  }
  const soon = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(save, SAVE_AFTER_MS)
  }
  win.on('resize', soon)
  win.on('move', soon)
  win.on('maximize', soon)
  win.on('unmaximize', soon)
  // Only a change still waiting is written here: opening and closing Helm untouched saves nothing.
  win.on('close', () => { if (timer) save() })
}
