/**
 * Site icons for the source chips under an answer. The renderer may not load
 * remote images (its CSP is `img-src 'self' data:`), so main fetches the site's
 * own favicon (never a third-party favicon service), keeps it small, and hands
 * it back as a data: URL. Cached in memory and on disk (`<userData>/favicons`),
 * misses too, so a site is asked at most once a week.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const TIMEOUT_MS = 5000
const MAX_ICON = 100_000
const MAX_PAGE = 300_000
const WEEK = 7 * 24 * 3600_000
const MISS = 'none'

/** A public web host ("github.com", "docs.slint.dev"); never a local or private address. */
export function validHost(host: string): boolean {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host) || host.length > 253) return false
  if (/^(\d+\.){3}\d+$/.test(host)) return false
  return !/(^|\.)(localhost|local|internal|lan|home|corp|ts\.net)$/i.test(host)
}

/** `<link rel="icon" href>` (or apple-touch-icon) of a page, absolute. */
export function iconHref(html: string, base: string): string | undefined {
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0]
    const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase() ?? ''
    if (!/(^|\s)(icon|shortcut icon|apple-touch-icon)(\s|$)/.test(rel)) continue
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]
    if (!href) continue
    try {
      return new URL(href.replace(/&amp;/g, '&'), base).toString()
    } catch {
      // next
    }
  }
  return undefined
}

type Fetch = typeof fetch

async function get(url: string, max: number, f: Fetch): Promise<{ type: string; body: Buffer } | undefined> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  try {
    const res = await f(url, { signal: ctl.signal, redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 Helm/1.0 (favicon)' } })
    if (!res.ok) return undefined
    const len = Number(res.headers.get('content-length') ?? 0)
    if (len > max) return undefined
    const body = Buffer.from(await res.arrayBuffer())
    if (body.length === 0 || body.length > max) return undefined
    return { type: (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase(), body }
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function sniff(body: Buffer, type: string): string | undefined {
  if (body[0] === 0x89 && body[1] === 0x50) return 'image/png'
  if (body[0] === 0x00 && body[1] === 0x00 && body[2] === 0x01) return 'image/x-icon'
  if (body[0] === 0x47 && body[1] === 0x49) return 'image/gif'
  if (body[0] === 0xff && body[1] === 0xd8) return 'image/jpeg'
  if (body.subarray(0, 4).toString() === 'RIFF') return 'image/webp'
  const head = body.subarray(0, 200).toString().trimStart()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && body.toString().includes('<svg'))) return 'image/svg+xml'
  return type.startsWith('image/') ? type : undefined
}

export class Favicons {
  private readonly memory = new Map<string, Promise<string | null>>()

  constructor(
    private readonly dir: string | undefined,
    private readonly fetchImpl: Fetch = fetch
  ) {}

  /** data: URL of the site's icon, or null (no icon / not reachable / not a public host). */
  get(host: string): Promise<string | null> {
    const h = host.trim().toLowerCase().replace(/^www\./, '')
    if (!validHost(h)) return Promise.resolve(null)
    let p = this.memory.get(h)
    if (!p) {
      p = this.load(h)
      this.memory.set(h, p)
    }
    return p
  }

  private file(host: string): string | undefined {
    return this.dir ? join(this.dir, `${host}.txt`) : undefined
  }

  private async load(host: string): Promise<string | null> {
    const file = this.file(host)
    if (file) {
      try {
        if (Date.now() - statSync(file).mtimeMs < WEEK) {
          const saved = readFileSync(file, 'utf8')
          return saved === MISS ? null : saved
        }
      } catch {
        // not cached yet
      }
    }
    const url = await this.fetchIcon(host)
    if (file) {
      try {
        mkdirSync(this.dir!, { recursive: true })
        writeFileSync(file, url ?? MISS)
      } catch {
        // cache is best effort
      }
    }
    return url
  }

  private async fetchIcon(host: string): Promise<string | null> {
    const asData = (r: { type: string; body: Buffer } | undefined) => {
      if (!r) return null
      const type = sniff(r.body, r.type)
      return type ? `data:${type};base64,${r.body.toString('base64')}` : null
    }
    const direct = asData(await get(`https://${host}/favicon.ico`, MAX_ICON, this.fetchImpl))
    if (direct) return direct
    const page = await get(`https://${host}/`, MAX_PAGE, this.fetchImpl)
    const href = page ? iconHref(page.body.toString('utf8'), `https://${host}/`) : undefined
    if (!href || !/^https:\/\//.test(href)) return null
    return asData(await get(href, MAX_ICON, this.fetchImpl))
  }
}
