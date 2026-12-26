import { execFileSync } from 'node:child_process'
import { basename, join } from 'node:path'
import { lstatSync, readFileSync } from 'node:fs'
import { dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { VaultRequest, VaultView } from '@shared/logins'
import { bundle } from './place'
import type { Vault } from './store'

export function registerVault(vault: Vault | undefined, window: () => BrowserWindow | null) {
  let pending: { path: string; ino: number; dev: number; mtimeMs: number } | undefined
  ipcMain.handle(IPC.vault, async (event, req: VaultRequest): Promise<VaultView> => {
    const win = window()
    if (!vault || !win || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame)
      return { logins: [], details: [], error: 'Encrypted storage is unavailable here.' }
    try {
      if (req.action === 'app') {
        const pc = process.platform === 'win32'
        const picked = await dialog.showOpenDialog(win, { title: 'Choose an app', defaultPath: pc ? process.env.ProgramFiles ?? 'C:\\Program Files' : '/Applications',
          properties: ['openFile'], filters: [{ name: 'Applications', extensions: [pc ? 'exe' : 'app'] }] })
        const path = picked.filePaths[0]
        if (!path) return await vault.settings({ action: 'list' })
        if (pc) {
          // The program's name, the way the Windows helper tells apps apart.
          const bundleId = bundle(basename(path).toLowerCase())
          if (!bundleId) throw Error()
          return { ...await vault.settings({ action: 'list' }), bundleId }
        }
        if (!path.endsWith('.app')) throw Error()
        const bundleId = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(path, 'Contents', 'Info.plist')],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim()
        return { ...await vault.settings({ action: 'list' }), bundleId }
      }
      if (req.action === 'import') {
        pending = undefined
        const picked = await dialog.showOpenDialog(win, { title: 'Choose a password export', properties: ['openFile'],
          filters: [{ name: 'Chrome or Apple Passwords', extensions: ['csv'] }] })
        const path = picked.filePaths[0]
        if (!path) return await vault.settings({ action: 'list' })
        const info = lstatSync(path)
        if (!info.isFile() || !/\.csv$/i.test(path) || info.size > 16 * 1024 * 1024) throw Error()
        const result = await vault.settings(req, readFileSync(path, 'utf8'))
        if (result.imported) pending = { path, ino: info.ino, dev: info.dev, mtimeMs: info.mtimeMs }
        return result
      }
      if (req.action === 'trash') {
        const file = pending
        pending = undefined
        if (!file) throw Error()
        const info = lstatSync(file.path)
        if (!info.isFile() || info.ino !== file.ino || info.dev !== file.dev || info.mtimeMs !== file.mtimeMs) throw Error()
        await shell.trashItem(file.path)
      }
      if (req.action === 'forget') pending = undefined
      return await vault.settings(req)
    } catch {
      return { ...await vault.settings({ action: 'list' }), error: req.action === 'app' ? 'Tinihero couldn’t identify that app.' : req.action === 'trash'
        ? 'Tinihero couldn’t move the export to the ' + (process.platform === 'win32' ? 'Recycle Bin.' : 'Trash.') : 'Tinihero couldn’t read that export.' }
    }
  })
}
