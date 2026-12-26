/**
 * Brain 'cli': the user's subscriptions on the vendors' official programs.
 * Model ids are `<subscription>/<model>`; each subscription has its own chat class.
 * ChatGPT on OpenAI's Codex (`codex app-server`); Google AI on Google's Antigravity CLI,
 * GitHub Copilot on Copilot CLI and Kimi on Kimi Code CLI, all three over ACP. See src/shared/subscriptions.ts.
 */
import type { EmitEvent, Engine, EngineChat, EngineHealth, OneShotRequest, StartChatOptions } from '@shared/engine'
import { planChatsOnly } from '@shared/api-key-providers'
import { DOT_NAME } from '@shared/edition'
import { MODELS } from '@shared/models'
import { planOf } from '@shared/providers'
import { SUBSCRIPTIONS, parseSubscriptionModel, subscriptionInfo, type SubscriptionId, type SubscriptionState } from '@shared/subscriptions'
import type { TokenSpend } from '@shared/token-activity'
import { SubscriptionChat } from '../../subscriptions/account-chat'
import type { SubscriptionService } from '../../subscriptions/service'
import { openAppServer } from '../../subscriptions/codex'
import { CodexChat, type CodexLaunch } from './codex-chat'
import { CodexServers } from './codex-servers'
import { AcpChat, type AcpLaunch } from './acp-chat'
import { AcpMapper } from './acp-mapper'
import { acpEffortChoice, acpModelOption, openAcp, type AcpSubscription } from '../../subscriptions/acp'

export interface CliEngineOptions {
  /** Codex's launcher + env (null = not installed). */
  codex: () => CodexLaunch | null
  /** Antigravity CLI / Copilot CLI / Kimi Code CLI launchers (null = not installed). */
  acp?: (id: AcpSubscription) => AcpLaunch | null
  /** The subscription's last known state (fresh = ask the program again). */
  state: (id: SubscriptionId, fresh?: boolean) => Promise<SubscriptionState>
  subscriptions?: SubscriptionService
  recordSpend?: (spend: TokenSpend) => void
  appVersion?: string
  /** One line for Helm's log (turns.log): a conversation that had to start over, and the program's real words. */
  log?: (line: string) => void
}

export class CliEngine implements Engine {
  readonly brain = 'cli' as const
  readonly warms = true
  private readonly codexServers = new CodexServers()

  constructor(private readonly o: CliEngineOptions) {}

  dispose(): Promise<void> { return this.codexServers.dispose() }

  async health(): Promise<EngineHealth> {
    const checkedAt = Date.now()
    const models: NonNullable<EngineHealth['models']> = {}
    let anyOk = false
    for (const info of SUBSCRIPTIONS) {
      if (!info.available) continue
      const st = await this.o.state(info.id)
      const ok = st.installed && st.connected
      anyOk ||= ok
      const detail = !st.installed
        ? `${info.program} is not installed. Settings > Subscriptions > ${info.label}.`
        : !st.connected
          ? (st.problem ?? `${info.label} is not connected. Settings > Subscriptions > ${info.label}.`)
          : undefined
      for (const m of MODELS.cli.models) if (parseSubscriptionModel(m.id)?.sub === info.id) models[m.id] = { ok, ...(detail ? { detail } : {}) }
    }
    return anyOk ? { ok: true, checkedAt, models } : { ok: false, detail: 'No subscription is connected. Settings > Subscriptions.', checkedAt, models }
  }

  async startChat(opts: StartChatOptions, emit: EmitEvent): Promise<EngineChat> {
    const p = parseSubscriptionModel(opts.model ?? MODELS.cli.defaultModel)
    const service = this.o.subscriptions
    if (p?.sub === 'gemini' && service) {
      return new SubscriptionChat(opts, emit, service, 'gemini', p.model, (next, events, attempt) =>
        new AcpChat(next, events, () => service.acpLaunch('gemini', attempt.id), attempt))
    }
    const own = planOf(opts.model)
    if (own && (opts.dot || opts.reader || opts.pilotOnly || opts.liveMode)) {
      throw new Error(`${planChatsOnly(own)} ${opts.dot ? `Choose another model for this ${DOT_NAME.Dot}.` : 'Choose another model here.'}`)
    }
    if (p?.sub === 'gemini' || p?.sub === 'copilot' || p?.sub === 'kimi') {
      const sub = p.sub
      return new AcpChat(opts, emit, () => this.o.acp?.(sub) ?? null)
    }
    if (p?.sub !== 'chatgpt') throw new Error(`${subscriptionInfo(p?.sub)?.label ?? 'That subscription'} is not supported yet.`)
    const deps = {
      launch: this.o.codex,
      servers: this.codexServers,
      ...(this.o.recordSpend ? { recordSpend: this.o.recordSpend } : {}),
      ...(this.o.appVersion ? { appVersion: this.o.appVersion } : {}),
      ...(this.o.log ? { log: this.o.log } : {})
    }
    if (service) {
      return new SubscriptionChat(opts, emit, service, 'chatgpt', p.model, (next, events, attempt) =>
        new CodexChat(next, events, { ...deps, launch: () => service.codexLaunch(attempt.id), subscription: { ...attempt, pool: service.pool } }))
    }
    return new CodexChat(opts, emit, deps)
  }

  /**
   * One cheap question (the task monitor's recap): an ephemeral Codex thread, read-only,
   * nothing asks, the chat's model at low effort.
   */
  async oneShot(req: OneShotRequest): Promise<string> {
    const sub = parseSubscriptionModel(req.model)?.sub
    const own = planOf(req.model)
    if (own) throw new Error(planChatsOnly(own))
    if (sub === 'gemini' || sub === 'copilot') return this.acpOneShot(sub, req)
    const service = this.o.subscriptions
    const modelId = parseSubscriptionModel(req.model)?.model
    if (service) await service.prepareAccounts('chatgpt')
    const row = service?.pool.next('chatgpt', modelId)
    if (service && !row) throw new Error(service.pool.unavailable('chatgpt', modelId))
    const launch = row && service ? service.codexLaunch(row.id) : this.o.codex()
    if (!launch) throw new Error('ChatGPT is not connected.')
    const p = parseSubscriptionModel(req.model)
    const model = p?.sub === 'chatgpt' ? p.model : undefined
    let text = ''
    let finish!: (err?: Error) => void
    const done = new Promise<void>((resolve, reject) => (finish = (err) => (err ? reject(err) : resolve())))
    const rpc = await openAppServer(launch.program, launch.env, launch.nodeRunner, {
      cwd: req.cwd,
      onNotification: (m, params) => {
        if (m === 'item/completed') {
          const item = params.item as { type?: string; text?: string }
          if (item?.type === 'agentMessage' && item.text) text = item.text
        }
        if (m === 'turn/completed') {
          const t = params.turn as { status?: string; error?: { message?: string } }
          finish(t?.status === 'failed' ? new Error(t.error?.message ?? 'ChatGPT gave no answer.') : undefined)
        }
      },
      onRequest: () => ({ decision: 'decline' }),
      onExit: () => finish(new Error('Codex stopped.'))
    })
    const timer = setTimeout(() => finish(new Error('ChatGPT took too long.')), req.timeoutMs ?? 90_000)
    try {
      const t = await rpc.request<{ thread?: { id?: string } }>(
        'thread/start',
        { ...(model ? { model } : {}), cwd: req.cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true },
        30_000
      )
      await rpc.request('turn/start', { threadId: t.thread?.id, input: [{ type: 'text', text: req.prompt, text_elements: [] }], effort: 'low' }, 30_000)
      await done
    } finally {
      clearTimeout(timer)
      rpc.kill()
    }
    if (!text.trim()) throw new Error('ChatGPT gave no answer.')
    return text.trim()
  }

  /** The recap on Google AI / Copilot: a fresh session in the scratch folder, every permission answered No. */
  private async acpOneShot(sub: 'gemini' | 'copilot', req: OneShotRequest): Promise<string> {
    const service = sub === 'gemini' ? this.o.subscriptions : undefined
    const modelId = parseSubscriptionModel(req.model)?.model
    if (service) await service.prepareAccounts('gemini')
    const row = service?.pool.next('gemini', modelId)
    if (service && !row) throw new Error(service.pool.unavailable('gemini', modelId))
    const l = service && row ? service.acpLaunch('gemini', row.id) : this.o.acp?.(sub)
    if (!l) throw new Error(`${subscriptionInfo(sub)!.label} is not connected.`)
    const mapper = new AcpMapper('recap')
    mapper.beginTurn()
    const { rpc } = await openAcp(l.def, l.program, l.env, l.nodeRunner, {
      cwd: req.cwd,
      onNotification: (m, p) => {
        if (m === 'session/update') mapper.map((p.update ?? {}) as Record<string, unknown>)
      },
      onRequest: () => ({ outcome: { outcome: 'cancelled' } })
    })
    try {
      const s = await rpc.request<{ sessionId?: string; configOptions?: unknown }>('session/new', { cwd: req.cwd, mcpServers: [] }, 60_000)
      const model = parseSubscriptionModel(req.model)?.model
      const opt = acpModelOption(s)
      if (model && opt) {
        if (opt.choices.some((c) => c.value === model)) await rpc.request('session/set_config_option', { sessionId: s.sessionId, configId: opt.id, value: model }, 20_000).catch(() => undefined)
      } else if (model) await rpc.request('session/set_model', { sessionId: s.sessionId, modelId: model }, 20_000).catch(() => undefined)
      const low = acpEffortChoice(s, 'low')
      if (low) await rpc.request('session/set_config_option', { sessionId: s.sessionId, ...low }, 20_000).catch(() => undefined)
      await rpc.request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: req.prompt }] }, req.timeoutMs ?? 90_000)
      mapper.endTurn()
    } finally {
      rpc.kill()
    }
    const text = mapper.lastMessage?.text.trim()
    if (!text) throw new Error(`${subscriptionInfo(sub)!.label} gave no answer.`)
    return text
  }
}

export function createCliEngine(o: CliEngineOptions): Engine {
  return new CliEngine(o)
}
