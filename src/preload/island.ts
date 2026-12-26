/**
 * Preload of the Dynamic Island window (src/main/island): only `window.helmIsland`
 * (IslandApi in src/shared/island.ts). The island page never gets the full `window.helm`.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { VOICE, type VoiceLevels } from '@shared/live-voice'
import { ISLAND_IPC, type IslandApi, type IslandView } from '@shared/island'

const api: IslandApi = {
  voice: {
    stop: () => ipcRenderer.invoke(VOICE.stop),
    end: () => ipcRenderer.invoke(VOICE.end),
    mute: muted => ipcRenderer.invoke(VOICE.mute, muted),
    onLevel: fn => {
      const handler = (_: IpcRendererEvent, v: VoiceLevels) => fn(v)
      ipcRenderer.on(VOICE.level, handler)
      return () => ipcRenderer.removeListener(VOICE.level, handler)
    }
  },
  current: () => ipcRenderer.invoke(ISLAND_IPC.current),
  onView: (listener) => {
    const h = (_e: IpcRendererEvent, v: IslandView) => listener(v)
    ipcRenderer.on(ISLAND_IPC.view, h)
    return () => ipcRenderer.removeListener(ISLAND_IPC.view, h)
  },
  onFold: (listener) => {
    const h = () => listener()
    ipcRenderer.on(ISLAND_IPC.fold, h)
    return () => ipcRenderer.removeListener(ISLAND_IPC.fold, h)
  },
  act: (a) => ipcRenderer.send(ISLAND_IPC.act, a),
  layout: (l) => ipcRenderer.send(ISLAND_IPC.layout, l)
}

contextBridge.exposeInMainWorld('helmIsland', api)
