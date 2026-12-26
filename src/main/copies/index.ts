/**
 * "Own copy", main-process entry: the service + its IPC. Records live in
 * <userData>/copies.json so copies are remembered across restarts.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import { COPIES_IPC, type CreateCopyRequest } from '@shared/copies'
import { CopyService, type CopyRecord } from './service'

export { CopyService } from './service'

export interface HelmCopies {
  service: CopyService
  stop(): void
}

export function startCopies(o: { ipcMain: IpcMain; dataDir: string; emit: (channel: string, id: string) => void; parkChat: (chatId: string) => Promise<void> | void }): HelmCopies {
  const file = join(o.dataDir, 'copies.json')
  let restore: CopyRecord[] = []
  try {
    restore = JSON.parse(readFileSync(file, 'utf8')) as CopyRecord[]
  } catch {
    // First run, or an unreadable file: start with no records.
  }
  const service = new CopyService({
    restore,
    persist: (all) => {
      try {
        writeFileSync(`${file}.tmp`, JSON.stringify(all, null, 2), { mode: 0o600 })
        renameSync(`${file}.tmp`, file)
      } catch {
        // Disk full or read-only: Helm keeps working, it just will not remember.
      }
    },
    emit: (id) => o.emit(COPIES_IPC.event, id),
    parkChat: o.parkChat
  })
  const id = (a: unknown) => String(a)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handlers: Record<string, (...args: any[]) => unknown> = {
    [COPIES_IPC.list]: () => service.list(),
    [COPIES_IPC.get]: (a) => service.get(id(a)),
    [COPIES_IPC.size]: (a) => service.size(id(a)),
    [COPIES_IPC.create]: (req: CreateCopyRequest) => service.create({ chatId: String(req?.chatId), dir: String(req?.dir), title: String(req?.title ?? '') }),
    [COPIES_IPC.ensure]: (a) => service.ensure(id(a)),
    [COPIES_IPC.preview]: (a) => service.preview(id(a)),
    [COPIES_IPC.diff]: (a) => service.diff(id(a)),
    [COPIES_IPC.bringBack]: (a) => service.bringBack(id(a)),
    [COPIES_IPC.saveEdits]: (a) => service.saveEdits(id(a)),
    [COPIES_IPC.startFix]: (a) => service.startFix(id(a)),
    [COPIES_IPC.remove]: (a, force) => service.remove(id(a), force === true),
    [COPIES_IPC.release]: (a) => service.release(id(a))
  }
  for (const [channel, fn] of Object.entries(handlers)) o.ipcMain.handle(channel, (_e, ...args: unknown[]) => fn(...args))
  return {
    service,
    stop: () => {
      for (const channel of Object.keys(handlers)) o.ipcMain.removeHandler(channel)
    }
  }
}
