/**
 * Sign-in for remote MCP servers, as the MCP spec ("Authorization") asks of a
 * client like Helm, with no Helm server in the middle:
 *
 *  1. Ask the server without a token; its 401 names its protected resource metadata (RFC 9728),
 *     which names the authorization server (else the server's own origin, the older rule).
 *  2. Read the authorization server's metadata (RFC 8414). No S256 PKCE = refuse.
 *  3. Identify Helm: a Client ID Metadata Document when Helm has one and the server takes it,
 *     else dynamic client registration (RFC 7591), else stop with a plain sentence.
 *  4. Open the service's own page in the browser; the answer comes back to a one-shot listener
 *     on http://127.0.0.1:<random port>/callback (state and iss checked), and the code is
 *     exchanged with the PKCE verifier and the `resource` (RFC 8707).
 *  5. Refresh with the refresh token when the access token is about to run out.
 *
 * Every failure is a fixed sentence: a server's error text can echo a code or a token.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { OAuthTokens } from './store'

export type Fetch = typeof fetch

/** Set when Helm hosts its Client ID Metadata Document (an HTTPS URL). Until then: dynamic registration. */
export const HELM_CLIENT_METADATA_URL: string | null = null

export const SIGN_IN_TIMEOUT_MS = 5 * 60_000
const STEP_MS = 15_000

export class SignInError extends Error {
  constructor(
    readonly detail: string,
    readonly cancelled = false,
    /** The server answered and said no (not a network failure). */
    readonly rejected = false
  ) {
    super(detail)
  }
}

export interface AuthServer {
  resource: string
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint: string | null
  cimd: boolean
  issParameter: boolean
  scope: string | null
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'helm', version: '1' } } }

async function getJson(f: Fetch, url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await f(url, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(STEP_MS) })
    if (!res.ok) return null
    const json: unknown = await res.json()
    return isObject(json) ? json : null
  } catch {
    return null
  }
}

/** `/.well-known/<kind>` for an issuer or resource, path inserted after it (RFC 8414 / 9728), then the bare one. */
function wellKnown(base: string, kind: string): string[] {
  const u = new URL(base)
  const path = u.pathname.replace(/\/$/, '')
  return [...new Set([`${u.origin}/.well-known/${kind}${path}`, `${u.origin}/.well-known/${kind}`])]
}

/** Does the server want a sign-in at all? 'open' = it answered without one. */
export async function probe(f: Fetch, url: string): Promise<{ open: true } | { open: false; resourceMetadata: string | null; scope: string | null }> {
  let res: Response
  try {
    res = await f(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(INIT),
      signal: AbortSignal.timeout(STEP_MS)
    })
  } catch {
    throw new SignInError('Could not reach this server.')
  }
  void res.body?.cancel().catch(() => undefined)
  if (res.status !== 401 && res.status !== 403) {
    if (res.ok) return { open: true }
    throw new SignInError('The server did not answer like an MCP server.')
  }
  const www = res.headers.get('www-authenticate') ?? ''
  return { open: false, resourceMetadata: /resource_metadata="([^"]+)"/.exec(www)?.[1] ?? null, scope: /scope="([^"]+)"/.exec(www)?.[1] ?? null }
}

export async function discover(f: Fetch, serverUrl: string, hint: { resourceMetadata: string | null; scope: string | null }): Promise<AuthServer> {
  let resource = serverUrl
  let issuerBase = new URL(serverUrl).origin
  let scope = hint.scope
  const prmUrls = hint.resourceMetadata ? [hint.resourceMetadata] : wellKnown(serverUrl, 'oauth-protected-resource')
  for (const u of prmUrls) {
    const prm = await getJson(f, u)
    if (!prm) continue
    if (typeof prm.resource === 'string') resource = prm.resource
    const servers = Array.isArray(prm.authorization_servers) ? prm.authorization_servers.filter((x): x is string => typeof x === 'string') : []
    if (servers[0]) issuerBase = servers[0]
    if (!scope && Array.isArray(prm.scopes_supported)) scope = prm.scopes_supported.filter((x) => typeof x === 'string').join(' ') || null
    break
  }
  let meta: Record<string, unknown> | null = null
  for (const u of [...wellKnown(issuerBase, 'oauth-authorization-server'), ...wellKnown(issuerBase, 'openid-configuration')]) {
    meta = await getJson(f, u)
    if (meta && typeof meta.authorization_endpoint === 'string' && typeof meta.token_endpoint === 'string') break
    meta = null
  }
  if (!meta) throw new SignInError('This server does not say how to sign in.')
  const methods = Array.isArray(meta.code_challenge_methods_supported) ? meta.code_challenge_methods_supported : []
  if (!methods.includes('S256')) throw new SignInError('This server’s sign-in is not safe enough (no PKCE), so Tinihero will not use it.')
  const https = (u: unknown) => typeof u === 'string' && (/^https:\/\//.test(u) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(u))
  if (!https(meta.authorization_endpoint) || !https(meta.token_endpoint)) throw new SignInError('This server’s sign-in page is not on a secure address.')
  return {
    resource,
    issuer: typeof meta.issuer === 'string' ? meta.issuer : issuerBase,
    authorizationEndpoint: meta.authorization_endpoint as string,
    tokenEndpoint: meta.token_endpoint as string,
    registrationEndpoint: https(meta.registration_endpoint) ? (meta.registration_endpoint as string) : null,
    cimd: meta.client_id_metadata_document_supported === true,
    issParameter: meta.authorization_response_iss_parameter_supported === true,
    scope
  }
}

/** Helm's client id at this server: its metadata document, else a fresh registration. */
export async function clientFor(f: Fetch, as: AuthServer, redirectUri: string): Promise<{ clientId: string; clientSecret?: string }> {
  if (as.cimd && HELM_CLIENT_METADATA_URL) return { clientId: HELM_CLIENT_METADATA_URL }
  if (!as.registrationEndpoint) throw new SignInError('This service only lets apps it already knows sign in, so Tinihero cannot connect to it on its own.')
  let res: Response
  try {
    res = await f(as.registrationEndpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'Tinihero',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none'
      }),
      signal: AbortSignal.timeout(STEP_MS)
    })
  } catch {
    throw new SignInError('Could not reach the sign-in server.')
  }
  const json: unknown = await res.json().catch(() => null)
  if (!res.ok || !isObject(json) || typeof json.client_id !== 'string') throw new SignInError('The service would not let Tinihero sign up for a sign-in.')
  return { clientId: json.client_id, ...(typeof json.client_secret === 'string' ? { clientSecret: json.client_secret } : {}) }
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

const DONE_PAGE = (ok: boolean) =>
  `<!doctype html><meta charset="utf-8"><title>Tinihero</title><body style="font:15px -apple-system,system-ui,sans-serif;display:grid;place-items:center;height:90vh;margin:0;color:#222"><p>${ok ? 'Signed in. You can close this tab and go back to Tinihero.' : 'The sign-in did not finish. Go back to Tinihero and try again.'}</p></body>`

/** A one-shot listener on 127.0.0.1 for the sign-in's answer. */
export interface Loopback {
  redirectUri: string
  wait: Promise<{ code: string; state: string; iss: string | null }>
  close(): void
}

export async function startLoopback(timeoutMs: number, signal?: AbortSignal): Promise<Loopback> {
  let server: Server | undefined
  let finish: ((v: { code: string; state: string; iss: string | null }) => void) | undefined
  let fail: ((e: Error) => void) | undefined
  const wait = new Promise<{ code: string; state: string; iss: string | null }>((res, rej) => {
    finish = res
    fail = rej
  })
  wait.catch(() => undefined)
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (u.pathname !== '/callback') {
      res.writeHead(404)
      return res.end()
    }
    const code = u.searchParams.get('code')
    const state = u.searchParams.get('state')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(DONE_PAGE(!!code))
    if (code && state) finish?.({ code, state, iss: u.searchParams.get('iss') })
    else fail?.(new SignInError(u.searchParams.get('error') === 'access_denied' ? 'You said no on the sign-in page.' : 'The sign-in page did not finish.'))
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  const timer = setTimeout(() => fail?.(new SignInError('Nothing came back from the sign-in page in time. Try again.')), timeoutMs)
  const close = () => {
    clearTimeout(timer)
    server?.closeAllConnections?.()
    server?.close()
  }
  signal?.addEventListener('abort', () => fail?.(new SignInError('Stopped.', true)), { once: true })
  void wait.finally(close).catch(() => undefined)
  return { redirectUri: `http://127.0.0.1:${port}/callback`, wait, close }
}

async function tokenRequest(f: Fetch, endpoint: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  let res: Response
  try {
    res = await f(endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(STEP_MS)
    })
  } catch {
    throw new SignInError('Could not reach the sign-in server.')
  }
  const json: unknown = await res.json().catch(() => null)
  if (!res.ok || !isObject(json) || typeof json.access_token !== 'string') throw new SignInError('The sign-in server did not hand over a token.', false, res.status >= 400 && res.status < 500)
  return json
}

function tokensFrom(json: Record<string, unknown>, base: Omit<OAuthTokens, 'accessToken'>, now: number): OAuthTokens {
  const expires = typeof json.expires_in === 'number' && json.expires_in > 0 ? now + json.expires_in * 1000 : undefined
  return {
    ...base,
    accessToken: json.access_token as string,
    ...(typeof json.refresh_token === 'string' ? { refreshToken: json.refresh_token } : base.refreshToken ? { refreshToken: base.refreshToken } : {}),
    ...(expires ? { expiresAt: expires } : {}),
    ...(typeof json.scope === 'string' ? { scope: json.scope } : {})
  }
}

export interface SignInOptions {
  fetch?: Fetch
  /** Opens the sign-in page: the browser for real; hidden test runs follow it themselves. */
  open: (url: string) => void | Promise<void>
  signal?: AbortSignal
  timeoutMs?: number
  now?: () => number
}

/** The whole sign-in. Returns the tokens to store, or null when the server needs no sign-in. */
export async function signIn(serverUrl: string, o: SignInOptions): Promise<OAuthTokens | null> {
  const f = o.fetch ?? fetch
  const first = await probe(f, serverUrl)
  if (first.open) return null
  const as = await discover(f, serverUrl, first)
  const loop = await startLoopback(o.timeoutMs ?? SIGN_IN_TIMEOUT_MS, o.signal)
  try {
    const client = await clientFor(f, as, loop.redirectUri)
    const { verifier, challenge } = pkcePair()
    const state = randomBytes(16).toString('base64url')
    const auth = new URL(as.authorizationEndpoint)
    auth.searchParams.set('response_type', 'code')
    auth.searchParams.set('client_id', client.clientId)
    auth.searchParams.set('redirect_uri', loop.redirectUri)
    auth.searchParams.set('code_challenge', challenge)
    auth.searchParams.set('code_challenge_method', 'S256')
    auth.searchParams.set('state', state)
    auth.searchParams.set('resource', as.resource)
    if (as.scope) auth.searchParams.set('scope', as.scope)
    await o.open(auth.toString())
    const back = await loop.wait
    if (back.state !== state) throw new SignInError('The sign-in answer did not match. Try again.')
    if (back.iss !== null ? back.iss !== as.issuer : as.issParameter) throw new SignInError('The sign-in answer came from the wrong place.')
    const form: Record<string, string> = {
      grant_type: 'authorization_code',
      code: back.code,
      redirect_uri: loop.redirectUri,
      client_id: client.clientId,
      code_verifier: verifier,
      resource: as.resource,
      ...(client.clientSecret ? { client_secret: client.clientSecret } : {})
    }
    const json = await tokenRequest(f, as.tokenEndpoint, form)
    return tokensFrom(json, { clientId: client.clientId, ...(client.clientSecret ? { clientSecret: client.clientSecret } : {}), tokenEndpoint: as.tokenEndpoint, resource: as.resource, issuer: as.issuer, ...(as.scope ? { scope: as.scope } : {}) }, (o.now ?? Date.now)())
  } finally {
    loop.close()
  }
}

/** A refresh one minute before it runs out. */
export const REFRESH_EARLY_MS = 60_000

export function needsRefresh(t: OAuthTokens, now: number): boolean {
  return t.expiresAt !== undefined && t.expiresAt - REFRESH_EARLY_MS <= now
}

export async function refresh(t: OAuthTokens, o: { fetch?: Fetch; now?: () => number } = {}): Promise<OAuthTokens> {
  if (!t.refreshToken) throw new SignInError('The sign-in ran out. Sign in again.')
  const json = await tokenRequest(o.fetch ?? fetch, t.tokenEndpoint, {
    grant_type: 'refresh_token',
    refresh_token: t.refreshToken,
    client_id: t.clientId,
    resource: t.resource,
    ...(t.clientSecret ? { client_secret: t.clientSecret } : {})
  })
  const { accessToken: _old, expiresAt: _e, ...base } = t
  return tokensFrom(json, base, (o.now ?? Date.now)())
}
