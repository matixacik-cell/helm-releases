/**
 * One Helm chat on the ChatGPT subscription, with an exclusive app-server
 * checkout while it works. Helm starts turns, steers, interrupts, compacts and answers Codex's
 * approval requests; the notifications go through CodexMapper onto the timeline.
 *
 * Access (Helm's switch -> Codex's own policies):
 * - Bypass permissions: approvalPolicy "never", sandbox danger-full-access (like Claude's bypass).
 * - Ask for approval: approvalPolicy "untrusted" (every edit and every command that is not a
 *   known read-only one asks) in Codex's workspace-write sandbox (Mac; Windows has no
 *   sandbox set up, so commands run normally after the card).
 * - Plan mode: read-only sandbox, nothing asks, the answer is the plan.
 *
 * Computer use: the thread gets Helm's helm-computer MCP server (`config.mcp_servers`, on start,
 * resume and fork). Codex does not ask for it; ComputerService asks the user itself and refuses
 * acting in plan mode. Should Codex still ask (`mcpServer/elicitation/request`), Helm says yes for
 * that one server, except in plan mode.
 */
import { MEMORY_SERVER } from '@shared/memory'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { extname } from 'node:path'
import {
  ChatBusyError,
  REPLY_GUIDE,
  type EmitEvent,
  type EngineChat,
  type StartChatOptions,
  type ToolKind,
  type TurnEndReason,
  type UserMessage,
  type TimingMark
} from '@shared/engine'
import { effortName } from '@shared/models'
import { STARTER_NOTE } from '@shared/starter-note'
import { codexPromptParts } from '../prompt-parts'
import { COMPUTER_MCP_SERVER } from '@shared/computer'
import { codexDotServers, MCP_SERVER_NAME } from '../../browser/engine-glue'
import { CHAT_SEARCH_SERVER } from '@shared/chat-search'
import { codexComputerServers } from '../../computer/engine-glue'
import { describeCommand } from '@shared/step-titles'
import type { TokenSpend } from '@shared/token-activity'
import { IS_WIN } from '../../platform'
import { PROGRAM_WAIT_MS, ProgramMissingError, whenProgramThere } from '../program-wait'
import { openAppServer, type CodexProgram } from '../../subscriptions/codex'
import type { RpcChild } from '../../subscriptions/jsonrpc'
import { CodexMapper, codexErrorEvent, fileChangeTitle, plainError, unwrapShell } from './codex-mapper'
import { accountContext, type SubscriptionAttempt } from '../../subscriptions/account-chat'
import { applyUsage, codexLimit, codexUsage, object, quotaTime } from '../../subscriptions/account-usage'
import type { SubscriptionAccountPool } from '../../subscriptions/account-pool'
import { saveGeneratedImage } from './generated-image'
import { handoverTrace, type LiveTrace } from '../../computer/live/timing'
import { codexServerKey, type CodexServer, type CodexServers } from './codex-servers'

export interface CodexLaunch {
  program: CodexProgram
  env: Record<string, string>
  nodeRunner: string
}

export interface CodexChatDeps {
  launch: () => CodexLaunch | null
  servers?: CodexServers
  subscription?: SubscriptionAttempt & { pool: SubscriptionAccountPool }
  recordSpend?: (spend: TokenSpend) => void
  appVersion?: string
  /** One line for Helm's log (turns.log): the real error when an earlier thread could not be opened. */
  log?: (line: string) => void
  /** How long a start keeps looking for a missing Codex (an update swapping it). Default PROGRAM_WAIT_MS. */
  programWaitMs?: number
}

/** Codex is not there (after looking again for a few seconds). */
export const MSG_CODEX_MISSING = 'ChatGPT is not connected: Codex is not installed. Settings > Subscriptions > ChatGPT > Add account.'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])

/** The plan-mode line put before the user's words (Codex has no plan switch Helm can drive). */
export const CODEX_PLAN_PREFIX =
  'Plan mode: do not change any file and do not run commands that change anything. Read what you need, then answer with a short step-by-step plan in markdown. The user approves it before any work starts.\n\n'

/** turn/start `serviceTier` for a message: the Fast tier it asks for, or null (normal speed). */
export function codexServiceTier(message: Pick<UserMessage, 'fast'>): string | null {
  return typeof message.fast === 'string' && message.fast ? message.fast : null
}

interface Pending {
  resolve: (allow: boolean) => void
  kind: 'command' | 'file'
}

interface CompactTurn {
  boundary: boolean
  completed?: boolean
  tokensAfter?: number
}

export class CodexChat implements EngineChat {
  readonly chatId: string
  private rpc: RpcChild | undefined
  private server?: CodexServer
  private loadedThread?: string
  private ownsProcessWork = false
  private starting: Promise<void> | undefined
  private threadId: string | undefined
  private readonly mapper: CodexMapper
  private turn: {
    id?: string
    done: (reason: TurnEndReason) => void
    ended: Promise<TurnEndReason>
    plan: boolean
    compact?: CompactTurn
    compacted?: boolean
    parentEnd?: Record<string, unknown>
    liveTrace?: LiveTrace
  } | undefined
  private pending = new Map<string, Pending>()
  /** File paths and titles for approval cards while their edits are in flight. */
  private readonly fileApprovals = new Map<string, ReturnType<typeof fileChangeTitle>>()
  private disposed = false
  private readonly model: string | undefined
  /** The earlier thread could not be opened: the next message carries the visible conversation. */
  private carry = false
  private forked = false
  private stopping = false
  private lostServer = false
  private planLimit = false

  constructor(
    private readonly opts: StartChatOptions,
    private readonly emit: EmitEvent,
    private readonly deps: CodexChatDeps
  ) {
    this.chatId = opts.chatId
    this.model = opts.model?.replace(/^chatgpt\//, '') || undefined
    this.mapper = new CodexMapper({ chatId: opts.chatId, ...(this.model ? { model: this.model } : {}) })
    this.threadId = opts.resumeSessionId
  }

  get sessionId(): string | undefined {
    return this.threadId
  }

  childPid(): number | undefined {
    return this.rpc?.pid
  }

  private developerInstructions(): string {
    if (this.opts.browser?.dot) return [this.opts.instructions, REPLY_GUIDE].join('\n\n')
    const role = this.opts.reader
    return [
      this.opts.instructions ?? STARTER_NOTE,
      ...codexPromptParts({ role, computer: this.computerOn(), computerOff: this.opts.computerOff,
        ...(this.opts.effort ? { effort: { level: effortName('cli', this.opts.effort, this.opts.model) ?? null } } : {}) }).map((p) => p.text)
    ].join('\n\n')
  }

  private policies(plan: boolean): { approvalPolicy: string; sandbox: string; sandboxPolicy: Record<string, unknown> } {
    if (this.opts.pilotOnly || this.opts.browser?.dot) return { approvalPolicy: 'never', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } }
    if (plan || this.opts.reader) return { approvalPolicy: 'never', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: true } }
    if (this.opts.access === 'ask') {
      if (IS_WIN) return { approvalPolicy: 'untrusted', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } }
      return {
        approvalPolicy: 'untrusted',
        sandbox: 'workspace-write',
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
      }
    }
    return { approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } }
  }

  /** Computer use is on for this chat (Settings on, this computer can, not a chat that only reads). */
  private computerOn(): boolean {
    return !!this.opts.computer && !this.opts.reader
  }

  private threadParams(): Record<string, unknown> {
    const p = this.policies(false)
    const dot = this.opts.browser?.dot
    const servers = dot
      ? codexDotServers(this.opts.browser, this.chatId)
      : this.computerOn() ? codexComputerServers(this.opts.computer, this.chatId) : {}
    const memory = this.opts.memory
    if (memory && !this.opts.pilotOnly) Object.assign(servers, {
      [MEMORY_SERVER]: { url: memory.url, http_headers: memory.headers, default_tools_approval_mode: 'approve' }
    })
    const search = this.opts.chatSearch
    if (search && !dot && !this.opts.pilotOnly) Object.assign(servers, {
      [CHAT_SEARCH_SERVER]: {
        command: search.nodePath, args: [search.script], default_tools_approval_mode: 'approve',
        env: { ELECTRON_RUN_AS_NODE: '1', HELM_CHATS_SOCKET: search.socket, HELM_CHATS_TOKEN: search.token }
      }
    })
    const config: Record<string, unknown> = {
      ...(this.opts.effort ? { model_reasoning_effort: this.opts.effort } : {}),
      ...(Object.keys(servers).length ? { mcp_servers: servers } : {}),
      ...(dot ? { web_search: 'disabled', features: { shell_tool: false, unified_exec: false, apply_patch_freeform: false } }
        : this.opts.backgroundCompact ? { features: { async_compaction: true } } : {})
    }
    return {
      ...(this.model ? { model: this.model } : {}),
      cwd: this.opts.projectDir,
      approvalPolicy: p.approvalPolicy,
      sandbox: p.sandbox,
      developerInstructions: this.developerInstructions(),
      ...(Object.keys(config).length ? { config } : {})
    }
  }

  /** Start the app-server and open (or resume, or fork) the thread. */
  // Live can start the vendor program without creating a conversation
  // or sending a prompt. A real turn takes the open connection, if ready.
  private warming?: Promise<RpcChild | undefined>

  warm(): void {
    if (this.starting || this.warming || this.rpc || this.disposed) return
    this.warming = this.open().then(rpc => {
      if (rpc.alive) this.opts.helperReady?.()
      return rpc
    }).catch(() => undefined)
  }

  private async ensure(): Promise<void> {
    const server = this.server
    if (server) {
      this.deps.servers?.claim(server)
      const launch = this.deps.launch()
      if (!launch || server.key !== codexServerKey(launch, this.opts.projectDir, this.accountKey())) {
        await server.owner.detach(false)
        this.warming = undefined
        server.rpc.kill()
        await server.rpc.exited
      }
    }
    if (this.starting) return this.starting
    this.starting = this.start().catch((e) => {
      this.starting = undefined
      this.rpc?.kill()
      throw e
    })
    return this.starting
  }

  private accountKey(): string | undefined {
    const sub = this.deps.subscription
    return sub && JSON.stringify([sub.id, sub.pool.find(sub.id)?.email])
  }

  private async start(): Promise<void> {
    // An update may be swapping Codex right now: look again, quietly, for a few seconds (Stop ends it).
    const ready = await this.warming
    this.warming = undefined
    if (this.disposed || this.stopping) {
      ready?.kill()
      throw new Error('Chat closed')
    }
    const rpc = ready?.alive ? ready : (await whenProgramThere(() => this.open(), {
      waitMs: this.deps.programWaitMs ?? PROGRAM_WAIT_MS,
      still: () => !this.disposed && !this.stopping
    }))!
    if (this.disposed || this.stopping) {
      rpc.kill()
      throw new Error('Chat closed')
    }
    this.rpc = rpc
    const params = this.threadParams()
    let res: { thread?: { id?: string } }
    // The cut applies once: a restart after that resumes the forked thread itself.
    const cut = this.forked ? undefined : this.opts.resumeAt
    const resumeId = this.threadId ?? this.opts.resumeSessionId
    try {
      if (resumeId && cut) {
        res = await rpc.request('thread/fork', { threadId: resumeId, ...(cut.after ? { lastTurnId: cut.after } : {}), ...params }, 60_000)
        this.forked = true
      } else if (resumeId) {
        // By id only: Codex finds the thread in its sessions folder (account-files.ts copies it there).
        // Never `path`: Codex 0.173 refuses it without the experimental API ("thread/resume.path requires
        // experimentalApi capability"), which killed every resumed ChatGPT chat.
        res = await rpc.request('thread/resume', { threadId: resumeId, ...params, excludeTurns: true }, 60_000)
      } else {
        res = await rpc.request('thread/start', params, 60_000)
      }
    } catch (e) {
      if (!resumeId || !rpc.alive || this.stopping || this.disposed) throw e
      // Never a dead chat. Helm only ever hands Codex its own thread of this chat (renderer lib/handoff.ts);
      // when Codex cannot open it (deleted, another computer, another account), a fresh thread hears the
      // visible conversation with the next message (accountContext). The real why goes to the log.
      const why = `chat=${this.chatId} codex ${cut ? 'thread/fork' : 'thread/resume'} ${resumeId} failed, started fresh: ${e instanceof Error ? e.message : String(e)}`
      if (this.deps.log) this.deps.log(why)
      else console.warn(why)
      this.carry = true
      res = await rpc.request('thread/start', params, 60_000)
    }
    if (this.stopping || this.disposed || !rpc.alive) throw new Error('Codex closed while opening the conversation.')
    const id = res.thread?.id
    if (!id) throw new Error('Codex did not open a conversation.')
    this.loadedThread = id
    if (this.deps.subscription?.strictResume && resumeId && !cut && !this.carry && id !== resumeId) throw new Error('Codex returned a different conversation.')
    if (id !== resumeId) this.emit({ type: 'session', chatId: this.chatId, sessionId: id })
    this.threadId = id
    this.deps.subscription?.opened?.()
  }

  /** Find Codex afresh and start its app-server (a ProgramMissingError when it is not there). */
  private async open(): Promise<RpcChild> {
    const launch = this.deps.launch()
    if (!launch) throw new ProgramMissingError(MSG_CODEX_MISSING)
    const cwd = existsSync(this.opts.projectDir) ? this.opts.projectDir : undefined
    const servers = this.deps.servers
    if (servers && cwd && !this.opts.dot && !this.opts.reader && !this.opts.pilotOnly && !this.opts.resumeAt) {
      let detached = false
      const server = await servers.open(launch, codexServerKey(launch, cwd, this.accountKey()), cwd, this.deps.appVersion, {
        onNotification: (m, p) => { if (!detached) this.onNotification(m, p) },
        onRequest: (m, p) => {
          if (detached) throw new Error('The Codex conversation changed.')
          return this.onRequest(m, p)
        },
        onExit: (_code, tail) => { if (!detached) this.onExit(tail) },
        detach: async (unsubscribe = true) => {
          detached = true
          const threadId = this.loadedThread
          this.rpc = undefined
          this.server = undefined
          this.starting = undefined
          this.loadedThread = undefined
          if (threadId && unsubscribe) {
            const result = await server.rpc.request<{ status?: string }>('thread/unsubscribe', { threadId }, 2_000)
            if (!['unsubscribed', 'notSubscribed', 'notLoaded'].includes(result.status ?? '')) {
              throw new Error('Codex did not release its previous thread.')
            }
          }
        }
      })
      this.ownsProcessWork = false
      this.server = server
      return server.rpc
    }
    let opening = true
    try {
      return await openAppServer(
        launch.program,
        launch.env,
        launch.nodeRunner,
        {
          ...(cwd ? { cwd } : {}),
          onNotification: (m, p) => this.onNotification(m, p),
          onRequest: (m, p) => this.onRequest(m, p),
          // A program that never started is the next look's business, not the turn's end.
          onExit: (_code, tail, missing) => (opening && missing ? undefined : this.onExit(tail))
        },
        this.deps.appVersion
      )
    } catch (e) {
      throw e instanceof ProgramMissingError ? new ProgramMissingError(MSG_CODEX_MISSING) : e
    } finally {
      opening = false
    }
  }

  private onExit(tail: string): void {
    this.rpc = undefined
    this.server = undefined
    this.loadedThread = undefined
    this.starting = undefined
    this.denyAll()
    if (this.turn && this.stopping) {
      this.turn.done('cancelled')
    } else if (this.turn && !this.disposed) {
      this.lostServer = true
      const last = tail.trim().split(/\r?\n/).filter(Boolean).at(-1)
      const sub = this.deps.subscription
      if (sub && (this.planLimit || codexLimit(last))) sub.limit()
      else this.emit({ type: 'error', chatId: this.chatId, message: last ? plainError(last) : 'Codex stopped unexpectedly. Send your message again to restart it.' })
      this.turn.done('error')
    }
  }

  private onNotification(method: string, params: Record<string, unknown>): void {
    if (this.server && typeof params.threadId === 'string' &&
        params.threadId !== this.loadedThread && !this.mapper.agents.owns(params.threadId)) return
    const child = typeof params.threadId === 'string' && this.threadId && params.threadId !== this.threadId ? params.threadId : undefined
    // Child requests arrive on the same connection. Keep their file names for
    // approval cards even though their individual edits don't get step rows.
    const item = (params.item ?? {}) as Record<string, unknown>
    // A shell may have left a background command, and a native agent can
    // receive later work. Keep their process with this chat while it lives.
    if (method === 'item/started' && ['commandExecution', 'collabAgentToolCall', 'subAgentActivity'].includes(String(item.type))) this.ownsProcessWork = true
    if (this.opts.browser?.dot && (child || item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity')) return
    if (typeof item.id === 'string') {
      const key = this.fileKey(params, item.id)
      if (method === 'item/started' && this.turn && item.type === 'fileChange') this.fileApprovals.set(key, fileChangeTitle(item))
      if (method === 'item/completed') this.fileApprovals.delete(key)
    }
    if (child) {
      if (!this.turn || this.stopping) return
      const { events, spend } = this.mapper.map(method, params, child)
      for (const event of events) this.emit(event)
      if (spend) this.deps.recordSpend?.(spend)
      if (this.turn.parentEnd && !this.mapper.agents.running) this.finishTurn(this.turn.parentEnd)
      return
    }
    const sub = this.deps.subscription
    if (sub && method === 'account/rateLimits/updated') {
      applyUsage(sub.pool, sub.id, codexUsage(params))
      return
    }
    if (sub && method === 'error' && params.willRetry !== true && codexLimit(params.error)) {
      this.planLimit = true
      return
    }
    if (method === 'item/completed') this.keepGeneratedImage(params)
    if (method === 'turn/started') {
      const t = (params.turn ?? {}) as { id?: string }
      if (this.turn && !this.turn.id && t.id) this.turn.id = t.id
      return
    }
    if (method === 'turn/completed') {
      const t = (params.turn ?? {}) as { id?: string; status?: string }
      if (!this.turn || (this.turn.id && t.id && t.id !== this.turn.id)) return
      // A parent can answer without waiting. Keep its change snapshot, Stop
      // and the approval channel alive until the last worker finishes too.
      if (this.mapper.agents.running && !this.stopping) {
        this.turn.parentEnd = params
        for (const id of this.mapper.agents.unconfirmed) void this.checkInteraction(id, params)
        return
      }
      this.finishTurn(params)
      return
    }
    if (method === 'thread/compacted' || (method === 'item/completed' && object(params.item).type === 'contextCompaction')) {
      const turn = this.turn
      if (turn?.compact) turn.compact.boundary = true
      else if (turn && !turn.compacted) {
        turn.compacted = true
        this.emit({ type: 'compacted', chatId: this.chatId })
      }
      return
    }
    this.time(method, params)
    const { events, spend } = this.mapper.map(method, params)
    for (const e of events) {
      const turn = this.turn
      if (turn?.liveTrace && (e.type === 'text-delta' || e.type === 'tool-start')) {
        turn.liveTrace.mark('chat_model_stream', 'brain')
        turn.liveTrace = undefined
      }
      if (e.type === 'usage' && turn?.compact && turn.id && params.turnId === turn.id) {
        turn.compact.tokensAfter = e.usedTokens
      }
      this.emit(e)
    }
    if (spend) this.deps.recordSpend?.(spend)
    if (this.turn?.parentEnd && !this.mapper.agents.running) this.finishTurn(this.turn.parentEnd)
  }

  /** V2 gives a message to an idle agent the same receipt as a follow-up.
   * If the parent ends first, ask for just the thread status, never its history.
   * A real child notification in the meantime takes precedence over this reply. */
  private async checkInteraction(threadId: string, parentEnd: Record<string, unknown>): Promise<void> {
    const rpc = this.rpc
    if (!rpc) return
    const reply = await rpc.request<{ thread: { status: { type: string } } }>(
      'thread/read', { threadId, includeTurns: false }, 10_000
    ).catch(() => undefined)
    if (this.turn?.parentEnd !== parentEnd || this.stopping || this.rpc !== rpc) return
    // A server without status reads still sends turn/started for an actual job.
    for (const e of this.mapper.agents.confirmInteraction(threadId, reply?.thread?.status?.type === 'active')) this.emit(e)
    if (!this.mapper.agents.running) this.finishTurn(parentEnd)
  }

  private timing(mark: TimingMark): void {
    this.emit({ type: 'activity', chatId: this.chatId, activity: { kind: 'timing', ...mark } })
  }

  /** Codex's thinking and token counts, for the timing log (its own turn only, never a subagent's). */
  private time(method: string, params: Record<string, unknown>): void {
    if (!this.turn || (typeof params.threadId === 'string' && params.threadId !== this.threadId)) return
    if ((method === 'item/started' || method === 'item/completed') && object(params.item).type === 'reasoning') {
      this.timing({ mark: 'thinking', open: method === 'item/started' })
    } else if (method === 'thread/tokenUsage/updated') {
      const last = object(object(params.tokenUsage).last)
      if (typeof last.outputTokens !== 'number') return
      this.timing({ mark: 'tokens', reply: String(++this.reply), output: last.outputTokens, ...(typeof last.reasoningOutputTokens === 'number' ? { thinking: last.reasoningOutputTokens } : {}) })
    }
  }
  private reply = 0

  private finishTurn(params: Record<string, unknown>): void {
    if (!this.turn) return
    const sub = this.deps.subscription
    const t = (params.turn ?? {}) as { id?: string; status?: string }
    this.turn.parentEnd = undefined
    if (sub && (codexLimit(object(t).error) || (this.planLimit && t.status === 'failed'))) {
      sub.limit(quotaTime(object(object(t).error).resetsAt))
      this.turn.done('error')
      return
    }
    const end = this.mapper.turnEnd(params)
    for (const e of end.events) this.emit(e)
    if (this.turn.compact) {
      this.turn.compact.completed = end.reason === 'complete'
      return this.turn.done(end.reason)
    }
    if (end.reason === 'complete' && this.turn.plan) {
      const text = this.mapper.planText || this.mapper.lastMessage?.text || ''
      if (text) this.emit({ type: 'plan', chatId: this.chatId, text, ...(this.mapper.lastMessage && !this.mapper.planText ? { messageId: this.mapper.lastMessage.id } : {}) })
    }
    if (t.id && end.reason !== 'error') this.emit({ type: 'turn-mark', chatId: this.chatId, mark: { after: t.id } })
    this.turn.done(end.reason)
  }

  private fileKey(params: Record<string, unknown>, id: string): string {
    return `${String(params.threadId ?? this.threadId ?? '')}:${id}`
  }

  private async onRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    const legacy = method === 'execCommandApproval' || method === 'applyPatchApproval'
    if (this.server && (!this.turn || typeof params.threadId !== 'string' ||
        (params.threadId !== this.loadedThread && !this.mapper.agents.owns(params.threadId)))) {
      if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null }
      return { decision: legacy ? 'denied' : 'decline' }
    }
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval' || legacy) {
      if (!this.turn || this.turn.plan || this.opts.reader || this.stopping || this.disposed) {
        return { decision: legacy ? 'denied' : 'decline' }
      }
      // Bypass permissions: nothing waits for a card, whatever the program asks. A Hero and the pilot keep their own gates.
      if (this.opts.access === 'full' && !this.opts.browser?.dot && !this.opts.pilotOnly) return { decision: legacy ? 'approved' : 'accept' }
      const isFile = method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval'
      const itemId = typeof params.itemId === 'string' ? params.itemId : typeof params.callId === 'string' ? params.callId : undefined
      // The app-server can reuse its RPC id after a restart. Helm saves this card in the chat.
      const requestId = `codex-${randomUUID()}`
      let kind: ToolKind = isFile ? 'edit' : 'bash'
      let title: string
      let detail: string | undefined
      if (isFile) {
        const f = (itemId && this.fileApprovals.get(this.fileKey(params, itemId))) || fileChangeTitle({})
        kind = f.kind
        title = f.title
        detail = f.detail ?? (typeof params.reason === 'string' ? params.reason : undefined)
      } else {
        const raw = Array.isArray(params.command) ? (params.command as string[]).join(' ') : String(params.command ?? '')
        const cmd = unwrapShell(raw)
        title = describeCommand(cmd).title
        detail = cmd + (typeof params.reason === 'string' && params.reason ? `\n\n${params.reason}` : '')
      }
      const allow = await new Promise<boolean>((resolve) => {
        this.pending.set(requestId, { resolve, kind: isFile ? 'file' : 'command' })
        this.emit({ type: 'approval-request', chatId: this.chatId, requestId, kind, title, ...(detail ? { detail } : {}), ...(itemId ? { toolId: itemId } : {}) })
      })
      if (legacy) return { decision: allow ? 'approved' : 'denied' }
      return { decision: allow ? 'accept' : 'decline' }
    }
    if (method === 'item/permissions/requestApproval') {
      // Wider sandbox rights mid-turn: Helm's switch already decided; refuse anything extra.
      throw new Error('Tinihero keeps this chat at the access the user picked.')
    }
    if (method === 'mcpServer/elicitation/request') {
      // Codex asking before a call of Helm's computer tool: yes, unless the turn only plans.
      // ComputerService asks the user itself where the chat's access says so, so there is no card here.
      const ok = (params.serverName === CHAT_SEARCH_SERVER && !!this.opts.chatSearch) || (params.serverName === MEMORY_SERVER && !!this.opts.memory) || !this.turn?.plan && ((params.serverName === COMPUTER_MCP_SERVER && this.computerOn()) || (params.serverName === MCP_SERVER_NAME && !!this.opts.browser?.dot))
      return ok ? { action: 'accept', content: {}, _meta: null } : { action: 'decline', content: null, _meta: null }
    }
    throw new Error(`Tinihero does not support ${method}.`)
  }

  /** Inline image bytes (`result`, no `savedPath`) become a file in the chat folder. */
  private keepGeneratedImage(params: Record<string, unknown>): void {
    const item = params.item as Record<string, unknown> | undefined
    if (!item || item.type !== 'imageGeneration') return
    if (typeof item.savedPath === 'string' && item.savedPath.trim()) return
    if (typeof item.result !== 'string' || !item.result.trim()) return
    const path = saveGeneratedImage(this.opts.projectDir, String(item.id ?? 'image'), item.result)
    if (path) item.savedPath = path
  }

  private denyAll(): void {
    for (const [requestId, p] of this.pending) {
      p.resolve(false)
      this.emit({ type: 'approval-done', chatId: this.chatId, requestId, allowed: false })
    }
    this.pending.clear()
  }

  private input(message: UserMessage, plan: boolean): Record<string, unknown>[] {
    const files = message.attachments ?? []
    const images = files.filter((f) => IMAGE_EXT.has(extname(f).toLowerCase()))
    const others = files.filter((f) => !images.includes(f))
    let text = message.memoryBlock ? message.memoryBlock + '\n\n' + message.text : message.text
    if (others.length) text += `\n\nAttached files:\n${others.map((f) => `- ${f}`).join('\n')}`
    if (plan) text = CODEX_PLAN_PREFIX + text
    return [{ type: 'text', text, text_elements: [] }, ...images.map((path) => ({ type: 'localImage', path }))]
  }

  async send(message: UserMessage): Promise<void> {
    if (this.turn) throw new ChatBusyError(this.chatId)
    this.stopping = false
    this.lostServer = false
    const plan = !!message.plan
    this.planLimit = false
    let finish!: (reason: TurnEndReason) => void
    const done = new Promise<TurnEndReason>((r) => (finish = r))
    const trace = handoverTrace(message)
    this.turn = { done: finish, ended: done, plan, liveTrace: trace }
    this.mapper.beginTurn()
    try {
      await this.ensure()
      if (this.stopping || this.disposed || !this.rpc?.alive) throw new Error('Codex closed before the turn started.')
      trace?.mark('chat_process_ready', 'brain')
      let input = message
      if (this.carry) {
        this.carry = false
        const carried = accountContext(this.deps.subscription?.original ?? message)
        if (carried) input = carried
        else this.emit({ type: 'error', chatId: this.chatId, message: "Couldn't find the earlier ChatGPT conversation, so this one starts fresh." })
      }
      const p = this.policies(plan)
      const request = this.rpc!.request<{ turn?: { id?: string } }>(
        'turn/start',
        {
          threadId: this.threadId,
          input: this.input(input, plan),
          approvalPolicy: p.approvalPolicy,
          sandboxPolicy: p.sandboxPolicy,
          ...(this.model ? { model: this.model } : {}),
          ...(this.opts.effort ? { effort: this.opts.effort } : {}),
          // The Fast switch, every turn: a tier id, or null = back to normal speed.
          serviceTier: codexServiceTier(message)
        },
        60_000
      )
      trace?.mark('chat_message_sent', 'brain')
      this.timing({ mark: 'request', ...(this.opts.effort ? { level: this.opts.effort } : {}) })
      const res = await request
      if (this.turn && !this.turn.id && res.turn?.id) this.turn.id = res.turn.id
    } catch (e) {
      // The user's Stop ended the wait for a missing Codex: the turn already ended as cancelled, no error on top.
      if (this.turn && (this.stopping || this.disposed)) this.turn.done('cancelled')
      else if (this.turn && !this.lostServer) {
        const sub = this.deps.subscription
        const data = object(object(e).data)
        if (sub && (codexLimit(e) || codexLimit(data))) sub.limit(quotaTime(data.resetsAt))
        else this.emit(codexErrorEvent(this.chatId, e, 'Codex could not start the turn.'))
        this.turn.done('error')
      }
    }
    const reason = await done
    for (const event of this.mapper.agents.stop(reason === 'cancelled')) this.emit(event)
    this.turn = undefined
    this.fileApprovals.clear()
    this.parkServer(reason)
    this.emit({ type: 'turn-done', chatId: this.chatId, reason })
  }

  async steer(message: UserMessage, steerId: string): Promise<boolean> {
    const t = this.turn
    if (!t?.id || !this.rpc?.alive || !this.threadId || t.compact) return false
    try {
      await this.rpc.request('turn/steer', { threadId: this.threadId, input: this.input(message, false), expectedTurnId: t.id }, 20_000)
      this.emit({ type: 'steered', chatId: this.chatId, steerId })
      return true
    } catch {
      return false
    }
  }

  async respond(requestId: string, allow: boolean): Promise<void> {
    const p = this.pending.get(requestId)
    if (!p) return
    this.pending.delete(requestId)
    p.resolve(allow)
    this.emit({ type: 'approval-done', chatId: this.chatId, requestId, allowed: allow })
  }

  async denyPending(reason: string): Promise<number> {
    void reason
    const n = this.pending.size
    this.denyAll()
    return n
  }

  async compact(): Promise<void> {
    if (this.turn) throw new ChatBusyError(this.chatId)
    this.stopping = false
    this.lostServer = false
    let finish!: (reason: TurnEndReason) => void
    const done = new Promise<TurnEndReason>((r) => (finish = r))
    const compact: CompactTurn = { boundary: false }
    this.turn = { done: finish, ended: done, plan: false, compact }
    this.mapper.beginTurn()
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      if (!this.threadId) {
        this.emit({ type: 'error', chatId: this.chatId, message: 'Nothing to compress yet.' })
        this.turn.done('complete')
      } else {
        await this.ensure()
        if (this.stopping || this.disposed || !this.rpc?.alive) throw new Error('Codex closed before compression started.')
        await this.rpc!.request('thread/compact/start', { threadId: this.threadId }, 60_000)
        // Codex runs compaction as a turn: turn/completed (or the process ending) finishes it.
        timeout = setTimeout(() => finish('complete'), 5 * 60_000)
        timeout.unref?.()
      }
    } catch (e) {
      if (this.stopping || this.disposed) this.turn?.done('cancelled')
      else if (!this.lostServer) {
        this.emit({ type: 'error', chatId: this.chatId, message: plainError(e instanceof Error ? e.message : String(e)) })
        this.turn?.done('error')
      }
    }
    const reason = await done
    clearTimeout(timeout)
    this.turn = undefined
    this.fileApprovals.clear()
    if (compact.completed) this.parkServer(reason)
    if (compact.boundary) {
      this.emit({
        type: 'compacted',
        chatId: this.chatId,
        ...(compact.tokensAfter !== undefined ? { tokensAfter: compact.tokensAfter } : {})
      })
    }
    this.emit({ type: 'turn-done', chatId: this.chatId, reason })
  }

  async cancel(): Promise<void> {
    const t = this.turn
    if (!t) return
    this.stopping = true
    this.denyAll()
    if (this.mapper.agents.running && this.rpc?.alive) {
      // Interrupting the parent alone can leave a worker running, even after
      // the parent has already answered. This server belongs to one chat.
      const rpc = this.rpc
      rpc.kill()
      await rpc.exited
      if (this.turn === t) t.done('cancelled')
      return
    }
    if (t.id && this.rpc?.alive && this.threadId) {
      try {
        await this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId: t.id }, 10_000)
      } catch {
        // falls through to the hard stop
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 8_000) })
      const quiet = await Promise.race([t.ended.then(() => true), timeout])
      clearTimeout(timer)
      if (quiet) return
    }
    // No answer: stop the program (the next message starts it again on the same thread).
    const rpc = this.rpc
    rpc?.kill()
    if (rpc) await rpc.exited
    if (this.turn === t) t.done('cancelled')
  }

  async dispose(): Promise<void> {
    this.disposed = true
    // A closing process is still alive until its exit event. Remove it from
    // circulation before another chat can claim it.
    if (this.server) this.deps.servers?.claim(this.server)
    this.denyAll()
    this.turn?.done('cancelled')
    const rpc = this.rpc ?? await this.warming
    this.warming = undefined
    rpc?.kill()
    this.rpc = undefined
    if (this.deps.subscription && rpc) await rpc.exited
  }

  private parkServer(reason: TurnEndReason): void {
    if (reason === 'complete' && this.server && !this.ownsProcessWork && !this.disposed && !this.pending.size) {
      this.deps.servers?.park(this.server)
    }
  }
}
