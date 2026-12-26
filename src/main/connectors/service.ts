/**
 * Connectors in main: list what Helm added and what the user's Claude Code has (masked), run
 * readiness checks, the market (Featured + GitHub's registry), install, sign in, keys, Add
 * custom, and hand a chat the definitions of the ones that are on. Settings hold names and project fingerprints;
 * every definition and secret is read fresh here, at launch.
 *
 * `resolvedServers` is THE list a chat runs with (both brains): Claude's --mcp-config is
 * built from the same `collect()`, with a headersHelper in place of fresh sign-in headers.
 */
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  connectorBrand,
  connectorSelection,
  isConnectorOn,
  projectChanged,
  markedBrand,
  type ConnectorCheck,
  type ConnectorInfo,
  type ConnectorList,
  type ConnectorRef,
  type ConnectorScope,
  type ConnectorSelection,
  type ConnectorSettings,
  type CustomServer,
  type InstallRequest,
  type InstallResult,
  type MarketView,
  type ParsedJson,
  type ResolvedServer,
  type SignInResult
} from '@shared/connectors'
import type { ConnectorLaunch } from '@shared/engine'
import { FEATURED, featuredById } from '@shared/mcp-featured'
import { freeName, programLaunch, PROGRAM_NEEDS, serverNameOf, type MarketEntry, type ProgramRunner, type RegistrySnapshot } from '@shared/mcp-market'
import { checkServer } from './check'
import { connectorInfo, expandVars, parseServer, pickServers, readProjectServers, readUserServers, type ParsedServer } from './config'
import { maskCommand, maskUrl } from './mask'
import { needsRefresh, probe, refresh, signIn, SignInError, type Fetch } from './oauth'
import type { RegistryCache } from './registry'
import type { IconCache } from './icons'
import { SECRETS_LOCKED, type HelmConnectorStore, type OAuthTokens, type StoredServer } from './store'

const MAX_CHECKS_AT_ONCE = 4
const GH_TOKEN_TTL_MS = 5 * 60_000

export type GhTokenRunner = () => Promise<string | null>

export interface ConnectorServiceOptions {
  home: () => string
  /** The clean environment a chat's Claude gets. */
  env: () => Record<string, string | undefined>
  settings: () => ConnectorSettings
  /** Private folder for the short-lived --mcp-config files. */
  runDir: string
  /** Helm's own connectors (Browse, Add custom). Absent = only Claude Code's (old tests). */
  store?: HelmConnectorStore
  registry?: RegistryCache
  /** `gh auth token`: the person's own GitHub sign-in, never stored. */
  ghToken?: GhTokenRunner
  /** Opens a sign-in page (the browser; hidden test runs follow it themselves). */
  openUrl?: (url: string) => void | Promise<void>
  signInChanged?(name: string, signedIn: boolean): void
  /** The headersHelper command one Claude process runs for these signed-in servers (name -> address), until released (null = not started). */
  headersHelper?: (servers: Record<string, string>) => { command: string; release(): void } | null
  /** Which program runners this computer has. */
  programs?: () => Record<ProgramRunner, boolean>
  /** Registry logos (data: URLs). */
  icons?: IconCache
  fetch?: Fetch
  now?: () => number
}

/** One server a chat runs with, before sign-in headers are filled in. */
interface Collected {
  name: string
  scope: ConnectorScope
  def: Record<string, unknown>
  /** A Helm server whose headers come fresh from `headersFor` (sign-in or gh). */
  freshHeaders: boolean
}

export class ConnectorService {
  /** Results of this launch, by a hash of the definition: an edited definition is checked again. */
  private readonly results = new Map<string, ConnectorCheck>()
  private readonly running = new Map<string, Promise<ConnectorCheck>>()
  private active = 0
  private readonly queue: (() => void)[] = []
  private readonly signIns = new Map<string, AbortController>()
  private readonly refreshing = new Map<string, Promise<OAuthTokens | null>>()
  private gh: { token: string | null; at: number } | null = null
  private ghAsking: Promise<string | null> | null = null

  constructor(private readonly opts: ConnectorServiceOptions) {}

  private now(): number {
    return (this.opts.now ?? Date.now)()
  }

  private keyOf(scope: ConnectorScope, server: ParsedServer, dir?: string): string {
    return server.fingerprint ?? createHash('sha256').update(JSON.stringify([scope, dir ?? '', server.name, server.raw])).digest('hex')
  }

  private programs(): Record<ProgramRunner, boolean> {
    return this.opts.programs?.() ?? { npx: true, uvx: true, docker: true }
  }

  // ---- Helm's own servers -------------------------------------------------

  /** A Helm server as the check and the masking see it: names only for values. */
  private parsedHelm(s: StoredServer): ParsedServer {
    if (s.transport === 'stdio') {
      const env = Object.fromEntries((s.envNames ?? []).map((n) => [n, '•']))
      return { name: s.name, kind: 'local', transport: 'stdio', raw: { command: s.command ?? '', args: s.args ?? [], env } }
    }
    const headers = Object.fromEntries((s.headerNames ?? []).map((n) => [n, '•']))
    return { name: s.name, kind: 'remote', transport: 'http', raw: { type: 'http', url: s.url ?? '', headers } }
  }

  private async helmSignedIn(s: StoredServer): Promise<{ signedIn: boolean; via: 'gh' | 'token' | null }> {
    const secrets = this.opts.store!.secrets(s.name)
    if (s.auth === 'oauth') return { signedIn: !!secrets.oauth, via: null }
    if (s.auth === 'gh') {
      if (await this.ghToken()) return { signedIn: true, via: 'gh' }
      return { signedIn: !!secrets.headers?.Authorization, via: secrets.headers?.Authorization ? 'token' : null }
    }
    if (s.auth === 'key') return { signedIn: (s.headerNames ?? []).every((n) => !!secrets.headers?.[n]) && (s.envNames ?? []).every((n) => !!secrets.env?.[n]), via: null }
    return { signedIn: true, via: null }
  }

  private async helmInfo(s: StoredServer): Promise<ConnectorInfo> {
    const parsed = this.parsedHelm(s)
    const base = connectorInfo(parsed, 'helm', this.opts.home(), {})
    const { signedIn, via } = await this.helmSignedIn(s)
    const missing = s.runner && !this.programs()[s.runner] ? s.runner : null
    return {
      ...base,
      brand: markedBrand(featuredById(s.marketId ?? '')?.brand) ?? base.brand,
      check: this.results.get(this.keyOf('helm', parsed)) ?? null,
      helm: {
        title: s.title,
        marketId: s.marketId,
        version: s.version,
        auth: s.auth,
        signedIn,
        via,
        missing,
        keyNames: [...(s.envNames ?? []), ...(s.headerNames ?? [])]
      }
    }
  }

  async list(dir?: string | null): Promise<ConnectorList> {
    const home = this.opts.home()
    const env = this.opts.env()
    const user = readUserServers(home)
    const project = dir ? readProjectServers(dir) : { servers: [], problem: false }
    const info = (s: ParsedServer, scope: ConnectorScope): ConnectorInfo => ({
      ...connectorInfo(s, scope, home, env),
      check: this.results.get(this.keyOf(scope, s, scope === 'project' ? (dir ?? undefined) : undefined)) ?? null
    })
    const helm = this.opts.store ? await Promise.all(this.opts.store.servers().map((s) => this.helmInfo(s))) : []
    return {
      helm: helm.sort((a, b) => (a.helm?.title ?? a.name).localeCompare(b.helm?.title ?? b.name)),
      user: user.servers.map((s) => info(s, 'user')),
      project: project.servers.map((s) => info(s, 'project')),
      dir: dir ?? null,
      problem: user.problem ? '~/.claude.json' : project.problem ? '.mcp.json' : null
    }
  }

  /** Start it, see what it says, stop it. null = it is no longer there. */
  async check(ref: ConnectorRef): Promise<ConnectorCheck | null> {
    if (ref.scope === 'helm') return this.checkHelm(ref.name)
    const dir = ref.scope === 'project' ? ref.dir : undefined
    if (ref.scope === 'project' && !dir) return null
    const servers = dir ? readProjectServers(dir).servers : readUserServers(this.opts.home()).servers
    const server = servers.find((s) => s.name === ref.name)
    if (!server) return null
    // Check itself starts a program. Reject stale clicks as well as a changed, previously enabled row.
    if (dir && (!server.fingerprint || server.fingerprint !== ref.fingerprint || projectChanged(this.opts.settings(), ref, dir))) return null
    return this.runCheck(this.keyOf(ref.scope, server, dir), server, dir ?? this.opts.home(), this.opts.env())
  }

  private async checkHelm(name: string): Promise<ConnectorCheck | null> {
    const s = this.opts.store?.server(name)
    if (!s) return null
    const started = this.now()
    if (s.runner && !this.programs()[s.runner]) return { state: 'failed', tools: null, detail: `Needs ${PROGRAM_NEEDS[s.runner].program} on this computer.`, ms: 0 }
    const real = await this.collectHelm(s)
    if (!real) return { state: 'failed', tools: null, detail: 'Its key is missing. Add it again.', ms: 0 }
    const raw = { ...real.def }
    if (real.freshHeaders) {
      const headers = await this.headersFor(name)
      if (!headers) {
        const result: ConnectorCheck = { state: 'reachable', tools: null, detail: 'Sign in to use it.', ms: this.now() - started }
        this.results.set(this.keyOf('helm', this.parsedHelm(s)), result)
        return result
      }
      raw.headers = headers
    }
    const parsed: ParsedServer = { name, kind: s.transport === 'stdio' ? 'local' : 'remote', transport: s.transport, raw }
    const result = await this.runCheck(this.keyOf('helm', this.parsedHelm(s)), parsed, this.opts.home(), this.opts.env())
    // Claude Code's wording does not fit here: Helm holds this sign-in.
    if (result.state !== 'reachable' || !/sign-in/.test(result.detail)) return result
    const detail = s.auth === 'gh' ? 'GitHub did not take the gh sign-in. Run gh auth login again, or paste a token.' : 'Sign in to use it.'
    return this.remember(this.parsedHelm(s), { ...result, detail })
  }

  private remember(parsed: ParsedServer, result: ConnectorCheck): ConnectorCheck {
    this.results.set(this.keyOf('helm', parsed), result)
    return result
  }

  private runCheck(key: string, server: ParsedServer, cwd: string, env: Record<string, string | undefined>): Promise<ConnectorCheck> {
    const already = this.running.get(key)
    if (already) return already
    const run = this.limited(() => checkServer(server, { env, cwd })).then((result) => {
      this.results.set(key, result)
      this.running.delete(key)
      return result
    })
    this.running.set(key, run)
    return run
  }

  private async limited<T>(job: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_CHECKS_AT_ONCE) await new Promise<void>((r) => this.queue.push(r))
    this.active++
    try {
      return await job()
    } finally {
      this.active--
      this.queue.shift()?.()
    }
  }

  // ---- Sign-in headers ----------------------------------------------------

  /** One `gh auth token` at a time; a token is kept 5 minutes, "not signed in" only 20 seconds (the user may be running gh auth
* login). */
  private async ghToken(): Promise<string | null> {
    if (!this.opts.ghToken) return null
    if (this.gh && this.now() - this.gh.at < (this.gh.token ? GH_TOKEN_TTL_MS : 20_000)) return this.gh.token
    this.ghAsking ??= this.opts
      .ghToken()
      .catch(() => null)
      .then((token) => {
        this.gh = { token: token && /^[A-Za-z0-9_]{20,255}$/.test(token) ? token : null, at: this.now() }
        return this.gh.token
      })
      .finally(() => (this.ghAsking = null))
    return this.ghAsking
  }

  private async freshTokens(name: string): Promise<OAuthTokens | null> {
    const store = this.opts.store!
    const t = store.secrets(name).oauth
    if (!t) return null
    if (!needsRefresh(t, this.now())) return t
    let job = this.refreshing.get(name)
    if (!job) {
      // Only if nothing newer was saved meanwhile (a "Sign in again" that finished first wins).
      const stillSame = () => store.secrets(name).oauth?.accessToken === t.accessToken
      job = refresh(t, { ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}), now: () => this.now() })
        .then(async (next) => {
          if (!stillSame()) return store.secrets(name).oauth ?? null
          await store.updateSecrets(name, { oauth: next }, true)
          return next
        })
        .catch(async (e: unknown) => {
          // The server refused the refresh token: signed out, "Sign in again". Offline or a timeout: keep it for next time.
          if (e instanceof SignInError && e.rejected && stillSame()) {
            await store.updateSecrets(name, { oauth: null }, true)
            this.opts.signInChanged?.(name, false)
          }
          return null
        })
        .finally(() => this.refreshing.delete(name))
      this.refreshing.set(name, job)
    }
    return job
  }

  /** Fresh headers for a Helm server (sign-in token, gh token, pasted key). null = signed out, or no longer at `url`. */
  async headersFor(name: string, url?: string): Promise<Record<string, string> | null> {
    const s = this.opts.store?.server(name)
    if (!s || s.transport !== 'http' || (url !== undefined && s.url !== url)) return null
    const secrets = this.opts.store!.secrets(name)
    if (s.auth === 'oauth') {
      const t = await this.freshTokens(name)
      return t ? { Authorization: `Bearer ${t.accessToken}` } : null
    }
    if (s.auth === 'gh') {
      const token = await this.ghToken()
      if (token) return { Authorization: `Bearer ${token}` }
      return secrets.headers?.Authorization ? { Authorization: secrets.headers.Authorization } : null
    }
    return { ...(secrets.headers ?? {}) }
  }

  // ---- What a chat runs with ----------------------------------------------

  /** A Helm server's definition with its stored values, before sign-in headers. null = a value is missing. */
  private async collectHelm(s: StoredServer): Promise<Collected | null> {
    const secrets = this.opts.store!.secrets(s.name)
    if (s.transport === 'stdio') {
      const env: Record<string, string> = {}
      for (const n of s.envNames ?? []) {
        const v = secrets.env?.[n]
        if (!v) return null
        env[n] = v
      }
      return { name: s.name, scope: 'helm', def: { type: 'stdio', command: s.command ?? '', args: s.args ?? [], env }, freshHeaders: false }
    }
    if (s.auth === 'oauth' || s.auth === 'gh') return { name: s.name, scope: 'helm', def: { type: 'http', url: s.url ?? '' }, freshHeaders: true }
    const headers: Record<string, string> = {}
    for (const n of s.headerNames ?? []) {
      const v = secrets.headers?.[n]
      if (!v) return null
      headers[n] = v
    }
    return { name: s.name, scope: 'helm', def: { type: 'http', url: s.url ?? '', ...(Object.keys(headers).length ? { headers } : {}) }, freshHeaders: false }
  }

  /**
   * Everything a chat with this selection runs with, in order of strength: Helm's own, then
   * Claude Code's user scope, then the folder's .mcp.json (a later one wins a name clash).
   */
  private async collect(sel: ConnectorSelection, dir: string): Promise<Collected[]> {
    const out = new Map<string, Collected>()
    for (const name of sel.helm ?? []) {
      const s = this.opts.store?.server(name)
      if (!s || (s.runner && !this.programs()[s.runner])) continue
      const c = await this.collectHelm(s)
      if (c) out.set(name, c)
    }
    const env = this.opts.env()
    const theirs = pickServers({ user: sel.user, project: [] }, readUserServers(this.opts.home()).servers, [], env)
    for (const [name, def] of Object.entries(theirs)) out.set(name, { name, scope: 'user', def, freshHeaders: false })
    if (sel.project.length) {
      // Re-read for every launch, including a parked chat. Pass on the very objects we checked.
      const current = this.opts.settings()
      const approved = readProjectServers(dir).servers.filter((server) =>
        isConnectorOn(current, { scope: 'project', name: server.name, fingerprint: server.fingerprint }, dir))
      const folder = pickServers({ ...sel, user: [] }, [], approved, env)
      for (const [name, def] of Object.entries(folder)) out.set(name, { name, scope: 'project', def, freshHeaders: false })
    }
    return [...out.values()]
  }

  /**
   * THE resolved server set of a chat (name, stdio command/args/env or http url/headers, with
   * fresh sign-in tokens and `${VAR}`s filled in). Claude's --mcp-config comes from the same
   * `collect()`; Pi (fm/helm-pi-upgrade) registers exactly these. Secrets inside: main only.
   */
  async resolvedServers(sel: ConnectorSelection, dir: string): Promise<ResolvedServer[]> {
    const env = this.opts.env()
    const out: ResolvedServer[] = []
    for (const c of await this.collect(sel, dir)) {
      const d = c.def
      const strings = (v: unknown) =>
        typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string').map(([k, x]) => [k, expandVars(x, env)])) : {}
      if (typeof d.command === 'string') {
        out.push({ name: c.name, scope: c.scope, type: 'stdio', command: expandVars(d.command, env), args: Array.isArray(d.args) ? d.args.map((a) => expandVars(String(a), env)) : [], env: strings(d.env) })
        continue
      }
      if (typeof d.url !== 'string' || d.type === 'sse' || d.type === 'ws') continue
      const headers = c.freshHeaders ? await this.headersFor(c.name) : strings(d.headers)
      if (!headers) continue // signed out: leave it out rather than fail every call
      out.push({ name: c.name, scope: c.scope, type: 'http', url: expandVars(d.url, env), headers })
    }
    return out
  }

  /** What a new chat in this folder runs with. */
  selection(dir?: string | null): ConnectorSelection {
    const settings = this.opts.settings()
    const rows = dir && settings.projects[dir]?.length ? readProjectServers(dir).servers : []
    return connectorSelection(settings, dir, rows)
  }

  /** The handle a chat's engine uses each time it starts its process. */
  launch(sel: ConnectorSelection, dir: string): ConnectorLaunch {
    const releases = new WeakMap<object, () => void>()
    return {
      runDir: this.opts.runDir,
      env: () => this.opts.env(),
      // Claude: Helm's signed-in servers get a headersHelper (fresh token at each connect, none in the file).
      servers: async () => {
        const all = await this.collect(sel, dir)
        const signedIn = Object.fromEntries(all.filter((c) => c.freshHeaders).map((c) => [c.name, String(c.def.url)]))
        const helper = Object.keys(signedIn).length ? (this.opts.headersHelper?.(signedIn) ?? null) : null
        const out: Record<string, Record<string, unknown>> = {}
        if (helper) releases.set(out, helper.release)
        for (const c of all) {
          if (!c.freshHeaders) out[c.name] = c.def
          else if (helper) out[c.name] = { ...c.def, headersHelper: helper.command }
          else {
            const headers = await this.headersFor(c.name)
            if (headers) out[c.name] = { ...c.def, headers }
          }
        }
        return out
      },
      release: (servers) => releases.get(servers)?.(),
      resolve: () => this.resolvedServers(sel, dir)
    }
  }

  // ---- Market -------------------------------------------------------------

  async market(): Promise<MarketView> {
    const registry = this.opts.registry?.snapshot() ?? { entries: [], fetchedAt: null, problem: null, skipped: 0 }
    return { featured: [...FEATURED], gh: (await this.ghToken()) !== null, registry, programs: this.programs() }
  }

  async refreshRegistry(force = false): Promise<RegistrySnapshot> {
    return this.opts.registry ? this.opts.registry.refresh(force) : { entries: [], fetchedAt: null, problem: null, skipped: 0 }
  }

  /** A registry card's logo, only from the address its own entry names. */
  async icon(id: string): Promise<string | null> {
    const url = this.entryOf(id)?.icon
    return url && this.opts.icons ? this.opts.icons.get(url) : null
  }

  private entryOf(id: string): MarketEntry | undefined {
    return featuredById(id) ?? (id.startsWith('registry:') ? this.opts.registry?.snapshot().entries.find((e) => e.id === id) : undefined)
  }

  /** Names a new Helm server may not take: Helm's own and Claude Code's user scope. */
  private takenNames(): Set<string> {
    const taken = this.opts.store?.names() ?? new Set<string>()
    for (const s of readUserServers(this.opts.home()).servers) taken.add(s.name)
    return taken
  }

  async install(req: InstallRequest): Promise<InstallResult> {
    const store = this.opts.store
    const entry = this.entryOf(String(req.id ?? ''))
    if (!store || !entry) return { ok: false, reason: 'unknown', detail: 'Tinihero does not know this one any more. Refresh the list and try again.' }
    if (entry.program && !this.programs()[entry.program.runner]) return { ok: false, reason: 'missing-program', runner: entry.program.runner }
    const values = Object.fromEntries(Object.entries(req.keys ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string').map(([k, v]) => [k, v.trim()]))
    const keys = entry.keys ?? []
    const usesGh = entry.remote?.auth === 'gh' && (await this.ghToken()) !== null
    const missing = usesGh ? [] : keys.filter((k) => k.required !== false && !values[k.name])
    if (missing.length) return { ok: false, reason: 'needs-keys', keys: missing }
    // Adding the same entry again replaces it (a new version, new keys).
    const same = store.servers().find((s) => s.marketId === entry.id)
    const taken = this.takenNames()
    if (same) taken.delete(same.name)
    const name = same?.name ?? freeName(entry.name, taken)
    const given = keys.filter((k) => values[k.name])
    let server: StoredServer
    if (entry.program) {
      const run = programLaunch(entry.program, keys)
      if (!run) return { ok: false, reason: 'failed', detail: 'This one does not name an exact version, so Tinihero will not run it.' }
      server = { name, title: entry.title, marketId: entry.id, version: entry.program.version, transport: 'stdio', command: run.command, args: run.args, envNames: given.map((k) => k.name), auth: given.length ? 'key' : 'none', runner: entry.program.runner, addedAt: this.now() }
      try {
        await store.updateSecrets(name, { env: Object.fromEntries(given.map((k) => [k.name, values[k.name]!])) })
      } catch {
        return { ok: false, reason: 'failed', detail: SECRETS_LOCKED }
      }
      store.saveServer(server)
      return { ok: true, name, signIn: false }
    }
    const remote = entry.remote!
    let auth: StoredServer['auth'] = remote.auth === 'auto' ? (given.length ? 'key' : 'oauth') : remote.auth
    if (remote.auth === 'auto' && !given.length) {
      try {
        auth = (await probe(this.opts.fetch ?? fetch, remote.url)).open ? 'none' : 'oauth'
      } catch {
        auth = 'oauth'
      }
    }
    const headers = Object.fromEntries(given.map((k) => [k.name, `${k.prefix ?? ''}${values[k.name]}`]))
    server = { name, title: entry.title, marketId: entry.id, version: null, transport: 'http', url: remote.url, headerNames: Object.keys(headers), auth, addedAt: this.now() }
    try {
      await store.updateSecrets(name, { headers, ...(same && auth !== 'oauth' ? { oauth: null } : {}) })
    } catch {
      return { ok: false, reason: 'failed', detail: SECRETS_LOCKED }
    }
    store.saveServer(server)
    const signedIn = auth === 'oauth' ? !!store.secrets(name).oauth : true
    return { ok: true, name, signIn: auth === 'oauth' && !signedIn }
  }

  async signIn(name: string, open = this.opts.openUrl): Promise<SignInResult> {
    const store = this.opts.store
    const s = store?.server(name)
    if (!store || !s || s.transport !== 'http' || !s.url) return { ok: false, detail: 'Tinihero does not have this connector any more.' }
    if (!await store.canSave()) return { ok: false, detail: SECRETS_LOCKED }
    this.signIns.get(name)?.abort()
    const ctl = new AbortController()
    this.signIns.set(name, ctl)
    try {
      const tokens = await signIn(s.url, {
        ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
        open: (url) => open?.(url),
        signal: ctl.signal,
        now: () => this.now()
      })
      if (!tokens) {
        store.saveServer({ ...s, auth: 'none' })
        this.opts.signInChanged?.(name, true)
        return { ok: true, detail: `${s.title} needs no sign-in. It is ready.` }
      }
      await store.updateSecrets(name, { oauth: tokens })
      if (s.auth !== 'oauth') store.saveServer({ ...s, auth: 'oauth' })
      this.forget(name)
      this.opts.signInChanged?.(name, true)
      return { ok: true, detail: `Signed in to ${s.title}.` }
    } catch (e) {
      return e instanceof SignInError ? { ok: false, detail: e.detail, ...(e.cancelled ? { cancelled: true } : {}) } : { ok: false, detail: 'The sign-in did not work. Try again.' }
    } finally {
      if (this.signIns.get(name) === ctl) this.signIns.delete(name)
    }
  }

  cancelSignIn(name: string): void {
    this.signIns.get(name)?.abort()
  }

  /** Keys typed for a Helm server: env names for a program, header names for a remote one. */
  async setKeys(name: string, values: Record<string, string>): Promise<boolean> {
    const store = this.opts.store
    const s = store?.server(name)
    if (!store || !s) return false
    const clean = Object.fromEntries(Object.entries(values).filter((e): e is [string, string] => typeof e[1] === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(e[0])).map(([k, v]) => [k, v.trim()]))
    if (s.transport === 'stdio') {
      await store.updateSecrets(name, { env: clean })
      store.saveServer({ ...s, envNames: [...new Set([...(s.envNames ?? []), ...Object.keys(clean).filter((k) => clean[k])])] })
    } else {
      const entry = featuredById(s.marketId ?? '') ?? this.entryOf(s.marketId ?? '')
      const prefix = (k: string) => entry?.keys?.find((x) => x.name === k)?.prefix ?? ''
      const headers = Object.fromEntries(Object.entries(clean).map(([k, v]) => [k, v ? `${v.startsWith(prefix(k)) ? '' : prefix(k)}${v}` : '']))
      await store.updateSecrets(name, { headers })
      store.saveServer({ ...s, headerNames: [...new Set([...(s.headerNames ?? []), ...Object.keys(headers).filter((k) => headers[k])])], auth: s.auth === 'none' || s.auth === 'oauth' ? 'key' : s.auth })
    }
    this.forget(name)
    return true
  }

  async remove(name: string): Promise<boolean> {
    this.cancelSignIn(name)
    const s = this.opts.store?.server(name)
    if (s) this.forget(name)
    return (await this.opts.store?.removeServer(name)) ?? false
  }

  private forget(name: string): void {
    const s = this.opts.store?.server(name)
    if (s) this.results.delete(this.keyOf('helm', this.parsedHelm(s)))
  }

  /** Paste JSON: Claude Code's `mcpServers` shape, a bare map of servers, or one server. Nothing is saved. */
  parseJson(text: string): ParsedJson & { parsed: ParsedServer[] } {
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return { servers: [], parsed: [], problem: 'That is not JSON. Paste the whole block, braces included.' }
    }
    const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
    if (!isObject(json)) return { servers: [], parsed: [], problem: 'Paste an object like {"mcpServers": {...}}.' }
    let map: Record<string, unknown> = isObject(json.mcpServers) ? json.mcpServers : isObject(json.servers) ? json.servers : json
    if (typeof map.command === 'string' || typeof map.url === 'string') map = { [serverNameOf(String(map.name ?? 'server'))]: map }
    const parsed: ParsedServer[] = []
    let skipped = 0
    for (const [raw, value] of Object.entries(map)) {
      const p = parseServer(serverNameOf(raw), value)
      if (p && (p.transport === 'stdio' || p.transport === 'http')) parsed.push(p)
      else skipped++
    }
    if (!parsed.length) return { servers: [], parsed, problem: skipped ? 'Tinihero could not use these servers (old SSE servers are not supported: use their /mcp address).' : 'No servers in that JSON.' }
    const taken = this.takenNames()
    const home = this.opts.home()
    return {
      parsed,
      problem: skipped ? `${skipped} could not be used and will be left out.` : null,
      servers: parsed.map((p) => ({
        name: p.name,
        kind: p.kind,
        detail: p.kind === 'local' ? maskCommand(String(p.raw.command), Array.isArray(p.raw.args) ? p.raw.args.map(String) : [], home) : maskUrl(String(p.raw.url)),
        hiddenValues: Object.keys((p.raw.env as object) ?? {}).length + Object.keys((p.raw.headers as object) ?? {}).length,
        taken: taken.has(p.name)
      }))
    }
  }

  /** Add custom (the form) or Paste JSON. Values go to the private secrets file, never settings. */
  async addCustom(input: CustomServer[] | { json: string }): Promise<{ added: string[]; problem: string | null }> {
    const store = this.opts.store
    if (!store) return { added: [], problem: 'Tinihero could not save it.' }
    let list: CustomServer[]
    let problem: string | null = null
    if (Array.isArray(input)) list = input
    else {
      const p = this.parseJson(String(input.json ?? ''))
      if (!p.parsed.length) return { added: [], problem: p.problem }
      problem = p.problem
      list = p.parsed.map((s) => ({
        name: s.name,
        ...(s.kind === 'local' ? { command: String(s.raw.command), args: Array.isArray(s.raw.args) ? s.raw.args.map(String) : [] } : { url: String(s.raw.url) }),
        ...(typeof s.raw.env === 'object' ? { env: s.raw.env as Record<string, string> } : {}),
        ...(typeof s.raw.headers === 'object' ? { headers: s.raw.headers as Record<string, string> } : {})
      }))
    }
    const added: string[] = []
    const taken = this.takenNames()
    for (const c of list.slice(0, 50)) {
      const strings = (v: unknown) => (typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(e[0]))) : {})
      const name = freeName(serverNameOf(String(c.name ?? '')), taken)
      const env = strings(c.env)
      const headers = strings(c.headers)
      const save = async (values: { env?: Record<string, string>; headers?: Record<string, string> }) => {
        try {
          await store.updateSecrets(name, values)
          return true
        } catch {
          problem = SECRETS_LOCKED
          return false
        }
      }
      if (typeof c.command === 'string' && c.command.trim()) {
        const args = Array.isArray(c.args) ? c.args.filter((a): a is string => typeof a === 'string').slice(0, 100) : []
        if (!await save({ env })) continue
        store.saveServer({ name, title: String(c.name || name).slice(0, 80), marketId: null, version: null, transport: 'stdio', command: c.command.trim(), args, envNames: Object.keys(env), auth: Object.keys(env).length ? 'key' : 'none', addedAt: this.now() })
      } else if (typeof c.url === 'string' && /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/)/.test(c.url.trim())) {
        const url = c.url.trim()
        let auth: StoredServer['auth'] = Object.keys(headers).length ? 'key' : 'none'
        if (auth === 'none') {
          try {
            auth = (await probe(this.opts.fetch ?? fetch, url)).open ? 'none' : 'oauth'
          } catch {
            // Unreachable now: keep Sign in on offer (a sign-in of an open server turns it to 'none').
            auth = 'oauth'
          }
        }
        if (!await save({ headers })) continue
        store.saveServer({ name, title: String(c.name || name).slice(0, 80), marketId: null, version: null, transport: 'http', url, headerNames: Object.keys(headers), auth, addedAt: this.now() })
      } else {
        problem = 'A server needs a command, or an address that starts with https://.'
        continue
      }
      taken.add(name)
      added.push(name)
    }
    return { added, problem }
  }

  /** Leftover --mcp-config files (a crash skips the exit cleanup). */
  sweep(): void {
    let names: string[]
    try {
      names = readdirSync(this.opts.runDir)
    } catch {
      return
    }
    for (const name of names) removeRunFile(join(this.opts.runDir, name))
  }
}

/** Names in a brain's environment that no connector program may inherit: the chat's API key and Helm's own tokens. */
export function privateEnvNames(env: Record<string, string | undefined>): string[] {
  return Object.keys(env).filter((k) => /^HELM_/.test(k) || /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|GEMINI_API_KEY|DEEPSEEK_API_KEY|OPENROUTER_API_KEY|DEEPSEEK_GATE_TOKEN)$/.test(k))
}

/**
 * Claude Code starts a stdio server with its own whole environment plus the server's `env` (checked with
 * the real CLI 2.1.322: Helm's HELM_* tokens and the API key reached the server). An empty value in the
 * server's `env` blanks a name, so every program connector gets Helm's private names blanked; values the
 * server's own definition sets still win.
 */
export function shieldConnectorEnv(servers: Record<string, Record<string, unknown>>, brainEnv: Record<string, string | undefined>): Record<string, Record<string, unknown>> {
  const blank = Object.fromEntries(privateEnvNames(brainEnv).map((k) => [k, '']))
  if (!Object.keys(blank).length) return servers
  const out: Record<string, Record<string, unknown>> = {}
  for (const [name, def] of Object.entries(servers)) {
    const own = typeof def.env === 'object' && def.env !== null ? (def.env as Record<string, unknown>) : {}
    out[name] = typeof def.command === 'string' ? { ...def, env: { ...blank, ...own } } : def
  }
  return out
}

/** Which program runners are on the PATH a chat's Claude gets (`HELM_MCP_FAKE_PROGRAMS` in tests). */
export function programsOn(path: string, env: Record<string, string | undefined> = process.env, windows = process.platform === 'win32'): Record<ProgramRunner, boolean> {
  const fake = env.HELM_MCP_FAKE_PROGRAMS
  const runners: ProgramRunner[] = ['npx', 'uvx', 'docker']
  if (fake !== undefined) {
    const have = new Set(fake.split(',').map((x) => x.trim()))
    return Object.fromEntries(runners.map((r) => [r, have.has(r)])) as Record<ProgramRunner, boolean>
  }
  const dirs = path.split(windows ? ';' : ':').filter(Boolean)
  const exts = windows ? ['.cmd', '.exe', '.bat', ''] : ['']
  const has = (cmd: string) => dirs.some((d) => exts.some((x) => existsSync(join(d, `${cmd}${x}`))))
  return Object.fromEntries(runners.map((r) => [r, has(PROGRAM_NEEDS[r].command)])) as Record<ProgramRunner, boolean>
}

/**
 * Connector definitions can hold tokens, and a command line is readable by every
 * process on the machine (`ps`). So they go in a file only this user can read, which
 * is removed when the chat's process ends.
 */
export function writeRunFile(runDir: string, chatId: string, json: string): string {
  mkdirSync(runDir, { recursive: true, mode: 0o700 })
  chmodSync(runDir, 0o700)
  const path = join(runDir, `${chatId.replace(/[^A-Za-z0-9_-]/g, '_')}-${randomUUID()}.json`)
  writeFileSync(path, json, { mode: 0o600 })
  return path
}

export function removeRunFile(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch {
    /* the startup sweep gets it */
  }
}
