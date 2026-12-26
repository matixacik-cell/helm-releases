/**
 * DeepSeek (via Pi) engine entry point. OWNED BY THE PI BUILDER. See README.md here.
 *
 * createPiEngine(options) -> Engine for brain 'deepseek'. One long-lived
 * `/opt/homebrew/bin/pi --mode rpc` child per chat, configured from a
 * Helm-owned agent dir (never ~/.pi). Spec: docs/HANDOFF-pi.md.
 */
import { DOT_NAME } from '@shared/edition'
import { spawn as nodeSpawn } from 'node:child_process'
import { keyRelay } from './key-relay'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { EmitEvent, Engine, EngineChat, EngineHealth, OneShotRequest, StartChatOptions } from '@shared/engine'
import { DEFAULT_TIMINGS, PiChat, type PiChatTimings, type PiKey, type SpawnFn } from './chat'
import { isChatOnlyModel } from '@shared/openrouter'
import { LEAN_FLAGS, MODEL_ID, PI_BINARY, PROVIDER_ID, buildPiEnv, defaultAgentDir, normalizeGateUrl, writeAgentConfig, type AgentConfigExtras, type PiOpenRouter } from './config'
import { makerPlan, planChatsOnly, type ApiKeyConnection } from '@shared/api-key-providers'
import { localReady, localServer, type LocalModel, type LocalServerId, type LocalServers, type LocalServerState } from '@shared/local-servers'
import { CUSTOM_PI_PROVIDER, GATE_MODEL_ID, PROVIDERS, ownServerModels, personalProvider, planOf, currentPiModel, piModelProvider, piModelSeesImages, providerInfo, type CustomProvider, type ProviderId } from '@shared/providers'
import { MODELS, PI_MODEL_PROVIDER, piThinkingLevel } from '@shared/models'
import { DOT_KEY_NEEDS_PICK } from '@shared/dot-model'
import { piSpendOf, type TokenSpend } from '@shared/token-activity'
import { launchCommand, runWithInput, type Launcher } from '../../platform'
import type { PlanTool } from '../../plan'
import type { AutomationTool } from '../../automations/tool'
import { MSG_NO_LEVEL, MSG_PI_MISSING, friendlyPiError, makeScrubber, makeTextScrubber } from './errors'
import { HEALTH_TIMEOUT_MS, checkGateHealth } from './health'
import { probeServedModel } from '../../served-models'

export interface PiEngineOptions {
  /**
   * Helm-owned Pi agent dir (PI_CODING_AGENT_DIR). The integrator passes
   * `join(app.getPath('userData'), 'pi-agent')`; tests pass a temp dir.
   * Default: ~/Library/Application Support/Helm/pi-agent.
   */
  agentDir?: string
  /** Where Pi stores chat session files. Default: `<agentDir>/../pi-sessions`. */
  sessionDir?: string
  /** Gate base URL. Default: env DEEPSEEK_GATE_URL (no built-in default). */
  gateUrl?: string
  /** Gate token. Default: env DEEPSEEK_GATE_TOKEN, read at use time (so a late .env load works). */
  gateToken?: string
  /** Env to read DEEPSEEK_* and HOME/USER from. Default: process.env. Never passed wholesale to Pi. */
  env?: Record<string, string | undefined>
  /** Pi binary. Default /opt/homebrew/bin/pi (absolute: the user's zsh has a pi() function). */
  piBinary?: string
  /** Test seam: replaces child_process.spawn. */
  spawn?: SpawnFn
  /** Test seam: replaces global fetch for health(). */
  fetchImpl?: typeof fetch
  healthTimeoutMs?: number
  timings?: Partial<PiChatTimings>
  /**
   * The real app (friends' setups): provider keys from Helm's .env, the custom
   * server, the bundled Pi and Git Bash. Without these the engine is the old
   * gate-only engine (tests).
   */
  providers?: {
    key: (provider: ProviderId) => string | undefined
    /** The private gate: its address and key, asked at each use. Missing = `gateUrl` / `gateToken` / the env (tests). */
    gate?: () => { baseUrl: string; key?: string }
    custom: () => CustomProvider | null
    /** Ollama and LM Studio on this computer. */
    local?: () => LocalServers
    launcher: () => { launcher: Launcher; nodePath: string } | null
    gitBash?: () => string | null
    /** OpenRouter's live model list for Pi's models.json. */
    openrouter?: () => PiOpenRouter | null
    apiKeys?: () => readonly ApiKeyConnection[]
    apiKeyFixtureBase?: string
    /** This app's own name and version, for the makers' monthly plans. */
    userAgent?: string
    /** What models really answered as (served-models.json): the AI is told, replies fill it. */
    served?: { get: (model: string) => string | undefined; set: (model: string, servedBy: string) => void }
  }
  /** `helm-plan` (the AI's checklist in the task monitor). Missing = no plan tool (tests). */
  planTool?: PlanTool
  /** propose_automation (`helm-automation`). Missing = no such tool (tests). */
  automationTool?: AutomationTool
  /** One model reply's token numbers (Profile's grid). */
  recordSpend?: (spend: TokenSpend) => void
}

class PiEngine implements Engine {
  readonly brain = 'deepseek' as const
  readonly warms = true
  private readonly o: PiEngineOptions
  private readonly agentDir: string
  private readonly sessionDir: string
  private readonly scrub: (s: string) => string
  /** Custom-server models whose GET /models was asked already this run. */
  private readonly probed = new Set<string>()

  constructor(options: PiEngineOptions) {
    this.o = options
    this.agentDir = options.agentDir ?? defaultAgentDir()
    this.sessionDir = options.sessionDir ?? join(dirname(this.agentDir), 'pi-sessions')
    const base = makeScrubber(() => this.token())
    // Hide every key this engine knows, not only the gate token.
    this.scrub = (text: string) => {
      let out = base(text)
      for (const p of PROVIDERS) {
        const k = this.o.providers?.key(p.id)
        if (k && k.length >= 6) out = out.split(k).join('[hidden]')
      }
      return out
    }
  }

  /** Is this Pi model usable (its key saved / its server set up)? */
  private modelReady(model: string): boolean {

    const p = PI_MODEL_PROVIDER.get(model) ?? piModelProvider(model)
    if (!p) return false
    if (p === 'gate') return !!this.token() && !!this.gateUrl()
    if (p === 'custom') return !!this.o.providers?.custom()
    if (p === 'ollama' || p === 'lmstudio') return !!this.localModel(model)
    return !!this.o.providers?.key(p)
  }

  private localModel(model: string | undefined): LocalModel | undefined {
    const [id, ...rest] = model?.split('/') ?? []
    const server = localServer(id) && this.o.providers?.local?.()[id as LocalServerId]
    return localReady(server || undefined) ? (server as LocalServerState).models.find((m) => m.id === rest.join('/')) : undefined
  }

  /** A missing selection may only mean the built-in gate. Never try another account. */
  resolveModel(model: string | undefined): string | undefined {

    return currentPiModel(model) ?? GATE_MODEL_ID
  }

  keyFor(model: string | undefined): PiKey | undefined {

    if (!model) return undefined
    const p = PI_MODEL_PROVIDER.get(model) ?? piModelProvider(model)
    if (p === 'gate') {
      const t = this.token()
      return t ? { envName: 'DEEPSEEK_GATE_TOKEN', value: t, providerName: 'DeepSeek', gate: true } : undefined
    }
    if (!p || !this.o.providers) return undefined
    if (p === 'ollama' || p === 'lmstudio') return this.localModel(model) && { envName: 'HELM_LOCAL_KEY', value: '', providerName: localServer(p)!.label, gate: false }
    const info = providerInfo(p)!
    if (p === 'custom') {
      const c = this.o.providers.custom()
      if (!c || !ownServerModels(c).some((id) => model === 'helm-custom/' + id)) return undefined
      return { envName: info.envKey, value: this.o.providers.key('custom') ?? '', providerName: c.label || 'your server', gate: false }
    }
    const saved = this.o.providers.apiKeys?.().find(connection => connection.provider === p)
    if (saved && !saved.models.some(m => p + '/' + m.id === model)) return undefined
    const v = this.o.providers.key(p)
    return v ? { envName: info.envKey, value: v, providerName: info.label.replace(/\s*\(.*\)$/, ''), gate: false, ...(makerPlan(p) ? { plan: true } : {}) } : undefined
  }

  private get env(): Record<string, string | undefined> {
    return this.o.env ?? process.env
  }

  private token(): string | undefined {

    const gate = this.o.providers?.gate
    const t = (gate ? gate().key ?? '' : this.o.gateToken ?? this.env.DEEPSEEK_GATE_TOKEN ?? '').trim()
    return t || undefined
  }

  private gateUrl(): string {
    const gate = this.o.providers?.gate
    return normalizeGateUrl(gate ? gate().baseUrl : this.o.gateUrl ?? this.env.DEEPSEEK_GATE_URL)
  }

  /** The private gate or the managed gateway. In the app its key stays in main: Pi gets the relay's address and ticket. */
  private isGateway(model: string | undefined): boolean {
    return !!this.o.providers && !!model && ((PI_MODEL_PROVIDER.get(model) ?? piModelProvider(model)) === 'gate')
  }

  private async gatewayRelay(model: string, on: { onRequest?: (level?: string) => void; onFirstData?: () => void } = {}) {
    const relay = await keyRelay({
      provider: 'custom', model: model.slice(model.indexOf('/') + 1), ...on,
      gateway: () => {
        const key = this.keyFor(model)
        return key?.value ? { baseUrl: key.baseUrl ?? this.gateUrl(), key: key.value } : undefined
      }
    })
    const pi = { provider: PROVIDER_ID, envName: 'DEEPSEEK_GATE_TOKEN' }
    return { relay, extras: { ...pi, baseUrl: relay.baseUrl, gateway: true } }
  }

  private piBinary(): string {
    return this.o.piBinary ?? PI_BINARY
  }

  async health(): Promise<EngineHealth> {
    if (this.o.providers) return this.providersHealth()
    try {
      accessSync(this.piBinary(), constants.X_OK)
    } catch {
      return { ok: false, detail: MSG_PI_MISSING, checkedAt: Date.now() }
    }
    return checkGateHealth({
      gateUrl: this.gateUrl(),
      token: this.token(),
      timeoutMs: this.o.healthTimeoutMs ?? HEALTH_TIMEOUT_MS,
      ...(this.o.fetchImpl ? { fetchImpl: this.o.fetchImpl } : {})
    })
  }

  /** Friends' setup: each listed model is ready when its key is saved; the gate is also pinged. */
  private async providersHealth(): Promise<EngineHealth> {
    const checkedAt = Date.now()
    const pv = this.o.providers!
    if (!pv.launcher()) return { ok: false, detail: MSG_PI_MISSING, checkedAt }
    const models: Record<string, { ok: boolean; detail?: string }> = {}
    let gate: EngineHealth | undefined
    for (const m of MODELS.deepseek.models) {
      if (m.id === GATE_MODEL_ID) {
        gate ??= this.token()
          ? await checkGateHealth({
              gateUrl: this.gateUrl(),
              token: this.token(),
              timeoutMs: this.o.healthTimeoutMs ?? HEALTH_TIMEOUT_MS,
              ...(this.o.fetchImpl ? { fetchImpl: this.o.fetchImpl } : {})
            })
          : { ok: false, checkedAt }
        models[m.id] = { ok: gate.ok, ...(gate.detail ? { detail: gate.detail } : {}) }
      } else {
        models[m.id] = this.modelReady(m.id) ? { ok: true } : { ok: false, detail: 'No API key for this model yet (Settings > Subscriptions).' }
      }
    }
    const list = Object.values(models)
    const ok = list.some((x) => x.ok)
    return { ok, ...(ok ? {} : { detail: list[0]?.detail ?? 'No model is set up yet (Settings > Subscriptions).' }), checkedAt, models }
  }

  async startChat(opts: StartChatOptions, emit: EmitEvent): Promise<EngineChat> {
    const pv = this.o.providers

    const selected = this.resolveModel(opts.model)!
    const provider = personalProvider(selected)
    const paid = pv && provider && (provider !== 'custom' || !!pv.key(provider)) ? provider : undefined
    if (opts.keyModel && !paid) throw Error('This API key is unavailable. Pick another model.')
    // (A Dot's keyModel comes from the Dot itself: ChatManager.open, shared/dot-model.ts.)
    const plan = planOf(selected)
    if (plan && (opts.keyModel !== selected || opts.dot || opts.reader || opts.pilotOnly || opts.liveMode)) {
      throw Error(`${planChatsOnly(plan)} ${opts.dot ? `Choose another model for this ${DOT_NAME.Dot}.` : 'Choose another model here, or pick this one yourself in a chat.'}`)
    }
    if (paid && (opts.keyModel !== selected || opts.reader || opts.pilotOnly || opts.liveMode)) {
      throw Error(opts.dot ? DOT_KEY_NEEDS_PICK : 'Pick an API key model for this chat before using it.')
    }
    const original = paid ? this.keyFor(selected) : undefined
    if (paid && !original) throw Error('This model is unavailable. Check the key or pick another model.')
    // The user's own server without a key goes through the relay only with a level on, which it may refuse.
    const levelOnly = pv && provider === 'custom' && !paid && piThinkingLevel(opts.effort, selected) !== 'off' ? this.keyFor(selected) : undefined
    const relayed = original ?? levelOnly
    // Each private directory contains only local addresses and environment variable names.
    const gateway = this.isGateway(selected)
    const agentDir = relayed || gateway ? join(this.agentDir, 'keys', randomUUID()) : opts.dot ? join(this.agentDir, 'dots') : this.agentDir
    const customBase = pv?.custom()?.baseUrl
    const fixture = pv?.apiKeyFixtureBase
    let active = () => false
    const onRequest = (level?: string) => emit({ type: 'activity', chatId: opts.chatId, activity: { kind: 'timing', mark: 'request', ...(level ? { level } : {}) } })
    const onFirstData = () => emit({ type: 'activity', chatId: opts.chatId, activity: { kind: 'timing', mark: 'first-sign' } })
    const toGateway = gateway ? await this.gatewayRelay(selected, { onRequest, onFirstData }) : undefined
    const relay = toGateway?.relay ?? (provider && relayed ? await keyRelay({
      provider, model: selected.slice(selected.indexOf('/') + 1),
      ...(customBase ? { customBase } : {}),
      region: () => pv?.apiKeys?.().find((c) => c.provider === provider)?.region,
      ...(plan && pv?.userAgent ? { userAgent: pv.userAgent } : {}),
      credential: () => {
        const value = active() && (provider !== 'custom' || pv?.custom()?.baseUrl === customBase) ? this.keyFor(selected)?.value : undefined
        // A key saved since this chat opened keyless is not this chat's to use.
        return levelOnly ? (value === '' ? '' : undefined) : value || undefined
      },
      onRequest,
      onFirstData,
      onLevelRefused: () => emit({ type: 'computer-note', chatId: opts.chatId, message: `${MSG_NO_LEVEL} This chat goes on without one.` }),
      ...(fixture ? { fetchImpl: (input, init) => fetch(fixture + new URL(String(input)).pathname, init) } : {})
    }) : undefined)
    const closeRelay = () => {
      relay?.close()
      if (relay) rmSync(agentDir, { recursive: true, force: true, maxRetries: 2 })
    }
    const configure = () => this.configureAgent(agentDir, !!opts.dot, toGateway?.extras ?? (relay && relayed
      ? { provider: selected.split('/')[0]!, envName: relayed.envName, baseUrl: relay.baseUrl } : undefined))
    let setupError: string | undefined
    try { configure() } catch { setupError = "Tinihero couldn't write its model settings." }
    if (!opts.dot && !paid) await this.probeServed(opts.model)
    const served = pv?.served
    // Keep redacting the key a child actually received if it is replaced during a turn.
    const used = new Set<string>()
    const remember = (value: string | undefined) => {
      if (value) used.add(value)
      return value
    }
    const seen = makeTextScrubber(() => [...used, ...PROVIDERS.flatMap((p) => {
      const key = pv?.key(p.id)
      return key && key.length >= 6 ? [key] : []
    })])
    const chat = new PiChat({
      opts,
      emit,
      ...(served ? { servedFor: (m: string) => served.get(m), onServed: (m: string, by: string) => served.set(m, by) } : {}),
      piBinary: this.piBinary(),
      agentDir,
      sessionDir: this.sessionDir,
      getToken: () => remember(this.token()),
      ...(pv
        ? {
            keyFor: (m: string | undefined) => {
              const key = this.keyFor(m)
              if (gateway) return key?.value ? { ...key, value: relay!.ticket } : undefined
              if (relay) return key && !key.value === !!levelOnly && (provider !== 'custom' || pv?.custom()?.baseUrl === customBase) ? { ...key, value: relay.ticket } : undefined
              // A previously keyless server may have acquired a key since this chat opened.
              if (personalProvider(m) && key?.value) return undefined
              remember(key?.value)
              return key
            },
            resolveModel: (m: string | undefined) => this.resolveModel(m),
            chatOnly: (m: string | undefined) => isChatOnlyModel(m, pv.openrouter?.()?.models ?? []) || this.localModel(m)?.tools === false,
            seesImages: (m: string | undefined) => piModelSeesImages(m, { openrouter: pv.openrouter?.()?.models ?? [], custom: pv.custom(), apiKeys: pv.apiKeys?.() ?? [], local: pv.local?.() ?? {} }),
            ...(provider === 'custom' ? { ownServerSees: () => pv.custom()?.images === true, refreshConfig: configure } : {}),
            launcher: pv.launcher,
            gitBash: pv.gitBash?.() ?? null
          }
        : {}),
      ...(relay ? { closeRelay } : {}),
      sourceEnv: this.env,
      spawn: this.o.spawn ?? (nodeSpawn as unknown as SpawnFn),
      scrub: (text) => this.scrub(seen.scrub(text)),
      textScrub: seen,
      timings: { ...DEFAULT_TIMINGS, ...this.o.timings },
      ...(this.o.planTool ? { planTool: this.o.planTool } : {}),
      ...(this.o.automationTool ? { automationTool: this.o.automationTool } : {}),
      ...(this.o.recordSpend ? { recordSpend: this.o.recordSpend } : {}),
      ...(setupError ? { setupError } : {})
    })
    active = () => chat.acceptingRequests
    try { await chat.init() } catch (error) { closeRelay(); throw error }
    return chat
  }

  private configureAgent(agentDir: string, dot: boolean, relay?: AgentConfigExtras['relay']): void {
    const keep = Number(this.env.HELM_PI_KEEP_RECENT_TOKENS)
    writeAgentConfig(
      agentDir,
      this.sessionDir,
      this.gateUrl(),
      Number.isFinite(keep) && keep > 0 ? keep : undefined,
      { ...this.agentExtras(), dot, ...(relay ? { relay, gate: relay.provider === PROVIDER_ID } : {}) }
    )
  }

  /**
   * The user's own server: once per model and run, ask its GET /models which real model stands behind
   * the name (shown up front and told to the AI). Bounded and silent: a server without it changes nothing.
   */
  private async probeServed(requested: string | undefined): Promise<void> {
    const pv = this.o.providers
    const model = this.resolveModel(requested)
    if (!pv?.served || !model || this.probed.has(model) || pv.served.get(model)) return
    if ((PI_MODEL_PROVIDER.get(model) ?? piModelProvider(model)) !== 'custom') return
    const c = pv.custom()
    if (!c) return
    this.probed.add(model)
    const real = await probeServedModel({ baseUrl: c.baseUrl, key: undefined, id: model.slice(model.indexOf('/') + 1), timeoutMs: 2_000, ...(this.o.fetchImpl ? { fetchImpl: this.o.fetchImpl } : {}) })
    if (real) pv.served.set(model, real)
  }

  /** What Helm writes into its Pi agent dir. The cage (hidden test runs of a real model) also swaps Pi's shell for its own. */
  private agentExtras(): AgentConfigExtras {
    const pv = this.o.providers
    return {
      ...(pv ? { gate: !!this.token() && !!this.gateUrl(), custom: pv.custom(), ...(pv.local ? { local: pv.local() } : {}), shellPath: pv.gitBash?.() ?? null, openrouter: pv.openrouter?.() ?? null, apiKeys: pv.apiKeys?.() ?? [], ...(pv.apiKeyFixtureBase ? { apiKeyFixtureBase: pv.apiKeyFixtureBase } : {}) } : {}),
      ...(this.env.HELM_HIDDEN === '1' && this.env.HELM_BRAIN_CAGE === '1' ? { cage: true } : {})
    }
  }

  /** One cheap question (the task monitor's recap) on the chat's model, thinking off, no tools. */
  async oneShot(req: OneShotRequest): Promise<string> {
    const pv = this.o.providers
    const model = pv ? this.resolveModel(req.model) : req.model
    const personal = personalProvider(model)
    const plan = planOf(model)
    if (plan) throw Error(planChatsOnly(plan))
    if (personal && (personal !== 'custom' || pv?.key(personal))) throw Error('Background requests cannot use a personal API key.')
    const key = pv ? this.keyFor(model) : this.token() ? { envName: 'DEEPSEEK_GATE_TOKEN', value: this.token()! } : undefined
    if (!key) throw new Error('This model has no API key in Tinihero yet.')
    const toGateway = this.isGateway(model) ? await this.gatewayRelay(model!) : undefined
    const agentDir = toGateway ? join(this.agentDir, 'keys', randomUUID()) : this.agentDir
    try {
      return await this.runOneShot(req, model, { ...key, ...(toGateway ? { value: toGateway.relay.ticket } : {}) }, agentDir, toGateway?.extras)
    } finally {
      toGateway?.relay.close()
      if (toGateway) rmSync(agentDir, { recursive: true, force: true, maxRetries: 2 })
    }
  }

  private async runOneShot(req: OneShotRequest, model: string | undefined, key: { envName: string; value: string }, agentDir: string, relay?: AgentConfigExtras['relay']): Promise<string> {
    const pv = this.o.providers
    writeAgentConfig(agentDir, this.sessionDir, this.gateUrl(), undefined, { ...this.agentExtras(), ...(relay ? { relay, gate: relay.provider === PROVIDER_ID } : {}) })
    const env = buildPiEnv({
      source: this.env,
      agentDir,
      token: key.value,
      ...(pv ? { key: { envName: key.envName, value: key.value } } : {}),
      ...(pv?.gitBash?.() ? { gitBash: pv.gitBash()! } : {}),
      chatId: 'recap'
    })
    const args = piOneShotArgs(model)
    let command = this.piBinary()
    let argv = args
    const run = pv?.launcher()
    if (pv && !run) throw new Error(MSG_PI_MISSING)
    if (run) {
      const l = launchCommand(run.launcher, args, run.nodePath)
      command = l.command
      argv = l.args
      Object.assign(env, l.env)
    }
    try {
      const { text, spend } = readPiOneShot(await runWithInput(command, argv, { env, cwd: req.cwd, input: req.prompt, timeoutMs: req.timeoutMs ?? 90_000 }))
      if (spend) this.o.recordSpend?.(spend)
      if (!text) throw new Error('The model gave no answer.')
      return this.scrub(text)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      throw new Error(this.scrub(message))
    }
  }
}

/** The last reply in a one-shot's JSON event stream (`--no-session`: nothing saved, so its tokens are reported here). */
export function readPiOneShot(out: string): { text: string; spend: TokenSpend | null } {
  let last: Record<string, unknown> | undefined
  for (const line of out.split('\n')) {
    if (!line.trim()) continue
    try {
      const ev = JSON.parse(line) as { type?: string; message?: Record<string, unknown> }
      if (ev.type === 'message_end' && ev.message?.role === 'assistant') last = ev.message
    } catch {
      // Not an event line.
    }
  }
  if (!last) return { text: '', spend: null }
  if (last.stopReason === 'error' || last.stopReason === 'aborted') throw new Error(typeof last.errorMessage === 'string' ? last.errorMessage : 'The model gave no answer.')
  const blocks = Array.isArray(last.content) ? (last.content as { type?: string; text?: string }[]) : []
  const text = blocks
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim()
  return { text, spend: piSpendOf(last) }
}

/** Flags of a one-shot question: JSON events, no tools, no session, thinking off. The prompt goes on stdin. */
export function piOneShotArgs(model: string | undefined): string[] {
  return ['-p', '--mode', 'json', '--no-session', '--no-tools', ...LEAN_FLAGS, '--thinking', 'off', ...(model && model !== MODEL_ID ? ['--model', model] : [])]
}

export function createPiEngine(options: PiEngineOptions = {}): Engine {
  return new PiEngine(options)
}

export { PiChat } from './chat'
