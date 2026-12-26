/**
 * What each model name really answered as, remembered across chats (`<userData>/served-models.json`,
 * `{ "helm-custom/bleeding_edge": "DeepSeek-V4.1-Flash" }`). Filled from replies (their `model`
 * field) and, for the user's own server, from its GET /v1/models when that list says it. A new
 * chat's AI hears it from the first message on (shared/served-model.ts). No secret in it.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { servedDiffers, servedFromModelList } from '@shared/served-model'

export class ServedModels {
  private map: Record<string, string> | undefined

  constructor(private readonly file: string, private readonly onChange: () => void = () => undefined) {}

  private read(): Record<string, string> {
    if (this.map) return this.map
    try {
      const json = JSON.parse(readFileSync(this.file, 'utf8')) as unknown
      this.map = json && typeof json === 'object' && !Array.isArray(json)
        ? Object.fromEntries(Object.entries(json as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
        : {}
    } catch {
      this.map = {}
    }
    return this.map
  }

  get(model: string | undefined): string | undefined {
    return model ? this.read()[model] : undefined
  }

  all(): Record<string, string> {
    return { ...this.read() }
  }

  /** A reply (or the server's list) said what `model` really is. Same name = nothing to keep. */
  set(model: string | undefined, servedBy: string | undefined): void {
    if (!model || !servedDiffers(servedBy, model)) return
    const map = this.read()
    if (map[model] === servedBy.trim()) return
    map[model] = servedBy.trim()
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(`${this.file}.tmp`, JSON.stringify(map, null, 2))
      renameSync(`${this.file}.tmp`, this.file)
    } catch {
      // Kept for this run; the next reply writes it again.
    }
    this.onChange()
  }
}

/**
 * Ask an OpenAI-compatible server which model stands behind `id` (GET <baseUrl>/models). Undefined
 * when it does not say, needs something else, or is slow: never an error for the user.
 */
export async function probeServedModel(o: { baseUrl: string; key?: string | undefined; id: string; fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<string | undefined> {
  try {
    const res = await (o.fetchImpl ?? fetch)(`${o.baseUrl.replace(/\/+$/, '')}/models`, {
      headers: o.key ? { authorization: `Bearer ${o.key}` } : {},
      signal: AbortSignal.timeout(o.timeoutMs ?? 2_500)
    })
    if (!res.ok) return undefined
    return servedFromModelList(await res.json(), o.id)
  } catch {
    return undefined
  }
}
