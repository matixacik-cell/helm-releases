/**
 * The Skills page's main-process side: the catalog (the user's skills + enabled
 * plugins' skills + ~/Helm/commands), "New command" and opening a skill or
 * command file in the user's default editor. Hidden test runs never open anything:
 * the path goes to `opened` instead (read by tests through __helmTest).
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { IpcMain, Shell } from 'electron'
import { IPC, type SkillInfo } from '@shared/ipc'
import { commandsDir } from '../helm-home'
import { createCommand, fullCatalog } from './catalog'

export function registerSkillsIpc(o: { ipcMain: IpcMain; shell: Shell; hidden: boolean; opened: string[]; starterDir: string; market?: () => SkillInfo[] }): void {
  const open = async (path: string) => {
    if (o.hidden) {
      o.opened.push(path)
      return
    }
    const err = await o.shell.openPath(path)
    if (err) o.shell.showItemInFolder(path)
  }
  o.ipcMain.handle(IPC.commandsList, () => fullCatalog(process.env, o.starterDir, o.market?.() ?? []))
  o.ipcMain.handle(IPC.skillsNewCommand, async (_e, name: unknown) => {
    const path = createCommand(commandsDir(), typeof name === 'string' ? name : 'new-command')
    await open(path)
    return path
  })
  o.ipcMain.handle(IPC.skillsOpen, async (_e, path: unknown) => {
    const p = resolve(String(path ?? ''))
    // Only text files a skill or command is made of.
    if (!/\.(md|markdown|txt)$/i.test(p) || !existsSync(p)) throw new Error('That file is gone.')
    await open(p)
  })
}
