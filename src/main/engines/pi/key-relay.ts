import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import type { ProviderId } from '@shared/providers'
import type { KeyRegion } from '@shared/api-key-providers'
import { keyBaseUrl, usesMessagesFormat } from '../../api-key-catalog'
import { EFFORT_REFUSED_LINE } from '@shared/served-model'
import { cleanErrorLine, refusalOf, refusalText } from './provider-cause'

interface Route {
  provider: ProviderId
  model: string
  customBase?: string
  /** Which of the maker's two services the key belongs to, asked for each request (the key can be replaced). */
  region?: () => KeyRegion | undefined
  /** Sent as User-Agent: this app's own name and version, to a maker's plan. */
  userAgent?: string
  /** undefined = refused (this chat may not ask now); '' = the user's own server without a key. */
  credential?: () => string | undefined
  /**
   * A gateway instead of a maker: its address and key, read together for each request, so a key only ever goes to
   * its own address. What it answers reaches Pi as it would without the relay (minus the key).
   */
  gateway?: () => { baseUrl: string; key: string } | undefined
  fetchImpl?: typeof fetch
  /** The user's server refused the effort level and took the same message without it (told once per chat). */
  onLevelRefused?: () => void
  /** The request is leaving for the provider, with this thinking level in it ('none' = no such field). */
  onRequest?: (level?: string) => void
  /** The first line of real data came back (a provider's keep-alive comments do not count). */
  onFirstData?: () => void
}

const ERROR_BYTES = 64 * 1024
const ERROR_WAIT_MS = 3_000

/** The start of a refusal, to find its cause. A server that does not finish it is not waited for. */
async function refusalBody(res: Response): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let text = ''
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(resolve, ERROR_WAIT_MS, undefined) })
  try {
    while (text.length < ERROR_BYTES) {
      const part = await Promise.race([reader.read(), late])
      if (!part || part.done) break
      text += decoder.decode(part.value, { stream: true })
    }
  } catch {
    // It broke off: what arrived is what there is.
  } finally {
    clearTimeout(timer)
    void reader.cancel().catch(() => undefined)
  }
  return text
}

/** Pi gets a random local ticket, valid only for this chat's provider and model.
 * Never forward arbitrary URLs, headers, errors, cookies or redirects in either direction: of a refusal only
 * Helm's own word for its cause goes on (provider-cause.ts), because the provider's text can name the account. */
export async function keyRelay(route: Route) {
  const ticket = randomBytes(32).toString('hex')
  const { provider, model } = route
  const address = () => provider === 'custom' ? route.customBase : keyBaseUrl(provider, route.region?.())
  if (!route.gateway && !address()) throw Error('Missing provider address.')
  let noLevel = false
  const serve = async (req: IncomingMessage, res: ServerResponse) => {
    const reject = () => { res.writeHead(403).end() }
    if (req.method !== 'POST' || req.headers.origin || !req.url?.startsWith('/')) return reject()
    const url = new URL(req.url, 'http://localhost')
    if (req.headers.authorization !== 'Bearer ' + ticket && req.headers['x-api-key'] !== ticket &&
        req.headers['x-goog-api-key'] !== ticket && !(provider === 'google' && url.searchParams.get('key') === ticket)) return reject()
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 128 * 1024 * 1024) return reject()
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks).toString('utf8')
    const payload = JSON.parse(body)
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'text/event-stream, application/json', ...(route.userAgent ? { 'user-agent': route.userAgent } : {}) }
    let path: string
    if (provider === 'google') {
      const match = /^\/(?:v1beta\/)?models\/([\w.-]+):(streamGenerateContent|generateContent)$/.exec(url.pathname)
      if (!match || match[1] !== model) return reject()
      path = '/models/' + model + ':' + match[2] + (match[2] === 'streamGenerateContent' ? '?alt=sse' : '')
    } else {
      if (payload?.model !== model) return reject()
      // Fireworks answers some of its models in Anthropic's format, at the same address.
      if (usesMessagesFormat(provider) || provider === 'fireworks' && url.pathname === '/v1/messages') {
        if (url.pathname !== '/v1/messages') return reject()
        path = '/messages'
        headers['anthropic-version'] = '2023-06-01'
        if (provider === 'anthropic' && typeof req.headers['anthropic-beta'] === 'string') headers['anthropic-beta'] = req.headers['anthropic-beta']
      } else {
        // Pi's own way of talking to Mistral adds the `/v1` itself.
        path = provider === 'mistral' ? url.pathname.replace(/^\/v1\//, '/') : url.pathname
        if (!['/chat/completions', '/responses'].includes(path)) return reject()
      }
    }
    const gateway = route.gateway?.()
    const secret = route.gateway ? gateway?.key : route.credential?.()
    if (secret === undefined) return reject()
    const base = gateway?.baseUrl ?? address()!
    if (gateway && typeof req.headers['x-session-id'] === 'string') headers['x-session-id'] = req.headers['x-session-id']
    if (secret === '') { /* nothing to sign in with */ }
    else if (path === '/messages') headers['x-api-key'] = secret
    else if (provider === 'google') headers['x-goog-api-key'] = secret
    else headers.authorization = 'Bearer ' + secret
    const secrets = [secret, ticket].filter(Boolean)
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    const ask = (text: string) => (route.fetchImpl ?? fetch)(base.replace(/\/+$/, '') + path, {
      method: 'POST', headers, body: text, redirect: 'error', signal: controller.signal
    })
    const { reasoning_effort: level, ...rest } = payload
    const levelled = provider === 'custom' && !gateway && level !== undefined
    // Without the level, and with the line that names it (effortLine) made true again.
    const bare = () => JSON.stringify(rest).replace(/This chat's effort level is [^."\\]+\./, EFFORT_REFUSED_LINE)
    const chatFormat = provider !== 'google' && path !== '/messages'
    route.onRequest?.(chatFormat ? String((levelled && noLevel ? undefined : payload.reasoning?.effort ?? level) ?? 'none') : undefined)
    let upstream = await ask(levelled && noLevel ? bare() : body)
    // A refused request did no work, so asking once more without the level is safe. If that fails too, it was not the level.
    if (levelled && !noLevel && (upstream.status === 400 || upstream.status === 422)) {
      const again = await ask(bare())
      const unused = again.ok ? upstream : again
      await unused.body?.cancel()
      if (again.ok) {
        noLevel = true
        upstream = again
        route.onLevelRefused?.()
      }
    }
    const clean = (text: string) => (!gateway && text.includes('"error"') ? text.split('\n').map((line) => cleanErrorLine(provider, line, secrets)).join('\n') : text)
    const hide = (text: string) => secrets.reduce((out, s) => out.replaceAll(s, '[hidden]'), clean(text))
    if (!upstream.ok || !upstream.body) {
      const said = upstream.ok ? '' : await refusalBody(upstream)
      if (gateway) {
        const after = upstream.headers.get('retry-after')
        res.writeHead(upstream.status >= 400 ? upstream.status : 502, { 'content-type': upstream.headers.get('content-type') ?? 'application/json', ...(after ? { 'retry-after': after } : {}) })
        return void res.end(hide(said))
      }
      const refusal = upstream.ok ? undefined : refusalOf(provider, upstream.status, upstream.headers, said, secrets)
      res.writeHead(upstream.status >= 400 ? upstream.status : 502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: refusalText(refusal) } }))
      return
    }
    const events = upstream.headers.get('content-type')?.includes('text/event-stream')
    res.writeHead(200, { 'content-type': events ? 'text/event-stream' : 'application/json' })
    // Redact complete lines, even when the value spans several network packets.
    const decoder = new TextDecoder()
    let pending = ''
    let started = false
    for await (const bytes of upstream.body) {
      pending += decoder.decode(bytes, { stream: true })
      const split = pending.lastIndexOf('\n') + 1
      if (split) {
        if (!started && /^data:/m.test(pending)) {
          started = true
          route.onFirstData?.()
        }
        if (!res.write(hide(pending.slice(0, split)))) await once(res, 'drain', { signal: controller.signal })
        pending = pending.slice(split)
      }
      if (pending.length > 32 * 1024 * 1024) throw Error()
    }
    res.end(hide(pending + decoder.decode()))
  }
  const server = createServer((req, res) => {
    void serve(req, res).catch(() => {
      // A gateway that cannot be reached stays a connection error for Pi.
      if (res.headersSent || route.gateway) res.destroy()
      else res.writeHead(502).end()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  server.unref()
  return {
    ticket, baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    close() { server.close(); server.closeAllConnections() }
  }
}
