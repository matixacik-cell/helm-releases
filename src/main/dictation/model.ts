/**
 * The speech model on Windows: downloaded once from its official home, checked against a pinned SHA-256, never bundled.
 * It resumes after a cancel or a dropped connection (Range requests into a .partial file) and only becomes the real file
 * once the checksum matches. One download at a time.
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, promises as fs, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { SPEECH_MODEL, type SpeechModelStatus } from '@shared/dictation'

export interface ModelFile {
  name: string
  url: string
  sha256: string
  bytes: number
}

export interface ModelDeps {
  dir: string
  model?: ModelFile
  fetch: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>
  emit: (s: SpeechModelStatus) => void
  /** Free bytes on the disk that holds `dir`. */
  freeBytes?: (dir: string) => Promise<number>
  retryMs?: number
}

const RETRIES = 3
const EMIT_EVERY_MS = 120

/** Room for the file, plus a margin so we never fill someone's disk to the last byte. */
const MARGIN = 200 * 1024 * 1024

const sha256OfFile = (file: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject)
  })

const isDiskFull = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOSPC'

export class ModelManager {
  private readonly model: ModelFile
  private readonly file: string
  private readonly part: string
  private readonly stamp: string
  private abort: AbortController | null = null
  private running: Promise<void> | null = null
  private current: SpeechModelStatus

  constructor(private readonly d: ModelDeps) {
    this.model = d.model ?? SPEECH_MODEL
    this.file = join(d.dir, this.model.name)
    this.part = `${this.file}.partial`
    this.stamp = `${this.file}.verified`
    this.current = this.read()
  }

  /** What is on disk. A file counts only with its stamp: the checksum matched when it landed. */
  private read(): SpeechModelStatus {
    const total = this.model.bytes
    if (existsSync(this.file) && existsSync(this.stamp) && statSync(this.file).size === total) return { state: 'ready', received: total, total }
    return { state: 'missing', received: existsSync(this.part) ? Math.min(statSync(this.part).size, total) : 0, total }
  }

  private set(s: SpeechModelStatus): void {
    this.current = s
    this.d.emit(s)
  }

  get status(): SpeechModelStatus {
    return this.running ? this.current : (this.current = this.keepFailure(this.read()))
  }

  /** A failure stays on screen until the next attempt, unless the file has turned up. */
  private keepFailure(next: SpeechModelStatus): SpeechModelStatus {
    return this.current.state === 'failed' && next.state !== 'ready' ? { ...this.current, received: next.received } : next
  }

  /** The model file, when it is ready to load. */
  get path(): string | null {
    return this.read().state === 'ready' ? this.file : null
  }

  download(): Promise<void> {
    if (this.running) return this.running
    if (this.read().state === 'ready') {
      this.set(this.read())
      return Promise.resolve()
    }
    const run = this.run().finally(() => {
      this.running = null
      this.abort = null
    })
    this.running = run
    return run
  }

  cancel(): void {
    this.abort?.abort()
  }

  /** Deletes the model and any partial file. */
  async remove(): Promise<void> {
    this.cancel()
    await this.running?.catch(() => undefined)
    await Promise.all([this.file, this.part, this.stamp].map((f) => fs.rm(f, { force: true })))
    this.current = this.read()
    this.d.emit(this.current)
  }

  /** The helper could not read a file that had passed: treat it as broken, so the next download replaces it. */
  async invalidate(): Promise<void> {
    await Promise.all([this.file, this.stamp].map((f) => fs.rm(f, { force: true })))
    this.set({ state: 'failed', received: 0, total: this.model.bytes, error: 'checksum' })
  }

  private async run(): Promise<void> {
    const total = this.model.bytes
    this.abort = new AbortController()
    const signal = this.abort.signal
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const done = existsSync(this.part) ? statSync(this.part).size : 0
      this.set({ state: 'downloading', received: Math.min(done, total), total })
      const free = await this.d.freeBytes?.(this.d.dir)
      if (free !== undefined && free < total - done + MARGIN) return this.set({ state: 'failed', received: done, total, error: 'disk' })
      let attempt = 0
      for (;;) {
        try {
          await this.fetchRest(signal)
          break
        } catch (err) {
          if (signal.aborted) throw err
          if (isDiskFull(err)) throw err
          if (++attempt >= RETRIES) throw err
          await new Promise((r) => setTimeout(r, (this.d.retryMs ?? 1500) * attempt))
        }
      }
      this.set({ state: 'verifying', received: total, total })
      const hash = await sha256OfFile(this.part)
      if (hash !== this.model.sha256) {
        await fs.rm(this.part, { force: true })
        return this.set({ state: 'failed', received: 0, total, error: 'checksum' })
      }
      await fs.rename(this.part, this.file)
      await fs.writeFile(this.stamp, `${hash}\n`)
      this.set({ state: 'ready', received: total, total })
    } catch (err) {
      const received = existsSync(this.part) ? Math.min(statSync(this.part).size, total) : 0
      if (signal.aborted) this.set({ state: 'missing', received, total })
      else this.set({ state: 'failed', received, total, error: isDiskFull(err) ? 'disk' : 'network' })
    }
  }

  /** Downloads whatever is still missing into the partial file. */
  private async fetchRest(signal: AbortSignal): Promise<void> {
    const total = this.model.bytes
    const have = existsSync(this.part) ? statSync(this.part).size : 0
    if (have > total) await fs.rm(this.part, { force: true })
    const from = have > total ? 0 : have
    if (from === total) return
    const res = await this.d.fetch(this.model.url, { headers: from > 0 ? { Range: `bytes=${from}-` } : {}, signal })
    if (res.status === 416) {
      // The server says we already have it all, or the partial is junk. The checksum decides.
      await res.body?.cancel()
      return
    }
    if (!res.ok || !res.body) throw new Error(`http ${res.status}`)
    const resuming = res.status === 206
    if (from > 0 && !resuming) await fs.rm(this.part, { force: true })
    let received = resuming ? from : 0
    let lastEmit = 0
    const count = new Transform({
      transform: (chunk: Buffer, _e, cb) => {
        received += chunk.length
        const now = Date.now()
        if (now - lastEmit >= EMIT_EVERY_MS) {
          lastEmit = now
          this.set({ state: 'downloading', received: Math.min(received, total), total })
        }
        cb(null, chunk)
      }
    })
    await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream), count, createWriteStream(this.part, { flags: resuming ? 'a' : 'w' }), { signal })
    this.set({ state: 'downloading', received: Math.min(received, total), total })
  }
}
