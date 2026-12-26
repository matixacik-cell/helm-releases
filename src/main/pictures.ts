/**
 * The picture viewer's main side: the full picture as a data: URL (the page may not load
 * files), Copy picture (the clipboard gets the image itself) and Save as (a save sheet,
 * Downloads first). No Electron imports: the caller passes nativeImage, the clipboard and
 * the dialog, so hidden runs and unit tests swap them out.
 */
import { copyFileSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { isImagePath, MAX_ATTACHMENT_BYTES } from './attachments'
import type { LoadedPicture, PictureRef } from '@shared/pictures'

/** Formats Chromium draws as they are; anything else (HEIC, TIFF, BMP) is turned into a PNG. */
const AS_IS: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

interface NativeImageLike {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toDataURL(): string
  toPNG(): Buffer
}

/** The slice of nativeImage this file needs. */
export interface PictureImages {
  createFromPath(path: string): NativeImageLike
  createFromDataURL(url: string): NativeImageLike
}

function isFile(path: string): boolean {
  try {
    const s = statSync(path)
    return s.isFile() && s.size > 0 && s.size <= MAX_ATTACHMENT_BYTES
  } catch {
    return false
  }
}

/** The full picture. null = not an image, gone, empty or over 40 MB. */
export function loadPicture(images: PictureImages, path: string): LoadedPicture | null {
  if (!isImagePath(path) || !isFile(path)) return null
  try {
    const img = images.createFromPath(path)
    if (img.isEmpty()) return null
    const { width, height } = img.getSize()
    const mime = AS_IS[extname(path).toLowerCase()]
    const url = mime ? `data:${mime};base64,${readFileSync(path).toString('base64')}` : img.toDataURL()
    return { url, width, height }
  } catch {
    return null
  }
}

/** A data: URL of an image -> its bytes and a file extension. null = not an image data URL. */
export function dataUrlBytes(url: string): { bytes: Buffer; ext: string } | null {
  const m = /^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(url ?? ''))
  if (!m) return null
  const bytes = Buffer.from(m[2] ?? '', 'base64')
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ATTACHMENT_BYTES) return null
  return { bytes, ext: m[1] === 'jpeg' ? '.jpg' : `.${m[1]}` }
}

/** The name the save sheet starts with: the file's own name, or a clean name + the right extension. */
export function saveName(ref: PictureRef): string {
  if ('path' in ref) return basename(ref.path)
  const ext = dataUrlBytes(ref.dataUrl)?.ext ?? '.png'
  const stem = String(ref.name ?? '')
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return `${stem || 'Picture'}${ext}`
}

/** A checked ref from the window (never trust its shape). */
export function pictureRef(raw: unknown): PictureRef | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.path === 'string' && r.path) return isImagePath(r.path) && isFile(r.path) ? { path: r.path } : null
  if (typeof r.dataUrl === 'string' && dataUrlBytes(r.dataUrl)) return { dataUrl: r.dataUrl, name: typeof r.name === 'string' ? r.name : '' }
  return null
}

/** Copy picture: the image itself goes on the clipboard as a PNG (not its path). */
export async function copyPicture(images: PictureImages, ref: PictureRef, write: (png: Buffer) => Promise<void>): Promise<boolean> {
  try {
    const img = 'path' in ref ? images.createFromPath(ref.path) : images.createFromDataURL(ref.dataUrl)
    if (img.isEmpty()) return false
    await write(img.toPNG())
    return true
  } catch {
    return false
  }
}

/**
 * Save as: `ask` shows the save sheet (starting in `downloads`) and answers the chosen path, or
 * null when the user cancelled. The file is copied byte for byte; a data URL is written out.
 */
export async function savePicture(ref: PictureRef, downloads: string, ask: (defaultPath: string) => Promise<string | null>): Promise<string | null> {
  const dest = await ask(join(downloads, saveName(ref)))
  if (!dest) return null
  if ('path' in ref) copyFileSync(ref.path, dest)
  else {
    const data = dataUrlBytes(ref.dataUrl)
    if (!data) throw new Error('That picture could not be saved.')
    writeFileSync(dest, data.bytes)
  }
  return dest
}
