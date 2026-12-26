/**
 * "How Helm thinks" on this machine: which brains are set up, the user's API
 * keys, and the free connection checks. Electron-free (main passes paths in).
 *
 * Pasted keys are kept in the desktop vault. Older .env entries remain readable
 * for existing profiles and the headless runner. The renderer gets catalog data
 * and masked tails only.
 */
import { EDITION, safeBaseUrl } from '@shared/edition'
import { apiKeyProvider, connectionId, makerPlan, planOfMaker, type ApiKeyConnection, type ApiKeyProvider, type ConnectApiKeyResult, type FoundApiKey, type KeyConnectionId, type KeyRegion } from '@shared/api-key-providers'
import { openRouterHint, parseOpenRouterModels } from '@shared/openrouter'
import { checkMakerKey, listKeyModels, type KeyCheckOptions } from './api-key-catalog'
import type { ApiKeyStore, SavedKey } from './api-key-store'
import { findKeys, type KeyOnComputer } from './found-keys'
import type { ConnectionTest, HelmSettings } from '@shared/settings'
import { PROVIDERS, providerInfo, type BrainSetup, type CustomProvider, type ProviderId } from '@shared/providers'
import { readEnvKey, readProviderKeys, setEnvKey, type GateEnv, type HelmEnvKey } from './env-file'
import { IS_WIN, findClaude, findGitBash, findPi, launchCommand, runQuiet, type Launcher } from './platform'
import { buildChildEnv } from './engines/claude/launch'
import { OPENROUTER_CACHE_MS, type OpenRouterModels } from './openrouter-models'
import type { OwnServerModels } from './own-server-models'
import type { SubscriptionService } from './subscriptions/service'
import type { LocalServerFinder } from './local-servers'
import type { ScanSource } from '@shared/local-servers'

export interface BrainsOptions {
  /** Helm .env files to read keys from (same list as the gate token). */
  envFiles: () => string[]
  /** What the environment and .env said about the private gate at start (default: `env`). */
  gate?: GateEnv
  /** The private gate's address, and removal of keys the vault has taken over. */
  writeFile: string
  settings: () => HelmSettings
  /** Electron's process.resourcesPath (packaged) and app path (dev), to find the bundled Pi. */
  resourcesPath?: string
  appPath?: string
  /** Helm's own Electron binary, which runs JS tools as Node. */
  nodePath: string
  env?: Record<string, string | undefined>
  /** The user's own shell, asked for keys it exports (null = only this process's environment). */
  shell?: () => string | null
  fetchImpl?: typeof fetch
  /** How this app names itself to a maker's plan ("Tinihero/1.2.3"). */
  userAgent?: string
  apiKeyStore?: ApiKeyStore
  /** The models of the user's own server. */
  ownServerModels?: OwnServerModels
  /** OpenRouter's live model list (asked only while an OpenRouter key is saved). */
  openrouterModels?: OpenRouterModels
  /** Subscriptions on their official programs (ChatGPT via Codex...). */
  subscriptions?: SubscriptionService
  /** Ollama and LM Studio on this computer. */
  local?: LocalServerFinder
}

/**
 * May the private gate's key go to this address? HTTPS, or plain HTTP that stays on this computer or inside
 * Tailscale (which encrypts it itself: the shared IPv4 range, its IPv6 range, *.ts.net).
 */
export function privateGateAddress(address: string): boolean {
  if (safeBaseUrl(address)) return true
  try {
    const { protocol, hostname, username, password } = new URL(address)
    return protocol === 'http:' && !username && !password &&
      (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(hostname) || hostname.endsWith('.ts.net') || hostname.startsWith('[fd7a:115c:a1e0:'))
  } catch { return false }
}

const CACHE_MS = 30_000
/** How long one look for keys on this computer counts: opening the menu again does not start the shell again. */
const FOUND_KEYS_MS = 5 * 60_000

export class Brains {
  private readonly changingKeys = new Set<string>()
  private legacyCustomBase?: string
  private keys: Record<string, string> = {}
  private gateUrl: string
  /** A gate key from the environment, or from an .env the vault has not taken over. */
  private givenGateKey: string | undefined
  private cachedClaude?: { at: number; launcher: Launcher | null; version: string | null; loggedIn: boolean; authMethod: string | null }

  constructor(private readonly o: BrainsOptions) {
    this.reloadKeys()
    const given = this.o.gate ?? this.env
    this.gateUrl = given.DEEPSEEK_GATE_URL?.trim() ?? ''
    this.givenGateKey = given.DEEPSEEK_GATE_TOKEN?.trim() || undefined
  }

  private get env(): Record<string, string | undefined> {
    return this.o.env ?? process.env
  }

  reloadKeys(): void {
    this.keys = readProviderKeys(this.o.envFiles())
    if (this.keys.HELM_CUSTOM_API_KEY) this.legacyCustomBase ??= this.o.settings().brains.custom?.baseUrl
  }

  async installStore(open: () => Promise<ApiKeyStore>): Promise<void> {
    const store = (this.o.apiKeyStore = await open())
    const moved = await this.moveKey(store, open, 'gate', 'DEEPSEEK_GATE_TOKEN', this.gateUrl)
    if (moved && moved === this.givenGateKey) this.givenGateKey = undefined
  }

  /**
   * An older version saved this key as text. The text goes only after a freshly opened store gave the key back;
   * until then (a locked store) it keeps working and the next start tries again. Returns the key that moved.
   */
  private async moveKey(store: ApiKeyStore, open: () => Promise<ApiKeyStore>, id: 'custom' | 'gate', name: HelmEnvKey, baseUrl: string | undefined): Promise<string | undefined> {
    const key = readEnvKey(this.o.writeFile, name)
    if (!key || baseUrl === undefined) return undefined
    try {
      if (!await store.available()) return undefined
      await store.set(id, { key, baseUrl })
      const saved = (await open()).server(id)
      if (saved?.key !== key || saved.baseUrl !== baseUrl) return undefined
      setEnvKey(this.o.writeFile, name, '')
      return key
    } catch { return undefined }
  }

  /**
   * The private gate (main-process use only): its address, its key, and whether a key is saved at all.
   * The key is there only for the address it was saved for, and only if that address is safe to send it to.
   */
  gate(): { baseUrl: string; key?: string; saved: boolean } {

    const record = this.givenGateKey ? { key: this.givenGateKey, baseUrl: this.gateUrl } : this.apiKeyStore?.server('gate')
    const usable = record?.baseUrl === this.gateUrl && privateGateAddress(this.gateUrl)
    return { baseUrl: this.gateUrl, saved: !!record, ...(record && usable ? { key: record.key } : {}) }
  }

  /** A new address entered in Settings takes the saved key along: nobody has to paste it again. */
  async setGateUrl(url: string): Promise<void> {
    if (url && !privateGateAddress(url)) throw new Error('Use a secure address (https://). Plain http:// only works for this computer or Tailscale.')
    const record = this.apiKeyStore?.server('gate')
    if (record && record.baseUrl !== url) {
      try { await this.apiKeyStore!.set('gate', { ...record, baseUrl: url }) } catch { throw Error('Tinihero couldn’t update secure storage.') }
    }
    setEnvKey(this.o.writeFile, 'DEEPSEEK_GATE_URL', url)
    this.gateUrl = url
  }

  async setGateKey(value: string): Promise<void> {
    const key = value.trim()
    if (/\s/.test(key)) throw new Error('A key has no spaces in it.')
    await this.saveServerKey(this.apiKeyStore, 'gate', key ? { key, baseUrl: this.gateUrl } : null, 'DEEPSEEK_GATE_TOKEN')
    this.givenGateKey = undefined
  }

  /** Into the vault or not at all: a locked store refuses the key, it is never written as text. */
  private async saveServerKey(store: ApiKeyStore | undefined, id: 'custom' | 'gate', record: { key: string; baseUrl: string } | null, name: HelmEnvKey): Promise<void> {
    const dropText = () => { if (readEnvKey(this.o.writeFile, name)) setEnvKey(this.o.writeFile, name, '') }
    if (!record) dropText()
    try {
      if (!store || (record && !await store.available())) throw Error()
      await store.set(id, record)
    } catch { throw Error(record ? 'Tinihero couldn’t open secure storage on this computer. The key was not saved.' : 'Tinihero couldn’t update secure storage.') }
    if (record) dropText()
  }

  private get apiKeyStore() {
    return this.o.apiKeyStore
  }

  /** The saved key of a provider (main-process use only). */
  key(provider: ProviderId): string | undefined {
    if (provider === 'custom') {
      const custom = this.apiKeyStore?.custom()
      const base = this.o.settings().brains.custom?.baseUrl
      if (custom !== undefined) return custom && custom.baseUrl === base ? custom.key : undefined
      if (!base || base !== this.legacyCustomBase || !safeBaseUrl(base)) return undefined
    }

    const saved = this.apiKeyStore?.get(provider)
    if (saved !== undefined) return saved?.key
    // A plan is only ever a key he connected here, never one from an older .env.
    if (makerPlan(provider)) return undefined
    const info = providerInfo(provider)
    const v = info ? this.keys[info.envKey]?.trim() : undefined
    return v || undefined
  }

  async saveKey(provider: ProviderId, value: string): Promise<void> {
    if (provider !== 'custom') {
      if (value) throw Error('Use Add key to connect a provider.')
      return this.removeApiKey(provider)
    }

    const key = value.trim()
    const baseUrl = this.o.settings().brains.custom?.baseUrl
    if (key && (!baseUrl || !safeBaseUrl(baseUrl) || !/^[\x21-\x7e]{6,1024}$/.test(key))) {
      throw Error('Use HTTPS or a local server and a key with no spaces.')
    }
    try {
      if (!this.apiKeyStore) throw Error()
      await this.apiKeyStore.set('custom', key && baseUrl ? { key, baseUrl } : null)
      this.clearLegacy('custom')
    } catch { throw Error('Tinihero couldn’t update secure storage.') }
  }

  private clearLegacy(provider: ProviderId) {
    const name = providerInfo(provider)?.envKey
    if (name && this.keys[name]) {
      if (readProviderKeys([this.o.writeFile])[name]) setEnvKey(this.o.writeFile, name, '')
      delete this.keys[name]
    }
  }

  keyTails(): Partial<Record<ProviderId, string>> {

    return Object.fromEntries(PROVIDERS.flatMap(({ id }) => {
      const key = this.key(id)
      return key ? [[id, key.length > 4 ? key.slice(-4) : '']] : []
    }))
  }

  apiKeyConnections(): ApiKeyConnection[] {
    return this.apiKeyStore?.connections() ?? []
  }

  secureOpenRouterModels() {
    return this.apiKeyStore?.get('openrouter')?.openrouter
  }

  private checkOptions(region?: KeyRegion): KeyCheckOptions {
    return { ...(region ? { region } : {}), ...(this.o.fetchImpl ? { fetchImpl: this.o.fetchImpl } : {}), ...(this.o.userAgent ? { userAgent: this.o.userAgent } : {}) }
  }

  /** `id` = the maker. A pasted plan key lands in the maker's plan, an API key in its API slot: neither replaces the other. */
  async connectApiKey(id: string, value: string): Promise<ConnectApiKeyResult> {
    const provider = apiKeyProvider(id)?.id
    const store = this.apiKeyStore
    if (!provider) return { ok: false, detail: 'Choose an API provider.' }
    if (this.changingKeys.has(provider)) return { ok: false, detail: 'Tinihero is already checking a key for this provider.' }
    this.changingKeys.add(provider)
    try {
      if (!store || !await store.available()) return { ok: false, detail: 'Tinihero couldn’t open secure storage on this computer.' }
      const record = await this.keyRecord(provider, value.trim())
      if (!record.ok) return { ok: false, detail: record.detail }
      const saved = record.saved.connection.provider
      await store.set(saved, record.saved)
      this.checkedAt.set(saved, Date.now())
      this.clearLegacy(saved)
      return { ok: true, connection: record.saved.connection }
    } catch {
      return { ok: false, detail: 'Tinihero couldn’t save that key in secure storage.' }
    } finally {
      this.changingKeys.delete(provider)
    }
  }

  private found?: { at: number; keys: Promise<Map<ApiKeyProvider, KeyOnComputer>> }

  private keysOnComputer(): Promise<Map<ApiKeyProvider, KeyOnComputer>> {
    if (!this.found || Date.now() - this.found.at > FOUND_KEYS_MS) {
      this.found = { at: Date.now(), keys: findKeys(this.env, this.o.shell?.() ?? null) }
    }
    return this.found.keys
  }

  /** Keys this computer already has and the app does not use yet: who and where, never the value. */
  async foundApiKeys(): Promise<FoundApiKey[]> {

    return [...await this.keysOnComputer()].flatMap(([provider, { key, source }]) => {
      const plan = planOfMaker(provider)
      const saved = this.key(plan && key.startsWith(plan.prefix) ? plan.id : provider) ?? (plan && this.key(plan.id) === key)
      return saved ? [] : [{ provider, source }]
    })
  }

  /** "Use it": the found key goes the way of a pasted one. Only ever called by that click. */
  async connectFoundApiKey(id: string): Promise<ConnectApiKeyResult> {

    const provider = apiKeyProvider(id)?.id
    const found = provider && (await this.keysOnComputer()).get(provider)
    return found ? this.connectApiKey(provider, found.key) : { ok: false, detail: 'That key is no longer on this computer. Paste one instead.' }
  }

  /** The user's own server with every model it lists. */
  ownServer(): CustomProvider | null {
    const custom = this.o.settings().brains.custom
    const models = custom && this.o.ownServerModels?.ids(custom.baseUrl)
    return custom && models?.length ? { ...custom, models } : custom
  }

  /** Ask the user's own server again what it has. True = the list changed. */
  async refreshOwnServer(): Promise<boolean> {
    const base = this.o.settings().brains.custom?.baseUrl
    return !!base && await this.o.ownServerModels?.refresh(base, this.key('custom')) === true
  }

  /** What a key gives, ready to save: its models, and for OpenRouter their prices and abilities. */
  private async keyRecord(provider: ApiKeyProvider, key: string): Promise<{ ok: true; saved: SavedKey } | { ok: false; detail: string }> {
    const result = await checkMakerKey(provider, key, this.checkOptions())
    if (!result.ok) return result
    const { connection } = result
    if (provider !== 'openrouter') return { ok: true, saved: { key, connection } }
    const allowed = new Set(connection.models.map((m) => m.id))
    const openrouter = parseOpenRouterModels({ data: result.rows.filter((raw) => {
      const row = raw as { id?: string; name?: string } | null
      return row?.id && allowed.has(row.id) && !(typeof row.name === 'string' && row.name.includes(key))
    }) })
    connection.models = openrouter.map((m) => ({ id: m.id, label: m.name, hint: openRouterHint(m, 'Paid per use') }))
    if (!openrouter.length) return { ok: false, detail: 'OpenRouter didn’t list any chat models for that key.' }
    return { ok: true, saved: { key, connection, openrouter } }
  }

  /** When each saved key's list was last asked for, in this run of the app. */
  private readonly checkedAt = new Map<KeyConnectionId, number>()

  /**
   * Makers add models every week, so the list of every saved key is read again once per start and then at most every
   * six hours (one free request each, no model is run). True = a list changed. A failed read keeps the saved list.
   */
  async refreshModels(): Promise<boolean> {
    return (await Promise.all(this.apiKeyConnections().map(({ provider }) => this.refreshKey(provider)))).includes(true)
  }

  private async refreshKey(id: KeyConnectionId): Promise<boolean> {
    const store = this.apiKeyStore
    const saved = store?.get(id)
    const maker = makerPlan(id)?.maker ?? id as ApiKeyProvider
    if (!store || !saved || this.changingKeys.has(maker) || Date.now() - (this.checkedAt.get(id) ?? 0) < OPENROUTER_CACHE_MS) return false
    this.checkedAt.set(id, Date.now())
    try {
      let fresh: SavedKey
      if (id === 'openrouter') {
        const record = await this.keyRecord(id, saved.key)
        if (!record.ok) return false
        fresh = record.saved
      } else {
        const list = await listKeyModels(id, saved.key, this.checkOptions(saved.connection.region))
        if (!list.ok) return false
        fresh = { ...saved, connection: { ...saved.connection, models: list.connection.models } }
      }
      // The key may have been replaced or removed while the maker answered.
      if (this.changingKeys.has(maker) || store.get(id) !== saved) return false
      const what = ({ connection, openrouter }: SavedKey) => JSON.stringify([connection.models, openrouter])
      if (what(fresh) === what(saved)) return false
      await store.set(id, fresh)
      return true
    } catch {
      return false
    }
  }

  async removeApiKey(id: string): Promise<void> {
    const provider: KeyConnectionId | undefined = connectionId(id)
    if (!provider || !this.apiKeyStore) throw new Error('Choose an API provider.')
    if (this.changingKeys.has(makerPlan(provider)?.maker ?? provider)) throw new Error('Tinihero is already checking a key for this provider.')
    try {
      await this.apiKeyStore.set(provider, null)
      this.clearLegacy(provider)
    } catch { throw Error('Tinihero couldn’t remove that key.') }
  }

  configuredProviders(): ProviderId[] {

    const s = this.o.settings()
    return PROVIDERS.filter((p) => (p.id === 'custom' ? !!s.brains.custom : !!this.key(p.id))).map((p) => p.id)
  }

  claudeLauncher(): Launcher | null {
    return this.o.subscriptions ? this.o.subscriptions.claude(this.env) : findClaude(this.env)
  }

  gitBash(): string | null {
    return IS_WIN ? findGitBash(this.env) : null
  }

  pi(): Launcher | null {
    return findPi({ ...(this.o.resourcesPath ? { resourcesPath: this.o.resourcesPath } : {}), ...(this.o.appPath ? { appPath: this.o.appPath } : {}), env: this.env })
  }

  /** Claude Code: where, which version, signed in? (`claude auth status` makes no model call.) */
  async claudeStatus(force = false): Promise<NonNullable<Brains['cachedClaude']>> {
    const c = this.cachedClaude
    if (!force && c && Date.now() - c.at < CACHE_MS) return c
    const launcher = this.claudeLauncher()
    let version: string | null = null
    let loggedIn = false
    let authMethod: string | null = null
    if (launcher) {
      const env = buildChildEnv(this.env as NodeJS.ProcessEnv, undefined, { gitBash: this.gitBash() })
      const v = launchCommand(launcher, ['--version'], this.o.nodePath)
      const ver = await runQuiet(v.command, v.args, { env: { ...env, ...v.env }, timeoutMs: 15_000 })
      version = ver.failed ? null : (ver.stdout.trim().split(/\r?\n/)[0] ?? null)
      const a = launchCommand(launcher, ['auth', 'status', '--json'], this.o.nodePath)
      const st = await runQuiet(a.command, a.args, { env: { ...env, ...a.env }, timeoutMs: 15_000 })
      try {
        const j = JSON.parse(st.stdout) as { loggedIn?: unknown; authMethod?: unknown }
        loggedIn = j.loggedIn === true
        authMethod = typeof j.authMethod === 'string' ? j.authMethod : null
      } catch {
        // not signed in / old CLI
      }
    }
    this.cachedClaude = { at: Date.now(), launcher, version, loggedIn, authMethod }
    return this.cachedClaude
  }

  /** One part of the welcome's scan: ask it afresh. Its answer is in the next `setup('known')`. */
  async scan(what: ScanSource): Promise<void> {
    if (what === 'local') await this.o.local?.look()
    else if (what === 'claude') await Promise.all([this.claudeStatus(true), this.o.subscriptions?.scan(what)])
    else await this.o.subscriptions?.scan(what)
  }

  /** What the renderer may know: readiness only, never a key. `known` = no program is asked, only what earlier looks said. */
  async setup(force: boolean | 'known' = false): Promise<BrainSetup> {

    const accountService = this.o.subscriptions
    const known = force === 'known'
    const [c, subscriptions, local] = known
      ? [this.cachedClaude ?? { launcher: this.claudeLauncher(), version: null, loggedIn: false, authMethod: null }, await accountService?.known(), this.o.local?.known()]
      : await Promise.all([this.claudeStatus(force), accountService?.states(force), this.o.local?.look()])
    const pool = accountService?.pool
    const claudeAccounts = pool?.accounts('claude') ?? []
    const managedClaude = claudeAccounts.some((a) => a.id !== 'local-claude' || !a.enabled) || pool?.legacyExcluded('claude')
    const claudeLogin = managedClaude ? !!pool?.eligible('claude').length : c.loggedIn
    // Read settings AFTER the (slow) Claude check: a check started before a save must not
    // broadcast the old settings (that hid a just-saved server from the model picker).
    const publicOpenRouter = !this.secureOpenRouterModels() && this.key('openrouter') && this.o.openrouterModels
      ? known ? { models: this.o.openrouterModels.cached() ?? [] } : await this.o.openrouterModels.get() : null
    const s = this.o.settings()
    const keys = this.configuredProviders()
    const secureOpenRouter = this.secureOpenRouterModels()
    const openrouter = secureOpenRouter ? { models: secureOpenRouter } : keys.includes('openrouter') ? publicOpenRouter : null
    return {
      claude: { path: c.launcher?.path ?? null, version: c.version, loggedIn: claudeLogin, authMethod: managedClaude && claudeLogin ? 'claude.ai' : c.authMethod, auth: s.brains.claudeAuth },
      keys, keyTails: this.keyTails(),
      apiKeys: this.apiKeyConnections(),
      gate: !!this.gate().key && !!this.gate().baseUrl,
      custom: this.ownServer(),
      pi: this.pi() !== null,
      gitBash: !IS_WIN || this.gitBash() !== null,
      ...(openrouter ? { openrouter } : {}),
      ...(subscriptions ? { subscriptions } : {}),
      ...(accountService?.stopped().length ? { stopped: accountService.stopped() } : {}),
      ...(local && Object.keys(local).length ? { local } : {})
    }
  }

  /**
   * "Test connection": one free request that only checks the key (lists models
   * or reads the key's info; no model is run, nothing is billed). `candidate`
   * tests a key before it is saved.
   */
  /** `server` = an own server that is not saved yet. */
  async test(provider: ProviderId, candidate?: string, server?: string): Promise<ConnectionTest> {
    const key = (candidate ?? '').trim() || this.key(provider)
    const s = this.o.settings()
    const info = providerInfo(provider)
    if (!info) return { ok: false, detail: 'Unknown provider.' }
    if (!key && (provider !== 'custom')) return { ok: false, detail: 'Paste a key first.' }
    if (provider !== 'custom') {
      const result = await listKeyModels(provider, key!, this.checkOptions(this.apiKeyStore?.get(provider)?.connection.region))
      return result.ok ? { ok: true, detail: 'Key verified.' } : { ok: false, detail: result.detail }
    }
    const base = server ?? s.brains.custom?.baseUrl
    if (!base || (key && !safeBaseUrl(base))) return { ok: false, detail: 'Use HTTPS or a local server.' }
    const url = `${base.replace(/\/+$/, '')}/models`
    const headers: Record<string, string> = {}
    if (key) headers.authorization = `Bearer ${key}`
    const t0 = Date.now()
    const name = 'your server'
    try {
      const res = await (this.o.fetchImpl ?? fetch)(url, { headers, redirect: 'error', signal: AbortSignal.timeout(12_000) })

      if (res.ok) return { ok: true, detail: `Connected to ${name} in ${Date.now() - t0} ms` }
      if (res.status === 401 || res.status === 403) return { ok: false, detail: `${name} turned that key down. Check it and paste it again.` }
      if (res.status === 429) return { ok: false, detail: `${name} says the key is out of credit or rate-limited right now.` }
      return { ok: false, detail: `${name} answered with an error (${res.status}).` }
    } catch {
      return { ok: false, detail: `Can't reach ${name}. Is it running?` }
    }
  }
}
