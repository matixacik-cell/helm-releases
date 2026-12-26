/**
 * Helm's own sign-in box: a small window that takes the one thing nobody else may see. The password goes
 * from its field straight to the encrypted store (Vault.save) and nowhere else: not the app window, not a
 * chat, a voice or a model. The window is made for one question and destroyed right after.
 */
import { BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent } from 'electron'
import { LOGIN_BOX, type LoginAsk, type LoginBoxView } from '@shared/logins'
import { showOnAllDesktops } from '../overlay-window'
import type { Vault } from './store'

const WIDTH = 380
const OPEN_FOR = 10 * 60_000
export type BoxLook = Pick<LoginBoxView, 'theme' | 'look' | 'vars'>

export function createLoginBox(o: {
  vault: Pick<Vault, 'available' | 'save'>
  preload: string
  page: { url: string } | { file: string }
  look(): Promise<BoxLook>
  /** Tests and shots: the window is never shown. */
  hidden: boolean
}) {
  let open: { win: BrowserWindow; view: LoginBoxView; done(id?: string): void } | undefined
  const mine = (e: IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    open && e.sender === open.win.webContents && e.senderFrame === e.sender.mainFrame ? open : undefined

  ipcMain.handle(LOGIN_BOX.current, e => mine(e)?.view ?? null)
  ipcMain.handle(LOGIN_BOX.save, async (e, username: unknown, password: unknown): Promise<{ error?: string }> => {
    const box = mine(e)
    if (!box || typeof username !== 'string' || typeof password !== 'string') return { error: 'Close this box and say “sign in” again.' }
    // The site comes from the page Helm checked, never from the box.
    const result = await o.vault.save({ kind: box.view.kind, place: box.view.place, username }, password)
    if ('error' in result) return result
    box.done(result.id)
    return {}
  })
  ipcMain.on(LOGIN_BOX.close, e => mine(e)?.done())
  ipcMain.on(LOGIN_BOX.size, (e, height: unknown) => {
    const box = mine(e)
    if (!box || typeof height !== 'number' || !Number.isFinite(height)) return
    const { win } = box
    const h = Math.max(160, Math.min(560, Math.ceil(height)))
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const { x, y } = win.isVisible() ? win.getBounds()
      : { x: Math.round(workArea.x + (workArea.width - WIDTH) / 2), y: Math.round(workArea.y + (workArea.height - h) * 0.3) }
    win.setBounds({ x, y, width: WIDTH, height: h })
    if (!o.hidden && !win.isVisible()) {
      win.show()
      win.focus()
    }
  })

  return {
    ready: () => o.vault.available(),
    async open(ask: LoginAsk, signal: AbortSignal): Promise<string | undefined> {
      open?.done()
      const look = await o.look()
      if (signal.aborted) return
      const win = new BrowserWindow({
        width: WIDTH, height: 300, show: false, frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true, alwaysOnTop: true, title: 'Sign in',
        // A panel takes the keyboard without pulling Helm's main window over the page.
        ...(process.platform === 'darwin' && { type: 'panel' }),
        backgroundColor: look.theme === 'dark' ? '#1c1c1c' : '#ffffff',
        webPreferences: { preload: o.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false,
          devTools: false, offscreen: o.hidden, partition: 'helm-login-box' }
      })
      // Not in screenshots, screen sharing or the AI's own pictures.
      win.setContentProtection(true)
      win.setAlwaysOnTop(true, 'floating')
      showOnAllDesktops(win)
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', e => e.preventDefault())
      return new Promise<string | undefined>(resolve => {
        const stop = () => done()
        const timer = setTimeout(stop, OPEN_FOR)
        const done = (id?: string) => {
          if (open?.win !== win) return
          open = undefined
          clearTimeout(timer)
          signal.removeEventListener('abort', stop)
          if (!win.isDestroyed()) win.destroy()
          resolve(id)
        }
        open = { win, view: { ...ask, ...look }, done }
        win.on('closed', stop)
        win.webContents.on('render-process-gone', stop)
        signal.addEventListener('abort', stop, { once: true })
        void ('url' in o.page ? win.loadURL(o.page.url + '/login.html') : win.loadFile(o.page.file)).catch(stop)
      })
    }
  }
}
