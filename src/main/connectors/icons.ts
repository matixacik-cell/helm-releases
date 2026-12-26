/**
 * Logos for "Browse all" cards. The renderer may not load remote images (CSP `img-src 'self' data:`),
 * so main fetches the icon the registry entry itself names (its `icons[]`, else its GitHub org's
 * picture), only over https from a public host, only real image types, at most 200 KB, and hands
 * it back as a data: URL. Kept on disk a week (`<userData>/connectors/icons`), misses too.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validHost } from '../favicons'

const MAX = 200_000
const WEEK = 7 * 24 * 3600_000
const TYPES = new Set(['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/gif'])

export class IconCache {
  private readonly memory = new Map<string, Promise<string | null>>()

  constructor(
    private readonly dir: string,
    private readonly f: typeof fetch = fetch,
    private readonly now: () => number = Date.now
  ) {}

  get(url: string): Promise<string | null> {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      return Promise.resolve(null)
    }
    if (u.protocol !== 'https:' || !validHost(u.hostname)) return Promise.resolve(null)
    let job = this.memory.get(u.toString())
    if (!job) {
      job = this.load(u.toString())
      this.memory.set(u.toString(), job)
    }
    return job
  }

  private async load(url: string): Promise<string | null> {
    const file = join(this.dir, createHash('sha256').update(url).digest('hex').slice(0, 32))
    try {
      if (this.now() - statSync(file).mtimeMs < WEEK) {
        const text = readFileSync(file, 'utf8')
        return text === 'none' ? null : text
      }
    } catch {
      /* not cached */
    }
    const data = await this.fetchIcon(url)
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      writeFileSync(file, data ?? 'none')
    } catch {
      /* fine: memory still has it */
    }
    return data
  }

  private async fetchIcon(url: string): Promise<string | null> {
    try {
      const res = await this.f(url, { redirect: 'follow', signal: AbortSignal.timeout(8000), headers: { accept: 'image/*' } })
      if (!res.ok) return null
      const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      if (!TYPES.has(type)) return null
      if (Number(res.headers.get('content-length') ?? 0) > MAX) return null
      const body = Buffer.from(await res.arrayBuffer())
      if (!body.length || body.length > MAX) return null
      return `data:${type};base64,${body.toString('base64')}`
    } catch {
      return null
    }
  }
}
