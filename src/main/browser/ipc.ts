/**
 * Main-process IPC handlers for the BrowserPanel. Integration calls
 * `registerBrowserIpc(ipcMain, manager)` once at startup.
 */
import type { IpcMain } from 'electron'
import { BROWSER_IPC, type BrowserAction, type BrowserBounds } from '../../shared/browser'
import type { BrowserManager } from './manager'
import { CHAT_ID_PATTERN } from './control-server'

const ACTIONS: BrowserAction[] = ['back', 'forward', 'reload', 'stop']

function chat(id: unknown): string {
  if (typeof id !== 'string' || !CHAT_ID_PATTERN.test(id)) throw new Error('Bad chat id')
  return id
}

/** The panel's box, in window points: the page measures itself in its own pixels, which a zoomed window (⌘+) scales. */
function bounds(b: unknown, zoom: number): BrowserBounds {
  const o = b as Partial<BrowserBounds> | null
  if (!o || typeof o !== 'object') throw new Error('Bad bounds')
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * zoom) : 0)
  return { x: n(o.x), y: n(o.y), width: n(o.width), height: n(o.height) }
}

export function registerBrowserIpc(ipc: IpcMain, manager: BrowserManager): () => void {
  ipc.handle(BROWSER_IPC.show, (e, req: { chatId: unknown; bounds: unknown }) => manager.show(chat(req?.chatId), bounds(req?.bounds, e.sender.getZoomFactor())))
  ipc.on(BROWSER_IPC.bounds, (e, req: { chatId: unknown; bounds: unknown }) => {
    try {
      manager.setBounds(chat(req?.chatId), bounds(req?.bounds, e.sender.getZoomFactor()))
    } catch {
      /* ignore malformed */
    }
  })
  ipc.handle(BROWSER_IPC.hide, (_e, chatId: unknown) => manager.hide(chat(chatId)))
  ipc.handle(BROWSER_IPC.navigate, (_e, req: { chatId: unknown; input: unknown }) =>
    manager.navigate(chat(req?.chatId), typeof req?.input === 'string' ? req.input : '')
  )
  ipc.handle(BROWSER_IPC.action, (_e, req: { chatId: unknown; action: unknown }) => {
    const action = req?.action as BrowserAction
    if (!ACTIONS.includes(action)) throw new Error('Bad browser action')
    return manager.action(chat(req?.chatId), action)
  })
  ipc.handle(BROWSER_IPC.state, (_e, chatId: unknown) => manager.state(chat(chatId)))
  ipc.handle(BROWSER_IPC.dispose, (_e, chatId: unknown) => manager.disposeChat(chat(chatId)))

  return () => {
    for (const ch of [BROWSER_IPC.show, BROWSER_IPC.hide, BROWSER_IPC.navigate, BROWSER_IPC.action, BROWSER_IPC.state, BROWSER_IPC.dispose]) {
      ipc.removeHandler(ch)
    }
    ipc.removeAllListeners(BROWSER_IPC.bounds)
  }
}
