/**
 * Hidden test runs only: what the island window really drew, frame by frame.
 * Offscreen windows emit a `paint` event for every frame that changed, so the
 * gaps between paints are the frame times the user would see, and the frames
 * themselves make a strip.
 */
import { nativeImage, type BrowserWindow, type NativeImage } from 'electron'

interface Frame {
  t: number
  /** Only every `keepEvery`-th frame keeps its pixels (copying each one would slow the recording down). */
  bmp: Buffer | null
  width: number
  height: number
}

export interface FrameReport {
  /** ms between consecutive painted frames. */
  deltas: number[]
  frames: number
  /** Frames that took longer than 20 ms. */
  long: number
  maxMs: number
  /** Every `every`-th frame, side by side (PNG, base64). */
  strip: string | null
}

export class FrameRecorder {
  private frames: Frame[] = []
  private off: (() => void) | null = null

  start(win: BrowserWindow, keepEvery = 2): void {
    this.stop()
    this.frames = []
    const t0 = performance.now()
    const on = (_e: unknown, _dirty: Electron.Rectangle, img: NativeImage) => {
      const t = performance.now() - t0
      const keep = this.frames.length % keepEvery === 0
      const { width, height } = img.getSize()
      // toBitmap() is already a copy (one per kept frame, nothing for the others).
      this.frames.push({ t, bmp: keep ? img.toBitmap() : null, width, height })
    }
    win.webContents.on('paint', on)
    this.off = () => win.webContents.off('paint', on)
  }

  stop(): void {
    this.off?.()
    this.off = null
  }

  /** Stop and report. `cropTop` = how much of the window (from its top, in pixels) the strip shows. */
  finish(opts: { every: number; cropTop: number; columns: number; desk: [number, number, number] }): FrameReport {
    this.stop()
    const f = this.frames
    const deltas = f.slice(1).map((x, i) => Math.round((x.t - f[i]!.t) * 10) / 10)
    const report: FrameReport = { deltas, frames: f.length, long: deltas.filter((d) => d > 20).length, maxMs: deltas.length ? Math.max(...deltas) : 0, strip: null }
    const picked = f.filter((x, i) => i % opts.every === 0 && x.bmp) as (Frame & { bmp: Buffer })[]
    if (picked.length === 0) return report
    const w = picked[0]!.width
    const h = Math.min(opts.cropTop, picked[0]!.height)
    const gap = 8
    const cols = Math.min(opts.columns, picked.length)
    const rows = Math.ceil(picked.length / cols)
    const W = cols * w + (cols - 1) * gap
    const H = rows * h + (rows - 1) * gap
    const out = Buffer.alloc(W * H * 4)
    for (let i = 0; i < W * H; i++) {
      out[i * 4] = 0x18
      out[i * 4 + 1] = 0x18
      out[i * 4 + 2] = 0x18
      out[i * 4 + 3] = 255
    }
    picked.forEach((fr, n) => {
      const ox = (n % cols) * (w + gap)
      const oy = Math.floor(n / cols) * (h + gap)
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const s = (y * fr.width + x) * 4
          const d = ((oy + y) * W + ox + x) * 4
          const a = fr.bmp[s + 3]! / 255
          // Premultiplied island pixels over the desktop color.
          for (let k = 0; k < 3; k++) out[d + k] = Math.min(255, Math.round(fr.bmp[s + k]! + opts.desk[k]! * (1 - a)))
        }
    })
    const img = nativeImage.createFromBitmap(out, { width: W, height: H })
    report.strip = img.resize({ width: Math.round(W / 2), quality: 'best' }).toPNG().toString('base64')
    return report
  }
}
