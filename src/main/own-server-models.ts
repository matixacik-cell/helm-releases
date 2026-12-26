/**
 * What the user's own server ("Your own API": Ollama, LM Studio, any OpenAI-compatible one) has to offer: the names in
 * its `GET <address>/models`. Only the address the user typed is ever asked. The last answer is kept in
 * `<userData>/own-server-models.json`, so the menu still lists them while the server is off.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { safeBaseUrl } from '@shared/edition'
import { looksLikeChat } from './api-key-catalog'

/** How long an answer counts as fresh. A model pulled in Ollama shows up when the window is looked at again. */
const FRESH_MS = 30_000
/** A safety stop for a server that lists a whole catalogue. */
const MOST = 500

interface Saved { baseUrl: string; ids: string[] }

export class OwnServerModels {
  private saved?: Saved | null
  private asked?: { baseUrl: string; at: number }

  constructor(private readonly file: string, private readonly fetchImpl: typeof fetch = fetch) {}

  private read(): Saved | null {
    if (this.saved !== undefined) return this.saved
    try {
      const { baseUrl, ids } = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Saved>
      this.saved = typeof baseUrl === 'string' && Array.isArray(ids) ? { baseUrl, ids: ids.filter((id) => typeof id === 'string') } : null
    } catch {
      this.saved = null
    }
    return this.saved
  }

  /** The names this address gave last. */
  ids(baseUrl: string): string[] {
    const saved = this.read()
    return saved?.baseUrl === baseUrl ? saved.ids : []
  }

  /** Ask again. True = the list changed; a server that is off or has no such list changes nothing. */
  async refresh(baseUrl: string, key: string | undefined): Promise<boolean> {
    if (this.asked?.baseUrl === baseUrl && Date.now() - this.asked.at < FRESH_MS) return false
    // A key goes out only over HTTPS or to this computer.
    if (key && !safeBaseUrl(baseUrl)) return false
    this.asked = { baseUrl, at: Date.now() }
    try {
      const res = await this.fetchImpl(`${baseUrl.replace(/\/+$/, '')}/models`, {
        headers: key ? { authorization: `Bearer ${key}` } : {}, redirect: 'error', signal: AbortSignal.timeout(5_000)
      })
      if (!res.ok) return false
      const { data } = await res.json() as { data?: unknown }
      if (!Array.isArray(data)) return false
      const ids = [...new Set(data.map((m) => (m as { id?: unknown } | null)?.id))]
        .filter((id): id is string => typeof id === 'string' && /^[^\s\p{Cc}]{1,200}$/u.test(id) && !(key && id.includes(key)) && looksLikeChat(id)).slice(0, MOST)
      if (JSON.stringify(ids) === JSON.stringify(this.ids(baseUrl))) return false
      this.saved = { baseUrl, ids }
      try {
        mkdirSync(dirname(this.file), { recursive: true })
        writeFileSync(this.file, JSON.stringify(this.saved), { mode: 0o600 })
      } catch {
        // Kept for this run.
      }
      return true
    } catch {
      return false
    }
  }
}
