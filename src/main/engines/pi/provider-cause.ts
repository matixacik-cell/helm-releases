/**
 * Why a provider refused, as one word of Helm's own. The key relay reads the provider's answer, keeps only this word
 * (and the moment a limit resets) and drops the rest: that text can name the account, its number or the key. Only a
 * monthly plan's own sentence goes along, cleaned: the user has to read the maker's words when the user's plan stops
 * the user.
 */
import { makerPlan } from '@shared/api-key-providers'
import type { ProviderId } from '@shared/providers'

const CAUSES = [
  /** The chat outgrew the model. */
  'long',
  'key',
  /** No money left. */
  'credit',
  /** Today's free requests are used up. */
  'free-day',
  /** Today's limit is used up. */
  'day',
  /** The free amount is used up, and no day brings it back. */
  'free',
  'tools',
  /** OpenRouter: the account's privacy settings leave no provider for this model. */
  'privacy',
  'model',
  /** 403: a verified organization, a region, a model not on the plan. */
  'account',
  /** Too many requests right now. */
  'busy',
  'server',
  /** A monthly plan is used up for now. */
  'plan-limit',
  /** The maker does not take this request on the plan: a model or a tool it leaves out. */
  'plan-refused'
] as const
export type ProviderCause = (typeof CAUSES)[number]

export interface Refusal {
  cause: ProviderCause
  /** When the limit is back (ms), only when the provider said so. */
  until?: number
  /** The maker's own sentence, cleaned (monthly plans only). */
  says?: string
}

const PER_DAY = /per[-_ ]?day|daily[-_ ]?(?:\w+[-_ ])?(?:limit|quota)|\b[RT]PD\b/i
const PER_MINUTE = /free-models-per-min|per[-_ ]?min(?:ute)?|\b[RT]PM\b/i
const FREE = /free[-_ ]?(?:tier|models?|requests?|usage|quota)/i

/** `text` = the provider's whole answer (or Pi's raw error), `status` = its HTTP status when known. */
export function providerCause(status: number | undefined, text: string): ProviderCause | undefined {
  // Before the key checks: the words can overlap.
  if (/context.length|context_length_exceeded|maximum context|context window|prompt is too long|input is too long|too many tokens(?! per)|reduce the length of the (?:messages|prompt)/i.test(text)) return 'long'
  if (status === 401 || /invalid_api_key|invalid API (?:token|key)|incorrect API key|API key not valid|API_KEY_INVALID|API key was reported as leaked|unauthori[sz]ed/i.test(text)) return 'key'
  if (/FreeTierOnly|free (?:tier|quota)[^.]{0,60}(?:exhausted|used up)/i.test(text)) return 'free'
  if (status !== 402 && status !== 403) {
    // "free-models-per-min" may go on about how many free requests a day credit would buy.
    if (!/free-models-per-min/i.test(text) && PER_DAY.test(text)) return FREE.test(text) ? 'free-day' : 'day'
    // Google says "exceeded your current quota" for its per-minute limits too.
    if (status === 429 && (PER_MINUTE.test(text) || /RESOURCE_EXHAUSTED/.test(text)) && !/depleted/i.test(text)) return 'busy'
  }
  // OpenRouter: "requires more credits, or fewer max_tokens".
  if (status === 402 || /requires more credits|insufficient[_ ](?:\w+ )?(?:credits?|balance|quota|funds)|exceeded your current quota|payment required|credit balance is too low|credits? (?:are|is) depleted|doesn['’]t have any credits|arrearage/i.test(text)) return 'credit'
  if (/no endpoints? found that supports? tool|does not support (?:tools|tool use|function calling)|(?:tool use|tool calling|function calling)`? is not supported|tools are not supported|enable-auto-tool-choice/i.test(text)) return 'tools'
  if (status === 403) return 'account'
  if (status === 429 || /rate.?limit|too many requests/i.test(text)) return 'busy'
  if (status === 404 && /data policy|privacy settings/i.test(text)) return 'privacy'
  if (status === 404 || (status === 400 && /model_not_found|model not exist|unknown model|not a valid model|\bmodel\b[^"]{0,120}(?:does not exist|not found)/i.test(text))) return 'model'
  return undefined
}

const DAY_MS = 86_400_000

/** When a daily limit is back, from what the provider itself said. Nothing believable = undefined. */
export function limitBackAt(provider: ProviderId, headers: Headers | undefined, text: string, now = Date.now()): number | undefined {
  // Google's retry delay is the per-minute one, also in its answer about a daily limit.
  if (provider === 'google') return undefined
  const believable = (at: number): number | undefined => (at > now && at <= now + 2 * DAY_MS ? at : undefined)
  // OpenRouter: milliseconds since 1970, as a header or inside the answer.
  const reset = Number(headers?.get('x-ratelimit-reset') ?? /"x-ratelimit-reset"\s*:\s*"?(\d{10,13})\b/i.exec(text)?.[1])
  if (reset >= 1e9) return believable(reset >= 1e12 ? reset : reset * 1000)
  const after = headers?.get('retry-after')?.trim()
  if (after) return believable(/^\d+(?:\.\d+)?$/.test(after) ? now + Number(after) * 1000 : Date.parse(after))
  // "Please try again in 7m12.5s."
  const wait = /try again in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?/i.exec(text)
  if (wait?.[0] && (wait[1] || wait[2] || wait[3])) return believable(now + (Number(wait[1] ?? 0) * 3600 + Number(wait[2] ?? 0) * 60 + Number(wait[3] ?? 0)) * 1000)
  return undefined
}

export const UNKNOWN_REFUSAL = 'Provider request failed.'

/** What Pi gets to read instead of the provider's text. */
export function refusalText(refusal: Refusal | undefined): string {
  if (!refusal) return UNKNOWN_REFUSAL
  const { cause, until, says } = refusal
  // Pi asks once more on its own after a 429. That cannot help here, and `insufficient_quota` is its word for it.
  const final = cause === 'credit' || cause === 'free-day' || cause === 'day' || cause === 'free' || cause === 'plan-limit' || cause === 'plan-refused'
  // `server_error` = Pi's word for "worth one more try", as with the provider's own text.
  return `helm-cause:${cause}${until ? `@${Math.round(until)}` : ''}${final ? ' insufficient_quota' : cause === 'server' ? ' server_error' : ''}${says ? ` says=${Buffer.from(says).toString('base64url')}` : ''}`
}

/** The word back out of Pi's raw error. */
export function readRefusal(raw: string): Refusal | undefined {
  const m = /helm-cause:([a-z-]+)(?:@(\d{13}))?/.exec(raw)
  const cause = CAUSES.find((c) => c === m?.[1])
  const says = / says=([\w-]+)/.exec(raw)?.[1]
  return cause ? { cause, ...(m![2] ? { until: Number(m![2]) } : {}), ...(says ? { says: Buffer.from(says, 'base64url').toString() } : {}) } : undefined
}

/** The sentence a maker wrote for the reader, without what could name the account: keys, addresses, long numbers, tracking. */
export function makerWords(text: string, secrets: readonly string[] = []): string | undefined {
  let data: Json | undefined
  try {
    data = obj(JSON.parse(text))
  } catch {
    // A web page, or nothing: no sentence to quote.
  }
  const said = [obj(data?.error)?.message, data?.message, obj(data?.base_resp)?.status_msg, data?.error].find((v) => typeof v === 'string' && v.trim()) as string | undefined
  if (!said) return undefined
  const clean = secrets.reduce((s, secret) => (secret ? s.replaceAll(secret, '') : s), said)
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, '$1')
    .replace(/\bsk-[\w*.-]+|\S+@\S+\.\w+|\b(?=[\w-]*\d)[\w-]{20,}\b/g, '…')
    .replace(/(\b\w+: )\1+/g, '$1').replace(/\(\s*…?\s*\)/g, '').replace(/\s+/g, ' ').trim()
  return clean.length > 240 ? `${clean.slice(0, 239)}…` : clean || undefined
}

/** Kimi: kimi-code/error-reference.html. MiniMax: api-reference/errorcode.md (its numbers). Alibaba: token-plan-faq.md. */
const PLAN_USED_UP = /usage limit|billing cycle|credit balance|extra usage|insufficient_quota|quota[^.]{0,40}(?:exhausted|used up|exceeded)|\b(?:2053|2056|2067)\b/i

function planRefusal(status: number | undefined, text: string, secrets: readonly string[]): Refusal | undefined {
  if (/exceeded model token limit/i.test(text)) return { cause: 'long' }
  const says = makerWords(text, secrets)
  const words = says ? { says } : {}
  const cause = providerCause(status, text)
  if (status !== 401 && status !== 403 && (PLAN_USED_UP.test(text) || cause === 'credit' || cause === 'day')) return { cause: 'plan-limit', ...words }
  if (cause === 'long' || cause === 'key' || cause === 'busy') return { cause }
  return status && status < 500 ? { cause: 'plan-refused', ...words } : undefined
}

export function refusalOf(provider: ProviderId, status: number | undefined, headers: Headers | undefined, text: string, secrets: readonly string[] = []): Refusal | undefined {
  if (makerPlan(provider)) return planRefusal(status, text, secrets)
  const cause = providerCause(status, text)
  const until = cause === 'free-day' || cause === 'day' ? limitBackAt(provider, headers, text) : undefined
  return cause && { cause, ...(until ? { until } : {}) }
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined)

/** A reply can also break off with an error inside the stream. Such a line leaves with Helm's word instead of the text. */
export function cleanErrorLine(provider: ProviderId, line: string, secrets: readonly string[] = []): string {
  if (!line.startsWith('data:') || !/"error"/.test(line)) return line
  let data: Json | undefined
  try {
    data = obj(JSON.parse(line.slice(5)))
  } catch {
    return line
  }
  if (!data) return line
  const response = obj(data.response)
  const error = data.error ?? response?.error ?? (data.type === 'error' ? data.message : undefined)
  if (!error) return line
  const text = JSON.stringify(makerPlan(provider) ? { error } : error)
  const code = Number(obj(error)?.code)
  const status = code >= 400 && code < 600 ? code : undefined
  const refusal = refusalOf(provider, status, undefined, text, secrets)
    ?? ((status ?? 0) >= 500 || /overload|unavailable|server.?error|internal|timed? ?out|terminated|disconnect|network|connection|provider returned/i.test(text) ? { cause: 'server' as const } : undefined)
  const said = { message: refusalText(refusal), code: status ?? 'error' }
  const out = data.error ? { ...data, error: said } : response?.error ? { ...data, response: { ...response, error: said } } : { type: 'error', ...said }
  return 'data: ' + JSON.stringify(out) + (line.endsWith('\r') ? '\r' : '')
}
