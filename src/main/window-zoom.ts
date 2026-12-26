/**
 * Zooming the whole window: ⌘+ / ⌘- (Ctrl on Windows) go half a zoom level
 * at a time, at most three levels either way, ⌘0 is actual size; a held key counts once. The Mac's View menu has the
 * same three. The browser panel is its own page: with the focus in it, the menu zooms that page instead.
 */
import { Menu, webContents, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { EDITION } from '@shared/edition'

export type ZoomStep = 'in' | 'out' | 'reset'
export const ZOOM_STEP = 0.5
export const ZOOM_LIMIT = 3

export function nextZoomLevel(level: number, step: ZoomStep): number {
  if (step === 'reset') return 0
  return Math.max(-ZOOM_LIMIT, Math.min(ZOOM_LIMIT, level + (step === 'in' ? ZOOM_STEP : -ZOOM_STEP)))
}

interface ZoomKey { type: string; key: string; code: string; meta: boolean; control: boolean; alt: boolean; isComposing?: boolean }

export function zoomKey(input: ZoomKey, mac: boolean): ZoomStep | null {
  if (input.type !== 'keyDown' || input.isComposing || input.alt || input.meta !== mac || input.control === mac) return null
  if (input.key === '0' || input.code === 'Digit0' || input.code === 'Numpad0') return 'reset'
  if (input.key === '-' || input.code === 'Minus' || input.code === 'NumpadSubtract') return 'out'
  if (input.key === '+' || input.key === '=' || input.code === 'Equal' || input.code === 'NumpadAdd') return 'in'
  return null
}

const zoom = (page: WebContents, step: ZoomStep): void => page.setZoomLevel(nextZoomLevel(page.getZoomLevel(), step))

export function zoomKeys(win: BrowserWindow): void {
  win.webContents.on('before-input-event', (e, input) => {
    const step = zoomKey(input, process.platform === 'darwin')
    if (!step) return
    e.preventDefault()
    if (!input.isAutoRepeat) zoom(win.webContents, step)
  })
}

/** The Mac's menu bar: Electron's standard one, with the zoom lines above in View. */
export function macMenu(main: () => BrowserWindow | null): Menu {
  const item = (label: string, accelerator: string, step: ZoomStep): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => {
      const page = webContents.getFocusedWebContents() ?? main()?.webContents
      if (page && !page.isDestroyed()) zoom(page, step)
    }
  })
  return Menu.buildFromTemplate([
    // Written out: the roles' own labels say app.name, which keeps the name the data folder and the keychain know.
    {
      role: 'appMenu',
      label: EDITION.name,
      submenu: [
        { role: 'about', label: `About ${EDITION.name}` },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: `Hide ${EDITION.name}` },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: `Quit ${EDITION.name}` }
      ]
    },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        item('Actual Size', 'CommandOrControl+0', 'reset'),
        item('Zoom In', 'CommandOrControl+Plus', 'in'),
        item('Zoom Out', 'CommandOrControl+-', 'out'),
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [] }
  ])
}
