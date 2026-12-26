import { apiKeyProvider, detectApiKeyProvider, keyMakerName, makerPlan, planOfMaker, type ApiKeyConnection, type ApiKeyProvider, type KeyConnectionId, type KeyRegion, type PlanId } from '@shared/api-key-providers'
import { prettyModelName } from '@shared/subscriptions'
import { currentPiModel, providerInfo } from '@shared/providers'

export const API_KEY_BASE_URLS: Record<ApiKeyProvider, string> = {
  deepseek: 'https://api.deepseek.com',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  xai: 'https://api.x.ai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  mistral: 'https://api.mistral.ai/v1',
  moonshotai: 'https://api.moonshot.ai/v1',
  together: 'https://api.together.ai/v1',
  fireworks: 'https://api.fireworks.ai/inference/v1',
  perplexity: 'https://api.perplexity.ai/orchestrator/v1',
  cerebras: 'https://api.cerebras.ai/v1',
  // Pay-per-use addresses only, from each maker's own docs. Monthly plans: PLAN_BASE_URLS.
  // Anthropic's format: platform.minimax.io/docs/api-reference/text-anthropic-api
  minimax: 'https://api.minimax.io/anthropic/v1',
  // Not `/api/coding/paas/v4`, the GLM Coding Plan: docs.z.ai/api-reference/introduction
  zai: 'https://api.z.ai/api/paas/v4',
  // Singapore: a key from another Model Studio region is refused here.
  qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'
}

/**
 * The same makers' pay-per-use service in mainland China: another account system, so a key works at one of the two.
 * From each maker's own docs. DeepSeek has one address for everyone: api-docs.deepseek.com/zh-cn.
 */
const MAINLAND_BASE_URLS: Partial<Record<ApiKeyProvider, string>> = {
  // platform.kimi.com/docs/api/overview
  moonshotai: 'https://api.moonshot.cn/v1',
  // platform.minimax.cn/docs/api-reference/text-anthropic-api
  minimax: 'https://api.minimax.cn/anthropic/v1',
  // help.aliyun.com/zh/model-studio/regions
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  // docs.bigmodel.cn/cn/api/introduction. One company runs BigModel and Z.ai: docs.bigmodel.cn/cn/terms/account-service.
  // Not `/api/coding/paas/v4`, the GLM Coding Plan.
  zai: 'https://open.bigmodel.cn/api/paas/v4'
}

/** Monthly plans, from the makers' own plan pages. MiniMax's plan has no address of its own. */
const PLAN_BASE_URLS: Record<PlanId, Record<KeyRegion, string>> = {
  'moonshotai-plan': { intl: 'https://api.kimi.ai/coding/v1', cn: 'https://api.kimi.com/coding/v1' },
  'minimax-plan': { intl: 'https://api.minimax.io/anthropic/v1', cn: 'https://api.minimax.cn/anthropic/v1' },
  'qwen-plan': { intl: 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1', cn: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' }
}

/** The one official address a connection's key may go to. */
export function keyBaseUrl(id: KeyConnectionId, region: KeyRegion = 'intl'): string {
  const plan = makerPlan(id)
  if (plan) return PLAN_BASE_URLS[plan.id][region]
  const maker = id as ApiKeyProvider
  return (region === 'cn' && MAINLAND_BASE_URLS[maker]) || API_KEY_BASE_URLS[maker]
}

/** These speak Anthropic's Messages format, so their key goes in `x-api-key` and their list comes in pages. */
export const usesMessagesFormat = (provider: string): boolean => provider === 'anthropic' || provider === 'minimax' || provider === 'minimax-plan'

export type ModelCatalog = { ok: true; connection: ApiKeyConnection; rows: unknown[] } | { ok: false; detail: string; rejected?: true }
export interface KeyCheckOptions {
  /** Where a saved key's account is. A pasted key finds this out by itself (checkMakerKey). */
  region?: KeyRegion
  fetchImpl?: typeof fetch
  /** This app's own name and version, sent to a plan (Kimi's rules: a tool says who it is). */
  userAgent?: string
}
const fail = (detail: string) => ({ ok: false, detail } as const)
const asRecord = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {}

/**
 * Words in an id that say "not a chat": makers put picture, sound, search and one-job models in the same list, most of
 * them with nothing else that tells. Everything not named here stays, so a new chat model shows up by itself.
 */
const NOT_CHAT = new RegExp(`(?:^|[-_/.:])(?:${[
  'embed\\w*', 'rerank\\w*', 'bge', 'minilm', 'moderation', 'guard', 'safeguard', 'ocr', 'classifier', // sorts, searches or checks text
  'whisper', 'tts', 'asr', 'stt', 'audio', 'realtime', 'live', 'livetranslate', 'transcribe\\w*', 'voxtral', 'orpheus', 'cosyvoice', 'paraformer', 'sambert', 'gemini-omni', 'speech', // sound
  'image', 'images', 'imagen', 'dall-e', 'veo', 'sora', 'video', 'wan\\d[\\d.]*', 'wanx?', 'happy\\w+', 'nano-banana', 'flux', 'lyria', 'imagine', // pictures, video, music
  'mt', 'translate', 'robotics', 'computer-use', 'deep-research', 'multi-agent', 'cyber', 'rosalind' // one job, or for approved organisations only
].join('|')})(?:$|[-_/.:\\d])`, 'i')
/** They answer, but cannot use tools: OpenAI's chat-only names and Perplexity's own search models. */
const NO_TOOLS = /^(?:babbage|davinci|gpt-3\.5-turbo-instruct|chatgpt-|gpt-[\d.]+-chat)|-search-(?:preview|api)|(?:^|\/)sonar/i

/** The id of a model that answers in a chat, by its name alone (your own server's list says nothing more). */
export const looksLikeChat = (id: string): boolean => !NOT_CHAT.test(id)

/** What a maker's own list says against a model: not a chat model, cannot use tools, or already gone. */
function ruledOut(model: Record<string, unknown>): boolean {
  const can = asRecord(model.capabilities)
  const gone = typeof model.deprecation === 'string' ? Date.parse(model.deprecation) : NaN
  return Array.isArray(model.output_modalities) && !model.output_modalities.includes('text') ||
    // Mistral says "base" or "fine-tuned" here, and what a model can do in `capabilities`.
    typeof model.type === 'string' && !['chat', 'language', 'text', 'model', 'base', 'fine-tuned'].includes(model.type.toLowerCase()) ||
    can.completion_chat === false || model.supports_chat === false ||
    can.function_calling === false || model.supports_tools === false ||
    model.active === false || model.archived === true || gone < Date.now()
}

/** What is wrong with a pasted text before anyone is asked: not one key, or plainly another maker's. */
function keyProblem(maker: ApiKeyProvider, key: string): string | undefined {
  if (key.length < 6 || key.length > 1024 || !/^[\x21-\x7e]+$/.test(key)) return 'Paste a single API key with no spaces.'
  const detected = detectApiKeyProvider(key)
  return detected && detected !== maker ? `That looks like a ${apiKeyProvider(detected)?.label} key.` : undefined
}

/** A bounded list request to one known provider. Never relay auth through a redirect. */
export async function listKeyModels(provider: KeyConnectionId, key: string, { region = 'intl', fetchImpl = fetch, userAgent }: KeyCheckOptions = {}): Promise<ModelCatalog> {
  const plan = makerPlan(provider)
  const maker = plan?.maker ?? provider
  const name = plan ? keyMakerName(plan.maker) : apiKeyProvider(provider)?.label
  if (!name) return fail('Choose an API provider.')
  const problem = keyProblem(maker as ApiKeyProvider, key)
  if (problem) return fail(problem)
  const endpoint = new URL(`${keyBaseUrl(provider, region)}/models${provider === 'openrouter' ? '/user' : ''}`)
  const headers: Record<string, string> = { accept: 'application/json', ...(plan && userAgent ? { 'user-agent': userAgent } : {}) }
  if (usesMessagesFormat(provider)) {
    headers['x-api-key'] = key
    headers['anthropic-version'] = '2023-06-01'
    endpoint.searchParams.set('limit', '1000')
  } else if (provider === 'google') {
    headers['x-goog-api-key'] = key
    endpoint.searchParams.set('pageSize', '1000')
  } else {
    headers.authorization = `Bearer ${key}`
  }
  const signal = AbortSignal.timeout(12_000)
  const rows: unknown[] = []
  try {
    for (let page = 0; page < 10; page++) {
      let res: Response
      try {
        res = await fetchImpl(endpoint.toString(), { headers, signal, redirect: 'error' })
      } catch {
        return fail(`Couldn’t reach ${name}. Check your internet connection and try again.`)
      }
      const rejected = `That key was rejected by ${name}.`
      if (res.status === 401 || res.status === 403) return { ...fail(rejected), rejected: true }
      if (provider === 'google' && res.status === 400) {
        const body = asRecord(await res.json().catch(() => undefined))
        const details = asRecord(body.error).details
        if (Array.isArray(details) && details.some((detail) => asRecord(detail).reason === 'API_KEY_INVALID')) return fail(rejected)
      }
      if (res.status === 429) return fail(`${name} is getting too many requests. Try again in a minute.`)
      // Z.ai documents no model list. It checks the key before the address, so "not found" means the key is good.
      // Alibaba documents none for its plan either, and checks the key the same way.
      if ((provider === 'zai' || provider === 'qwen-plan') && res.status === 404) break
      if (!res.ok) return fail(`${name} couldn’t list its models (${res.status}). Try again.`)
      const payload: unknown = await res.json()
      const obj = asRecord(payload)
      const list = Array.isArray(payload) ? payload : provider === 'google' ? obj.models : obj.data
      if (!Array.isArray(list)) return fail(`${name} sent a model list Tinihero couldn’t read.`)
      rows.push(...list)
      const after = usesMessagesFormat(provider) && obj.has_more === true && typeof obj.last_id === 'string' ? obj.last_id : undefined
      const next = provider === 'google' && typeof obj.nextPageToken === 'string' ? obj.nextPageToken : undefined
      if (after?.includes(key) || next?.includes(key)) return fail('Invalid model list.')
      if (after) endpoint.searchParams.set('after_id', after)
      else if (next) endpoint.searchParams.set('pageToken', next)
      else break
    }
  } catch {
    return fail(`${name} sent a model list Tinihero couldn’t read.`)
  }
  const models = new Map<string, ApiKeyConnection['models'][number]>()
  const created = new Map<string, number>()
  const known = providerInfo(provider)?.models ?? []
  if (provider === 'zai' || (provider === 'qwen-plan' && !rows.length)) for (const { id, label, hint } of known) models.set(id, { id, label, hint })
  for (const raw of rows) {
    const model = asRecord(raw)
    const rawId = provider === 'google' ? model.name : model.id
    if (typeof rawId !== 'string' || rawId.includes(key) || !/^~?[\w.][\w./:@-]{0,199}$/.test(rawId)) continue
    if (provider === 'google' && (!Array.isArray(model.supportedGenerationMethods) || !model.supportedGenerationMethods.includes('generateContent'))) continue
    // OpenRouter says all of this in its own words (parseOpenRouterModels).
    if (provider !== 'openrouter' && (ruledOut(model) || NOT_CHAT.test(rawId) || NO_TOOLS.test(rawId))) continue
    // These two addresses also list what the plan does not include; the plan's own page says what it does.
    if ((provider === 'qwen-plan' || provider === 'minimax-plan') && !known.some((m) => m.id === rawId)) continue
    const id = currentPiModel(`${provider}/${rawId.replace(/^models\//, '')}`).slice(provider.length + 1)
    const display = model.display_name ?? model.displayName ?? model.name
    const present = known.find((m) => m.id === id)
    const label = present?.label ?? (typeof display === 'string' && !display.includes(key) && display !== rawId && /[A-Z\s]/.test(display)
      ? display.slice(0, 100)
      : prettyModelName(id))
    const levels = asRecord(model.effort).supported_levels
    const reasoning = asRecord(model.capabilities).reasoning === true || model.supports_reasoning === true || Array.isArray(levels) && levels.length > 0
    const input = model.input_modalities
    const contextWindow = model.context_window ?? model.context_length ?? model.max_context_length ?? model.inputTokenLimit
    if (Number(model.created) > 0) created.set(id, Number(model.created))
    const maxTokens = model.max_output_tokens ?? model.outputTokenLimit
    models.set(id, { id, label: label.replace(/\bdeepseek\b/gi, 'DeepSeek'), hint: present?.hint ?? '',
      ...(reasoning ? { reasoning: true } : {}),
      ...(model.supports_image_in === true || model.supports_image_input === true || asRecord(model.capabilities).vision === true || Array.isArray(input) && input.includes('image') ? { images: true } : {}),
      ...(typeof contextWindow === 'number' && Number.isSafeInteger(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
      ...(typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens > 0 ? { maxTokens } : {})
    })
  }
  if (!models.size) return fail(`${name} didn’t list any chat models for that key.`)
  const list = provider === 'openrouter' ? [...models.values()] : newestFirst([...models.values()], known.map((m) => m.id), created)
  return { ok: true, connection: { provider, ...(region === 'cn' && MAINLAND_BASE_URLS[maker as ApiKeyProvider] ? { region } : {}), tail: key.slice(-4), models: list }, rows }
}

/** A copy of a model frozen on a day ("gpt-5.5-2026-04-23", "claude-opus-5-20260720"). */
const isDatedCopy = (id: string): boolean => /-(?:20\d\d-\d\d-\d\d|20\d{6})$/.test(id)

/**
 * The order a key's models stand in. The best one Tinihero knows leads (new chats start on it), right after it what the
 * maker brought out since, then the ones Tinihero knows in its own order, then the rest by date. Dated copies come last.
 */
function newestFirst<T extends { id: string }>(models: T[], known: readonly string[], created: ReadonlyMap<string, number>): T[] {
  const at = (id: string) => created.get(id) ?? 0
  const lead = known.find((id) => models.some((m) => m.id === id))
  const latest = Math.max(0, ...known.map(at))
  const group = ({ id }: T) => id === lead ? 0 : known.includes(id) ? 2 : isDatedCopy(id) ? 4 : latest && at(id) > latest ? 1 : 3
  return models.map((m, i) => ({ m, i, g: group(m) }))
    .sort((a, b) => a.g - b.g || (a.g === 2 ? known.indexOf(a.m.id) - known.indexOf(b.m.id) : at(b.m.id) - at(a.m.id)) || a.i - b.i)
    .map(({ m }) => m)
}

/** MiniMax's plan shares its address with pay-per-use. This one free question says which key it is; no model is run. */
async function isMiniMaxPlan(key: string, { region = 'intl', fetchImpl = fetch, userAgent }: KeyCheckOptions): Promise<boolean> {
  try {
    const res = await fetchImpl(`${new URL(keyBaseUrl('minimax-plan', region)).origin}/backend/account/token_plan/remains_percent`, {
      headers: { accept: 'application/json', authorization: `Bearer ${key}`, ...(userAgent ? { 'user-agent': userAgent } : {}) }, signal: AbortSignal.timeout(12_000), redirect: 'error'
    })
    return res.ok && asRecord(asRecord(await res.json()).base_resp).status_code === 0
  } catch {
    // Its plan keys have a prefix of their own, so an unclear answer means an API key.
    return false
  }
}

/**
 * One field for every key of a maker: its own addresses say which kind this is and where the account lives. The
 * international service is asked first, the one in mainland China only after a clear no. A key goes to the picked maker
 * and nowhere else; its prefix only sets which kind is asked first. No answer is not a no: it ends the check.
 */
export async function checkMakerKey(maker: ApiKeyProvider, key: string, o: Omit<KeyCheckOptions, 'region'> = {}): Promise<ModelCatalog> {
  const problem = keyProblem(maker, key)
  if (problem) return fail(problem)
  const plan = planOfMaker(maker)
  const planFirst = !!plan && key.startsWith(plan.prefix)
  const kinds: KeyConnectionId[] = !plan ? [maker] : planFirst ? [plan.id, maker] : [maker, plan.id]
  if (!MAINLAND_BASE_URLS[maker]) return listKeyModels(maker, key, o)
  for (const region of ['intl', 'cn'] as const) {
    const at = { ...o, region }
    const ask = plan?.id === 'minimax-plan' ? [planFirst || await isMiniMaxPlan(key, at) ? plan.id : maker] : kinds
    for (const kind of ask) {
      const result = await listKeyModels(kind, key, at)
      if (result.ok || !result.rejected) return result
    }
  }
  return { ...fail(`${keyMakerName(maker)} turned that key down. Check it and paste it again.`), rejected: true }
}
