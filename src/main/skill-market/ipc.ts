/** The skill market's IPC (contract: @shared/skill-market `SKILL_MARKET_IPC`). */
import type { IpcMain } from 'electron'
import { SKILL_MARKET_IPC as M, isMarketMode } from '@shared/skill-market'
import type { SkillMarket } from './service'

export function registerSkillMarketIpc(ipcMain: IpcMain, market: SkillMarket, pickFolder: () => Promise<string | null>): void {
  ipcMain.handle(M.catalog, (_e, opts: unknown) => {
    const o = (opts ?? {}) as { refresh?: unknown; cached?: unknown }
    return market.catalog({ refresh: !!o.refresh, cached: !!o.cached })
  })
  ipcMain.handle(M.installed, () => market.installed())
  ipcMain.handle(M.install, (_e, req: unknown) => {
    const r = (req ?? {}) as { id?: unknown; mode?: unknown }
    return market.install(String(r.id ?? ''), isMarketMode(r.mode) ? r.mode : 'when-picked')
  })
  ipcMain.handle(M.remove, (_e, name: unknown) => market.remove(String(name ?? '')))
  ipcMain.handle(M.setMode, (_e, req: unknown) => {
    const r = (req ?? {}) as { name?: unknown; mode?: unknown }
    if (!isMarketMode(r.mode)) throw new Error('Pick how chats should use it.')
    market.setMode(String(r.name ?? ''), r.mode)
  })
  ipcMain.handle(M.update, (_e, name: unknown) => market.update(String(name ?? '')))
  ipcMain.handle(M.check, () => market.check())
  ipcMain.handle(M.avatar, (_e, owner: unknown) => market.avatar(String(owner ?? '')))
  ipcMain.handle(M.lookup, (_e, link: unknown) => market.lookup(String(link ?? '')))
  ipcMain.handle(M.installFolder, async (_e, req: unknown) => {
    const mode = (req as { mode?: unknown } | null)?.mode
    const dir = await pickFolder()
    return dir ? market.installFolder(dir, isMarketMode(mode) ? mode : 'when-picked') : null
  })
}
