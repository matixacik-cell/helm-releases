/**
 * Ollama and LM Studio on this computer: are they running, and which chat models do they have. Only free
 * list requests to 127.0.0.1; no model is loaded or run. Electron-free.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { LOCAL_SERVERS, type LocalModel, type LocalServerId, type LocalServers } from '@shared/local-servers'

const LIMIT_MS = 3000
type Obj = Record<string, unknown>
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x): x is Obj => !!x && typeof x === 'object') : [])
const name = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() && v.length <= 200 ? v : undefined)
/** A model that turns text into numbers for a search cannot chat. */
const EMBEDS = /embed|\bbge\b|minilm/i

export interface LocalServersOptions {
  /** Which ones he switched off. */
  file: string
  /** Hidden runs name their stand-ins here; a server without an address is never asked. */
  addresses?: Partial<Record<LocalServerId, string>>
  fetchImpl?: typeof fetch
}

export class LocalServerFinder {
  private last: LocalServers = {}
  private running: Promise<LocalServers> | undefined

  constructor(private readonly o: LocalServersOptions) {}

  /** What the last look found (nothing is asked). */
  known(): LocalServers {
    const off = this.offList()
    return Object.fromEntries(Object.entries(this.last).map(([id, s]) => [id, { ...s, ...(off.includes(id) ? { off: true as const } : {}) }]))
  }

  look(): Promise<LocalServers> {
    this.running ??= (async () => {
      const addresses = this.o.addresses
      const all = await Promise.all(LOCAL_SERVERS.map(async (s) => {
        const address = addresses ? addresses[s.id] : s.address
        const models = address && await this.models(s.id, address).catch(() => undefined)
        return models ? [[s.id, { address, models }] as const] : []
      }))
      this.last = Object.fromEntries(all.flat())
      return this.known()
    })().finally(() => { this.running = undefined })
    return this.running
  }

  setOff(id: LocalServerId, off: boolean): void {
    const next = this.offList().filter((x) => x !== id)
    if (off) next.push(id)
    mkdirSync(dirname(this.o.file), { recursive: true })
    writeFileSync(this.o.file, JSON.stringify({ off: next }))
  }

  private offList(): string[] {
    try {
      const { off } = JSON.parse(readFileSync(this.o.file, 'utf8')) as { off?: unknown }
      return Array.isArray(off) ? off.filter((x): x is string => typeof x === 'string') : []
    } catch { return [] }
  }

  private async ask(url: string, body?: object): Promise<Obj> {
    const res = await (this.o.fetchImpl ?? fetch)(url, {
      signal: AbortSignal.timeout(LIMIT_MS), redirect: 'error',
      ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
    })
    if (!res.ok) throw new Error(String(res.status))
    return await res.json() as Obj
  }

  private async models(id: LocalServerId, address: string): Promise<LocalModel[]> {
    if (id === 'ollama') {
      const names = list((await this.ask(`${address}/api/tags`)).models).flatMap((m) => name(m.name) ?? name(m.model) ?? [])
      const all = await Promise.all(names.map(async (model): Promise<LocalModel | undefined> => {
        const info = await this.ask(`${address}/api/show`, { model }).catch(() => ({} as Obj))
        const can = Array.isArray(info.capabilities) ? info.capabilities : undefined
        if (can ? !can.includes('completion') : EMBEDS.test(model)) return undefined
        const context = Object.entries((info.model_info ?? {}) as Obj).find(([k]) => k.endsWith('.context_length'))?.[1]
        return { id: model, ...(can?.includes('vision') ? { images: true } : {}), ...(can && !can.includes('tools') ? { tools: false as const } : {}), ...(typeof context === 'number' ? { context } : {}) }
      }))
      return all.filter((m): m is LocalModel => !!m)
    }
    // LM Studio's own list says what a model is; an older one only has the plain list.
    const rows = await this.ask(`${address}/api/v0/models`).then((r) => list(r.data)).catch(() => [])
    const from = rows.length ? rows : list((await this.ask(`${address}/v1/models`)).data)
    return from.flatMap((m) => {
      const model = name(m.id)
      if (!model || m.type === 'embeddings' || (!m.type && EMBEDS.test(model))) return []
      return { id: model, ...(m.type === 'vlm' ? { images: true } : {}), ...(typeof m.max_context_length === 'number' ? { context: m.max_context_length } : {}) }
    })
  }
}
