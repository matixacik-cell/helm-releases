/**
 * Claude engine entry point. OWNED BY THE CLAUDE BUILDER. See README.md here.
 *
 * Drives the OFFICIAL Claude Code CLI (`/opt/homebrew/bin/claude`) on the user's
 * Max login: one long-lived stream-json process per chat (see chat.ts).
 * Never an API key, never the Agent SDK.
 */
import { randomUUID } from 'node:crypto'
import type { EmitEvent, Engine, EngineChat, EngineHealth, OneShotRequest, StartChatOptions } from '@shared/engine'
import type { TokenSpend } from '@shared/token-activity'
import { ClaudeChat, type ClaudeChatConfig, type ClaudeRuntime } from './chat'
import { checkClaudeHealth, type RunAuthStatus } from './health'
import { launchCommand, runQuiet, runWithInput } from '../../platform'
import { buildChildEnv, DEFAULT_CLAUDE_PATH } from './launch'
import { SubscriptionChat } from '../../subscriptions/account-chat'
import type { SubscriptionService } from '../../subscriptions/service'
import { spawnClaude, type SpawnFn } from './process'

export interface ClaudeEngineOptions {
  /** One-shots leave no transcript, so they report their tokens here (Profile's grid). */
  recordSpend?: (spend: TokenSpend) => void
  /** Path of the claude binary. Default /opt/homebrew/bin/claude (or HELM_CLAUDE_PATH). */
  claudePath?: string
  /** Swap the process spawner (tests use a fake child). */
  spawn?: SpawnFn
  /** Environment the child env is filtered from. Default process.env. */
  sourceEnv?: NodeJS.ProcessEnv
  interruptTimeoutMs?: number
  stopGraceMs?: number
  exitFlushMs?: number
  /** Swap the `claude auth status` runner (tests). */
  runAuthStatus?: RunAuthStatus
  /** Swap the "is the binary there" check (tests). */
  isExecutable?: (path: string) => Promise<boolean>
  /** The real app: where Claude is found and how it signs in (see ClaudeRuntime). */
  runtime?: () => ClaudeRuntime
  subscriptions?: SubscriptionService
  /** How long a turn keeps looking for a missing Claude Code (an update swapping it). Default 15 s (tests: 0 or a few ms). */
  programWaitMs?: number
}

export class ClaudeEngine implements Engine {
  readonly brain = 'claude' as const
  readonly warms = true
  private readonly config: ClaudeChatConfig

  constructor(private readonly options: ClaudeEngineOptions = {}) {
    const sourceEnv = options.sourceEnv ?? process.env
    this.config = {
      claudePath: options.claudePath ?? sourceEnv.HELM_CLAUDE_PATH ?? DEFAULT_CLAUDE_PATH,
      spawn: options.spawn ?? spawnClaude,
      sourceEnv,
      interruptTimeoutMs: options.interruptTimeoutMs ?? 5_000,
      stopGraceMs: options.stopGraceMs ?? 3_000,
      exitFlushMs: options.exitFlushMs ?? 300,
      ...(options.runtime ? { runtime: options.runtime } : {}),
      ...(options.programWaitMs !== undefined ? { programWaitMs: options.programWaitMs } : {}),
      ...(sourceEnv.HELM_CLAUDE_MODEL ? { forceModel: sourceEnv.HELM_CLAUDE_MODEL } : {})
    }
  }

  async health(): Promise<EngineHealth> {
    const rt = this.options.runtime?.()
    if (rt) {
      const checkedAt = Date.now()
      if (!rt.launcher) return { ok: false, detail: 'Claude Code is not installed. Settings > Subscriptions shows how to get it.', checkedAt }
      // The user's own Anthropic key: nothing to ask the CLI (its login is not used).
      if (rt.apiKey) return { ok: true, checkedAt }
      if (this.options.subscriptions) {
        const { pool } = this.options.subscriptions
        await this.options.subscriptions.prepareAccounts('claude')
        return pool.eligible('claude').length
          ? { ok: true, checkedAt }
          : { ok: false, checkedAt, detail: 'No Claude subscription is enabled. Settings > Subscriptions.' }
      }
      const env = buildChildEnv(this.config.sourceEnv, undefined, { gitBash: rt.gitBash ?? null })
      const l = launchCommand(rt.launcher, ['auth', 'status', '--json'], rt.nodePath)
      return checkClaudeHealth(
        rt.launcher.path,
        { ...env, ...l.env },
        async () => {
          const r = await runQuiet(l.command, l.args, { env: { ...env, ...l.env }, timeoutMs: 15_000 })
          return { stdout: r.stdout, failed: r.failed }
        },
        async () => true
      )
    }
    return checkClaudeHealth(
      this.config.claudePath,
      buildChildEnv(this.config.sourceEnv),
      this.options.runAuthStatus,
      this.options.isExecutable
    )
  }

  async startChat(opts: StartChatOptions, emit: EmitEvent): Promise<EngineChat> {
    // The process starts lazily on the first send (nothing is sent to Claude before that).
    const service = this.options.subscriptions
    if (service && this.options.runtime && (opts.liveMode || !this.options.runtime().apiKey)) {
      return new SubscriptionChat(opts, emit, service, 'claude', opts.model, (next, events, attempt) => new ClaudeChat(next, events, {
        ...this.config,
        runtime: () => {
          const { apiKey: _key, ...runtime } = this.options.runtime!()
          return { ...runtime, configDir: service.claudeConfig(attempt.id) }
        },
        subscription: { ...attempt, pool: service.pool }
      }))
    }
    return new ClaudeChat(opts, emit, this.config)
  }

  /**
   * One cheap question (the task monitor's recap): haiku (or HELM_CLAUDE_MODEL), no
   * tools, no MCP, none of the user's settings, no session saved. The prompt goes on stdin.
   * Verified on 2.1.319: `--tools ''` = no tools; `--no-session-persistence` keeps nothing.
   */
  async oneShot(req: OneShotRequest): Promise<string> {
    const model = this.config.forceModel ?? req.model ?? (req.purpose === 'live' ? 'sonnet' : 'haiku')
    const args = oneShotArgs(model)
    const rt = this.options.runtime?.()
    const service = this.options.subscriptions
    const apiKey = req.purpose === 'title' || req.purpose === 'live' ? undefined : rt?.apiKey
    let account: string | undefined
    if (service && rt && !apiKey) {
      await service.prepareAccounts('claude')
      const row = service.pool.next('claude')
      if (!row) throw new Error(service.pool.unavailable('claude'))
      account = row.id
    }
    const env = buildChildEnv(this.config.sourceEnv, undefined, rt ? { ...(apiKey ? { apiKey } : {}), gitBash: rt.gitBash ?? null } : {})
    const config = account && service?.claudeConfig(account)
    if (config) env.CLAUDE_CONFIG_DIR = config
    let command = this.config.claudePath
    let argv = args
    if (rt) {
      if (!rt.launcher) throw new Error('Claude Code is not installed.')
      const l = launchCommand(rt.launcher, args, rt.nodePath)
      command = l.command
      argv = l.args
      Object.assign(env, l.env)
    }
    const out = await runWithInput(command, argv, { env, cwd: req.cwd, input: req.prompt, timeoutMs: req.timeoutMs ?? 90_000 })
    const { text, spend } = readClaudeOneShot(out, model)
    if (spend) this.options.recordSpend?.(spend)
    if (!text) throw new Error('Claude gave no answer.')
    return text
  }
}

/** The answer and its token numbers from a one-shot's JSON result (`--no-session-persistence`: no transcript). */
export function readClaudeOneShot(out: string, model: string, now = Date.now()): { text: string; spend: TokenSpend | null } {
  let r: Record<string, unknown>
  try {
    const parsed = JSON.parse(out) as unknown
    // One result object; a verbose CLI prints an array whose last result is the answer.
    r = (Array.isArray(parsed) ? ((parsed as Record<string, unknown>[]).filter((e) => e?.type === 'result').at(-1) ?? {}) : parsed) as Record<string, unknown>
  } catch {
    return { text: out.trim(), spend: null }
  }
  const text = typeof r.result === 'string' ? r.result.trim() : ''
  if (r.is_error === true) throw new Error(text || 'Claude gave no answer.')
  const u = (r.usage ?? {}) as Record<string, unknown>
  const count = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0)
  const input = count(u.input_tokens)
  const cacheWrite = count(u.cache_creation_input_tokens)
  const output = count(u.output_tokens)
  if (input + cacheWrite + output <= 0) return { text, spend: null }
  const used = Object.keys((r.modelUsage ?? {}) as object)[0] ?? model
  return { text, spend: { key: `o:${randomUUID()}`, at: now, model: used, input, cacheWrite, output } }
}

/** Flags of a one-shot question (see ClaudeEngine.oneShot). */
export function oneShotArgs(model: string): string[] {
  return [
    '-p',
    '--model',
    model,
    '--output-format',
    'json',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--tools',
    ''
  ]
}

export function createClaudeEngine(options?: ClaudeEngineOptions): Engine {
  return new ClaudeEngine(options)
}
