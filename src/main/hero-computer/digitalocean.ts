/**
 * "Get one for me": a computer rented from DigitalOcean in the person's own account (docs/HANDOFF-hero-computer.md).
 *
 * Sign-in is DigitalOcean's own page in the person's own browser: the code flow with PKCE (S256) and a loopback
 * redirect, as a public client, so there is no client secret anywhere
 * (docs.digitalocean.com/reference/api/oauth, read 2026-12-25). Tinihero never sees the password.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { RentPlace, RentSize } from '@shared/hero-computer'

/** The smallest set that makes, reads and deletes one droplet with our key (each API page's "required scopes"). */
export const SCOPES = 'droplet:create droplet:read droplet:delete ssh_key:create ssh_key:read regions:read sizes:read actions:read image:read snapshot:read vpc:read'

/** The redirect DigitalOcean's registration must hold. The port may differ on every sign-in, the path may not. */
export const CALLBACK_PATH = '/callback'
const IMAGE = 'ubuntu-24-04-x64'
const SIGNIN_MS = 10 * 60_000

export interface DoTokens {
  access: string
  refresh?: string
  /** When the access token ends (ms). */
  until: number
}

export interface DoDeps {
  clientId: string
  /** Tests only: a fake DigitalOcean. */
  api?: string
  oauth?: string
  tokens: { get(): DoTokens | undefined; set(t: DoTokens | undefined): Promise<void> }
  openUrl(url: string): void
  fetchImpl?: typeof fetch
}

/** `unsure`: no clear answer, so an order may have gone through. `signin`: the person has to sign in again. */
export class DoError extends Error {
  constructor(message: string, readonly kind: 'signin' | 'said-no' | 'unsure' | 'gone' = 'said-no') {
    super(message)
  }
}

export interface Droplet {
  id: number
  name: string
  status: string
  address?: string
}

const b64url = (b: Buffer): string => b.toString('base64url')
/** DigitalOcean's own words, fit for the screen. */
const words = (v: unknown): string => (typeof v === 'string' ? v.replace(/[^\P{C}]/gu, ' ').trim().slice(0, 200) : '')
const same = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map((s) => createHash('sha256').update(s).digest())
  return timingSafeEqual(x!, y!)
}

export class DigitalOcean {
  private readonly api: string
  private readonly oauth: string
  private readonly f: typeof fetch
  private refreshing: Promise<string> | undefined

  constructor(private readonly d: DoDeps) {
    this.api = d.api ?? 'https://api.digitalocean.com'
    this.oauth = d.oauth ?? 'https://cloud.digitalocean.com'
    this.f = d.fetchImpl ?? fetch
  }

  get signedIn(): boolean {
    return !!this.d.tokens.get()
  }

  /** Opens DigitalOcean's page and waits for the person. `page` hears the address, for "Open the page again". */
  async signIn(signal: AbortSignal, page: (url: string) => void): Promise<void> {
    const verifier = b64url(randomBytes(48))
    const state = b64url(randomBytes(24))
    const server = createServer()
    server.maxConnections = 16
    await new Promise<void>((ok, fail) => {
      server.once('error', fail)
      server.listen(0, '127.0.0.1', ok)
    })
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}${CALLBACK_PATH}`
    try {
      const code = await new Promise<string>((ok, fail) => {
        const timer = setTimeout(() => fail(new DoError('The sign-in took too long. Try again.', 'signin')), SIGNIN_MS)
        const stop = (): void => fail(new DoError('Sign-in stopped.', 'signin'))
        if (signal.aborted) stop()
        signal.addEventListener('abort', stop, { once: true })
        const settle = (f: () => void): void => {
          clearTimeout(timer)
          signal.removeEventListener('abort', stop)
          f()
        }
        server.on('request', (req, res) => {
          const url = new URL(req.url ?? '/', redirect)
          const answer = (status: number, text: string): void => {
            res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close' })
            res.end(`<!doctype html><meta charset="utf-8"><title>Tinihero</title><body style="font:16px system-ui;margin:15vh auto;max-width:26em;padding:0 1em">${text}</body>`)
          }
          if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) return answer(404, 'Nothing here.')
          // Another page on this computer may knock here: without our own state it changes nothing.
          if (!same(url.searchParams.get('state') ?? '', state)) return answer(400, 'This sign-in does not belong to Tinihero. Go back and start again.')
          const got = url.searchParams.get('code')
          if (!got) {
            answer(200, 'You did not sign in. You can close this page.')
            return settle(() => fail(new DoError('You did not allow it on DigitalOcean’s page. Nothing was made.', 'signin')))
          }
          answer(200, 'You are signed in. Close this page and go back to Tinihero.')
          settle(() => ok(got))
        })
        const u = new URL('/v1/oauth/authorize', this.oauth)
        for (const [k, v] of Object.entries({
          client_id: this.d.clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES, state,
          code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256'
        })) u.searchParams.set(k, v)
        page(u.toString())
        this.d.openUrl(u.toString())
      })
      await this.token({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: this.d.clientId, code_verifier: verifier })
    } finally {
      server.close()
      server.closeAllConnections()
    }
  }

  private async token(form: Record<string, string>): Promise<string> {
    let r: Response
    try {
      r = await this.f(`${this.oauth}/v1/oauth/token`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams(form).toString(), redirect: 'error', signal: AbortSignal.timeout(30_000)
      })
    } catch {
      throw new DoError('DigitalOcean could not be reached. Check your internet and try again.', 'unsure')
    }
    const j = (await r.json().catch(() => ({}))) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown }
    if (!r.ok || typeof j.access_token !== 'string') {
      if (r.status >= 500) throw new DoError('DigitalOcean has a problem right now. Try again in a minute.', 'unsure')
      await this.d.tokens.set(undefined)
      throw new DoError('DigitalOcean needs you to sign in again.', 'signin')
    }
    // A refresh token works once: the new one is saved before anything uses the new access.
    await this.d.tokens.set({
      access: j.access_token, ...(typeof j.refresh_token === 'string' ? { refresh: j.refresh_token } : {}),
      until: Date.now() + (typeof j.expires_in === 'number' ? j.expires_in : 3600) * 1000
    })
    return j.access_token
  }

  private async access(fresh = false): Promise<string> {
    const t = this.d.tokens.get()
    if (!t) throw new DoError('Sign in to DigitalOcean first.', 'signin')
    if (!fresh && t.until - Date.now() > 60_000) return t.access
    if (!t.refresh) {
      await this.d.tokens.set(undefined)
      throw new DoError('DigitalOcean needs you to sign in again.', 'signin')
    }
    return (this.refreshing ??= this.token({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: this.d.clientId }).finally(() => { this.refreshing = undefined }))
  }

  /** Give the access back to DigitalOcean and forget it here. */
  async signOut(): Promise<void> {
    const t = this.d.tokens.get()
    await this.d.tokens.set(undefined)
    if (!t) return
    await this.f(`${this.oauth}/v1/oauth/revoke`, {
      method: 'POST', headers: { authorization: `Bearer ${t.access}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: t.access }).toString(), redirect: 'error', signal: AbortSignal.timeout(10_000)
    }).catch(() => undefined)
  }

  private async call(method: 'GET' | 'POST' | 'DELETE', path: string, body?: object, again = true): Promise<Record<string, unknown>> {
    const token = await this.access()
    let r: Response
    try {
      r = await this.f(`${this.api}${path}`, {
        method, headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(30_000)
      })
    } catch {
      throw new DoError('DigitalOcean could not be reached. Check your internet and try again.', 'unsure')
    }
    if (r.status === 204) return {}
    // 401 = turned away before anything happened, so asking once more with fresh access is safe, orders too.
    if (r.status === 401 && again) {
      await this.access(true)
      return this.call(method, path, body, false)
    }
    const j = (await r.json().catch(() => null)) as Record<string, unknown> | null
    if (r.ok && j) return j
    if (r.status === 404) throw new DoError('DigitalOcean does not have that anymore.', 'gone')
    if (r.status === 401) {
      await this.d.tokens.set(undefined)
      throw new DoError('DigitalOcean needs you to sign in again.', 'signin')
    }
    if (r.status === 429) throw new DoError('DigitalOcean asks to slow down. Wait a minute and try again.', method === 'POST' ? 'said-no' : 'unsure')
    if (r.status >= 500 || r.ok) throw new DoError('DigitalOcean has a problem right now. Try again in a minute.', 'unsure')
    const said = words(j?.message)
    throw new DoError(said ? `DigitalOcean said no: ${said}` : 'DigitalOcean said no.')
  }

  /** What can be rented right now, with today's prices: one plain computer per amount of memory. */
  async offer(near?: string): Promise<{ sizes: RentSize[]; places: RentPlace[]; size: string; place: string }> {
    const [s, r] = await Promise.all([this.call('GET', '/v2/sizes?per_page=200'), this.call('GET', '/v2/regions?per_page=200')])
    const open = new Map((Array.isArray(r.regions) ? r.regions : []).flatMap((x: Record<string, unknown>) =>
      x?.available === true && typeof x.slug === 'string' && typeof x.name === 'string' ? [[x.slug, words(x.name)] as const] : []))
    const all = (Array.isArray(s.sizes) ? s.sizes : []).flatMap((x: Record<string, unknown>): RentSize[] => {
      const places = (Array.isArray(x?.regions) ? x.regions : []).filter((p): p is string => typeof p === 'string' && open.has(p))
      const [memoryMb, cpus, diskGb, monthly] = [x?.memory, x?.vcpus, x?.disk, x?.price_monthly].map(Number) as [number, number, number, number]
      const ok = x?.available === true && typeof x.slug === 'string' && /^s-[a-z0-9-]{1,40}$/.test(x.slug) && places.length > 0 && monthly > 0 && cpus > 0
      return ok && memoryMb >= 2048 && memoryMb <= 8192 && diskGb >= 25 ? [{ id: x.slug as string, memoryMb, cpus, diskGb, monthly, places }] : []
    })
    const best = new Map<number, RentSize>()
    for (const x of all.sort((a, b) => a.monthly - b.monthly || b.cpus - a.cpus)) if (!best.has(x.memoryMb)) best.set(x.memoryMb, x)
    const sizes = [...best.values()].sort((a, b) => a.memoryMb - b.memoryMb)
    if (!sizes.length) throw new DoError('DigitalOcean has no fitting computer free right now. Try again later.')
    const pick = sizes.find((x) => x.memoryMb >= 4096 && x.cpus >= 2) ?? sizes.at(-1)!
    const used = new Set(sizes.flatMap((x) => x.places))
    const places = [...open].filter(([id]) => used.has(id)).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
    const place = pick.places.find((p) => near && p.startsWith(near)) ?? pick.places[0]!
    return { sizes, places, size: pick.id, place }
  }

  private async keyId(publicKey: string): Promise<number> {
    const md5 = createHash('md5').update(Buffer.from(publicKey.split(' ')[1]!, 'base64')).digest('hex').replace(/(..)(?!$)/g, '$1:')
    const have = async (): Promise<number | null> => {
      try {
        return Number(((await this.call('GET', `/v2/account/keys/${md5}`)).ssh_key as { id?: unknown })?.id) || null
      } catch (e) {
        if (e instanceof DoError && e.kind === 'gone') return null
        throw e
      }
    }
    const id = (await have()) ?? (Number(((await this.call('POST', '/v2/account/keys', { name: 'Tinihero', public_key: publicKey })).ssh_key as { id?: unknown })?.id) || (await have()))
    if (!id) throw new DoError('DigitalOcean did not take Tinihero’s key.')
    return id
  }

  /** Before the order, so that a problem here never leaves a computer behind. */
  prepareKey(publicKey: string): Promise<number> {
    return this.keyId(publicKey)
  }

  async order(o: { name: string; size: string; place: string; keyId: number }): Promise<Droplet> {
    const j = await this.call('POST', '/v2/droplets', { name: o.name, region: o.place, size: o.size, image: IMAGE, ssh_keys: [o.keyId], backups: false, ipv6: false, monitoring: false })
    const d = droplet(j.droplet)
    if (!d) throw new DoError('DigitalOcean’s answer was not clear.', 'unsure')
    return d
  }

  /** Every computer with exactly this name (ours is random, so nobody else's has it). */
  async named(name: string): Promise<Droplet[]> {
    const j = await this.call('GET', `/v2/droplets?name=${encodeURIComponent(name)}&per_page=200`)
    return (Array.isArray(j.droplets) ? j.droplets : []).flatMap((x) => {
      const d = droplet(x)
      return d && d.name === name ? [d] : []
    }).sort((a, b) => a.id - b.id)
  }

  /** null = it is gone. */
  async get(id: number): Promise<Droplet | null> {
    try {
      return droplet((await this.call('GET', `/v2/droplets/${id}`)).droplet)
    } catch (e) {
      if (e instanceof DoError && e.kind === 'gone') return null
      throw e
    }
  }

  async remove(id: number): Promise<void> {
    try {
      await this.call('DELETE', `/v2/droplets/${id}`)
    } catch (e) {
      if (!(e instanceof DoError && e.kind === 'gone')) throw e
    }
  }
}

function droplet(v: unknown): Droplet | null {
  const x = v as { id?: unknown; name?: unknown; status?: unknown; networks?: { v4?: { type?: unknown; ip_address?: unknown }[] } } | null
  if (typeof x?.id !== 'number' || !Number.isSafeInteger(x.id) || typeof x.name !== 'string') return null
  const ip = x.networks?.v4?.find((n) => n.type === 'public')?.ip_address
  return { id: x.id, name: x.name, status: String(x.status ?? ''), ...(typeof ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? { address: ip } : {}) }
}

/** The nearest DigitalOcean city by this computer's clock, as the start of its place id. */
export function nearby(zone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  if (/^Europe\/(London|Dublin|Lisbon)/.test(zone)) return 'lon'
  if (/^(Europe|Africa)\//.test(zone)) return 'fra'
  if (/^Asia\/(Kolkata|Calcutta|Colombo|Karachi|Dhaka|Dubai)/.test(zone)) return 'blr'
  if (/^(Australia|Pacific)\//.test(zone)) return 'syd'
  if (/^Asia\//.test(zone)) return 'sgp'
  if (/^America\/(Los_Angeles|Vancouver|Phoenix|Tijuana|Denver)/.test(zone)) return 'sfo'
  if (/^America\/Toronto/.test(zone)) return 'tor'
  return 'nyc'
}
