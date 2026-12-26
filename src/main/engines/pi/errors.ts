/**
 * Plain-English error texts for the user, and secret scrubbing. Nothing the
 * engine emits may contain the gate token.
 */
import { whenWords } from '@shared/automations'
import { UNKNOWN_REFUSAL, providerCause, readRefusal, type Refusal } from './provider-cause'

export const MSG_UNREACHABLE = "Can't reach DeepSeek. Is Tailscale on?"
export const MSG_BAD_KEY = "DeepSeek turned down Tinihero's key. Check it in Settings > Subscriptions."
export const MSG_NO_KEY = "DeepSeek key missing. Add it in Settings > Subscriptions."
export const MSG_BUSY = 'DeepSeek is busy right now. Try again in a moment.'
export const MSG_PI_MISSING = "Tinihero's AI engine (Pi) is missing from this install. Reinstall Tinihero."
export const MSG_PI_STOPPED = 'DeepSeek stopped unexpectedly. Send your message again to restart it.'
/** Still running, but not ready after `startTimeoutMs`. */
export const MSG_PI_SLOW = "Tinihero's AI engine did not get ready within 2 minutes, so your message was not sent. Send it again."

export const MSG_NO_LEVEL = 'This server does not accept an effort level.'

/** Returns a function that hides the token (and any bearer value) in a string. */
export function makeScrubber(getToken: () => string | undefined): (s: string) => string {
  return (s: string) => {
    let out = s
    const token = getToken()
    if (token && token.length >= 4) out = out.split(token).join('[hidden]')
    return out.replace(/(Bearer\s+)[^\s"'\\]+/gi, '$1[hidden]')
  }
}

/**
 * For streamed answer text. A secret can arrive split across two deltas, so `hold` says how many
 * trailing characters must wait for the next one. Unlike tool output this is prose: "Bearer token"
 * and `Bearer ${key}` stay readable, and only a value that looks like a credential is hidden.
 */
export interface TextScrubber {
  scrub(text: string): string
  hold(text: string): number
}

const TEXT_BEARER = /(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi
const OPEN_BEARER = /B(?:e(?:a(?:r(?:e(?:r(?:\s+[A-Za-z0-9._~+/=-]*)?)?)?)?)?)?$/i

export function makeTextScrubber(secrets: () => readonly string[]): TextScrubber {
  return {
    scrub(text) {
      let out = text
      for (const s of secrets()) out = out.split(s).join('[hidden]')
      return out.replace(TEXT_BEARER, '$1[hidden]')
    },
    hold(text) {
      let keep = OPEN_BEARER.exec(text)?.[0].length ?? 0
      for (const s of secrets()) {
        for (let n = Math.min(s.length - 1, text.length); n > keep; n--) {
          if (text.endsWith(s.slice(0, n))) {
            keep = n
            break
          }
        }
      }
      return keep
    }
  }
}

export interface ProviderMessages {
  name: string
  unreachable: string
  badKey: string
  busy: string
  /** The user's own server was sent an effort level: a refusal of it gets a plain line. */
  level?: boolean
}

/** The gate's messages (above) are for the user's own server; any other provider gets these. */
export function providerMessages(name: string, level = false, plan = false): ProviderMessages {
  if (plan) return {
    name,
    unreachable: `Can't reach ${name}. Check your internet connection.`,
    badKey: `${name} turned down your plan key. Connect your plan again in Settings > Subscriptions.`,
    busy: `${name} is getting too many requests from your plan right now. Wait a moment and try again.`
  }
  return {
    name,
    ...(level ? { level } : {}),
    unreachable: `Can't reach ${name}. Check your internet connection.`,
    badKey: `${name} turned down your API key. Check it in Settings > Subscriptions.`,
    busy: `${name} is getting too many requests from your key right now. Wait a moment and try again.`
  }
}

const GATE_MESSAGES: ProviderMessages = { name: 'DeepSeek', unreachable: MSG_UNREACHABLE, badKey: MSG_BAD_KEY, busy: MSG_BUSY }

/** The provider's own words in a raw error (`"message": "..."`, else the text after the status), short. */
function providerDetail(msg: string): string {
  const quoted = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(msg)
  let out = ''
  if (quoted) {
    try {
      out = JSON.parse(`"${quoted[1]}"`) as string
    } catch {
      out = quoted[1]!
    }
  } else out = msg.replace(/^\d{3}\b[:\s]*/, '')
  out = out.replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '')
  if (`${out}.` === UNKNOWN_REFUSAL) return ''
  return out.length > 160 ? `${out.slice(0, 159)}…` : out
}

/** "tomorrow at 1:00", rounded up to the minute. */
function backAt(until: number, now: number): string {
  const [, day, time] = /^(.*) (\S+)$/.exec(whenWords(Math.ceil(until / 60_000) * 60_000, now))!
  return `${day!.replace(/^To/, 'to')} at ${time}`
}

/** The real reason and what to do next, in Helm's own words. */
function refusalLine({ cause, until, says }: Refusal, m: ProviderMessages, detail: string, now: number): string {
  const back = until && until > now ? backAt(until, now) : undefined
  const quote = says ? ` ${m.name} says: “${says}”` : ''
  switch (cause) {
    case 'plan-limit':
      return `You have reached the limit of your ${m.name} plan.${quote || ' It comes back by itself, or pick another model.'}`
    case 'plan-refused':
      return `${m.name} didn't accept this on your plan.${quote || ' Pick another model.'}`
    case 'long':
      return 'This chat is now too long for this model. Compress it from the context meter, start a new chat, or pick a model that holds more.'
    case 'key':
      return m.badKey
    case 'credit':
      return m.name === OWN_SERVER
        ? 'The account behind your server is out of credit for this reply. Add credit there, or pick another model.'
        : `Your ${m.name} account is out of credit for this reply. Add credit on ${m.name}, or pick a free or cheaper model.`
    case 'free-day':
      // Every step of a task is one request.
      return `You have used today's free requests on ${m.name}. Each step of a task counts as one, so a few tasks can use them up. ${back ? `They are back ${back}. Until then, add` : 'Try again tomorrow, add'} credit on ${m.name}, or pick a paid model.`
    case 'day':
      return `You have used up today's limit for this model on ${m.name}. ${back ? `It is back ${back}. Until then, pick` : 'Try again tomorrow, or pick'} another model.`
    case 'free':
      return `The free amount for this model on ${m.name} is used up. Add credit on ${m.name}, or pick another model.`
    case 'tools':
      return `This model can't use tools on ${m.name} right now, and Tinihero needs tools to work. Pick another model.`
    case 'privacy':
      return `Your privacy settings on ${m.name} leave no provider for this model. Change them on ${m.name}'s website, or pick another model.`
    case 'model':
      return `${m.name} couldn't find this model${detail && !/^not found$/i.test(detail) ? ` ("${detail}")` : ''}. Pick another model.`
    case 'account':
      return `${m.name} won't let your account use this model yet${detail && !/^forbidden$/i.test(detail) ? ` ("${detail}")` : ''}. Check your account on ${m.name}'s website, or pick another model.`
    case 'busy':
      return m.busy
    case 'server':
      return `${m.name}'s server had a problem. Try again in a moment.`
  }
}

/** The name `PiEngine.keyFor` gives a server without a label. */
const OWN_SERVER = 'your server'

/** Turn Pi's raw `errorMessage` into one short plain line. */
export function friendlyPiError(raw: string, scrub: (s: string) => string, m: ProviderMessages = GATE_MESSAGES, dot = false, now = Date.now()): string {
  const line = plainPiError(raw, scrub, m, dot, now)
  return line.startsWith(OWN_SERVER) ? 'Y' + line.slice(1) : line
}

function plainPiError(raw: string, scrub: (s: string) => string, m: ProviderMessages, dot: boolean, now: number): string {
  const msg = scrub(raw).trim()
  const code = /^(\d{3})\b/.exec(msg)?.[1]
  if (dot) {
    const name = m.name
    if (code === '429') return `${name} is busy right now.`
    if (code?.startsWith('5')) return `${name} couldn’t complete the request (${code}).`
    if (/connection|network|ECONN|fetch failed|timed? ?out|socket hang up|ENOTFOUND/i.test(msg)) {
      return `Couldn’t reach ${m.name}.`
    }
  }
  if (/stream ended without finish_reason|network_error|premature close|terminated|ECONNRESET/i.test(msg)) {
    return `${m.name} stopped sending its reply. Try sending your message again.`
  }
  // The key relay already found the cause; its text is Helm's own, so there is nothing of the provider's to quote.
  const known = readRefusal(msg)
  if (known) return refusalLine(known, m, '', now)
  // Other raw errors (the private gate, a server without a key) are read here.
  const cause = providerCause(code ? Number(code) : undefined, msg)
  if (cause !== 'long' && /connection error|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|fetch failed|socket hang up|timed? ?out/i.test(msg)) {
    return m.unreachable
  }
  if (cause) return refusalLine({ cause }, m, providerDetail(msg), now)
  if (m.level && (code === '400' || code === '422') && /reasoning|thinking/i.test(msg)) return `${MSG_NO_LEVEL} Set effort to Off.`
  const status = /^(5\d\d)\b/.exec(msg)
  if (status) return `${m.name}'s server had a problem (error ${status[1]}). Try again in a moment.`
  const short = msg.length > 300 ? `${msg.slice(0, 299)}…` : msg
  return short ? `${m.name} error: ${short}` : `${m.name} hit an unknown error.`
}
