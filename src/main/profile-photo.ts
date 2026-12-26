/**
 * Settings > Profile > Edit > Upload photo: any image file becomes a square,
 * 256 px JPEG `data:` URL (center crop), small enough for settings.json.
 * The file itself is never copied or kept.
 */
import { statSync } from 'node:fs'
import type { IpcMain, NativeImage } from 'electron'
import { IPC } from '@shared/ipc'
import { MAX_PHOTO_CHARS } from '@shared/settings'

const SIZE = 256
const MAX_BYTES = 30 * 1024 * 1024

export function squarePhoto(createFromPath: (p: string) => NativeImage, path: string): string | null {
  if (!/\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i.test(path)) return null
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size > MAX_BYTES) return null
    const img = createFromPath(path)
    if (img.isEmpty()) return null
    const { width, height } = img.getSize()
    const side = Math.min(width, height)
    const square = img.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
    const small = square.resize({ width: SIZE, height: SIZE, quality: 'best' })
    for (const q of [86, 72, 60]) {
      const url = `data:image/jpeg;base64,${small.toJPEG(q).toString('base64')}`
      if (url.length <= MAX_PHOTO_CHARS) return url
    }
    return null
  } catch {
    return null
  }
}

export function registerProfileIpc(ipcMain: IpcMain, createFromPath: (p: string) => NativeImage): void {
  ipcMain.handle(IPC.profilePhoto, (_e, path: unknown) => squarePhoto(createFromPath, String(path ?? '')))
}
