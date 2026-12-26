/**
 * The pictures on the Sites page: each site's own first page, small, kept on disk and taken again
 * when the site's files change. One at a time. A plain HTML site is served by Helm for the moment of
 * the picture; a site with a dev server is only photographed while it runs (Helm never starts the user's
 * project's code for a picture). Electron-free: `take` is take-picture.ts in the app, a fake in tests.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { SiteInfo, SitePicture } from '../../shared/sites'
import { changedAt, detectSite } from './detect'
import { startStaticServer } from './static-server'

/** A JPEG of the page at this address, or null when there is nothing to show. `signal` = Helm is quitting. */
export type TakePicture = (url: string, signal: AbortSignal) => Promise<Buffer | null>

/** A site that could not be photographed is left alone this long, unless its files change. */
const RETRY_MS = 60_000
const MAX_KEPT = 200

export interface SitePicturesOptions {
  dir: string
  take: TakePicture
  runningUrl: (id: string) => string | null
  emit: (picture: SitePicture) => void
  now?: () => number
}

export class SitePictures {
  private queue: Promise<void> = Promise.resolve()
  private readonly waiting = new Set<string>()
  private readonly failed = new Map<string, { version: number; at: number }>()
  private readonly quit = new AbortController()

  constructor(private readonly opts: SitePicturesOptions) {}

  /** The saved picture, at once. When the site changed since (or has none), a new one is taken and sent with `emit`. */
  async get(dir: string): Promise<SitePicture | null> {
    const site = await detectSite(dir)
    if (!site) return null
    const version = await changedAt(site.dir)
    const saved = await this.saved(site.id)
    if (saved?.version !== version) this.request(site, version)
    if (!saved) return null
    return readFile(join(this.opts.dir, saved.file)).then((jpeg) => picture(site.id, jpeg), () => null)
  }

  /** Nothing more is taken (quit). */
  stop(): void {
    this.quit.abort()
  }

  private request(site: SiteInfo, version: number): void {
    if (this.waiting.has(site.id) || this.quit.signal.aborted) return
    if (site.framework !== 'static' && !this.opts.runningUrl(site.id)) return
    const failed = this.failed.get(site.id)
    if (failed && failed.version === version && this.now() - failed.at < RETRY_MS) return
    this.waiting.add(site.id)
    this.queue = this.queue.then(async () => {
      const jpeg = await this.photograph(site).catch(() => null)
      if (this.quit.signal.aborted) return
      if (!jpeg) return void this.failed.set(site.id, { version, at: this.now() })
      this.failed.delete(site.id)
      await this.save(site.id, version, jpeg).catch(() => undefined)
      this.opts.emit(picture(site.id, jpeg))
    }).finally(() => this.waiting.delete(site.id))
  }

  private async photograph(site: SiteInfo): Promise<Buffer | null> {
    if (this.quit.signal.aborted) return null
    if (site.framework !== 'static') {
      const url = this.opts.runningUrl(site.id)
      return url ? this.opts.take(url, this.quit.signal) : null
    }
    const server = await startStaticServer(site.dir, 0, '127.0.0.1', () => undefined)
    try {
      return await this.opts.take(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, this.quit.signal)
    } finally {
      server.close()
      server.closeAllConnections()
    }
  }

  /** Files are `<site>-<version>.jpg`: the name says which state of the site it shows. */
  private async files(): Promise<string[]> {
    return (await readdir(this.opts.dir).catch(() => [])).filter((name) => name.endsWith('.jpg'))
  }

  private async saved(id: string): Promise<{ file: string; version: number } | null> {
    const prefix = `${fileKey(id)}-`
    const file = (await this.files()).find((name) => name.startsWith(prefix))
    return file ? { file, version: Number(file.slice(prefix.length, -4)) } : null
  }

  private async save(id: string, version: number, jpeg: Buffer): Promise<void> {
    await mkdir(this.opts.dir, { recursive: true })
    const prefix = `${fileKey(id)}-`
    const file = `${prefix}${version}.jpg`
    const half = join(this.opts.dir, `${file}.part`)
    await writeFile(half, jpeg)
    await rename(half, join(this.opts.dir, file))
    const others = (await this.files()).filter((name) => name !== file)
    const old = others.filter((name) => name.startsWith(prefix))
    const kept = others.filter((name) => !name.startsWith(prefix))
    if (kept.length >= MAX_KEPT) {
      const byAge = await Promise.all(kept.map(async (name) => ({ name, at: await stat(join(this.opts.dir, name)).then((st) => st.mtimeMs, () => 0) })))
      old.push(...byAge.sort((a, b) => a.at - b.at).slice(0, kept.length - MAX_KEPT + 1).map((f) => f.name))
    }
    await Promise.all(old.map((name) => rm(join(this.opts.dir, name), { force: true })))
  }

  private now(): number {
    return (this.opts.now ?? Date.now)()
  }
}

function fileKey(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 24)
}

function picture(id: string, jpeg: Buffer): SitePicture {
  return { id, src: `data:image/jpeg;base64,${jpeg.toString('base64')}` }
}

/** What a page being photographed may load: its own address (host and port), and data it made itself. */
export function mayLoad(url: string, host: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol === 'data:' || u.protocol === 'blob:') return true
    return /^(https?|wss?):$/.test(u.protocol) && u.host === host
  } catch {
    return false
  }
}
