/**
 * Builds `window.helm.copies` for the preload script (one line in src/preload/index.ts).
 */
import type { IpcRenderer, IpcRendererEvent } from 'electron'
import { COPIES_IPC, type HelmCopiesApi } from '../../shared/copies'

export function createCopiesPreloadApi(ipc: IpcRenderer): HelmCopiesApi {
  return {
    list: () => ipc.invoke(COPIES_IPC.list),
    get: (id) => ipc.invoke(COPIES_IPC.get, id),
    size: (id) => ipc.invoke(COPIES_IPC.size, id),
    create: (req) => ipc.invoke(COPIES_IPC.create, req),
    ensure: (id) => ipc.invoke(COPIES_IPC.ensure, id),
    preview: (id) => ipc.invoke(COPIES_IPC.preview, id),
    diff: (id) => ipc.invoke(COPIES_IPC.diff, id),
    bringBack: (id) => ipc.invoke(COPIES_IPC.bringBack, id),
    saveEdits: (id) => ipc.invoke(COPIES_IPC.saveEdits, id),
    startFix: (id) => ipc.invoke(COPIES_IPC.startFix, id),
    remove: (id, force) => ipc.invoke(COPIES_IPC.remove, id, force === true),
    release: (id) => ipc.invoke(COPIES_IPC.release, id),
    onEvent: (listener) => {
      const h = (_e: IpcRendererEvent, id: string) => listener(id)
      ipc.on(COPIES_IPC.event, h)
      return () => {
        ipc.removeListener(COPIES_IPC.event, h)
      }
    }
  }
}
