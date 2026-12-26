/**
 * Sites, main-process entry: the manager, its IPC (helm:sites:*) and the AI's
 * control server. `startSites()` once at startup; `stop()` on quit kills every
 * dev server Helm started.
 */
import type { IpcMain } from 'electron'
import { SITES_IPC, type SiteRun, type SiteLogLine, type SitesAccess, type SitesListRequest, type SiteStartRequest } from '../../shared/sites'
import { SitesControlServer } from './control-server'
import { findSites } from './detect'
import { sitesBinDir } from './engine-glue'
import { SitesManager } from './manager'
import { SitePictures, type TakePicture } from './pictures'

export { SitesManager } from './manager'
export * from './engine-glue'

export interface StartSitesOptions {
  ipcMain: IpcMain
  appPath: string
  nodePath: string
  emit: (channel: string, payload: unknown) => void
  /** Finder / Explorer, the user's browser (tests swap these for sinks). */
  reveal: (dir: string) => void
  openExternal: (url: string) => void
  /** Where the sites' pictures are kept, and what takes them. */
  picturesDir: string
  takePicture: TakePicture
  /** A site stopped or is stopping (its phone previews close). */
  onDown?: (id: string) => void
}

export interface HelmSites {
  manager: SitesManager
  access: SitesAccess
  stop(): Promise<void>
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 4096) : []
}

function dirArg(v: unknown): string {
  if (typeof v !== 'string' || !v || v.length > 4096) throw new Error('Bad folder')
  return v
}

export async function startSites(opts: StartSitesOptions): Promise<HelmSites> {
  const manager = new SitesManager({
    emit: (run: SiteRun) => opts.emit(SITES_IPC.event, run),
    emitLog: (id: string, lines: SiteLogLine[]) => opts.emit(SITES_IPC.log, { id, lines }),
    ...(opts.onDown ? { onDown: opts.onDown } : {})
  })
  const pictures = new SitePictures({
    dir: opts.picturesDir,
    take: opts.takePicture,
    runningUrl: (id) => {
      const run = manager.run(id)
      return run?.status === 'running' ? (run.url ?? null) : null
    },
    emit: (picture) => opts.emit(SITES_IPC.pictureReady, picture)
  })
  const { ipcMain } = opts
  ipcMain.handle(SITES_IPC.list, (_e, req: SitesListRequest) => findSites(strings(req?.dirs)))
  ipcMain.handle(SITES_IPC.runs, () => manager.runs())
  ipcMain.handle(SITES_IPC.start, (_e, req: SiteStartRequest) => manager.startDir(dirArg(req?.dir), { phone: req?.phone === true, by: 'user' }))
  ipcMain.handle(SITES_IPC.stop, (_e, dir: unknown) => manager.stop(dirArg(dir)))
  ipcMain.handle(SITES_IPC.logs, (_e, req: { dir: unknown; since?: unknown }) => manager.logs(dirArg(req?.dir), typeof req?.since === 'number' ? req.since : 0))
  ipcMain.handle(SITES_IPC.reveal, (_e, dir: unknown) => opts.reveal(dirArg(dir)))
  ipcMain.handle(SITES_IPC.openExternal, (_e, url: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw new Error('Bad address')
    opts.openExternal(url)
  })
  ipcMain.handle(SITES_IPC.picture, (_e, dir: unknown) => pictures.get(dirArg(dir)))
  const server = new SitesControlServer(manager)
  const info = await server.start()
  return {
    manager,
    access: { url: info.url, token: info.token, binDir: sitesBinDir(opts.appPath), nodePath: opts.nodePath },
    stop: async () => {
      for (const ch of Object.values(SITES_IPC)) ipcMain.removeHandler(ch)
      pictures.stop()
      await server.stop()
      await manager.stopAll()
    }
  }
}
