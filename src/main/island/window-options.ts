/**
 * The island window's options, in one pure place so they are unit-tested
 * (window-options.test.ts). Why each one matters on the user's Mac:
 *
 * - Level `status` (NSStatusWindowLevel, 25): one above the menu bar (24), so the pill
 *   sits over it and wraps the notch, and BELOW pop-up menus (101), so a menu the user opens
 *   is never covered. Not `screen-saver` (1000): macOS treats windows at screen-saver
 *   level like a screen saver and hid the pointer over the island.
 * - Mac `panel` + `setVisibleOnAllWorkspaces(..., { visibleOnFullScreen })`: on every
 *   Space and over full-screen apps; `skipTransformProcessType` keeps the Dock icon steady.
 * - Never takes focus (`focusable: false`, shown with showInactive), no shadow, transparent,
 *   not in the Dock / app switcher / Mission Control.
 * - `backgroundThrottling: false`: the island's page always draws at the display's rate.
 */
import { showOnAllDesktops } from '../overlay-window'
import type { BrowserWindowConstructorOptions } from 'electron'
import type { Rect } from '@shared/island'

/** NSStatusWindowLevel: above the menu bar, below pop-up menus. */
export const ISLAND_LEVEL = 'status' as const

export function islandWindowOptions(p: {
  platform: NodeJS.Platform
  bounds: Rect
  preload: string
  offscreen: boolean
  offscreenScale: number
}): BrowserWindowConstructorOptions {
  const mac = p.platform === 'darwin'
  return {
    ...p.bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    enableLargerThanScreen: true,
    acceptFirstMouse: true,
    title: 'Tinihero Island',
    ...(mac ? { type: 'panel', hiddenInMissionControl: true, roundedCorners: false } : { type: 'toolbar' }),
    webPreferences: {
      preload: p.preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: p.offscreen ? (p.offscreenScale !== 1 ? { deviceScaleFactor: p.offscreenScale } : true) : false,
      backgroundThrottling: false
    }
  }
}

/** The calls made right after the window exists (recorded by the unit test through a fake window). */
export interface IslandWindowLike {
  setAlwaysOnTop(flag: boolean, level: typeof ISLAND_LEVEL): void
  setVisibleOnAllWorkspaces(visible: boolean, options: { visibleOnFullScreen: boolean; skipTransformProcessType: boolean }): void
  setIgnoreMouseEvents(ignore: boolean, options: { forward: boolean }): void
}

export function setUpIslandWindow(win: IslandWindowLike, platform: NodeJS.Platform): void {
  win.setAlwaysOnTop(true, ISLAND_LEVEL)
  showOnAllDesktops(win, platform)
  // Clicks go through until the pointer is over the visible pill (mouse moves are forwarded).
  win.setIgnoreMouseEvents(true, { forward: true })
}
