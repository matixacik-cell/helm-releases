/**
 * ChatGPT image generation returns either a path Codex already saved, or the
 * PNG/JPEG bytes inline (`result`). Inline bytes never reach the chat as a
 * picture until they are a file the screen can preview.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Decoded image Helm will write (a full-screen picture, not a video). */
const MAX_BYTES = 20 * 1024 * 1024

function magic(buf: Buffer): 'png' | 'jpg' | 'gif' | 'webp' | undefined {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg'
  if (buf.length >= 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp'
  return undefined
}

/**
 * Write Codex's inline image (`result`, base64) under `dir/generated_images`.
 * Returns the absolute path, or undefined when the bytes are not an image.
 */
export function saveGeneratedImage(dir: string, id: string, result: string): string | undefined {
  const raw = result.trim()
  if (!raw || raw.length > Math.ceil((MAX_BYTES * 4) / 3) + 8) return undefined
  let buf: Buffer
  try {
    buf = Buffer.from(raw, 'base64')
  } catch {
    return undefined
  }
  const kind = magic(buf)
  if (!kind || buf.length === 0 || buf.length > MAX_BYTES) return undefined
  const safe = String(id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'image'
  const folder = join(dir, 'generated_images')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, `${safe}.${kind === 'jpg' ? 'jpg' : kind}`)
  writeFileSync(path, buf)
  return path
}
