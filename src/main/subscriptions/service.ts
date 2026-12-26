/**
 * Subscriptions on this computer: is the vendor's official program there, is it signed in
 * with the plan, as whom, which models. Connect = install the program when missing, then the
 * program's OWN sign-in (it opens the vendor's page in the browser itself; the card also
 * offers the link it printed). Disconnect = its own sign-out where it has one. Electron-free:
 * main passes paths in.
 *
 * - Claude: Claude Code's own login (claude.ts); its chats have a brain of their own.
 * - ChatGPT: OpenAI's Codex (`codex login` / `codex logout`, status via `codex app-server`).
 * - Google AI: Google's Antigravity CLI over ACP (`agy acp`, sign-in = its "Log in with Google").
 * - GitHub Copilot: GitHub's Copilot CLI over ACP (`copilot login`, ACP logout).
 * - Kimi: Moonshot's Kimi Code CLI over ACP (`kimi login`, ACP logout).
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ACCOUNT_LABELS, ACCOUNT_PROVIDERS, type AccountProvider, type AccountSignInProgress, type SubscriptionAccount, type SubscriptionAccountAction, type SubscriptionAccountsView } from '@shared/subscription-accounts'
import { SubscriptionAccountPool, legacyAccountId, newAccountId } from './account-pool'
import { SubscriptionAccountFiles } from './account-files'
import { applyUsage, claudeUsageSnapshot, codexUsage, googleUsage, object } from './account-usage'
import { buildChildEnv } from '../engines/claude/launch'
import type { LoginId, SubscriptionId, SubscriptionProgress, SubscriptionState, SubscriptionStates } from '@shared/subscriptions'
import { SUBSCRIPTIONS, subscriptionInfo } from '@shared/subscriptions'
import { PLATFORM, findClaude, realFs, killTree, launchCommand, runQuiet, runWithInput, spawnGroupOptions } from '../platform'
import { chatgptAppCodex, chatgptTooOldLine, codexAccount, codexCommand, codexEnv, codexModels, codexVersion, findCodex, installCodex, openAppServer, type CodexProgram } from './codex'
import { ACP_DEFS, acpCommand, acpEnv, acpModels, findAcpProgram, helmAcpDir, openAcp, type AcpDef, type AcpProgram, type AcpSubscription } from './acp'
import { claudeLogin, installClaude, ownClaudeDir, type ClaudeLogin } from './claude'
import { googleProblem } from './google-errors'
import { installFromManifest, installFromNpm, manifestRelease, versionsRelease } from './install'

export interface SubscriptionServiceOptions {
  userData: string
  /** Helm's Electron as Node (the test fakes run on it). */
  nodeRunner: string
  env?: Record<string, string | undefined>
  /** Pushed while Connect runs (Settings shows the line). */
  progress: (p: SubscriptionProgress) => void
  accountProgress?: (p: AccountSignInProgress) => void
  appVersion?: string
  fetchImpl?: typeof fetch
  /** Tests: Refresh's wait per provider (default ACCOUNT_CHECK_MS). */
  accountCheckMs?: number
}

const CACHE_MS = 60_000
/** The most Refresh waits for one provider's live check; it carries on in the background after that. */
export const ACCOUNT_CHECK_MS = 12_000

/** The words a check uses when the program gave no answer at all (RpcError's timeout says the same). */
const NO_ANSWER = 'did not answer in time.'
const unanswered = (st: SubscriptionState) => !st.connected && !!st.problem?.includes(NO_ANSWER)

/** Settles when `p` does or after `ms`, whichever is first (never rejects). */
function within(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    void p.then(() => undefined, () => undefined).then(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}
/** How long the sign-in may take in the browser. */
const SIGNIN_MS = 10 * 60_000
const URL_RE = /https:\/\/[^\s"'<>]+/

const isAcp = (id: SubscriptionId): id is AcpSubscription => id in ACP_DEFS

export class SubscriptionService {
  private cache = new Map<SubscriptionId, { at: number; look: number; state: SubscriptionState }>()
  private busy = new Map<LoginId, AbortController>()
  /** The Claude login that is waiting for its page (a code from it goes there). */
  private claudeWaits: ClaudeLogin | undefined
  private claudeRun: { done: Promise<SubscriptionState>; last?: SubscriptionProgress } | undefined
  private runs = new Map<SubscriptionId, { done?: Promise<SubscriptionState>; last?: SubscriptionProgress }>()

  readonly pool: SubscriptionAccountPool
  readonly files: SubscriptionAccountFiles
  private readonly accountChecks = new Map<AccountProvider, { at: number; pending?: Promise<void> }>()
  private readonly accountLogins = new Map<AccountProvider, AbortController>()

  private readonly o: SubscriptionServiceOptions

  constructor(o: SubscriptionServiceOptions) {
    this.o = { ...o, progress: (p) => {
      const run = p.id === 'claude' ? undefined : this.runs.get(p.id)
      if (run) run.last = p
      o.progress(p)
    } }
    this.pool = new SubscriptionAccountPool(o.userData)
    this.files = new SubscriptionAccountFiles(o.userData, this.env)
  }

  private get env(): Record<string, string | undefined> {
    return this.o.env ?? process.env
  }

  /* -------------------------------------------------- "off in Helm" (no sign-out command) */

  private get offFile(): string {
    return join(this.o.userData, 'subscriptions.json')
  }
  private offList(): SubscriptionId[] {
    try {
      const j = JSON.parse(readFileSync(this.offFile, 'utf8')) as { off?: unknown }
      return Array.isArray(j.off) ? (j.off.filter((x) => typeof x === 'string') as SubscriptionId[]) : []
    } catch {
      return []
    }
  }
  private setOff(id: SubscriptionId, off: boolean): void {
    const next = new Set(this.offList())
    if (off) next.add(id)
    else next.delete(id)
    mkdirSync(this.o.userData, { recursive: true })
    writeFileSync(this.offFile, JSON.stringify({ off: [...next] }))
  }

  /* -------------------------------------------------- launchers (the engine shares them) */

  codex(): CodexProgram | null {
    return findCodex(this.o.userData, this.env)
  }

  codexLaunch(id?: string): { program: CodexProgram; env: Record<string, string>; nodeRunner: string } | null {
    const program = this.codex()
    if (!program) return null
    const env = codexEnv(this.env, program, this.o.nodeRunner)
    if (id && id !== legacyAccountId('chatgpt')) env.CODEX_HOME = this.files.home('chatgpt', id)
    return { program, env, nodeRunner: this.o.nodeRunner }
  }

  acpLaunch(id: AcpSubscription, account?: string): { def: AcpDef; program: AcpProgram; env: Record<string, string>; nodeRunner: string } | null {
    const def = ACP_DEFS[id]
    const program = findAcpProgram(def, this.o.userData, this.env)
    if (!program) return null
    const env = acpEnv(def, this.env)
    if (id === 'gemini' && account && account !== legacyAccountId(id)) {
      const home = this.files.home(id, account)
      const gemini = join(home, '.gemini')
      Object.assign(env, {
        HOME: home, USERPROFILE: home, GEMINI_HOME: gemini,
        XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state'),
        // Recent agy builds otherwise share one macOS keychain entry across profiles.
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_ACP_FORCE_FILE_STORAGE: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
      })
      return { def: { ...def, acpArgs: [...def.acpArgs, '--gemini-dir', gemini, '--app-data-dir', 'antigravity-cli'] }, program, env, nodeRunner: this.o.nodeRunner }
    }
    return { def, program, env, nodeRunner: this.o.nodeRunner }
  }

  /** A scratch folder for status checks (a program needs a folder to open a session in). */
  private probeDir(): string {
    const d = join(this.o.userData, 'subscription-check')
    mkdirSync(d, { recursive: true })
    return d
  }

  /** Claude Code on this computer: the user's own, else the copy Log in with Claude got. */
  claude(env = this.env) {
    return findClaude(env, PLATFORM, realFs, ownClaudeDir(this.o.userData))
  }

  claudeConfig(id: string): string | undefined {
    return id === legacyAccountId('claude') ? undefined : this.files.home('claude', id)
  }

  private async probeClaude(id: string): Promise<SubscriptionState> {
    const launcher = this.claude()
    if (!launcher) return { installed: false, connected: false }
    const l = launchCommand(launcher, ['auth', 'status', '--json'], this.o.nodeRunner)
    const env = this.claudeEnv(id)
    const out = await runQuiet(l.command, l.args, { env: { ...env, ...l.env }, timeoutMs: 15_000 })
    // No answer is not a sign-out: the account keeps its last saved state (checkAccounts).
    if (out.failed && !out.stdout.trim()) return { installed: true, connected: false, problem: `Claude Code ${NO_ANSWER}` }
    try {
      const j = object(JSON.parse(out.stdout))
      const connected = j.loggedIn === true && j.authMethod === 'claude.ai'
      if (connected && this.pool.find(id)) await this.readClaudeUsage(id, launcher, env)
      return {
        installed: true, connected,
        account: typeof j.email === 'string' ? j.email : null,
        // Claude Code still reports the former Max 20x tier ID for Ultra.
        plan: j.planTier === 'max_20x' ? 'Ultra' : typeof j.subscriptionType === 'string' ? j.subscriptionType : null
      }
    } catch {
      return { installed: true, connected: false }
    }
  }

  private async readClaudeUsage(id: string, launcher: NonNullable<ReturnType<typeof findClaude>>, env: Record<string, string>): Promise<void> {
    const c = launchCommand(launcher, ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--no-session-persistence', '--setting-sources', '', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], this.o.nodeRunner)
    const input = JSON.stringify({ type: 'control_request', request_id: 'helm-usage', request: { subtype: 'get_usage' } }) + '\n'
    const before = this.pool.find(id)?.outUntil
    // A control request asks the CLI for its account snapshot without submitting a model prompt.
    const stdout = await runWithInput(c.command, c.args, { input, env: { ...env, ...c.env }, cwd: this.probeDir(), timeoutMs: 5_000 }).catch(() => '')
    if (this.pool.find(id)?.outUntil !== before) return
    for (const line of stdout.split('\n')) {
      if (!line.includes('helm-usage')) continue
      try {
        const response = object(object(JSON.parse(line)).response)
        if (response.request_id === 'helm-usage' && response.subtype === 'success') applyUsage(this.pool, id, claudeUsageSnapshot(response.response))
      } catch {
        // Older versions may not answer the control request. Keep their latest stream update.
      }
    }
  }

  private async readGoogleUsage(id: string, l: NonNullable<ReturnType<SubscriptionService['acpLaunch']>>): Promise<void> {
    const c = acpCommand(l.program, ['usage', '--json'], l.nodeRunner)
    const before = this.pool.find(id)?.outUntil
    const result = await runQuiet(c.command, c.args, { env: { ...l.env, ...c.env }, cwd: this.probeDir(), timeoutMs: 8_000 })
    if (result.failed || this.pool.find(id)?.outUntil !== before) return
    try {
      applyUsage(this.pool, id, googleUsage(JSON.parse(result.stdout)))
    } catch {
      // A CLI without the structured usage subcommand has no snapshot to show.
    }
  }

  private claudeEnv(id: string): Record<string, string> {
    const env = buildChildEnv(this.env)
    const config = this.claudeConfig(id)
    if (config) env.CLAUDE_CONFIG_DIR = config
    return env
  }

  private async probeAccount(provider: AccountProvider, id: string): Promise<SubscriptionState> {
    if (provider === 'claude') return this.probeClaude(id)
    if (provider === 'chatgpt') return this.readCodex(id)
    return this.readAcp(provider, id)
  }

  private accountInfo(state: SubscriptionState): Pick<SubscriptionAccount, 'email' | 'plan' | 'connected' | 'models'> {
    return { email: state.account ?? null, plan: state.plan ?? null, connected: state.connected, ...(state.models?.length ? { models: state.models } : {}) }
  }

  /** Known managed profiles already have their own verified sign-in; keep sends responsive. */
  async prepareForTurn(provider: AccountProvider): Promise<void> {
    if (!this.pool.accounts(provider).length || !this.accountChecks.has(provider)) await this.prepareAccounts(provider)
  }

  async prepareAccounts(provider: AccountProvider, force = false): Promise<void> {
    const check = this.accountChecks.get(provider)
    if (check?.pending) return check.pending
    if (!force && check && Date.now() - check.at < CACHE_MS) return
    const pending = this.checkAccounts(provider)
    this.accountChecks.set(provider, { at: Date.now(), pending })
    try {
      await pending
      this.pool.refreshed()
    } finally {
      this.accountChecks.set(provider, { at: Date.now() })
    }
  }

  private async checkAccounts(provider: AccountProvider): Promise<void> {
    const legacy = legacyAccountId(provider)
    const ids = this.pool.accounts(provider).map((a) => a.id)
    if (!ids.includes(legacy) && !this.pool.legacyExcluded(provider) && (provider === 'claude' || !this.offList().includes(provider))) ids.unshift(legacy)
    const check = async (id: string) => {
      const was = this.pool.find(id)
      const st = await this.probeAccount(provider, id).catch(() => undefined)
      // A program that did not answer (a slow first start) says nothing about the account.
      if (!st || unanswered(st)) return
      if (was) {
        this.pool.update(id, st.connected ? this.accountInfo(st) : { connected: false })
      } else if (st.connected && !this.pool.legacyExcluded(provider) && !this.pool.find(id)) {
        this.pool.add(provider, id, this.accountInfo(st))
        // Probe again if the legacy account was just discovered, now that usage updates have a row.
        if (provider === 'chatgpt') await this.readCodex(id)
      }
    }
    for (let i = 0; i < ids.length; i += 2) await Promise.all(ids.slice(i, i + 2).map(check))
  }

  /**
   * The accounts Helm already knows, at once; their live checks run in the background (the
   * pages poll) and a provider still checking is marked. Before, the view waited for every
   * provider's check, so one slow program (a first start after an update, a quiet server) kept
   * all three on "Checking accounts...". `force` (Refresh) waits for fresh
   * results, but never longer than ACCOUNT_CHECK_MS for any provider.
   */
  async accountView(force = false): Promise<SubscriptionAccountsView> {
    const checks = ACCOUNT_PROVIDERS.map((p) => this.prepareAccounts(p, force).catch(() => undefined))
    if (force) await Promise.all(checks.map((check) => within(check, this.o.accountCheckMs ?? ACCOUNT_CHECK_MS)))
    return this.viewNow()
  }

  private viewNow(): SubscriptionAccountsView {
    const view = this.pool.view()
    const checking = ACCOUNT_PROVIDERS.filter((p) => this.accountChecks.get(p)?.pending)
    if (!checking.length) return view
    return { ...view, checking, accounts: view.accounts.map((a) => (checking.includes(a.provider) ? { ...a, checking: true } : a)) }
  }

  async accountAction(action: SubscriptionAccountAction): Promise<SubscriptionAccountsView> {
    switch (action.kind) {
      case 'add':
        await this.addAccount(action.provider)
        break
      case 'cancel':
        this.accountLogins.get(action.provider)?.abort()
        break
      case 'remove': {
        const row = this.pool.find(action.id)
        this.pool.remove(action.id)
        if (row && row.id !== legacyAccountId(row.provider)) await this.removeAccountLogin(row)
        break
      }
      case 'enable':
        this.pool.update(action.id, { enabled: action.enabled === true })
        break
      case 'move':
        this.pool.move(action.id, action.before)
        break
      case 'auto':
        this.pool.setAutoSwitch(action.enabled === true)
        break
    }
    return this.pool.view()
  }

  private async removeAccountLogin(row: SubscriptionAccount): Promise<void> {
    const { provider, id } = row
    const home = this.files.home(provider, id)
    if (!existsSync(home)) return
    try {
      if (provider === 'claude') {
        const launcher = this.claude()
        if (launcher) await this.runQuietly(launchCommand(launcher, ['auth', 'logout'], this.o.nodeRunner), this.claudeEnv(id))
      } else if (provider === 'chatgpt') {
        const l = this.codexLaunch(id)
        if (l) await this.runQuietly(codexCommand(l.program, ['logout'], l.nodeRunner), l.env)
      } else {
        const l = this.acpLaunch(provider, id)
        if (l && existsSync(join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'))) {
          const { rpc } = await openAcp(l.def, l.program, l.env, l.nodeRunner, { cwd: this.probeDir() })
          try {
            await rpc.request('logout', {}, 10_000)
          } finally {
            rpc.kill()
          }
        }
      }
    } catch {
      // The private profile can still be removed when vendor sign-out is unavailable.
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }

  private async addAccount(provider: AccountProvider): Promise<void> {
    if (!ACCOUNT_PROVIDERS.includes(provider)) throw new Error('Unknown subscription provider.')
    if (this.accountLogins.has(provider) || this.busy.has(provider)) throw new Error('Sign-in is already open.')
    const abort = new AbortController()
    const id = newAccountId()
    this.accountLogins.set(provider, abort)
    const report = (text: string, url?: string) => this.o.accountProgress?.({ provider, text, ...(url ? { url } : {}) })
    let saved = false
    try {
      if (provider === 'claude') await this.installClaude((p) => report(p.text), abort.signal)
      else await this.install(provider, (p) => report(p.text), abort.signal)
      if (abort.signal.aborted) throw new Error('Sign-in stopped.')
      this.files.prepare(provider, id)
      report(`Sign in to ${ACCOUNT_LABELS[provider]} in your browser.`)
      if (provider === 'claude') {
        const launcher = this.claude()
        if (!launcher) throw new Error('Claude Code did not install.')
        const l = launchCommand(launcher, ['auth', 'login', '--claudeai'], this.o.nodeRunner)
        await this.loginProcess(l, this.claudeEnv(id), abort.signal, (url) => report('Finish signing in in your browser.', url))
      } else if (provider === 'chatgpt') {
        const l = this.codexLaunch(id)!
        await this.loginProcess(codexCommand(l.program, ['login'], l.nodeRunner), l.env, abort.signal, (url) => report('Finish signing in in your browser.', url))
      } else {
        const l = this.acpLaunch(provider, id)!
        const tell = (line: string) => {
          const url = signInUrl(line)
          if (url) report('Finish signing in in your browser.', url)
        }
        const { rpc, init } = await openAcp(l.def, l.program, l.env, l.nodeRunner, { cwd: this.probeDir(), onStderr: tell })
        const stop = () => rpc.kill()
        abort.signal.addEventListener('abort', stop, { once: true })
        try {
          if (abort.signal.aborted) throw new Error('Sign-in stopped.')
          const version = object(init.agentInfo).version
          if (!supportsPrivateGoogleSignIn(version)) throw new Error('Update Antigravity CLI to use private sign-in.')
          if (l.def.login.kind === 'acp') await rpc.request('authenticate', { methodId: l.def.login.methodId }, SIGNIN_MS)
        } finally {
          abort.signal.removeEventListener('abort', stop)
          rpc.kill()
        }
      }
      const st = await this.probeAccount(provider, id)
      if (abort.signal.aborted) throw new Error('Sign-in stopped.')
      if (!st.connected) throw new Error('Sign-in did not finish. Try Add account again.')
      if (provider === 'gemini' && !existsSync(join(this.files.home(provider, id), '.gemini', 'antigravity-cli', 'antigravity-oauth-token'))) {
        throw new Error('This Antigravity CLI did not create a private sign-in. Update it and try again.')
      }
      if (st.account && this.pool.accounts(provider).some((a) => a.email?.toLowerCase() === st.account?.toLowerCase())) {
        throw new Error('That account is already on this list.')
      }
      this.pool.add(provider, id, this.accountInfo(st))
      saved = true
      if (provider === 'chatgpt') await this.readCodex(id)
      if (provider === 'gemini') await this.readAcp(provider, id)
      if (provider === 'claude') await this.probeClaude(id)
    } catch (e) {
      if (abort.signal.aborted) throw new Error('Sign-in stopped.')
      if (provider === 'gemini' && !saved && !(e instanceof Error && /private sign-in/.test(e.message))) throw new Error('Google AI sign-in did not finish. Try Add account again.')
      throw e
    } finally {
      this.accountLogins.delete(provider)
      if (!saved) await this.removeAccountLogin({ id, provider, connected: false, email: null, plan: null, enabled: false })
    }
  }

  private loginProcess(c: { command: string; args: string[]; env: Record<string, string> }, env: Record<string, string>, signal: AbortSignal, show: (url: string) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(c.command, c.args, { env: { ...env, ...c.env }, stdio: ['ignore', 'pipe', 'pipe'], ...spawnGroupOptions() })
      let tail = ''
      const stop = () => killTree(child.pid, 'SIGTERM', () => child.kill('SIGTERM'))
      const finish = (error?: string) => {
        signal.removeEventListener('abort', stop)
        clearTimeout(timer)
        if (error) reject(new Error(error))
        else resolve()
      }
      const timer = setTimeout(() => {
        stop()
        finish('Sign-in timed out. Try Add account again.')
      }, SIGNIN_MS)
      const read = (d: Buffer) => {
        tail = (tail + d.toString('utf8')).slice(-8000)
        const url = signInUrl(tail)
        if (url) show(url)
      }
      child.stdout.on('data', read)
      child.stderr.on('data', read)
      signal.addEventListener('abort', stop, { once: true })
      if (signal.aborted) stop()
      child.once('error', () => finish('Could not start sign-in.'))
      child.once('exit', (code) => finish(code === 0 ? undefined : 'Sign-in did not finish. Try Add account again.'))
    })
  }

  /* -------------------------------------------------- state */

  /** Every available subscription's state (cached a minute; `force` asks the programs again). */
  async states(force = false): Promise<SubscriptionStates> {
    const ids = SUBSCRIPTIONS.filter((s) => s.available).map((s) => s.id)
    const all = await Promise.all(ids.map((id) => this.state(id, force)))
    return Object.fromEntries(ids.map((id, i) => [id, all[i]!]))
  }

  private managed(id: SubscriptionId): boolean {
    if (id !== 'chatgpt' && id !== 'gemini') return false
    const accounts = this.pool.accounts(id)
    return accounts.some((a) => a.id !== legacyAccountId(id)) || this.pool.legacyExcluded(id) || accounts.some((a) => !a.enabled)
  }

  async state(id: SubscriptionId, force = false): Promise<SubscriptionState> {
    if (id === 'chatgpt' || id === 'gemini') {
      if (this.managed(id)) {
        if (force) await this.prepareAccounts(id, true)
        const rows = this.pool.eligible(id)
        const models = [...new Map(rows.flatMap((a) => a.models ?? []).map((m) => [m.id, m])).values()]
        return { installed: !!(id === 'chatgpt' ? this.codex() : this.acpLaunch(id)), connected: rows.length > 0, managedAccounts: this.pool.accounts(id).length, ...(rows.length === 1 ? { account: rows[0]!.email, plan: rows[0]!.plan } : {}), ...(models.length ? { models } : {}) }
      }
    }
    const c = this.cache.get(id)
    if (!force && c && Date.now() - c.at < CACHE_MS) return c.state
    const look = ++this.looks
    let state = id === 'chatgpt' ? await this.readCodex() : isAcp(id) ? await this.readAcp(id) : { installed: false, connected: false }
    if (state.connected && this.offList().includes(id)) state = { installed: state.installed, ...(state.version ? { version: state.version } : {}), ...(state.where ? { where: state.where } : {}), connected: false }
    // A slow look that began before a login must not undo what a later one saw.
    const newer = this.cache.get(id)
    if (newer && newer.look > look) return newer.state
    this.cache.set(id, { at: Date.now(), look, state })
    return state
  }

  private looks = 0
  private scans = new Map<LoginId, Promise<void>>()

  /** Ask one program itself, afresh; asking again while it still thinks joins that look. A running login is left alone. */
  scan(id: LoginId): Promise<void> {
    if (this.busy.has(id)) return Promise.resolve()
    let run = this.scans.get(id)
    if (!run) {
      run = (id === 'claude' ? this.prepareAccounts('claude', true) : this.state(id, true).then(() => undefined))
        .catch(() => undefined).finally(() => this.scans.delete(id))
      this.scans.set(id, run)
    }
    return run
  }

  /** What is known right now: nothing is started, so a slow program holds nothing up. */
  async known(): Promise<SubscriptionStates> {
    const ids = SUBSCRIPTIONS.filter((s) => s.available).map((s) => s.id)
    const states = await Promise.all(ids.map((id) => this.managed(id) ? this.state(id) : this.cache.get(id)?.state ?? { installed: false, connected: false }))
    return Object.fromEntries(ids.map((id, i) => [id, states[i]!]))
  }

  /** Tinihero stops using this plan. Its program stays logged in: nothing is signed out, no login is touched. */
  stopUsing(id: LoginId): void {
    this.busy.get(id)?.abort()
    if (id === 'copilot' || id === 'kimi') {
      this.setOff(id, true)
      const was = this.cache.get(id)?.state
      this.cache.set(id, { at: Date.now(), look: ++this.looks, state: { installed: was?.installed ?? false, connected: false } })
      return
    }
    const legacy = legacyAccountId(id)
    if (!this.pool.find(legacy)) this.pool.add(id, legacy, this.accountInfo({ installed: true, connected: true }))
    for (const a of this.pool.accounts(id)) this.pool.update(a.id, { enabled: false })
  }

  /** The plans he told Tinihero to stop using. */
  stopped(): LoginId[] {
    const off = this.offList()
    return [
      ...SUBSCRIPTIONS.map((s) => s.id).filter((id) => off.includes(id)),
      ...ACCOUNT_PROVIDERS.filter((p) => !(off as string[]).includes(p) && this.pool.accounts(p).length > 0 && this.pool.accounts(p).every((a) => !a.enabled))
    ]
  }

  cached(id: SubscriptionId): SubscriptionState | undefined {
    return this.cache.get(id)?.state
  }

  private async readCodex(account?: string): Promise<SubscriptionState> {
    const l = this.codexLaunch(account)
    if (!l) {
      const skipped = chatgptTooOldLine(chatgptAppCodex(this.env).tooOld)
      return { installed: false, connected: false, ...(skipped ? { where: skipped } : {}) }
    }
    const version = await codexVersion(l.program, l.env, l.nodeRunner)
    const where = l.program.where ? { where: l.program.where } : {}
    let rpc: Awaited<ReturnType<typeof openAppServer>> | undefined
    try {
      rpc = await openAppServer(l.program, l.env, l.nodeRunner, {}, this.o.appVersion)
      const acc = codexAccount(await rpc.request('account/read', { refreshToken: false }, 20_000))
      let models: SubscriptionState['models']
      if (acc.connected) {
        try {
          const list = codexModels(await rpc.request('model/list', {}, 20_000))
          if (list.length) models = list
          if (account && this.pool.find(account)) {
            const before = this.pool.find(account)?.outUntil
            const rates = await rpc.request('account/rateLimits/read', undefined, 7_000).catch(() => undefined)
            if (rates && this.pool.find(account)?.outUntil === before) applyUsage(this.pool, account, codexUsage(rates))
          }
        } catch {
          // the built-in newest list stands in
        }
      }
      return { installed: true, version, ...where, ...acc, ...(models ? { models } : {}) }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (/refresh|sign in again|log out/i.test(msg)) return { installed: true, version, ...where, connected: false, problem: 'Your ChatGPT sign-in expired. Press Connect to sign in again.' }
      return { installed: true, version, ...where, connected: false, problem: `Codex did not start: ${msg.slice(0, 160)}` }
    } finally {
      rpc?.kill()
    }
  }

  /** ACP programs: signed in = a session opens (no model is asked anything). */
  private async readAcp(id: AcpSubscription, account?: string): Promise<SubscriptionState> {
    const l = this.acpLaunch(id, account)
    if (!l) return { installed: false, connected: false }
    let rpc: Awaited<ReturnType<typeof openAcp>>['rpc'] | undefined
    let version: string | null = null
    try {
      const o = await openAcp(l.def, l.program, l.env, l.nodeRunner, { cwd: this.probeDir() })
      rpc = o.rpc
      const info = o.init.agentInfo as { version?: unknown } | undefined
      version = typeof info?.version === 'string' ? info.version : null
      try {
        const s = await rpc.request<{ sessionId?: string; models?: unknown }>('session/new', { cwd: this.probeDir(), mcpServers: [] }, 60_000)
        if (s.sessionId) await rpc.request('session/close', { sessionId: s.sessionId }, 5_000).catch(() => undefined)
        const models = acpModels(s, l.def.modelPrefix)
        // Signed in, but with another maker's API key only: that is not the plan.
        if (l.def.modelPrefix && !models.length) return { installed: true, version, connected: false }
        const plan = l.def.plan?.(s) ?? null
        if (id === 'gemini' && account && this.pool.find(account)) await this.readGoogleUsage(account, l)
        return { installed: true, version, connected: true, account: l.def.account(this.env, s), ...(plan ? { plan } : {}), ...(models.length ? { models } : {}) }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        // Simply not signed in yet: no problem line, Connect says the rest.
        if (/authentication required|not logged in|auth|log ?in|api key|credential|sign/i.test(msg) && !/quota|exhausted|suspend|eligib|country|region|scope|no longer supported/i.test(msg))
          return { installed: true, version, connected: false }
        const plain = (id === 'gemini' ? googleProblem(msg) : undefined) ?? overLimitLine(id, msg)
        if (plain) return { installed: true, version, connected: false, problem: plain }
        return { installed: true, version, connected: false, problem: `${l.def.name}: ${msg.slice(0, 160)}` }
      }
    } catch (e) {
      return { installed: true, version, connected: false, problem: `${l.def.name} did not start: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }
    } finally {
      rpc?.kill()
    }
  }

  /* -------------------------------------------------- connect / disconnect */

  /** `again` = his login was refused in a chat: log in even when the program still says it has one. */
  async connect(id: LoginId, again = false): Promise<SubscriptionState> {
    if (id === 'claude') {
      // Pressed again (its row was closed and opened): the same login, with its link and code field.
      if (this.claudeRun?.last) this.o.progress(this.claudeRun.last)
      return this.claudeRun?.done ?? this.connectClaude(again)
    }
    const running = this.runs.get(id)
    if (running?.done) {
      if (running.last) this.o.progress(running.last)
      return running.done
    }
    const run: { done?: Promise<SubscriptionState>; last?: SubscriptionProgress } = {}
    this.runs.set(id, run)
    run.done = this.connectPlan(id).finally(() => { if (this.runs.get(id) === run) this.runs.delete(id) })
    return run.done
  }

  private async connectPlan(id: SubscriptionId): Promise<SubscriptionState> {
    const info = subscriptionInfo(id)
    if (!info?.available) throw new Error('This subscription is not supported yet.')
    if (this.busy.has(id) || ((id === 'chatgpt' || id === 'gemini') && this.accountLogins.has(id))) throw new Error('Already connecting.')
    const abort = new AbortController()
    this.busy.set(id, abort)
    const fetchOpt = { signal: abort.signal, ...(this.o.fetchImpl ? { fetchImpl: this.o.fetchImpl } : {}) }
    const onInstall = (p: { text: string; percent?: number }) => this.o.progress({ id, step: 'install', text: p.text, ...(p.percent !== undefined ? { percent: p.percent } : {}) })
    try {
      const has = id === 'chatgpt' ? !!this.codex() : !!this.acpLaunch(id as AcpSubscription)
      if (!has) {
        const skipped = id === 'chatgpt' ? chatgptAppCodex(this.env).tooOld : undefined
        this.o.progress({
          id,
          step: 'install',
          text: skipped
            ? `The Codex in your ChatGPT app is too old (${skipped.version}), so Tinihero is getting a newer copy of Codex…`
            : `Getting ${info.program}, the official program…`
        })
        if (id === 'chatgpt') await installCodex(this.o.userData, onInstall, fetchOpt)
        else await this.installAcp(ACP_DEFS[id as AcpSubscription], onInstall, fetchOpt)
      }
      this.setOff(id, false)
      const own = id === 'chatgpt' || id === 'gemini' ? legacyAccountId(id) : undefined
      if (own) {
        this.pool.allowLegacy(id as AccountProvider)
        this.pool.update(own, { enabled: true })
      }
      const before = await this.state(id, true)
      if (!before.connected) {
        this.o.progress({ id, step: 'signin', text: `Sign in to ${info.label} in your browser…` })
        if (id === 'chatgpt') await this.commandLogin(id, abort.signal)
        else await this.acpLogin(id as AcpSubscription, abort.signal)
      }
      const after = before.connected ? before : await this.state(id, true)
      if (!after.connected) throw new Error(after.problem ?? 'The sign-in did not finish. Try Connect again.')
      if (own) this.pool.update(own, this.accountInfo(after))
      this.o.progress({ id, step: 'done', text: after.account ? `Connected as ${after.account}` : 'Connected' })
      return after
    } catch (e) {
      const text = abort.signal.aborted ? 'Stopped.' : e instanceof Error ? e.message : String(e)
      this.o.progress({ id, step: 'error', text })
      throw new Error(text)
    } finally {
      this.busy.delete(id)
    }
  }

  /** Log in with Claude: this computer's own Claude Code login, the one a terminal would make. */
  private connectClaude(again: boolean): Promise<SubscriptionState> {
    if (this.accountLogins.has('claude')) return Promise.reject(new Error('Sign-in is already open.'))
    const abort = new AbortController()
    this.busy.set('claude', abort)
    const run: NonNullable<typeof this.claudeRun> = { done: Promise.resolve({ installed: false, connected: false }) }
    const tell = (p: Omit<SubscriptionProgress, 'id'>) => {
      run.last = { id: 'claude', ...p }
      this.o.progress(run.last)
    }
    this.claudeRun = run
    run.done = this.runClaudeLogin(abort, tell, again)
    return run.done
  }

  private async runClaudeLogin(abort: AbortController, tell: (p: Omit<SubscriptionProgress, 'id'>) => void, again: boolean): Promise<SubscriptionState> {
    const id = 'claude'
    const legacy = legacyAccountId(id)
    try {
      await this.installClaude((p) => tell({ step: 'install', ...p }), abort.signal)
      let st = await this.probeClaude(legacy)
      if (!st.connected || again) {
        if (abort.signal.aborted) throw new Error('Stopped.')
        const signin = 'Log in on Claude’s page in your browser…'
        tell({ step: 'signin', text: signin })
        const c = launchCommand(this.claude()!, ['auth', 'login', '--claudeai'], this.o.nodeRunner)
        this.claudeWaits = claudeLogin({ ...c, env: { ...this.claudeEnv(legacy), ...c.env } }, {
          signal: abort.signal,
          timeoutMs: SIGNIN_MS,
          show: (s) => tell({ step: 'signin', text: s.problem ?? signin, code: s.code, ...(s.url ? { url: s.url } : {}) })
        })
        await this.claudeWaits.done
        st = await this.probeClaude(legacy)
      }
      if (abort.signal.aborted) throw new Error('Stopped.')
      if (!st.connected) throw new Error(st.problem ?? 'Claude did not finish the login. Try again.')
      // Logging in here means using it, also after it was removed or switched off in the list.
      this.pool.allowLegacy(id)
      if (this.pool.find(legacy)) this.pool.update(legacy, { ...this.accountInfo(st), enabled: true })
      else this.pool.add(id, legacy, this.accountInfo(st))
      tell({ step: 'done', text: st.account ? `Connected as ${st.account}` : 'Connected' })
      return st
    } catch (e) {
      const text = abort.signal.aborted ? 'Stopped.' : e instanceof Error ? e.message : String(e)
      tell({ step: 'error', text })
      throw new Error(text)
    } finally {
      this.claudeWaits = undefined
      this.claudeRun = undefined
      this.busy.delete(id)
    }
  }

  /** The code Anthropic's page gave, for the login that is waiting. It is passed on, never kept. */
  loginCode(code: string): boolean {
    return this.claudeWaits?.code(code) ?? false
  }

  private async installClaude(onInstall: (p: { text: string; percent?: number }) => void, signal: AbortSignal): Promise<void> {
    if (this.claude()) return
    onInstall({ text: 'Getting Claude Code, Anthropic’s official program…' })
    const base = this.env.HELM_CLAUDE_MANIFEST_URL
    await installClaude(this.o.userData, onInstall, { signal, ...(base ? { base } : {}), ...(this.o.fetchImpl ? { fetchImpl: this.o.fetchImpl } : {}) })
    if (!this.claude()) throw new Error('Claude Code did not install.')
  }

  /**
   * Helm's own copy of a subscription's official program, without signing in (the dots computer's
   * setup, src/runner: the user signs in there themselves, in a terminal). Already there = nothing to do.
   */
  async install(id: SubscriptionId, onInstall: (p: { text: string; percent?: number }) => void = () => undefined, signal = AbortSignal.timeout(SIGNIN_MS)): Promise<string> {
    const info = subscriptionInfo(id)
    if (!info?.available) throw new Error('This subscription is not supported yet.')
    const fetchOpt = { signal, ...(this.o.fetchImpl ? { fetchImpl: this.o.fetchImpl } : {}) }
    const has = () => (id === 'chatgpt' ? this.codex()?.launcher.path : this.acpLaunch(id as AcpSubscription)?.program.launcher.path)
    if (!has()) {
      if (id === 'chatgpt') await installCodex(this.o.userData, onInstall, fetchOpt)
      else await this.installAcp(ACP_DEFS[id as AcpSubscription], onInstall, fetchOpt)
    }
    const path = has()
    if (!path) throw new Error(`${info.program} did not install.`)
    return path
  }

  /** Helm's own copy of an ACP program: the vendor's npm package or the vendor's release manifest. */
  private async installAcp(def: AcpDef, onInstall: (p: { text: string; percent?: number }) => void, fetchOpt: { signal: AbortSignal; fetchImpl?: typeof fetch }): Promise<void> {
    const dir = helmAcpDir(this.o.userData, def.id)
    const src = def.install
    if (src.kind === 'npm') {
      await installFromNpm(
        {
          dir,
          latestOf: src.latestOf,
          tarball: (v) => {
            const t = src.tarball(v, PLATFORM, process.arch)
            if (!t) throw new Error(`${def.name} has no version for this computer.`)
            return t
          },
          check: (pkg) => src.check(pkg, PLATFORM)?.path ?? null,
          name: def.name
        },
        onInstall,
        fetchOpt
      )
      return
    }
    const at = this.env[`HELM_${def.id.toUpperCase()}_MANIFEST_URL`]
    const none = () => new Error(`${def.name} has no version for this computer.`)
    if (src.kind === 'versions') {
      const platform = src.platform(PLATFORM, process.arch)
      if (!platform) throw none()
      await installFromManifest({ dir, vendor: subscriptionInfo(def.id)!.label, release: versionsRelease(at ?? src.base, platform), bin: src.bin(PLATFORM), name: def.name }, onInstall, fetchOpt)
      return
    }
    const manifestUrl = at ?? src.manifest(PLATFORM, process.arch)
    if (!manifestUrl) throw none()
    await installFromManifest({ dir, vendor: 'Google', release: manifestRelease(manifestUrl), bin: src.bin(PLATFORM), archiveEntry: src.archiveEntry, name: def.name }, onInstall, fetchOpt)
    // Google AI used to run on Gemini CLI (Helm's copy in clis/gemini): Google shut it off for
    // personal accounts, so that copy is never used again.
    if (def.id === 'gemini') rmSync(join(this.o.userData, 'clis', 'gemini'), { recursive: true, force: true })
  }

  cancel(id: LoginId): void {
    this.busy.get(id)?.abort()
  }

  /** `codex login` / `copilot login` / `kimi login`: the program opens the vendor's page itself; its link goes to the card too. */
  private commandLogin(id: SubscriptionId, signal: AbortSignal): Promise<void> {
    const info = subscriptionInfo(id)!
    let c: { command: string; args: string[]; env: Record<string, string> }
    let env: Record<string, string>
    if (id === 'chatgpt') {
      const l = this.codexLaunch()
      if (!l) return Promise.reject(new Error('Codex is not installed.'))
      c = codexCommand(l.program, ['login'], l.nodeRunner)
      env = l.env
    } else {
      const l = this.acpLaunch(id as AcpSubscription)
      if (!l || l.def.login.kind !== 'command') return Promise.reject(new Error(`${info.program} is not installed.`))
      c = acpCommand(l.program, l.def.login.args, l.nodeRunner)
      env = l.env
    }
    return new Promise((resolve, reject) => {
      const child = spawn(c.command, c.args, { env: { ...env, ...c.env }, stdio: ['ignore', 'pipe', 'pipe'], ...spawnGroupOptions() })
      let out = ''
      let told = ''
      const read = (d: Buffer) => {
        out = (out + d.toString('utf8')).slice(-8000)
        const url = URL_RE.exec(out.replace(/http:\/\/localhost\S*/g, ''))?.[0]
        // Kimi names its code on the line after the link, which can arrive later.
        const code = (/enter code: ([A-Z0-9-]{4,16})\s/i.exec(out) ?? /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(out))?.[1] ?? ''
        if (url && told !== `link ${code}`) {
          told = `link ${code}`
          this.o.progress({ id, step: 'signin', text: code ? `Enter the code ${code} on the sign-in page in your browser…` : `Sign in to ${info.label} in your browser…`, url: url.replace(/[)\].,]+$/, '') })
        }
      }
      child.stdout.on('data', read)
      child.stderr.on('data', read)
      const stop = () => killTree(child.pid, 'SIGTERM', () => child.kill('SIGTERM'))
      const timer = setTimeout(() => {
        stop()
        reject(new Error('The sign-in took too long. Try Connect again.'))
      }, SIGNIN_MS)
      signal.addEventListener('abort', () => {
        stop()
        reject(new Error('Stopped.'))
      })
      child.on('error', (e) => {
        clearTimeout(timer)
        reject(new Error(`Could not start ${info.program}: ${e.message}`))
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else {
          const last = out.trim().split(/\r?\n/).filter(Boolean).at(-1)
          reject(new Error(last ? signInFailed(id, last) : 'The sign-in did not finish.'))
        }
      })
    })
  }

  /** ACP sign-in: Antigravity's `authenticate` opens Google's page itself; Copilot uses `copilot login`. */
  private async acpLogin(id: AcpSubscription, signal: AbortSignal): Promise<void> {
    const l = this.acpLaunch(id)
    if (!l) throw new Error(`${ACP_DEFS[id].name} is not installed.`)
    if (l.def.login.kind === 'command') return this.commandLogin(id, signal)
    // The program opens the sign-in page itself; a link it prints also goes to the card
    // ("Open the sign-in page"), in case no browser opened.
    let told = false
    let err = ''
    const tell = (text: string) => {
      err = (err + text).slice(-8000)
      const url = URL_RE.exec(err.replace(/https?:\/\/(localhost|127\.0\.0\.1)\S*/g, ''))?.[0]?.replace(/[)\].,]+$/, '')
      if (url && !told) {
        told = true
        this.o.progress({ id, step: 'signin', text: `Sign in to ${subscriptionInfo(id)!.label} in your browser…`, url })
      }
    }
    const { rpc } = await openAcp(l.def, l.program, l.env, l.nodeRunner, { cwd: this.probeDir(), onStderr: tell, onExit: (_c, tail) => tell(tail) })
    const stop = () => rpc.kill()
    signal.addEventListener('abort', stop)
    try {
      await rpc.request('authenticate', { methodId: l.def.login.methodId }, SIGNIN_MS)
    } catch (e) {
      if (signal.aborted) throw new Error('Stopped.')
      throw new Error(signInFailed(id, e instanceof Error ? e.message : String(e)))
    } finally {
      signal.removeEventListener('abort', stop)
      rpc.kill()
    }
  }

  /**
   * Disconnect: the program's own sign-out (Codex, Antigravity, Copilot). When that fails,
   * Helm only stops using it and says how to sign the program out.
   */
  async disconnect(id: SubscriptionId): Promise<SubscriptionState & { note?: string }> {
    const info = subscriptionInfo(id)
    if (!info?.available) throw new Error('This subscription is not supported yet.')
    let note: string | undefined
    if (id === 'chatgpt') {
      const l = this.codexLaunch()
      if (l) await this.runQuietly(codexCommand(l.program, ['logout'], l.nodeRunner), l.env)
    } else {
      const l = this.acpLaunch(id as AcpSubscription)
      if (l?.def.logout === 'acp') {
        try {
          const { rpc } = await openAcp(l.def, l.program, l.env, l.nodeRunner, { cwd: this.probeDir() })
          try {
            await rpc.request('logout', {}, 20_000)
          } finally {
            rpc.kill()
          }
        } catch {
          this.setOff(id, true)
          note = `Tinihero stopped using ${info.label}. To sign ${info.program} out of this computer too, run it in a terminal and type /logout.`
        }
      } else {
        this.setOff(id, true)
        note = `Tinihero stopped using ${info.label}. To sign ${info.program} out of this computer too, run it in a terminal and type /logout.`
      }
    }
    if (id === 'chatgpt' || id === 'gemini') this.pool.update(legacyAccountId(id), { connected: false })
    const st = await this.state(id, true)
    return { ...st, ...(note ? { note } : {}) }
  }

  private runQuietly(c: { command: string; args: string[]; env: Record<string, string> }, env: Record<string, string>): Promise<void> {
    return new Promise<void>((resolve) => {
      const child = spawn(c.command, c.args, { env: { ...env, ...c.env }, stdio: 'ignore', windowsHide: true })
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve()
      }, 20_000)
      child.on('error', () => resolve())
      child.on('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

/**
 * The vendor's server said "too many requests / over quota" (HTTP 429, gRPC RESOURCE_EXHAUSTED:
 * Google's own words are "Resource has been exhausted (e.g. check quota)."). That is the vendor's
 * limit on the account, not a Helm fault: one plain line that says so and what to do.
 */
export function overLimitLine(id: SubscriptionId, raw: string): string | undefined {
  if (!/resource.?(has been )?exhausted|quota|rate.?limit|too many requests|\b429\b|usage limit/i.test(raw)) return undefined
  if (id === 'gemini')
    return "Google says this Google account is over its Gemini limit right now. That is Google's limit, not Tinihero's. Wait a few minutes and press Connect again. If it keeps saying this, the account's daily allowance is used up: try again tomorrow, or use a Gemini API key instead."
  const info = subscriptionInfo(id)
  return `${info?.label ?? 'The vendor'} says this account is over its limit right now. That is their limit, not Tinihero's. Wait a few minutes and press Connect again.`
}

/** A sign-in that ended with the program's error: the plain line for a known cause, else its own words. */
export function signInFailed(id: SubscriptionId, raw: string): string {
  return (id === 'gemini' ? googleProblem(raw, 'signin') : undefined) ?? overLimitLine(id, raw) ?? `The sign-in did not finish: ${raw.slice(0, 160).replace(/[.\s]+$/, '')}. Try again.`
}

/** Only vendor OAuth URLs are exposed as sign-in links. Child output is never logged. */
function signInUrl(text: string): string | undefined {
  for (const token of text.match(/https:\/\/[^\s"'<>]+/g) ?? []) {
    try {
      const url = new URL(token.replace(/[)\].,]+$/, ''))
      if (['auth.openai.com', 'claude.ai', 'console.anthropic.com', 'accounts.google.com'].includes(url.hostname)) return url.toString()
    } catch {
      // Ignore incomplete URL fragments.
    }
  }
  return undefined
}

/** This release added the process-local file-storage switch on macOS. */
function supportsPrivateGoogleSignIn(version: unknown): boolean {
  const match = typeof version === 'string' ? /^(\d+)\.(\d+)\.(\d+)/.exec(version) : null
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  return major > 1 || (major === 1 && (minor > 5 || (minor === 5 && patch >= 16)))
}
