/**
 * Screenshots of the same picture are not encoded twice. Comparing the raw pixels costs a small
 * fraction of resizing and PNG-encoding them, and both of those block the main thread.
 */
import { createHash } from 'node:crypto'

export interface ShotImage {
  getSize(): { width: number; height: number }
  toBitmap(): Buffer
  resize(o: { width: number; quality: 'good' }): ShotImage
  toPNG(): Buffer
}

export interface EncodedShot {
  pngBase64: string
  width: number
  height: number
}

export class ShotCache {
  private last: { key: string; shot: EncodedShot } | null = null

  encode(image: ShotImage, maxWidth: number): EncodedShot {
    const size = image.getSize()
    const key = `${size.width}x${size.height}:${maxWidth}:${createHash('sha1').update(image.toBitmap()).digest('hex')}`
    if (this.last?.key === key) return this.last.shot
    const sized = size.width > maxWidth ? image.resize({ width: maxWidth, quality: 'good' }) : image
    const final = sized.getSize()
    const shot = { pngBase64: sized.toPNG().toString('base64'), width: final.width, height: final.height }
    this.last = { key, shot }
    return shot
  }
}
