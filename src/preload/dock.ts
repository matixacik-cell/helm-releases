/**
 * Preload of the floating dock window (src/main/dock-window.ts): only `window.helmDockFloat`
 * (DockFloatApi in src/shared/dock-float.ts). The dock page never gets the full `window.helm`.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { DOCK_IPC, type DockFloatApi, type DockView } from '@shared/dock-float'

const api: DockFloatApi = {
  current: () => ipcRenderer.invoke(DOCK_IPC.current),
  onView: (listener) => {
    const h = (_e: IpcRendererEvent, v: DockView | null) => listener(v)
    ipcRenderer.on(DOCK_IPC.view, h)
    return () => ipcRenderer.removeListener(DOCK_IPC.view, h)
  },
  act: (a) => ipcRenderer.send(DOCK_IPC.act, a),
  size: (h) => ipcRenderer.send(DOCK_IPC.size, h)
}

contextBridge.exposeInMainWorld('helmDockFloat', api)
