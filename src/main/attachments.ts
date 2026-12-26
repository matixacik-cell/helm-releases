/**
 * Pasted / dropped screenshots for the composer.
 * - save(): clipboard bytes (⌘V of a screenshot) become a real file Helm keeps in
 *   <userData>/attachments/<yyyy-mm-dd>/, so both brains can be handed a path.
 * - thumbnail(): a small data: URL preview for the composer chips and the chat bubble.
 * No Electron imports except nativeImage (passed in), so it is unit-tested.
 */
import { mkdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { extname, join } from 'node:path'

/** Biggest pasted file Helm keeps (a full-screen Retina PNG is ~10 MB). */
export const MAX_ATTACHMENT_BYTES = 40 * 1024 * 1024
export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.tiff', '.bmp'] as const

export function isImagePath(path: string): boolean {
  return (IMAGE_EXTS as readonly string[]).includes(extname(path).toLowerCase())
}

/** A safe file name: no folders, no dots at the start, short, keeps the extension. */
export function safeName(name: string): string {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? ''
  const ext = extname(base).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8)
  const stem = base
    .slice(0, base.length - extname(base).length)
    .replace(/[^\p{L}\p{N} ._-]+/gu, '')
    .replace(/^[.\s]+/, '')
    .trim()
    .slice(0, 60)
  return `${stem || 'pasted'}${ext || '.png'}`
}

export function attachmentsDir(userData: string, now = new Date()): string {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return join(userData, 'attachments', day)
}

/** Write the bytes under a name that does not clash; returns the absolute path. */
export function saveAttachment(userData: string, name: string, data: Uint8Array, now = new Date()): string {
  if (!(data instanceof Uint8Array)) throw new Error('nothing to save')
  if (data.byteLength === 0) throw new Error('the pasted file is empty')
  if (data.byteLength > MAX_ATTACHMENT_BYTES) throw new Error('that file is too big to attach (40 MB max)')
  const dir = attachmentsDir(userData, now)
  mkdirSync(dir, { recursive: true })
  const clean = safeName(name)
  const ext = extname(clean)
  const stem = clean.slice(0, clean.length - ext.length)
  let path = join(dir, clean)
  for (let n = 2; existsSync(path); n++) path = join(dir, `${stem}-${n}${ext}`)
  writeFileSync(path, data)
  return path
}

/** Minimal slice of Electron's nativeImage used here (tests pass a fake). */
export interface ImageLoader {
  createFromPath(path: string): {
    isEmpty(): boolean
    getSize(): { width: number; height: number }
    resize(o: { width?: number; height?: number; quality?: 'good' | 'better' | 'best' }): { toDataURL(): string }
  }
}

/** Preview of an image file, at most `box` px on its longest side (2x for Retina). null = not an image. */
export function thumbnail(images: ImageLoader, path: string, box = 160): string | null {
  if (!isImagePath(path)) return null
  try {
    if (!statSync(path).isFile() || statSync(path).size > MAX_ATTACHMENT_BYTES) return null
    const img = images.createFromPath(path)
    if (img.isEmpty()) return null
    const { width, height } = img.getSize()
    const scale = Math.min(1, box / Math.max(width, height, 1))
    return img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }).toDataURL()
  } catch {
    return null
  }
}
