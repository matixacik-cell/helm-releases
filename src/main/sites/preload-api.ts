/**
 * Builds `window.helm.sites` for the preload script (one line in src/preload/index.ts).
 */
import type { IpcRenderer, IpcRendererEvent } from 'electron'
import { SITES_IPC, type HelmSitesApi, type SiteLogLine, type SitePicture, type SiteRun } from '../../shared/sites'

export function createSitesPreloadApi(ipc: IpcRenderer): HelmSitesApi {
  return {
    list: (req) => ipc.invoke(SITES_IPC.list, req),
    runs: () => ipc.invoke(SITES_IPC.runs),
    start: (req) => ipc.invoke(SITES_IPC.start, req),
    stop: (dir) => ipc.invoke(SITES_IPC.stop, dir),
    logs: (dir, since) => ipc.invoke(SITES_IPC.logs, { dir, since: since ?? 0 }),
    reveal: (dir) => ipc.invoke(SITES_IPC.reveal, dir),
    openExternal: (url) => ipc.invoke(SITES_IPC.openExternal, url),
    picture: (dir) => ipc.invoke(SITES_IPC.picture, dir),
    onPicture: (listener) => {
      const h = (_e: IpcRendererEvent, picture: SitePicture) => listener(picture)
      ipc.on(SITES_IPC.pictureReady, h)
      return () => {
        ipc.removeListener(SITES_IPC.pictureReady, h)
      }
    },
    onRun: (listener) => {
      const h = (_e: IpcRendererEvent, run: SiteRun) => listener(run)
      ipc.on(SITES_IPC.event, h)
      return () => {
        ipc.removeListener(SITES_IPC.event, h)
      }
    },
    onLog: (listener) => {
      const h = (_e: IpcRendererEvent, e: { id: string; lines: SiteLogLine[] }) => listener(e)
      ipc.on(SITES_IPC.log, h)
      return () => {
        ipc.removeListener(SITES_IPC.log, h)
      }
    }
  }
}
