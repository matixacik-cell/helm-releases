/**
 * Terminal panel, main-process entry: IPC (helm:terminal:*) over a TerminalManager.
 */
import type { IpcMain } from 'electron'
import { TERMINAL_IPC, type TerminalCreateRequest } from '../../shared/terminal'
import { TerminalManager } from './manager'

export { TerminalManager } from './manager'

export interface HelmTerminal {
  manager: TerminalManager
  stop(): void
}

function id(v: unknown): string {
  if (typeof v !== 'string' || !/^t\d{1,9}$/.test(v)) throw new Error('Bad terminal id')
  return v
}

export function startTerminal(opts: { ipcMain: IpcMain; emit: (channel: string, payload: unknown) => void }): HelmTerminal {
  const { ipcMain } = opts
  const manager = new TerminalManager({
    onData: (tid, data) => opts.emit(TERMINAL_IPC.data, { id: tid, data }),
    onExit: (tid, exitCode) => opts.emit(TERMINAL_IPC.exit, { id: tid, exitCode })
  })
  ipcMain.handle(TERMINAL_IPC.shells, () => manager.shells())
  ipcMain.handle(TERMINAL_IPC.create, (_e, req: TerminalCreateRequest) => {
    try {
      return manager.create({
        ...(typeof req?.cwd === 'string' ? { cwd: req.cwd } : {}),
        ...(typeof req?.shell === 'string' ? { shell: req.shell } : {}),
        cols: Number(req?.cols) || 80,
        rows: Number(req?.rows) || 24
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(/native module|pty\.node|conpty/i.test(msg) ? `The terminal could not load (${msg.slice(0, 160)}).` : msg)
    }
  })
  ipcMain.on(TERMINAL_IPC.write, (_e, req: { id: unknown; data: unknown }) => {
    try {
      if (typeof req?.data === 'string' && req.data.length < 1_000_000) manager.write(id(req.id), req.data)
    } catch {
      // ignore malformed
    }
  })
  ipcMain.on(TERMINAL_IPC.resize, (_e, req: { id: unknown; cols: unknown; rows: unknown }) => {
    try {
      manager.resize(id(req?.id), Number(req?.cols), Number(req?.rows))
    } catch {
      // ignore malformed
    }
  })
  ipcMain.handle(TERMINAL_IPC.kill, (_e, tid: unknown) => manager.kill(id(tid)))
  ipcMain.handle(TERMINAL_IPC.replay, (_e, tid: unknown) => manager.replay(id(tid)))
  ipcMain.handle(TERMINAL_IPC.list, () => manager.list())
  return {
    manager,
    stop: () => {
      manager.killAll()
      for (const ch of [TERMINAL_IPC.shells, TERMINAL_IPC.create, TERMINAL_IPC.kill, TERMINAL_IPC.replay, TERMINAL_IPC.list]) ipcMain.removeHandler(ch)
      ipcMain.removeAllListeners(TERMINAL_IPC.write)
      ipcMain.removeAllListeners(TERMINAL_IPC.resize)
    }
  }
}
