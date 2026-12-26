/**
 * Which OS Helm's window runs on, for the few things that differ in the UI:
 * shortcut labels (⌘ on Mac, Ctrl on Windows), the title bar (traffic lights
 * on the left vs Windows caption buttons on the right), fonts and app names
 * (Finder vs Explorer). Set once at boot from `AppInfo.platform` (shots can
 * fake 'win32' on a Mac with HELM_FAKE_PLATFORM); also mirrored on <html> as
 * `data-platform` so CSS can adapt.
 */

let current: string = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? 'win32' : 'darwin'

export function setPlatform(p: string): void {
  current = p || current
  if (typeof document !== 'undefined') document.documentElement.dataset.platform = current
}

export function platform(): string {
  return current
}

export const isWin = (): boolean => current === 'win32'
export const isMac = (): boolean => current === 'darwin'

/** This computer, as the dots and settings name it: "This Mac" / "This PC". */
export const thisComputer = (): string => (isWin() ? 'This PC' : 'This Mac')

/** The file manager's name: "Finder" / "Explorer". */
export const fileManager = (): string => (isWin() ? 'Explorer' : 'Finder')

/** Width Windows' own caption buttons (minimise, maximise, close) take at the top right. */
export const CAPTION_W = 138
