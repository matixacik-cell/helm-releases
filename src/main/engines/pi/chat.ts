/**
 * One DeepSeek chat = one long-lived `pi --mode rpc` child process.
 *
 * stdin: one JSON command per line (prompt, abort, get_state).
 * stdout: one JSON event per line, split on LF only (see line-framer.ts),
 * mapped to EngineEvents by PiEventMapper.
 *
 * Guarantees: exactly one `turn-done` per send (also when the child dies
 * mid-turn, or the chat is disposed mid-turn); a second send while a turn runs
 * throws ChatBusyError; cancel = `{"type":"abort"}` (the process stays alive);
 * dispose = close stdin, then SIGTERM, then SIGKILL on the process group.
 * If the child dies, the next send restarts it on the same session file.
 */
import { isContextOverflow } from '@shared/context-recovery'
import type { ChildProcess } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'
import {
  ChatBusyError,
  REPLY_GUIDE,
  type EmitEvent,
  type EngineChat,
  type StartChatOptions,
  type TurnEndReason,
  type UserMessage,
  type TimingMark
} from '@shared/engine'
import { planPrompt } from '@shared/plan'
import { browserEnv } from '../../browser/engine-glue'
import type { PlanTool } from '../../plan'
import type { AutomationTool } from '../../automations/tool'
import { computerEnv } from '../../computer/engine-glue'
import { modelNote, servedDiffers, servedNote } from '@shared/served-model'
import { DOT_NAME } from '@shared/edition'
import { isDeepSeekDotModel, isOwnServer } from '@shared/providers'
import { DotMemoryFeed } from '@shared/dot-memory'
import { piPromptParts } from '../prompt-parts'
import { approvalCard, parseApprovalMessage } from './approval'
import { MODEL_ID, approvalExtensionPath, buildPiArgs, buildPiEnv, deepSeekDotExtensionPath, guardExtensionPath, locksExtensionPath, readContextExtensionPath, sameStartExtensionPath, readonlyExtensionPath, replyLimitExtensionPath, shellLimitExtensionPath, subagentExtensionPath, textToolsExtensionPath } from './config'
import { STALL_NO_INTERRUPT } from '@shared/waits'
import { piLockUrl } from '../../together/locks'
import { removeRunFile, writeRunFile } from '../../connectors/service'
import { isPrivateEnvName, mcpExtensionPath, piLiteral, piMcpServers, piOwnMcpServers, withHiddenEnv, type PiMcpSet } from './mcp'
import { IS_WIN, killTree, launchCommand, spawnGroupOptions, type Launcher } from '../../platform'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { effortName, piThinkingLevel } from '@shared/models'
import { CHAT_SEARCH_SERVER } from '@shared/chat-search'
import { buildPiSystemPrompt } from './context'
import { MSG_NO_KEY, MSG_PI_MISSING, MSG_PI_SLOW, MSG_PI_STOPPED, friendlyPiError, providerMessages, type TextScrubber } from './errors'
import { LineFramer, parseJsonLine } from './line-framer'
import { PiEventMapper } from './mapper'
import type { TokenSpend } from '@shared/token-activity'

export type SpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; detached: boolean; windowsHide?: boolean; stdio: ['pipe', 'pipe', 'pipe'] }
) => ChildProcess

/**
 * The key a chat's model needs, as the env var Pi reads it from (models.json /
 * Pi's built-in providers). Never logged; scrubbed from anything Pi prints.
 */
export interface PiKey {
  envName: string
  value: string
  /** "OpenAI", "DeepSeek"... for error lines. */
  providerName: string
  /** The private gate (keeps its old messages). */
  gate: boolean
  /** The key of a maker's monthly plan. */
  plan?: boolean
  baseUrl?: string
}

export interface PiChatTimings {
  /** How long to wait for a command response. */
  requestTimeoutMs: number
  /**
   * How long a program that is still running may take to get ready. Seconds on a slow or busy computer: a healthy one
   * took 10 to 22 s on a loaded Windows machine. One that ends is noticed at once, whatever this says.
   */
  startTimeoutMs: number
  /** /compact is a whole model call (a summary): give it longer. */
  compactTimeoutMs: number
  /** After `abort`, kill the child if the turn has not settled by then. */
  abortGraceMs: number
  /** dispose(): wait this long after closing stdin, then after SIGTERM. */
  exitGraceMs: number
}

/** Ends with a full stop (so another sentence can follow). */
const sentence = (s: string): string => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)

export const DEFAULT_TIMINGS: PiChatTimings = {
  requestTimeoutMs: 15_000,
  startTimeoutMs: 120_000,
  compactTimeoutMs: 300_000,
  abortGraceMs: 5_000,
  exitGraceMs: 2_000
}

export interface PiChatDeps {
  opts: StartChatOptions
  emit: EmitEvent
  piBinary: string
  agentDir: string
  sessionDir: string
  getToken: () => string | undefined
  /** One model reply's token numbers (Profile's grid). */
  recordSpend?: (spend: TokenSpend) => void
  /**
   * Real app: the key for a model (undefined = that provider has no key). When
   * set it replaces getToken (the gate token) and `resolveModel` picks the model.
   */
  keyFor?: (model: string | undefined) => PiKey | undefined
  /** OpenRouter says this model cannot call tools: Pi runs it with none and a note (chat only). */
  chatOnly?: (model: string | undefined) => boolean
  /** This model can see pictures: computer-use screenshots reach it as pictures (else as text). */
  seesImages?: (model: string | undefined) => boolean
  /**
   * A chat on the user's own server: is "Can see images" on right now? Pi reads that once, when it starts, so
   * `refreshConfig` writes it again for each start and a change starts Pi anew. Any other model = unset.
   */
  ownServerSees?: () => boolean
  refreshConfig?: () => void
  /** The model this chat really runs: its own when ready, else the first ready one. */
  resolveModel?: (model: string | undefined) => string | undefined
  /** What the server reported this model as before (served-models.json): the AI hears it from the first message. */
  servedFor?: (model: string) => string | undefined
  /** A reply named the model that answered (its `model` field). */
  onServed?: (model: string, servedBy: string) => void
  /** Real app: run the bundled Pi (a JS file) on Helm's Electron as Node. */
  launcher?: () => { launcher: Launcher; nodePath: string } | null
  /** Windows: Git Bash for Pi's bash tool (written to Pi's settings as shellPath). */
  gitBash?: string | null
  /** Tests: act as a Windows PC without Git Bash (or with it). Unset = this computer. */
  noShell?: boolean
  sourceEnv: Record<string, string | undefined>
  spawn: SpawnFn
  scrub: (s: string) => string
  /** Answer text; see TextScrubber. */
  textScrub?: TextScrubber
  timings: PiChatTimings
  /** Set when the engine could not prepare (e.g. config dir not writable). */
  setupError?: string
  closeRelay?: () => void
  /** The plan tool (`helm-plan` on PATH + the plan lines). Missing = no plan tool (tests). */
  planTool?: PlanTool
  /** propose_automation (`helm-automation` on PATH). */
  automationTool?: AutomationTool
}

type Json = Record<string, unknown>

interface Proc {
  child: ChildProcess
  credential: string
  /** The user's own server: "Can see images" as this program read it. */
  sees?: boolean
  baseUrl?: string
  framer: LineFramer
  exited: Promise<void>
  hasExited: boolean
  /** get_state answered: from now on a death mid-turn is reported by onExit. */
  ready: boolean
  spawnError?: string
  /** Connectors: the private file with this process's MCP servers (the extension deletes it at load; this is the fallback). */
  mcpFile?: string
}

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
}
const MAX_IMAGE_BYTES = 10 * 1024 * 1024

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export class PiChat implements EngineChat {
  readonly chatId: string
  private readonly d: PiChatDeps
  private readonly mapper: PiEventMapper
  private proc: Proc | undefined
  /** The start in progress: whoever needs the program meanwhile waits for this one. */
  private starting: Promise<boolean> | undefined
  private readonly pending = new Map<string, { resolve: (v: Json | undefined) => void; timer: NodeJS.Timeout }>()
  private seq = 0
  private turn: { resolve: () => void; promise: Promise<void> } | undefined
  private abortTimer: NodeJS.Timeout | undefined
  private sessionFile: string | undefined
  private reportedSession: string | undefined
  private notice: string | undefined
  private systemPrompt = ''
  private disposed = false
  private lastStartError: string | undefined
  private stderrTail = ''
  /** What this process was told from the dot's memory (DotMemoryFeed). */
  private readonly dotMemory = new DotMemoryFeed()
  /** Pi's own thinking level (get_state), after Helm made sure it matches the chosen effort. */
  private piThinking: string | undefined
  /** Open "Ask for approval" prompts (Pi extension_ui_request ids). */
  private readonly approvals = new Set<string>()
  /** Steered messages Pi has queued but not delivered yet (delivered = its user message_start). */
  private unreadSteers: { steerId: string; text: string }[] = []
  /** Edit-and-resend / branch: copy this session file into a new session on start... */
  private forkFrom: string | undefined
  /** ...then cut it before this user-message entry (Pi's `fork` command). */
  private cutBefore: string | undefined
  /** The running process has plan mode's read-only tools. */
  private procPlan = false
  /** The next process should be started in plan mode. */
  private wantPlan = false
  /** This turn runs in plan mode. */
  private planTurn = false
  /** Last finished assistant text of this turn (= the plan in plan mode). */
  private lastMessage: { id: string; text: string } | undefined
  private settling = false
  /** The silence clock cut a quiet request: carry on with `note`, or end with `error` (see unstick). */
  private unsticking: { note?: string; error?: string } | undefined
  /** The model the server reported for this chat, and what the AI was told about it (its note or a hidden line). */
  private served: string | undefined
  private toldServed: string | undefined

  constructor(deps: PiChatDeps) {
    this.d = deps
    this.chatId = deps.opts.chatId
    this.mapper = new PiEventMapper({
      chatId: this.chatId,
      emit: (e) => {
        if (e.type === 'message-done' && this.turn) this.lastMessage = { id: e.messageId, text: e.text }
        if (e.type === 'message-done' && e.servedBy) {
          this.served = e.servedBy
          const model = this.model()
          if (model) deps.onServed?.(model, e.servedBy)
        }
        deps.emit(e)
      },
      scrub: deps.scrub,
      // An error at the end of a turn names the provider this chat really uses (never "DeepSeek" for OpenRouter).
      messages: () => {
        const k = this.key()
        return k && !k.gate ? providerMessages(k.providerName, this.sendsOwnLevel(), k.plan) : undefined
      },
      ...(deps.recordSpend ? { onSpend: deps.recordSpend } : {}),
      onTokens: (reply, output, thinking) => this.timing({ mark: 'tokens', reply, output, ...(thinking !== undefined ? { thinking } : {}) }),
      ...(deps.textScrub ? { textScrub: deps.textScrub } : {})
    })
  }

  get sessionId(): string | undefined {
    return this.sessionFile
  }

  /** The local relay must reject requests while this chat is idle. */
  get acceptingRequests(): boolean {
    return !!this.turn && !this.disposed && !this.mapper.cancelled
  }

  /** Last bit of Pi's stderr (token-scrubbed), for diagnostics only. */
  get stderr(): string {
    return this.stderrTail
  }

  /** The thinking level Pi itself reports for this chat (tests read it; undefined before start). */
  get thinkingLevel(): string | undefined {
    return this.piThinking
  }

  /** PID of the running child, if any (for tests and the smoke script). */
  get pid(): number | undefined {
    return this.proc && !this.proc.hasExited ? this.proc.child.pid : undefined
  }

  /** Prepare the chat: build the system prompt and start Pi (best effort; errors surface on send). */
  async init(): Promise<void> {
    const resume = this.d.opts.resumeSessionId
    const cut = this.d.opts.resumeAt
    if (resume && cut && isAbsolute(resume) && existsSync(resume)) {
      // Start as a new session: a copy of the old one (--fork), cut before `cut.before` when given.
      this.forkFrom = resume
      this.cutBefore = cut.before
    } else if (resume) {
      if (isAbsolute(resume)) {
        this.sessionFile = resume
        if (!existsSync(resume)) {
          this.notice = "Couldn't find the earlier DeepSeek conversation, so this one starts fresh."
        }
      } else {
        this.notice = "Couldn't resume the earlier DeepSeek conversation (unknown session), so this one starts fresh."
      }
    }
    const role = this.d.opts.reader
    const o = this.d.opts
    // What it runs on, plainly.
    const model = this.model()
    this.toldServed = model ? this.d.servedFor?.(model) : undefined
    const instructions = o.instructions
    // A Dot is told its model too.
    const provider = this.key()?.providerName
    // The level Pi really sends; a dot on DeepSeek has its own rule (deepseek-dot.ts), so it is told none.
    const effort = o.dot && isDeepSeekDotModel(model) || !model ? undefined : { level: effortName('deepseek', o.effort, model) ?? null }
    const dotModel = o.dot && model && provider ? modelNote({ provider, model, servedBy: this.toldServed, effort }) : undefined
    if (o.dot && isDeepSeekDotModel(model)) {
      this.systemPrompt = [
        instructions,
        this.noShell() ? `When the shell is unavailable, use the ${DOT_NAME.Dot} tools from the helm-browser tool server.` : undefined,
        'Use sheet, chart, html or svg fences when a rich block helps.',
        dotModel
      ].filter(Boolean).join('\n\n')
    } else {
      const extra = piPromptParts({
        ...(model && provider ? { model: { provider, model, servedBy: this.toldServed, effort } } : {}),
        role,
        noShell: this.noShell(),
        plan: !!this.d.planTool,
        cage: !!o.guard?.cage,
        browser: o.browser,
        computer: !!o.computer,
        computerOff: o.computerOff,
        sites: !!o.sites,
        knowledge: o.knowledge,
        automation: !!this.d.automationTool,
        subagents: this.subagents(),
        skillsNote: o.starterSkills?.note,
        connectors: !!o.connectors,
        mac: process.platform === 'darwin'
      }).map((p) => p.text)
      try {
        this.systemPrompt = o.browser?.dot ? [instructions, REPLY_GUIDE, dotModel].filter(Boolean).join('\n\n') : buildPiSystemPrompt(o.projectDir, extra, instructions)
      } catch {
        this.systemPrompt = buildPiSystemPrompt('/nonexistent', extra, instructions)
      }
    }
    // A no-folder chat's folder is made only when the AI is about to work (lazy): start then.
    // A slow start goes on by itself: opening the chat never hangs on it, and the first message joins it.
    if (!this.d.setupError && this.key() && existsSync(this.d.opts.projectDir)) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([this.ensureProcess(), new Promise<void>((r) => (timer = setTimeout(r, this.d.timings.requestTimeoutMs)))])
      clearTimeout(timer)
    }
  }

  async send(message: UserMessage): Promise<void> {
    if (this.turn) throw new ChatBusyError(this.chatId)
    let resolve!: () => void
    const promise = new Promise<void>((r) => (resolve = r))
    this.turn = { resolve, promise }
    this.mapper.beginTurn()
    this.planTurn = !!message.plan
    this.lastMessage = undefined

    if (this.disposed) return this.failTurn('This chat is closed. Start a new one.', true)
    if (this.d.setupError) return this.failTurn(this.d.setupError, true)
    const key = this.key()
    if (!key) return this.failTurn(this.noKeyMessage(), false)

    // The process gets its key and plan tools at launch. Resume the session when either changes.
    this.wantPlan = this.planTurn
    await this.replaceProcessIfNeeded(key)
    if (!this.proc?.ready || this.proc.hasExited) {
      const ok = await this.ensureProcess()
      if (this.mapper.cancelled || this.disposed) {
        this.finishTurn('cancelled')
        return promise
      }
      if (!ok) return this.failTurn(this.lastStartError ?? MSG_PI_STOPPED, this.lastStartError === MSG_PI_MISSING)
    }

    if (this.sessionFile && this.sessionFile !== this.reportedSession) {
      this.reportedSession = this.sessionFile
      this.d.emit({ type: 'session', chatId: this.chatId, sessionId: this.sessionFile })
    }
    if (this.notice) {
      this.d.emit({ type: 'error', chatId: this.chatId, message: this.notice })
      this.notice = undefined
    }

    // The dot's memory goes in front of the user's words (never the system prompt: its bytes stay the same for caching):
    // the core when it changed, the lines ranked for this message once per session.
    const fed = this.dotMemory.wrap(this.withServedNote(this.promptText(message)), this.d.opts.dot?.memory?.(message.text))
    const text = message.memoryBlock ? message.memoryBlock + '\n\n' + fed.text : fed.text
    const command: Json = { type: 'prompt', message: this.planTurn ? planPrompt(text) : text }
    const images = await this.images(message)
    if (images.length > 0) command.images = images
    this.tellUnseen(images.length)
    const res = await this.request(command)
    if (res?.success === true) fed.commit()
    // undefined = the child died; the exit handler already ended the turn.
    if (res && res.success === false && this.turn) {
      const raw = typeof res.error === 'string' ? res.error : 'Pi refused the message'
      this.d.emit({ type: 'error', chatId: this.chatId, message: this.friendly(raw), ...(isContextOverflow(raw) ? { contextOverflow: true } : {}) })
      this.finishTurn('error')
    }
    return promise
  }

  /**
   * /compact: Pi's own RPC `compact` (it summarises the older part of the session
   * and keeps the newest ~keepRecentTokens word for word). Runs like a turn.
   */
  async compact(): Promise<void> {
    if (this.turn) throw new ChatBusyError(this.chatId)
    let resolve!: () => void
    const promise = new Promise<void>((r) => (resolve = r))
    this.turn = { resolve, promise }
    this.mapper.beginTurn()

    if (this.disposed) return this.failTurn('This chat is closed. Start a new one.', true)
    if (this.d.setupError) return this.failTurn(this.d.setupError, true)
    const key = this.key()
    if (!key) return this.failTurn(this.noKeyMessage(), false)
    if (!this.sessionFile || !existsSync(this.sessionFile)) {
      this.d.emit({ type: 'error', chatId: this.chatId, message: 'Nothing to compress yet: this chat has no conversation.' })
      this.finishTurn('complete')
      return promise
    }
    await this.replaceProcessIfNeeded(key)
    if (!this.proc?.ready || this.proc.hasExited) {
      const ok = await this.ensureProcess()
      if (this.mapper.cancelled || this.disposed) {
        this.finishTurn('cancelled')
        return promise
      }
      if (!ok) return this.failTurn(this.lastStartError ?? MSG_PI_STOPPED, this.lastStartError === MSG_PI_MISSING)
    }

    const res = await this.request({ type: 'compact' }, this.d.timings.compactTimeoutMs)
    if (!this.turn) return promise // the child died or the chat was closed: already ended
    if (this.mapper.cancelled) {
      this.finishTurn('cancelled')
      return promise
    }
    if (res === undefined) {
      // Helm's limit ran out but Pi is still summarising, and it refuses every message until it ends: stop it first.
      const stopped = await this.abortCompaction()
      if (!this.turn) return promise
      if (this.mapper.cancelled) {
        this.finishTurn('cancelled')
        return promise
      }
      this.d.emit({ type: 'error', chatId: this.chatId, message: `Could not compress this chat: ${this.key()?.providerName ?? 'DeepSeek'} took too long. Nothing was changed.` })
      this.finishTurn('error')
      if (!stopped && this.proc && !this.proc.hasExited) {
        this.killGroup(this.proc, 'SIGKILL')
        this.proc = undefined // the next message starts a fresh one, also while this one is still closing
      }
      return promise
    }
    if (res.success === true) {
      const data = (res.data ?? {}) as Json
      const before = typeof data.tokensBefore === 'number' ? data.tokensBefore : undefined
      const after = typeof data.estimatedTokensAfter === 'number' ? data.estimatedTokensAfter : undefined
      this.d.emit({
        type: 'compacted',
        chatId: this.chatId,
        ...(before !== undefined ? { tokensBefore: before } : {}),
        ...(after !== undefined ? { tokensAfter: after } : {})
      })
      if (after !== undefined) this.d.emit({ type: 'usage', chatId: this.chatId, usedTokens: after, limitTokens: this.mapper.limitTokens })
      this.finishTurn('complete')
    } else {
      const raw = typeof res.error === 'string' ? res.error : ''
      const nothingToDo = /nothing to compact|already compacted/i.test(raw)
      const message = /already compacted/i.test(raw)
        ? 'Already compressed: nothing new to shrink yet.'
        : nothingToDo
          ? 'Nothing to compress yet: the conversation is still small.'
          : `Could not compress this chat: ${sentence(this.friendly(raw.replace(/^(?:compaction|summarization) failed:\s*/i, '')))} Nothing was changed.`
      this.d.emit({ type: 'error', chatId: this.chatId, message })
      this.finishTurn(nothingToDo ? 'complete' : 'error')
    }
    return promise
  }

  /** Stop a /compact Pi is still running. False = Pi did not answer, so it can only be killed. */
  private async abortCompaction(): Promise<boolean> {
    const proc = this.proc
    if (!proc || proc.hasExited) return true
    return (await this.request({ type: 'abort' }, this.d.timings.abortGraceMs)) !== undefined
  }

  /**
   * Steer the running turn: Pi's `steer` command queues the message and delivers
   * it after the current tool calls, before the next model call.
   */
  async steer(message: UserMessage, steerId: string): Promise<boolean> {
    if (!this.turn || this.mapper.cancelled || this.disposed || !this.proc || this.proc.hasExited) return false
    const text = this.promptText(message)
    const command: Json = { type: 'steer', message: text }
    const images = await this.images(message)
    if (!this.turn || this.mapper.cancelled || this.disposed || !this.proc || this.proc.hasExited) return false
    if (images.length > 0) command.images = images
    this.tellUnseen(images.length)
    // Registered before the request: delivery can be reported before the response line.
    const entry = { steerId, text }
    this.unreadSteers.push(entry)
    const res = await this.request(command)
    if (!res || res.success !== true) {
      this.unreadSteers = this.unreadSteers.filter((x) => x !== entry)
      return false
    }
    return true
  }

  /** Pi started a user message: if it is a steered one, tell the screen it landed. */
  private onUserMessageStart(ev: Json): void {
    if (this.unreadSteers.length === 0) return
    const message = (ev.message && typeof ev.message === 'object' ? ev.message : {}) as Json
    if (message.role !== 'user') return
    const content = message.content
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((b) => (b && typeof b === 'object' && (b as Json).type === 'text' ? String((b as Json).text ?? '') : '')).join('')
          : ''
    const i = this.unreadSteers.findIndex((x) => x.text.trim() === text.trim())
    if (i < 0) return
    const [hit] = this.unreadSteers.splice(i, 1)
    this.d.emit({ type: 'steered', chatId: this.chatId, steerId: hit!.steerId })
  }

  async respond(requestId: string, allow: boolean): Promise<void> {
    if (!this.approvals.delete(requestId)) return
    this.write({ type: 'extension_ui_response', id: requestId, confirmed: allow })
    this.d.emit({ type: 'approval-done', chatId: this.chatId, requestId, allowed: allow })
  }

  /** Pi's confirm carries only yes/no: the extension's deny says "ask them", and the steered message follows at once. */
  async denyPending(_reason: string): Promise<number> {
    const ids = [...this.approvals]
    for (const id of ids) await this.respond(id, false)
    return ids.length
  }

  /** Stop, close, crash: nobody will answer the open prompts any more. */
  private denyOpenApprovals(): void {
    for (const id of [...this.approvals]) void this.respond(id, false)
  }

  async cancel(): Promise<void> {
    const turn = this.turn
    if (!turn) return
    // The user pressed Stop while Helm was cutting a quiet request (already aborting): it ends as the user's Stop.
    this.unsticking = undefined
    if (!this.mapper.cancelled) {
      this.denyOpenApprovals()
      this.mapper.markCancelled()
      if (this.proc && !this.proc.hasExited) {
        // Undelivered steers would run after the abort ("abort continues queued messages"): drop them.
        if (this.unreadSteers.length > 0) this.write({ id: this.nextId('q'), type: 'clear_queue' })
        this.unreadSteers = []
        this.write({ id: this.nextId('r'), type: 'abort_retry' })
        this.write({ id: this.nextId('a'), type: 'abort' })
        this.abortTimer = setTimeout(() => {
          // Pi did not settle in time: kill it; the exit handler ends the turn as cancelled.
          if (this.turn && this.proc) this.killGroup(this.proc, 'SIGKILL')
        }, this.d.timings.abortGraceMs)
      }
      // No child yet (still starting): send() sees `cancelled` and ends the turn.
    }
    await turn.promise
  }

  /**
   * The silence clock: the request has been quiet too long. Abort it (Pi settles as aborted, which
   * is ours and never shown), then either prompt with the note so the same turn carries on, or end
   * the turn with the error.
   */
  async unstick(how: { note: string } | { error: string }): Promise<void> {
    if (!this.turn || this.mapper.cancelled || this.unsticking || this.disposed || !this.proc || this.proc.hasExited) return
    this.unsticking = 'note' in how ? { note: how.note } : { error: how.error }
    this.mapper.markCancelled()
    // Undelivered steers would run after the abort: take them out of Pi's queue. A carry-on brings them along
    // (afterUnstick); after a give-up the screen puts them back in the user's queue, which sends them after the
    // error.
    if (this.unreadSteers.length > 0) this.write({ id: this.nextId('q'), type: 'clear_queue' })
    this.write({ id: this.nextId('r'), type: 'abort_retry' })
    this.write({ id: this.nextId('a'), type: 'abort' })
    clearTimeout(this.abortTimer)
    this.abortTimer = setTimeout(() => {
      // Pi did not settle in time: kill it; the exit handler ends the turn with the honest error.
      if (this.turn && this.proc) this.killGroup(this.proc, 'SIGKILL')
    }, this.d.timings.abortGraceMs)
  }

  /** Pi settled after Helm's abort of a quiet request. */
  private async afterUnstick(): Promise<void> {
    const u = this.unsticking
    this.unsticking = undefined
    clearTimeout(this.abortTimer)
    if (!this.turn || !u) return
    if (u.error !== undefined || !this.proc || this.proc.hasExited) {
      this.unreadSteers = []
      this.d.emit({ type: 'error', chatId: this.chatId, message: u.error ?? STALL_NO_INTERRUPT })
      await this.settle('error')
      return
    }
    // Carry on in the same turn: the note is the next prompt of this session (the screen never shows it), with
    // anything the user slipped in that never reached the AI.
    this.mapper.beginTurn()
    const steers = this.unreadSteers
    this.unreadSteers = []
    for (const s of steers) this.d.emit({ type: 'steered', chatId: this.chatId, steerId: s.steerId })
    const res = await this.request({ type: 'prompt', message: [u.note ?? '', ...steers.map((s) => s.text)].join('\n\n') })
    if (res && res.success === false && this.turn) {
      const raw = typeof res.error === 'string' ? res.error : 'Pi refused the message'
      this.d.emit({ type: 'error', chatId: this.chatId, message: this.friendly(raw) })
      this.finishTurn('error')
    }
  }

  childPid(): number | undefined {
    return this.pid
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.denyOpenApprovals()
    if (this.turn) this.mapper.markCancelled()
    await this.stopProcess()
    this.d.closeRelay?.()
    if (this.turn) this.finishTurn('cancelled')
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.resolve(undefined)
    }
    this.pending.clear()
  }

  // ---- keys -------------------------------------------------------------

  /** The model this chat runs (its own when its provider is ready). */
  private model(): string | undefined {
    return this.d.resolveModel ? this.d.resolveModel(this.d.opts.model) : this.d.opts.model
  }

  /** The key this chat needs right now (legacy: the gate token). */
  private key(): PiKey | undefined {
    if (this.d.keyFor) return this.d.keyFor(this.model())
    const t = this.d.getToken()
    return t ? { envName: 'DEEPSEEK_GATE_TOKEN', value: t, providerName: 'DeepSeek', gate: true } : undefined
  }

  private noKeyMessage(): string {
    if (!this.d.keyFor) return MSG_NO_KEY
    return 'This model has no API key in Tinihero yet. Add one in Settings > Subscriptions, or pick another model.'
  }

  /** An effort level goes to the user's own server (a dot has its own rule, deepseek-dot.ts). */
  private sendsOwnLevel(): boolean {
    return !this.d.opts.dot && isOwnServer(this.model()) && piThinkingLevel(this.d.opts.effort, this.model()) !== 'off'
  }

  private friendly(raw: string): string {
    const k = this.key()
    return !k || k.gate ? friendlyPiError(raw, this.d.scrub) : friendlyPiError(raw, this.d.scrub, providerMessages(k.providerName, this.sendsOwnLevel(), k.plan))
  }

  // ---- process ----------------------------------------------------------

  private async replaceProcessIfNeeded(key: PiKey): Promise<void> {
    // A start that has no program yet (it reads the connectors first): there is nothing to compare until it does.
    if (this.starting && !this.proc) await this.starting
    const old = this.proc
    if (!old || old.hasExited || (old.credential === key.value && old.baseUrl === key.baseUrl && this.procPlan === this.wantPlan && old.sees === this.d.ownServerSees?.())) return
    this.proc = undefined
    await this.stopProcess(old)
    // It was still starting: that start ends now, so the next one is a new one.
    await this.starting
  }

  /** The program is running and ready. Starts it when needed; a start already in progress is shared, never doubled. */
  private ensureProcess(): Promise<boolean> {
    if (this.starting) return this.starting
    if (this.proc?.ready && !this.proc.hasExited) return Promise.resolve(true)
    const start = this.startProcess().finally(() => {
      if (this.starting === start) this.starting = undefined
    })
    this.starting = start
    return start
  }

  private async startProcess(): Promise<boolean> {
    this.lastStartError = undefined
    const key = this.key()
    if (!key) {
      this.lastStartError = this.noKeyMessage()
      return false
    }
    try {
      this.d.refreshConfig?.()
    } catch {
      this.lastStartError = "Tinihero couldn't write its DeepSeek settings folder."
      return false
    }
    const sees = this.d.ownServerSees?.()
    const token = key.value
    const plan = this.wantPlan
    const resumeFile = this.sessionFile
    let systemPrompt = this.systemPrompt
    if (IS_WIN && systemPrompt) {
      // Windows caps a command line at 32k characters; Pi reads a prompt FILE path just as well.
      const dir = joinPath(this.d.agentDir, 'prompts')
      mkdirSync(dir, { recursive: true })
      const file = joinPath(dir, `${this.chatId.replace(/[^A-Za-z0-9_-]/g, '_')}.md`)
      writeFileSync(file, systemPrompt)
      systemPrompt = file
    }
    // Connectors: read fresh for every process, like a Claude chat's (never in plan mode, a chat that only reads or the cage).
    const own = this.ownMcpServers(plan)
    const connectors = await this.mcpServers(plan)
    // Helm's own win a name clash, as in a Claude chat.
    const mcp = own ? { ...connectors, ...own } : connectors
    if (this.disposed) return false // closed while the connectors were read
    const args = buildPiArgs({
      sessionDir: this.d.sessionDir,
      access: this.d.opts.access,
      systemPrompt,
      ...(this.forkFrom ? { forkFile: this.forkFrom } : resumeFile ? { sessionFile: resumeFile } : {}),
      ...(plan ? { plan } : {}),
      // The default model is Helm's settings.json default; only pass --model for another one.
      ...(this.model() && this.model() !== MODEL_ID ? { model: this.model()! } : {}),
      ...(this.d.opts.effort ? { effort: this.d.opts.effort } : {}),
      approvalExtension: approvalExtensionPath(this.d.agentDir),
      shellLimitExtension: shellLimitExtensionPath(this.d.agentDir),
      replyLimitExtension: replyLimitExtensionPath(this.d.agentDir),
      readContextExtension: readContextExtensionPath(this.d.agentDir),
      ...(!this.d.opts.dot && isDeepSeekDotModel(this.model() ?? MODEL_ID) ? { sameStartExtension: sameStartExtensionPath(this.d.agentDir) } : {}),
      textToolsExtension: textToolsExtensionPath(this.d.agentDir),
      ...(this.subagents() ? { subagentExtension: subagentExtensionPath(this.d.agentDir) } : {}),
      ...(this.d.opts.dot && this.d.opts.browser?.dot && !this.d.opts.reader
        ? { dotToolsExtension: joinPath(this.d.opts.browser.binDir, 'pi-dot.mjs') } : {}),
      ...(this.d.opts.dot && isDeepSeekDotModel(this.model()) ? { deepSeekDotExtension: deepSeekDotExtensionPath(this.d.agentDir) } : {}),
      ...(this.d.opts.pilotOnly || this.d.chatOnly?.(this.model()) ? { chatOnly: true } : {}),
      ...(this.d.opts.locks ? { locksExtension: locksExtensionPath(this.d.agentDir) } : {}),
      ...(this.d.opts.guard ? { guardExtension: guardExtensionPath(this.d.agentDir), ...(this.d.opts.guard.cage ? { cage: true } : {}) } : {}),
      ...(this.d.opts.reader ? { readonlyExtension: readonlyExtensionPath(this.d.agentDir) } : {}),
      ...(mcp ? { mcpExtension: mcpExtensionPath(this.d.agentDir) } : {}),
      ...(own ? { ownMcp: true } : {}),
      ...(connectors ? {} : { noToolSearch: true })
    })
    const env = buildPiEnv({
      source: this.d.sourceEnv,
      agentDir: this.d.agentDir,
      token,
      ...(this.d.keyFor ? { key: { envName: key.envName, value: key.value } } : {}),
      ...(this.d.gitBash ? { gitBash: this.d.gitBash } : {}),
      chatId: this.chatId,
      ...(this.d.opts.browser ? { browser: this.d.opts.browser } : {}),
      ...(this.d.opts.sites ? { sites: this.d.opts.sites } : {}),
      ...(this.d.opts.knowledge ? { knowledge: this.d.opts.knowledge } : {}),
      ...(this.d.planTool && !this.d.opts.reader ? { plan: this.d.planTool } : {}),
      ...(this.d.automationTool && !this.d.opts.reader ? { automation: this.d.automationTool } : {}),
      ...(this.d.opts.locks ? { locksUrl: piLockUrl(this.d.opts.locks.url, this.chatId) } : {}),
      ...(this.d.opts.guard ? { guardUrl: `${this.d.opts.guard.url}/pi/${encodeURIComponent(this.chatId)}`, ...(this.d.opts.guard.cage ? { guardCage: true } : {}) } : {}),
      ...(this.d.opts.computer && !this.d.opts.reader ? { computer: this.d.opts.computer, ...(this.d.seesImages?.(this.model()) ? { computerImages: true } : {}) } : {}),
      ...(this.d.opts.starterSkills?.nodeFallback ? { nodeFallback: this.d.opts.starterSkills.nodeFallback } : {}),
      ...(this.d.opts.starterSkills?.noPythonCache ? { noPythonCache: true } : {})
    })
    // A dot's chat: `helm-automation propose-setup` works, and every tool goes to the guard (the send rules).
    if (this.d.opts.dot && !this.d.opts.reader) {
      env.HELM_DOT = '1'
      if (this.d.opts.dot.setup) env.HELM_DOT_SETUP = '1'
      if (this.d.opts.guard) env.HELM_GUARD_ALL = '1'
    }
    // Pi starts a connector with its own environment plus the server's: blank everything private in it.
    const mcpFile = mcp ? this.writeMcpFile(withHiddenEnv(mcp, Object.keys(env).filter(isPrivateEnvName))) : undefined
    if (mcpFile) env.HELM_MCP_FILE = mcpFile
    if (own && mcpFile) env.HELM_OWN_MCP = '1'

    let child: ChildProcess
    try {
      let command = this.d.piBinary
      let argv = args
      const run = this.d.launcher?.()
      if (this.d.launcher && !run) throw Object.assign(new Error('no pi'), { code: 'ENOENT' })
      if (run) {
        const l = launchCommand(run.launcher, args, run.nodePath)
        command = l.command
        argv = l.args
        Object.assign(env, l.env)
      }
      child = this.d.spawn(command, argv, {
        cwd: this.d.opts.projectDir,
        env,
        ...spawnGroupOptions(),
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (err) {
      if (mcpFile) removeRunFile(mcpFile)
      this.lastStartError = (err as { code?: string }).code === 'ENOENT' ? MSG_PI_MISSING : MSG_PI_STOPPED
      return false
    }

    let markExited!: () => void
    const proc: Proc = {
      child,
      credential: key.value,
      ...(key.baseUrl ? { baseUrl: key.baseUrl } : {}),
      ...(sees === undefined ? {} : { sees }),
      framer: new LineFramer(),
      exited: new Promise<void>((r) => (markExited = r)),
      hasExited: false,
      ready: false,
      ...(mcpFile ? { mcpFile } : {})
    }
    this.proc = proc
    this.procPlan = plan
    this.dotMemory.reset()

    const onGone = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (proc.hasExited) return
      proc.hasExited = true
      if (proc.mcpFile) removeRunFile(proc.mcpFile)
      markExited()
      this.onExit(proc, code, signal)
    }
    child.on('error', (err: NodeJS.ErrnoException) => {
      proc.spawnError = err.code === 'ENOENT' ? MSG_PI_MISSING : MSG_PI_STOPPED
      // A spawn failure never emits 'exit'.
      if (child.pid === undefined) onGone(null, null)
    })
    child.on('exit', (code, signal) => onGone(code, signal))
    child.stdin?.on('error', () => {
      // EPIPE when the child died; 'exit' handles it.
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      if (this.proc !== proc) return
      for (const line of proc.framer.push(chunk)) this.onLine(line)
    })
    child.stdout?.on('end', () => {
      if (this.proc !== proc) return
      for (const line of proc.framer.end()) this.onLine(line)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = this.d.scrub((this.stderrTail + chunk.toString('utf8')).slice(-4000))
    })

    const { startTimeoutMs } = this.d.timings
    // It ends (or is replaced) before it answers: known at once, not after the whole wait.
    const gone = proc.exited.then(() => undefined)
    const failed = (message: string): false => {
      this.lastStartError = message
      if (!proc.hasExited) this.killGroup(proc, 'SIGKILL')
      // Closing can take seconds on Windows. Forget it now: a message must never go to a program that is on its way out.
      if (this.proc === proc) this.proc = undefined
      return false
    }
    const state = await Promise.race([this.request({ type: 'get_state' }, startTimeoutMs), gone])
    if (!state || state.success !== true) return failed(proc.spawnError ?? (state || proc.hasExited ? MSG_PI_STOPPED : MSG_PI_SLOW))
    let data = (state.data ?? {}) as Json
    if (this.forkFrom && this.cutBefore) {
      // Cut the copied session before that user message (Pi switches to a new session file).
      const forked = await Promise.race([this.request({ type: 'fork', entryId: this.cutBefore }, startTimeoutMs), gone])
      const fd = (forked?.data ?? {}) as Json
      const again = forked?.success === true && fd.cancelled !== true ? await Promise.race([this.request({ type: 'get_state' }, startTimeoutMs), gone]) : undefined
      if (!again || again.success !== true) return failed("Couldn't go back to that point of the DeepSeek conversation.")
      data = (again.data ?? {}) as Json
    }
    this.forkFrom = undefined
    this.cutBefore = undefined
    proc.ready = true
    if (typeof data.sessionFile === 'string' && data.sessionFile) this.sessionFile = data.sessionFile
    const model = (data.model ?? {}) as Json
    if (typeof model.contextWindow === 'number' && model.contextWindow > 0) {
      this.mapper.limitTokens = model.contextWindow
    }
    // --thinking wins over a resumed session's saved level (Pi 0.85.1 main.js; same on 1.5.1), but make sure:
    // if Pi reports another level, set the chosen one live over RPC.
    this.piThinking = typeof data.thinkingLevel === 'string' ? data.thinkingLevel : undefined
    const wanted = piThinkingLevel(this.d.opts.effort, this.model())
    if (this.d.opts.effort && this.piThinking !== undefined && this.piThinking !== wanted) {
      const set = await this.request({ type: 'set_thinking_level', level: wanted })
      if (set?.success === true) this.piThinking = wanted
    }
    return true
  }

  /** The same chats as on Claude (a Hero, a chat that only reads and the cage have none). */
  private subagents(): boolean {
    const o = this.d.opts
    return !o.reader && !o.dot && !o.browser?.dot && !o.guard?.cage && !o.pilotOnly && !this.d.chatOnly?.(this.model())
  }

  /** A Windows PC without Git Bash: Pi's bash tool has no shell, so no `helm-*` command can run. */
  private noShell(): boolean {
    return this.d.noShell ?? (IS_WIN && !this.d.gitBash)
  }

  /**
   * Computer use always reaches Pi as an MCP tool (the server a Claude chat uses, user: as fast as it
   * can be): one long-lived server instead of a bash + Node start per step, and a screenshot reaches a model that sees
   * pictures as a picture in the reply, not a file it must open with read (one more round trip). Without a shell the
   * browser comes the same way. Not in plan mode, a chat that only reads or the cage: Pi loads no MCP there.
   */
  private ownMcpServers(plan: boolean): PiMcpSet['servers'] | undefined {
    const o = this.d.opts
    if (plan || o.reader || o.guard?.cage) return undefined
    const servers = piOwnMcpServers({
      ...(o.browser && this.noShell() ? { 'helm-browser': { binDir: o.browser.binDir, nodePath: o.browser.nodePath, env: browserEnv(o.browser, this.chatId) } } : {}),
      ...(o.computer && !o.reader ? { 'helm-computer': { binDir: o.computer.binDir, nodePath: o.computer.nodePath, env: { ...computerEnv(o.computer, this.chatId, this.d.seesImages?.(this.model()) === true), HELM_COMPUTER_BRAIN: 'pi' } } } : {})
    })
    if (o.memory) servers['helm-memory'] = { url: o.memory.url, headers: o.memory.headers, exposure: 'direct' }
    const search = o.chatSearch
    if (search) {
      servers[CHAT_SEARCH_SERVER] = {
        command: search.nodePath,
        args: [search.script],
        env: { ELECTRON_RUN_AS_NODE: '1', HELM_CHATS_SOCKET: piLiteral(search.socket), HELM_CHATS_TOKEN: piLiteral(search.token) },
        exposure: 'direct'
      }
    }
    if (o.documentTool && this.noShell()) {
      servers['helm-document'] = {
        command: o.documentTool.nodePath,
        args: [o.documentTool.script, '--mcp', o.projectDir],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        exposure: 'direct'
      }
    }
    return Object.keys(servers).length ? servers : undefined
  }

  /** This process's connectors as Pi MCP registrations (undefined = none). */
  private async mcpServers(plan: boolean): Promise<PiMcpSet['servers'] | undefined> {
    const c = this.d.opts.connectors
    if (!c || plan || this.d.opts.reader || this.d.opts.guard?.cage) return undefined
    try {
      // The resolved set (fresh sign-in headers, `${VAR}`s filled) when the service gives one; else the raw definitions.
      const defs = c.resolve
        ? Object.fromEntries((await c.resolve()).map((r) => [r.name, r.type === 'stdio' ? { type: 'stdio', command: r.command, args: r.args, env: r.env } : { type: 'http', url: r.url, headers: r.headers }]))
        : await c.servers()
      const { servers } = piMcpServers(defs, c.env?.() ?? {})
      return Object.keys(servers).length ? servers : undefined
    } catch {
      return undefined // a connector Helm cannot read: this process runs without them
    }
  }

  /** The definitions can hold tokens: a private file (never the command line, never logged). */
  private writeMcpFile(servers: PiMcpSet['servers']): string | undefined {
    try {
      return writeRunFile(this.d.opts.connectors?.runDir ?? joinPath(this.d.agentDir, 'run'), this.chatId, JSON.stringify({ servers }))
    } catch {
      return undefined // a folder Helm cannot write: this process runs without its connectors
    }
  }

  private onExit(proc: Proc, _code: number | null, _signal: NodeJS.Signals | null): void {
    if (this.proc !== proc) return
    for (const line of proc.framer.end()) this.onLine(line)
    this.proc = undefined
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.resolve(undefined)
    }
    this.pending.clear()
    // Not ready yet = still starting: ensureProcess() reports the failure itself.
    if (!this.turn || !proc.ready) return
    this.mapper.closeOpenTools('stopped')
    if (this.unsticking && !this.disposed) {
      // Helm aborted a quiet request and Pi had to be killed: say what happened, not "stopped unexpectedly".
      const u = this.unsticking
      this.unsticking = undefined
      this.d.emit({ type: 'error', chatId: this.chatId, message: u.error ?? STALL_NO_INTERRUPT })
      this.finishTurn('error')
      return
    }
    if (this.mapper.cancelled || this.disposed) {
      this.finishTurn('cancelled')
      return
    }
    const msg = proc.spawnError ?? MSG_PI_STOPPED
    this.d.emit({ type: 'error', chatId: this.chatId, message: msg, ...(msg === MSG_PI_MISSING ? { fatal: true } : {}) })
    this.finishTurn('error')
  }

  private async stopProcess(proc: Proc | undefined = this.proc): Promise<void> {
    if (!proc || proc.hasExited) return
    const { exitGraceMs } = this.d.timings
    try {
      proc.child.stdin?.end()
    } catch {
      // ignore
    }
    if (await this.waitExit(proc, exitGraceMs)) return
    this.killGroup(proc, 'SIGTERM')
    if (await this.waitExit(proc, exitGraceMs)) return
    this.killGroup(proc, 'SIGKILL')
    await this.waitExit(proc, 1000)
  }

  private async waitExit(proc: Proc, ms: number): Promise<boolean> {
    if (proc.hasExited) return true
    await Promise.race([proc.exited, sleep(ms)])
    return proc.hasExited
  }

  /** Signal the whole process group / tree (Pi + any bash it started); fall back to the child alone. */
  private killGroup(proc: Proc, signal: NodeJS.Signals): void {
    killTree(proc.child.pid, signal, () => {
      try {
        proc.child.kill(signal)
      } catch {
        // ignore
      }
    })
  }

  // ---- protocol ---------------------------------------------------------

  private timing(mark: TimingMark): void {
    this.d.emit({ type: 'activity', chatId: this.chatId, activity: { kind: 'timing', ...mark } })
  }

  private onLine(line: string): void {
    const ev = parseJsonLine(line)
    if (!ev) return
    if (ev.type === 'response') {
      const id = typeof ev.id === 'string' ? ev.id : undefined
      const p = id ? this.pending.get(id) : undefined
      if (id && p) {
        this.pending.delete(id)
        clearTimeout(p.timer)
        p.resolve(ev)
      }
      return
    }
    if (ev.type === 'extension_ui_request') {
      this.onUiRequest(ev)
      return
    }
    if (!this.turn) return
    if (ev.type === 'message_start') this.onUserMessageStart(ev)
    // Without Helm's own relay Pi talks to the server itself: its events are the closest Helm gets.
    if (!this.d.closeRelay && ev.type === 'turn_start') this.timing({ mark: 'request' })
    if (!this.d.closeRelay && ev.type === 'message_start' && (ev.message as Json | undefined)?.role === 'assistant') this.timing({ mark: 'first-sign' })
    const reason = this.mapper.handle(ev)
    if (reason && this.unsticking) void this.afterUnstick()
    else if (reason) void this.settle(reason)
  }

  /**
   * The turn is over: send the plan (plan mode) and the turn's mark (the entry id of
   * its user message, for edit-and-resend / branch), then turn-done.
   */
  private async settle(reason: TurnEndReason): Promise<void> {
    const turn = this.turn
    if (!turn || this.settling) return
    this.settling = true
    try {
      if (this.planTurn && reason === 'complete' && this.lastMessage?.text.trim()) {
        this.d.emit({ type: 'plan', chatId: this.chatId, text: this.lastMessage.text, messageId: this.lastMessage.id })
      }
      const entryId = await this.lastUserEntryId()
      if (entryId && this.turn === turn) this.d.emit({ type: 'turn-mark', chatId: this.chatId, mark: { before: entryId } })
    } finally {
      this.settling = false
      if (this.turn === turn) this.finishTurn(reason)
    }
  }

  /** Entry id of the newest user message in the session (Pi's `get_fork_messages`), or undefined. */
  private async lastUserEntryId(): Promise<string | undefined> {
    if (!this.proc || this.proc.hasExited) return undefined
    const res = await Promise.race([this.request({ type: 'get_fork_messages' }), sleep(3000).then(() => undefined)])
    const messages = ((res?.data ?? {}) as Json).messages
    if (!Array.isArray(messages) || messages.length === 0) return undefined
    const last = messages[messages.length - 1] as Json
    return typeof last.entryId === 'string' ? last.entryId : undefined
  }

  /**
   * A Pi extension wants an answer. Helm's own approval confirm becomes an
   * approval card; any other dialog is dismissed at once so Pi never hangs.
   * Fire-and-forget methods (notify, setStatus...) need no answer.
   */
  private onUiRequest(ev: Json): void {
    const id = typeof ev.id === 'string' ? ev.id : undefined
    const method = typeof ev.method === 'string' ? ev.method : ''
    if (!id || !['select', 'confirm', 'input', 'editor'].includes(method)) return
    const payload = method === 'confirm' ? parseApprovalMessage(ev.message) : undefined
    if (!payload || !this.turn || this.mapper.cancelled) {
      this.write({ type: 'extension_ui_response', id, cancelled: true })
      return
    }
    this.approvals.add(id)
    const card = approvalCard(payload)
    this.d.emit({
      type: 'approval-request',
      chatId: this.chatId,
      requestId: id,
      kind: card.kind,
      title: this.d.scrub(card.title),
      ...(card.detail !== undefined ? { detail: this.d.scrub(card.detail) } : {}),
      ...(payload.toolCallId ? { toolId: payload.toolCallId } : {})
    })
  }

  private nextId(prefix: string): string {
    return `${prefix}${++this.seq}`
  }

  private write(command: Json): boolean {
    const stdin = this.proc?.child.stdin
    if (!stdin || this.proc?.hasExited || stdin.destroyed || !stdin.writable) return false
    try {
      stdin.write(JSON.stringify(command) + '\n')
      return true
    } catch {
      return false
    }
  }

  /** Send a command and wait for its response (undefined on timeout or child death). */
  private request(command: Json, timeoutMs = this.d.timings.requestTimeoutMs): Promise<Json | undefined> {
    const id = this.nextId(String(command.type).charAt(0) || 'c')
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve(undefined)
      }, timeoutMs)
      this.pending.set(id, { resolve, timer })
      if (!this.write({ id, ...command })) {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve(undefined)
      }
    })
  }

  private finishTurn(reason: TurnEndReason): void {
    const turn = this.turn
    if (!turn) return
    this.turn = undefined
    this.unreadSteers = []
    this.denyOpenApprovals()
    if (this.abortTimer) {
      clearTimeout(this.abortTimer)
      this.abortTimer = undefined
    }
    this.d.emit({ type: 'turn-done', chatId: this.chatId, reason })
    turn.resolve()
  }

  private failTurn(message: string, fatal: boolean): Promise<void> {
    if (!this.turn) return Promise.resolve()
    const promise = this.turn.promise
    this.d.emit({ type: 'error', chatId: this.chatId, message, ...(fatal ? { fatal: true } : {}) })
    this.finishTurn('error')
    return promise
  }

  // ---- message building -------------------------------------------------

  /** The server named the model after this chat's note was written: the AI hears it once, before the user's next
* message. */
  private withServedNote(text: string): string {
    const model = this.model()
    if (!model || !servedDiffers(this.served, model) || this.served === this.toldServed) return text
    this.toldServed = this.served
    return `${servedNote(model, this.served)}\n\n${text}`
  }

  private promptText(message: UserMessage): string {
    const others = (message.attachments ?? []).filter((p) => !this.isSendableImage(p))
    if (others.length === 0) return message.text
    const list = others.map((p) => `- ${p}`).join('\n')
    return `${message.text}\n\nAttached files (read them with your tools):\n${list}`
  }

  private isSendableImage(path: string): boolean {
    if (!IMAGE_TYPES[extname(path).toLowerCase()]) return false
    try {
      const st = statSync(path)
      return st.isFile() && st.size <= MAX_IMAGE_BYTES
    } catch {
      return false
    }
  }

  /** The user's own server with "Can see images" off: Pi leaves the picture out of the request, so say so. */
  private tellUnseen(count: number): void {
    if (!count || this.proc?.sees !== false) return
    const what = count === 1 ? 'Your picture was' : `Your ${count} pictures were`
    this.d.emit({
      type: 'computer-note', chatId: this.chatId,
      message: `${what} not sent, because "Can see images" is off for your server. If its model can see pictures, turn that on in Settings > Subscriptions and send your message again.`
    })
  }

  /** Read without blocking. In the order they were attached. */
  private async images(message: UserMessage): Promise<Json[]> {
    const read = (message.attachments ?? []).filter((p) => this.isSendableImage(p)).map(async (path): Promise<Json | null> => {
      try {
        const mimeType = IMAGE_TYPES[extname(path).toLowerCase()]!
        return { type: 'image', data: (await readFile(path)).toString('base64'), mimeType }
      } catch {
        return null // vanished between the size check and the read: skip it
      }
    })
    return (await Promise.all(read)).filter((i): i is Json => i !== null)
  }
}
