/**
 * The fake brain's "image generation" (HELM_FAKE_ENGINE: "draw a picture"): writes a real PNG,
 * a small flat poster of a boat at sunset, to a temp folder, like Codex saving its picture.
 * Electron-free, no dependencies (zlib + a hand-built PNG).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'

const W = 768
const H = 512

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

/** The poster: sky bands, a sun, the sea, a boat with a sail. */
function pixel(x: number, y: number): [number, number, number] {
  const horizon = H * 0.62
  const sun = Math.hypot(x - W * 0.66, y - H * 0.5)
  // Boat: hull and sail.
  const hullTop = horizon + 34
  if (y > hullTop && y < hullTop + 26 && x > 250 + (y - hullTop) && x < 430 - (y - hullTop)) return [40, 36, 46]
  if (y < hullTop && y > hullTop - 170 && x > 340 - (hullTop - y) * 0.55 && x < 340) return [246, 241, 228]
  if (y < hullTop && y > hullTop - 130 && x > 345 && x < 345 + (hullTop - y) * 0.42) return [232, 120, 84]
  if (y < horizon) {
    if (sun < 70) return [255, 214, 120]
    const bands: [number, number, number][] = [
      [36, 44, 92],
      [78, 62, 128],
      [156, 84, 132],
      [226, 118, 112],
      [248, 168, 110]
    ]
    return bands[Math.min(bands.length - 1, Math.floor((y / horizon) * bands.length))]!
  }
  // Sea, with the sun's path.
  const path = Math.abs(x - W * 0.66) < 60 - (y - horizon) * 0.1 && Math.floor(y / 9) % 2 === 0
  if (path) return [250, 190, 120]
  return y < horizon + 70 ? [44, 70, 120] : [28, 48, 90]
}

export function fakePicturePng(): Buffer {
  const raw = Buffer.alloc((W * 3 + 1) * H)
  let o = 0
  for (let y = 0; y < H; y++) {
    raw[o++] = 0
    for (let x = 0; x < W; x++) {
      const [r, g, b] = pixel(x, y)
      raw[o++] = r
      raw[o++] = g
      raw[o++] = b
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(W, 0)
  ihdr.writeUInt32BE(H, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

export async function fakePicture(chatId: string): Promise<string> {
  const dir = join(tmpdir(), 'helm-fake-pictures')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${chatId.replace(/[^\w-]/g, '_')}-${Date.now().toString(36)}.png`)
  writeFileSync(file, fakePicturePng())
  return file
}
