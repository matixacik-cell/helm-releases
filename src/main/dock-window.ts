/**
 * The floating dock window:
 * a small frameless, transparent child of the app window, outside its left edge, moving with it
 * (macOS moves child windows with their parent; on Windows `place` does it at every move). It shows
 * only while the app window is visible, not full screen, has room on its left and the app published
 * a view (the sections layout); otherwise the app keeps the dock inside (it hears `mode`).
 */
import { BrowserWindow, ipcMain, screen } from 'electron'
import { DOCK_IPC, floatingDockBounds, type DockAction, type DockView } from '@shared/dock-float'

export const FLOAT_DOCK_WIDTH = 50

export interface FloatingDock {
  /** Forget the window (the app window closed). */
  dispose(): void
  /** Its window (main never paints it with the app background). */
  owns(win: BrowserWindow): boolean
}

export function startFloatingDock(opts: {
  app: BrowserWindow
  preload: string
  page: { url: string } | { file: string }
  /** Tests: room on the left even when the window is parked off every display. */
  forceRoom?: boolean
}): FloatingDock {
  const { app } = opts
  let view: DockView | null = null
  let height = 420
  let dock: BrowserWindow | null = null
  let floating = false

  const make = (): BrowserWindow => {
    const win = new BrowserWindow({
      parent: app,
      width: FLOAT_DOCK_WIDTH,
      height,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      show: false,
      acceptFirstMouse: true,
      backgroundColor: '#00000000',
      webPreferences: { preload: opts.preload, sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    if ('url' in opts.page) void win.loadURL(`${opts.page.url}/dock.html`)
    else void win.loadFile(opts.page.file)
    win.on('closed', () => (dock = null))
    return win
  }

  const place = (): void => {
    if (app.isDestroyed()) return
    const b = app.getBounds()
    const area = opts.forceRoom ? { x: b.x - 400, y: b.y, width: b.width + 800, height: b.height } : screen.getDisplayMatching(b).workArea
    const spot = view && app.isVisible() && !app.isMinimized() && !app.isFullScreen() ? floatingDockBounds(b, area, { width: FLOAT_DOCK_WIDTH, height }) : null
    const next = !!spot
    if (spot) {
      dock ??= make()
      dock.setBounds(spot)
      if (!dock.isVisible()) dock.showInactive()
    } else if (dock?.isVisible()) dock.hide()
    if (next !== floating) {
      floating = next
      if (!app.isDestroyed()) app.webContents.send(DOCK_IPC.mode, floating)
    }
  }

  const onPublish = (e: Electron.IpcMainEvent, v: DockView | null) => {
    if (e.sender !== app.webContents) return
    view = v
    if (dock && !dock.isDestroyed()) dock.webContents.send(DOCK_IPC.view, view)
    place()
  }
  const onSize = (e: Electron.IpcMainEvent, h: number) => {
    if (!dock || e.sender !== dock.webContents || !Number.isFinite(h)) return
    height = Math.max(120, Math.min(900, Math.round(h) + 4))
    place()
  }
  const onAct = (e: Electron.IpcMainEvent, a: DockAction) => {
    if (!dock || e.sender !== dock.webContents || app.isDestroyed()) return
    app.webContents.send(DOCK_IPC.run, { id: String(a.id), screenY: Number(a.screenY), windowY: Number(a.screenY) - app.getContentBounds().y })
  }
  const onCurrent = (e: Electron.IpcMainInvokeEvent) => (dock && e.sender === dock.webContents ? view : null)

  ipcMain.on(DOCK_IPC.publish, onPublish)
  ipcMain.on(DOCK_IPC.size, onSize)
  ipcMain.on(DOCK_IPC.act, onAct)
  ipcMain.handle(DOCK_IPC.current, onCurrent)
  const events = ['move', 'resize', 'enter-full-screen', 'leave-full-screen', 'minimize', 'restore', 'show', 'hide'] as const
  for (const ev of events) app.on(ev as 'move', place)
  // Windows keeps the old size until after the last move of a maximise.
  if (process.platform === 'win32') for (const ev of ['maximize', 'unmaximize'] as const) app.on(ev as 'move', place)
  screen.on('display-metrics-changed', place)

  return {
    owns: (win) => win === dock,
    dispose() {
      ipcMain.removeListener(DOCK_IPC.publish, onPublish)
      ipcMain.removeListener(DOCK_IPC.size, onSize)
      ipcMain.removeListener(DOCK_IPC.act, onAct)
      ipcMain.removeHandler(DOCK_IPC.current)
      screen.removeListener('display-metrics-changed', place)
      if (dock && !dock.isDestroyed()) dock.destroy()
      dock = null
    }
  }
}
