import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'

export type Box = { text: string; x: number; y: number; w: number; h: number }

// A cold Vision pass can exceed 250 ms. Retire a timed-out process so
// its late response can never be mistaken for the next window.
export class WindowReader {
  private child?: ChildProcessWithoutNullStreams
  private idle?: NodeJS.Timeout
  private reply?: (boxes: Box[]) => void

  constructor(private readonly path: string) {}

  close() {
    clearTimeout(this.idle)
    this.child?.kill()
    this.child = undefined
    this.reply?.([])
    this.reply = undefined
  }

  private start() {
    const child = this.child = spawn(this.path, ['--accurate'], { env: {} })
    const close = () => { if (this.child === child) this.close() }
    child.on('error', close).on('exit', close)
    child.stdin.on('error', close)
    child.stderr.resume()
    createInterface({ input: child.stdout }).on('line', line => {
      if (this.child !== child) return
      let boxes: Box[] = []
      try {
        const data = JSON.parse(line)
        if (Array.isArray(data?.lines)) boxes = data.lines
      } catch { /* A missing or unreadable frame goes to the visual helper. */ }
      this.reply?.(boxes)
      this.reply = undefined
    })
    return child
  }

  private busy: Promise<unknown> = Promise.resolve()
  private warming?: Promise<unknown>

  warm() {
    if (this.child || this.warming) return
    const warm = this.busy.then(() => this.child ? undefined : this.recognise({ warm: true }, 40_000))
    this.warming = this.busy = warm.finally(() => { this.warming = undefined })
  }

  // A watch can be reading when a request needs the next window. One at a
  // time, in order: each read ends by itself within a second.
  async read(path: string, fast = false): Promise<Box[]> {
    if (this.warming) {
      const ready = await Promise.race([
        this.warming.then(() => true),
        new Promise<false>(resolve => setTimeout(() => resolve(false), 200).unref())
      ])
      if (!ready) return []
    }
    const next = this.busy.then(() => this.recognise(fast ? { path, fast } : path, 1000))
    this.busy = next
    return next
  }

  private async recognise(request: string | Record<string, unknown>, timeout: number): Promise<Box[]> {
    const child = this.child ?? this.start()
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.close(), 300_000)
    this.idle.unref()
    return new Promise(resolve => {
      const timer = setTimeout(() => this.close(), timeout)
      this.reply = boxes => { clearTimeout(timer); resolve(boxes) }
      child.stdin.write(JSON.stringify(request) + '\n')
    })
  }
}

export function positionedText(boxes: Box[]) {
  const spots = new Map<string, { x: number; y: number; label: string; left: number; height: number }>()
  const rows = []
  for (const { text, x, y, w, h } of boxes) {
    if (!text || w <= 0 || h <= 0 || ![x, y, w, h].every(Number.isFinite)) continue
    const id = 'p' + (spots.size + 1)
    const spot = { x: Math.floor(x + w / 2), y: Math.floor(y + h / 2), label: text, left: x, height: h }
    spots.set(id, spot)
    rows.push(id + ' text ' + JSON.stringify(text) + ' at ' + spot.x + ',' + spot.y)
  }
  return { spots, rows }
}
