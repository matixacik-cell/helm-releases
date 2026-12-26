import { nativeImage } from 'electron'
import type { Box } from './eyes'

const TILE = 96, EDGE = 4, INNER = TILE - 2 * EDGE

/** The small buttons of a window, cut out of its picture and enlarged. tiles = where each one is on the sheet. */
export function buttonSheet(jpeg: string, parts: Box[]): { jpeg: string; tiles: Box[] } {
  const image = nativeImage.createFromBuffer(Buffer.from(jpeg, 'base64')), { width, height } = image.getSize()
  const across = Math.min(6, Math.ceil(Math.sqrt(parts.length * 1.6)))
  const w = across * TILE, h = Math.ceil(parts.length / across) * TILE
  const sheet = Buffer.alloc(w * h * 4, 128)
  const tiles = parts.map((p, i) => {
    // With a little of what is around it, and never past the edge of the picture.
    const side = Math.min(width, height, Math.round(Math.max(p.w * width, p.h * height) * 1.5))
    const from = (middle: number, size: number) => Math.round(Math.min(size - side, Math.max(0, middle * size - side / 2)))
    const bits = image.crop({ x: from(p.x + p.w / 2, width), y: from(p.y + p.h / 2, height), width: side, height: side })
      .resize({ width: INNER, height: INNER, quality: 'best' }).toBitmap()
    const x = i % across * TILE + EDGE, y = Math.floor(i / across) * TILE + EDGE
    for (let line = 0; line < INNER; line++) bits.copy(sheet, ((y + line) * w + x) * 4, line * INNER * 4, (line + 1) * INNER * 4)
    return { x: x / w, y: y / h, w: INNER / w, h: INNER / h }
  })
  return { jpeg: nativeImage.createFromBitmap(sheet, { width: w, height: h }).toJPEG(85).toString('base64'), tiles }
}
