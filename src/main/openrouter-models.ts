/**
 * OpenRouter's model list for the picker. One GET of OpenRouter's PUBLIC `/models`
 * (no key is sent: the list is the same for everyone), cached in memory and in
 * `<userData>/openrouter-models.json` for 6 hours, so the menu works offline and a
 * restart does not refetch. `HELM_OPENROUTER_URL` points it (and Pi) at a fake in tests.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { OPENROUTER_PUBLIC_URL, parseOpenRouterModels, type OpenRouterCatalog, type OpenRouterModel } from '@shared/openrouter'

export const OPENROUTER_CACHE_MS = 6 * 60 * 60 * 1000

/** OpenRouter's API base: the test knob, else the real one. */
export function openRouterBaseUrl(env: Record<string, string | undefined> = process.env): string {
  return (env.HELM_OPENROUTER_URL?.trim() || OPENROUTER_PUBLIC_URL).replace(/\/+$/, '')
}

/** Bumped when the saved list gains a field or drops models: an older copy is still used, but fetched again at once. */
export const OPENROUTER_CACHE_VERSION = 5

interface CacheFile {
  /** 2 = carries `images`, 3 = no music models, 4 = dates and the whole catalogue, 5 = effort levels (missing = an older Helm's copy). */
  v?: number
  at: number
  base: string
  models: OpenRouterModel[]
}

export class OpenRouterModels {
  private mem?: CacheFile
  private inflight?: Promise<OpenRouterCatalog>

  constructor(
    private readonly o: { cacheFile: string; env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; now?: () => number }
  ) {}

  private now(): number {
    return this.o.now?.() ?? Date.now()
  }

  private base(): string {
    return openRouterBaseUrl(this.o.env ?? process.env)
  }

  private readCache(): CacheFile | undefined {
    if (this.mem) return this.mem
    try {
      const j = JSON.parse(readFileSync(this.o.cacheFile, 'utf8')) as CacheFile
      if (typeof j.at === 'number' && Array.isArray(j.models) && j.base === this.base()) this.mem = j
    } catch {
      // no cache yet
    }
    return this.mem
  }

  /** The last list Helm has (possibly stale), for Pi's models.json. */
  cached(): OpenRouterModel[] {
    return this.readCache()?.models ?? []
  }

  /** The list for the picker: the cache while fresh, else one fetch (a failure keeps the old copy). */
  async get(force = false): Promise<OpenRouterCatalog> {
    const c = this.readCache()
    if (!force && c && c.v === OPENROUTER_CACHE_VERSION && this.now() - c.at < OPENROUTER_CACHE_MS) return { models: c.models }
    this.inflight ??= this.fetchList().finally(() => (this.inflight = undefined))
    return this.inflight
  }

  private async fetchList(): Promise<OpenRouterCatalog> {
    const base = this.base()
    const old = this.readCache()?.models ?? []
    try {
      const res = await (this.o.fetchImpl ?? fetch)(`${base}/models`, { signal: AbortSignal.timeout(12_000) })
      if (!res.ok) return { models: old, error: `OpenRouter's model list answered with an error (${res.status}).` }
      const models = parseOpenRouterModels(await res.json())
      this.mem = { v: OPENROUTER_CACHE_VERSION, at: this.now(), base, models }
      try {
        mkdirSync(dirname(this.o.cacheFile), { recursive: true })
        writeFileSync(this.o.cacheFile, JSON.stringify(this.mem), { mode: 0o600 })
      } catch {
        // the memory copy still works
      }
      return { models }
    } catch {
      return { models: old, error: "Can't reach OpenRouter to load its models. Check your internet connection." }
    }
  }
}
