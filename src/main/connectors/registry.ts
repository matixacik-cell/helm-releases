/**
 * "Browse all": GitHub's MCP registry (api.mcp.github.com/v0.1/servers, the official server.json
 * shape, ~770 hand-picked servers, no key). It allows only 10 requests per short window, so the
 * list is fetched at most once a day (100 per page, ~8 pages) and kept in
 * `<userData>/connectors/registry.json`. Entries Helm cannot add safely are left out
 * (`fromRegistry`). `HELM_MCP_REGISTRY_URL` points tests at a fake registry.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fromRegistry, type MarketEntry, type RegistrySnapshot } from '@shared/mcp-market'

export const REGISTRY_URL = 'https://api.mcp.github.com/v0.1/servers'
export const REGISTRY_MAX_AGE_MS = 24 * 60 * 60 * 1000
const PAGE = 100
const MAX_PAGES = 12
const RETRY_MS = 10 * 60 * 1000

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export class RegistryCache {
  private refreshing: Promise<RegistrySnapshot> | null = null
  /** A failed fetch is not retried for 10 minutes (the registry's window), even when stale. */
  private lastTry = -Infinity

  constructor(
    private readonly file: string,
    private readonly opts: { url?: string; fetch?: typeof fetch; now?: () => number; /** Tests: a fake registry may name 127.0.0.1 servers. */ allowLoopback?: boolean } = {}
  ) {}

  snapshot(): RegistrySnapshot {
    try {
      const json: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      if (isObject(json) && Array.isArray(json.entries)) {
        return {
          entries: json.entries as MarketEntry[],
          fetchedAt: typeof json.fetchedAt === 'number' ? json.fetchedAt : null,
          problem: typeof json.problem === 'string' ? json.problem : null,
          skipped: typeof json.skipped === 'number' ? json.skipped : 0
        }
      }
    } catch {
      /* not fetched yet */
    }
    return { entries: [], fetchedAt: null, problem: null, skipped: 0 }
  }

  private now(): number {
    return (this.opts.now ?? Date.now)()
  }

  isStale(s = this.snapshot()): boolean {
    return s.fetchedAt === null || this.now() - s.fetchedAt > REGISTRY_MAX_AGE_MS
  }

  /** Fetch again if the cache is a day old (or `force` and empty). One at a time. */
  refresh(force = false): Promise<RegistrySnapshot> {
    const cur = this.snapshot()
    if (!this.isStale(cur) && !(force && cur.entries.length === 0)) return Promise.resolve(cur)
    if (this.now() - this.lastTry < RETRY_MS) return Promise.resolve(cur)
    this.refreshing ??= (this.lastTry = this.now(), this.fetchAll(cur).finally(() => (this.refreshing = null)))
    return this.refreshing
  }

  private async fetchAll(cur: RegistrySnapshot): Promise<RegistrySnapshot> {
    const f = this.opts.fetch ?? fetch
    const base = this.opts.url ?? REGISTRY_URL
    const entries: MarketEntry[] = []
    let skipped = 0
    let cursor: string | null = null
    let problem: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const u = new URL(base)
      u.searchParams.set('limit', String(PAGE))
      if (cursor) u.searchParams.set('cursor', cursor)
      let json: unknown
      try {
        const res = await f(u, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
        if (res.status === 429 || res.status === 403) {
          problem = 'GitHub’s list is busy right now. Tinihero will try again later.'
          break
        }
        if (!res.ok) {
          problem = 'GitHub’s list did not load. Tinihero will try again later.'
          break
        }
        json = await res.json()
      } catch {
        problem = 'Could not reach GitHub’s list. Check the internet and try again.'
        break
      }
      const servers = isObject(json) && Array.isArray(json.servers) ? json.servers : []
      for (const item of servers) {
        const e = fromRegistry(item, { allowLoopback: !!this.opts.allowLoopback })
        if (e) entries.push(e)
        else skipped++
      }
      const next = isObject(json) && isObject(json.metadata) ? json.metadata.nextCursor : null
      if (typeof next !== 'string' || !next || servers.length === 0) {
        cursor = null
        break
      }
      cursor = next
    }
    // A failed refresh keeps the old list and says so.
    const failedMidway = problem !== null
    const next: RegistrySnapshot = failedMidway && cur.entries.length > 0
      ? { ...cur, problem }
      : { entries: dedupe(entries), fetchedAt: failedMidway ? cur.fetchedAt : this.now(), problem, skipped }
    this.write(next)
    return next
  }

  private write(s: RegistrySnapshot): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
      const tmp = `${this.file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 })
      renameSync(tmp, this.file)
    } catch {
      /* the next refresh tries again */
    }
  }
}

/** One card per id (the registry lists some servers more than once). */
function dedupe(entries: MarketEntry[]): MarketEntry[] {
  const seen = new Set<string>()
  return entries.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)))
}
