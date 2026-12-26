/**
 * Builds `window.helm.terminal` for the preload script (one line in src/preload/index.ts).
 */
import type { IpcRenderer, IpcRendererEvent } from 'electron'
import { TERMINAL_IPC, type HelmTerminalApi } from '../../shared/terminal'

export function createTerminalPreloadApi(ipc: IpcRenderer): HelmTerminalApi {
  return {
    shells: () => ipc.invoke(TERMINAL_IPC.shells),
    create: (req) => ipc.invoke(TERMINAL_IPC.create, req),
    write: (id, data) => ipc.send(TERMINAL_IPC.write, { id, data }),
    resize: (id, cols, rows) => ipc.send(TERMINAL_IPC.resize, { id, cols, rows }),
    kill: (id) => ipc.invoke(TERMINAL_IPC.kill, id),
    replay: (id) => ipc.invoke(TERMINAL_IPC.replay, id),
    list: () => ipc.invoke(TERMINAL_IPC.list),
    onData: (listener) => {
      const h = (_e: IpcRendererEvent, e: { id: string; data: string }) => listener(e)
      ipc.on(TERMINAL_IPC.data, h)
      return () => {
        ipc.removeListener(TERMINAL_IPC.data, h)
      }
    },
    onExit: (listener) => {
      const h = (_e: IpcRendererEvent, e: { id: string; exitCode: number }) => listener(e)
      ipc.on(TERMINAL_IPC.exit, h)
      return () => {
        ipc.removeListener(TERMINAL_IPC.exit, h)
      }
    }
  }
}
