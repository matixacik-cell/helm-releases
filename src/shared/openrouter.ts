/**
 * OpenRouter's model list: what the picker offers once an OpenRouter key is saved.
 * Main fetches OpenRouter's public `GET /models` (no key sent) and keeps a cached copy;
 * this file turns that answer into Helm's list and picks the menu's short list from it
 * (`openRouterShortList`). Pure (main + renderer).
 *
 * Free models (the `:free` ids, or a price of 0) come first; paid ones after, newest first.
 */
export interface OpenRouterModel {
  /** OpenRouter's id ("meta-llama/llama-4-scout:free"); Helm stores it as `openrouter/<id>`. */
  id: string
  name: string
  free: boolean
  /** Context window in tokens (0 = not given). */
  context: number
  /** false = OpenRouter says it cannot call tools ("Chat only"); missing = unknown (older cache). */
  tools?: boolean
  /** OpenRouter says it can think (`reasoning` in supported_parameters). */
  reasoning?: boolean
  /** The effort levels OpenRouter's list says it takes, weakest first ('off' = thinking can be switched off); missing = not said. */
  efforts?: string[]
  /** Longest reply OpenRouter allows (top_provider.max_completion_tokens; 0/missing = not given). */
  maxOutput?: number
  /** OpenRouter says it can see pictures (`image` in architecture.input_modalities); missing = no. */
  images?: boolean
  /** When OpenRouter added it (Unix seconds); missing = an older Helm's copy. */
  created?: number
}

/** What the setup carries about OpenRouter (never a key). */
export interface OpenRouterCatalog {
  models: OpenRouterModel[]
  /** One plain line when the list could not be loaded (the built-in short list is used instead). */
  error?: string
}

export const OPENROUTER_PUBLIC_URL = 'https://openrouter.ai/api/v1'
/** Paid models kept at most: a safety stop well above the whole catalogue (about 380 in December 2026). */
export const OPENROUTER_PAID_CAP = 1000
/** The picker's mark for a model OpenRouter says cannot call tools. */
export const CHAT_ONLY_HINT = "Chat only, can't use tools"

/** The hint a model row shows: chat-only beats price. */
export function openRouterHint(m: OpenRouterModel, paid: string): string {
  if (m.tools === false) return CHAT_ONLY_HINT
  return m.free ? 'Free (rate-limited)' : paid
}

const EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * A model's `reasoning` object (openrouter.ai/docs/guides/best-practices/reasoning-tokens): `supported_efforts` names the
 * levels ("none" = off), null = every level, missing = no levels, only on or off; `mandatory` = never off.
 */
function readEfforts(raw: unknown): string[] | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { supported_efforts: named, mandatory } = raw as { supported_efforts?: unknown; mandatory?: unknown }
  const has = named === null ? EFFORTS : Array.isArray(named) ? named.map((e) => (e === 'none' ? 'off' : e)) : ['high']
  return EFFORTS.filter((e) => (e === 'off' ? mandatory !== true : has.includes(e)))
}

/** The levels to offer for it. A model that does not think, or thinks in one way only, has none to pick. */
export function openRouterEfforts(m: OpenRouterModel): readonly string[] {
  if (m.reasoning !== true) return []
  // OpenRouter's own routers name no levels: it hands these on to the model it picks. Some of those cannot stop thinking.
  const efforts = m.efforts ?? ['minimal', 'low', 'medium', 'high']
  return efforts.length < 2 ? [] : efforts
}

/** Helm's model id `openrouter/<id>` is a model OpenRouter says cannot call tools. */
export function isChatOnlyModel(model: string | undefined, models: readonly OpenRouterModel[]): boolean {
  if (!model?.startsWith('openrouter/')) return false
  const id = model.slice('openrouter/'.length)
  return models.find((m) => m.id === id)?.tools === false
}

export const OPENROUTER_FREE_GROUP = 'Free on OpenRouter'
export const OPENROUTER_PAID_GROUP = 'OpenRouter'

/**
 * Google's music models. They list `text` as an output (the lyrics), but every message makes a song
 * and is billed as one. By name, for lists saved before Helm knew (they carry no modalities).
 */
export const isMusicModel = (id: string): boolean => /(?:^|\/)lyria-/i.test(id)

/** Can answer in a chat: no song makers, and none of the `:batch` copies, which only take overnight batch jobs. */
export const isChatModel = (id: string): boolean => !isMusicModel(id) && !/:batch$/i.test(id)

/** Any price above 0 (per word, per request, per picture). A web search is an extra the user asks for, so it does not
* count. */
const hasPrice = (pricing: object | undefined): boolean =>
  Object.entries(pricing ?? {}).some(([what, price]) => what !== 'web_search' && Number(price) > 0)

const isZero = (v: unknown): boolean => v !== undefined && v !== null && v !== '' && Number(v) === 0

/** OpenRouter's `{ data: [...] }` answer -> Helm's list (free first, then the newest paid ones). */
export function parseOpenRouterModels(json: unknown): OpenRouterModel[] {
  const data = (json as { data?: unknown })?.data
  if (!Array.isArray(data)) throw new Error('not a model list')
  const free: OpenRouterModel[] = []
  const paid: OpenRouterModel[] = []
  const seen = new Set<string>()
  for (const raw of data) {
    const m = raw as { id?: unknown; name?: unknown; pricing?: { prompt?: unknown; completion?: unknown; request?: unknown }; context_length?: unknown; created?: unknown; architecture?: { input_modalities?: unknown; output_modalities?: unknown }; supported_parameters?: unknown; reasoning?: unknown; top_provider?: { max_completion_tokens?: unknown } }
    if (typeof m.id !== 'string' || !/^~?[\w.-]+\/[\w.:~-]+$/.test(m.id) || seen.has(m.id)) continue
    // Image/audio makers are not chat models.
    const out = m.architecture?.output_modalities
    if (Array.isArray(out) && !out.includes('text')) continue
    // Sound billed per piece, not per word: a song maker, even when it also returns text.
    if (!isChatModel(m.id) || Array.isArray(out) && out.includes('audio') && Number(m.pricing?.request) > 0) continue
    seen.add(m.id)
    const isFree = (m.id.endsWith(':free') || (isZero(m.pricing?.prompt) && isZero(m.pricing?.completion))) && !hasPrice(m.pricing)
    const name = (typeof m.name === 'string' && m.name.trim() ? m.name.trim() : m.id).replace(/\s*\(free\)\s*$/i, '')
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters.filter((p): p is string => typeof p === 'string') : undefined
    const efforts = readEfforts(m.reasoning)
    const maxOut = Number(m.top_provider?.max_completion_tokens)
    const input = m.architecture?.input_modalities
    const entry: OpenRouterModel = {
      id: m.id,
      name,
      free: isFree,
      context: Number(m.context_length) > 0 ? Math.floor(Number(m.context_length)) : 0,
      ...(Number(m.created) > 0 ? { created: Math.floor(Number(m.created)) } : {}),
      // Only a list that names its parameters can say "no tools"; without one, assume it can.
      ...(params ? { tools: params.includes('tools'), reasoning: params.includes('reasoning') } : {}),
      ...(efforts ? { efforts } : {}),
      ...(maxOut > 0 ? { maxOutput: Math.floor(maxOut) } : {}),
      ...(Array.isArray(input) && input.includes('image') ? { images: true } : {})
    }
    ;(isFree ? free : paid).push(entry)
  }
  free.sort((a, b) => a.name.localeCompare(b.name))
  paid.sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
  return [...free, ...paid.slice(0, OPENROUTER_PAID_CAP)]
}

/** The makers Helm leads with, as OpenRouter names them, in the short list's order. */
const SHORT_LIST_MAKERS = ['deepseek', 'moonshotai', 'z-ai', 'minimax', 'qwen']
/** Then the other big makers: each one's newest full model. */
const SHORT_LIST_BIG = ['anthropic', 'openai', 'google', 'x-ai', 'mistralai', 'meta', 'nvidia', 'tencent']
/** And the newest full models that are free, from anybody. */
const SHORT_LIST_FREE = 3
/** OpenRouter's own: one picks a model per message (paid), one picks among the free models. */
const SHORT_LIST_ROUTERS = ['openrouter/auto', 'openrouter/free']
/** Shown only when OpenRouter lists none of the above for this key. */
const SHORT_LIST_FALLBACK = 10

/** Words in a model's id that say "small, quick or for one job", not the maker's full model. */
const SMALL_OR_SPECIAL = /^(?:flash\w*|nano|mini|lite|air|small|tiny|turbo|fast|haiku|luna|cyber|image|banana|toolcall|lightning|prime|vl|vision|\d[\d.]*v|omni|audio|ocr|guard|safeguard|code|coder|math|prover|exp|legal)$/
/** A size in the id ("35b") under this many billion parameters is a small model. */
const FULL_SIZE_B = 200

function isSmallOrSpecial(id: string): boolean {
  return id.slice(id.indexOf('/') + 1).toLowerCase().split(/[-_:]/)
    .some((word) => SMALL_OR_SPECIAL.test(word) || Number(/^(\d+(?:\.\d+)?)b$/.exec(word)?.[1] ?? FULL_SIZE_B) < FULL_SIZE_B)
}

/** A maker's models that can use tools, newest first. */
const newestOf = (models: readonly OpenRouterModel[], maker: string): OpenRouterModel[] => models
  .filter((m) => m.id.startsWith(`${maker}/`) && m.tools !== false && !/:(?!free$)/.test(m.id))
  // A list from an older Helm has no dates, but its paid models already stand newest first.
  .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || Number(a.free) - Number(b.free))

/**
 * The menu's short list, about 20, worked out from OpenRouter's own live list so it never goes stale: per lead
 * maker its newest full model that can use tools, that model's free copy when there is one, then the maker's
 * newest model of all when that is a small or special one. Then the other big makers' newest full model, the
 * newest free ones, and OpenRouter's two routers.
 */
export function openRouterShortList(models: readonly OpenRouterModel[]): OpenRouterModel[] {
  const byId = new Map(models.map((m) => [m.id, m]))
  const out = new Set<OpenRouterModel>()
  const full = (list: OpenRouterModel[]) => list.find((m) => !isSmallOrSpecial(m.id))
  for (const maker of SHORT_LIST_MAKERS) {
    const newest = newestOf(models, maker)
    const lead = full(newest) ?? newest[0]
    if (!lead) continue
    const base = lead.id.replace(/:free$/, '')
    const twin = byId.get(`${base}:free`)
    out.add(lead)
    if (twin) out.add(twin)
    const latest = newest[0]!
    if (latest.id.replace(/:free$/, '') !== base) out.add(latest)
  }
  for (const maker of SHORT_LIST_BIG) {
    const newest = newestOf(models, maker)
    const best = full(newest.filter((m) => !m.free)) ?? full(newest)
    if (best) out.add(best)
  }
  if (!out.size && !SHORT_LIST_ROUTERS.some((id) => byId.has(id))) return models.slice(0, SHORT_LIST_FALLBACK)
  const free = models.filter((m) => /^\w.*:free$/.test(m.id) && m.tools !== false && !isSmallOrSpecial(m.id) && !out.has(m))
  for (const m of free.sort((a, b) => (b.created ?? 0) - (a.created ?? 0)).slice(0, SHORT_LIST_FREE)) out.add(m)
  for (const id of SHORT_LIST_ROUTERS) if (byId.has(id)) out.add(byId.get(id)!)
  return [...out]
}
