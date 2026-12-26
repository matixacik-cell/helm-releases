import { handoverTrace, type LiveTrace } from '../../computer/live/timing'
/**
 * One Helm chat = one long-lived `claude -p --input-format stream-json ...` process.
 *
 * - send:    one JSON line on stdin per user message; background agents can take several `result` lines.
 * - cancel:  the interrupt control_request (the process stays alive for the next message).
 *            If no `result` comes back in time, the process is stopped and the turn ends anyway.
 * - dispose: close stdin -> SIGTERM after a grace period -> SIGKILL.
 * - If the process dies, the next send starts a new one with `--resume <session id>`.
 * "Engine stopped" is keyed off the process `exit` event, not stdout EOF (a grandchild
 * can hold stdout open ~30s, report gotcha C1).
 */
import { isContextOverflow } from '@shared/context-recovery'
import { accountContext, type SubscriptionAttempt } from '../../subscriptions/account-chat'
import { applyUsage, claudeLimit, claudeUsage, object, quotaTime } from '../../subscriptions/account-usage'
import { legacyAccountId, type SubscriptionAccountPool } from '../../subscriptions/account-pool'
import {
  ChatBusyError,
  DENIED_MESSAGE,
  REPLY_GUIDE,
  type CutPoint,
  type EmitEvent,
  type EngineChat,
  type StartChatOptions,
  type TurnEndReason,
  type UserMessage,
  type TimingMark
} from '@shared/engine'
import { effortName } from '@shared/models'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { PLAN_ONLY_MESSAGE, PLAN_SHOWN_MESSAGE, planPrompt } from '@shared/plan'
import { STALL_NO_INTERRUPT } from '@shared/waits'
import { buildStarterContext } from '@shared/starter-note'
import { DotMemoryFeed } from '@shared/dot-memory'
import { isStarterSkillsRead } from '../../skills/starter'
import type { AutomationTool } from '../../automations/tool'
import { claudePromptParts } from '../prompt-parts'
import { claudeComputer } from '../../computer/engine-glue'
import { removeRunFile, shieldConnectorEnv, writeRunFile } from '../../connectors/service'
import { CLAUDE_PLAN_TOOL, buildChildEnv, buildClaudeArgs, claudeUnaskedTools, permissionModeFor, readProjectClaudeMd, type ClaudeLaunchOptions } from './launch'
import { LineSplitter } from './line-splitter'
import { CLAUDE_TASK_TOOLS, ClaudeStreamMapper, type CliControlRequest } from './mapper'
import { CLAUDE_CHECKLIST_TOOL } from '../../plan'
import type { ChildLike, SpawnFn } from './process'
import { IS_WIN, launchCommand, type Launcher } from '../../platform'
import { PROGRAM_WAIT_MS, ProgramMissingError, isSpawnMissing, pauseBefore, whenProgramThere } from '../program-wait'
import { approvalDetail, approvalTitle, firstLine, toolKind, truncate } from './tools'

/** How to run Claude right now (found on this machine, re-read per process start). */
export interface ClaudeRuntime {
  /** The CLI (null = not installed: the send fails with a plain-English error). */
  launcher: Launcher | null
  /** Helm's Electron: runs a JS-only (npm) Claude Code as Node. */
  nodePath: string
  /** The user chose their Anthropic API key for Claude (else the CLI's own login). */
  apiKey?: string
  configDir?: string
  /** Windows: Git Bash for CLAUDE_CODE_GIT_BASH_PATH. */
  gitBash?: string | null
  /** Windows: folder for the system-prompt files (`--append-system-prompt-file`). */
  promptDir?: string
  /** propose_automation (never a chat that only reads). */
  automationTool?: AutomationTool
  checklistScript?: string
}

export interface ClaudeChatConfig {
  claudePath: string
  /** Real app: where Claude is and how it signs in (tests leave it out and use claudePath). */
  runtime?: () => ClaudeRuntime
  subscription?: SubscriptionAttempt & { pool: SubscriptionAccountPool }
  spawn: SpawnFn
  /** Helm's own environment, filtered into the child's (tests pass their own). */
  sourceEnv: NodeJS.ProcessEnv
  /** How long to wait for the interrupt's `result` before stopping the process. */
  interruptTimeoutMs: number
  /** Wait between closing stdin, SIGTERM and SIGKILL. */
  stopGraceMs: number
  /** After `exit`, how long to wait for buffered stdout before finishing the turn. */
  exitFlushMs: number
  /**
   * Test knob (HELM_CLAUDE_MODEL, e.g. "haiku" for the e2e test): this model ALWAYS,
   * whatever the chat picked, so a test can never spend Opus usage.
   */
  forceModel?: string
  /** How long a start keeps looking for a missing Claude Code (it may be updating itself). Default PROGRAM_WAIT_MS; 0 = never wait. */
  programWaitMs?: number
}

/** Why a compress did not happen, in plain words. `said` = what the CLI answered. */
export function compressFailure(said: string | undefined): string {
  const why = said?.replace(/^\s*error( during compaction)?:\s*/i, '').trim().replace(/\.$/, '')
  if (why && /not enough messages|nothing to compact/i.test(why)) return 'Nothing to compress yet: the conversation is still small.'
  return `Could not compress this chat: ${why || 'Claude finished without doing it'}. Nothing was changed.`
}

/** Claude Code is not on this computer (Settings > Subscriptions explains how to get it). */
export const MSG_CLAUDE_MISSING = 'Claude Code is not installed on this computer. Open Settings > Subscriptions to set it up, or pick another model.'

interface Turn {
  liveTrace?: LiveTrace
  modelStream?: boolean
  effort?: string
  /** A /compact run (a one-off process with slash commands on). */
  compacting?: boolean
  /** It really shrank the session (the CLI's compact_boundary). */
  compacted?: boolean
  /** What the CLI said instead: never shown as an answer, it is the reason if nothing was compressed. */
  compactSaid?: string
  /** Plan mode turn: the plan arrives through ExitPlanMode (or, failing that, the last text). */
  plan?: boolean
  /** A `plan` event was sent this turn. */
  planShown?: boolean
  /** Last finished assistant text of this turn (plan fallback). */
  lastMessage?: { id: string; text: string }
  /** What was written for this turn (resent once if a cut start dies before saying anything). */
  sent?: { mode: string; line: unknown }
  /** Messages steered in since: they go along when the turn is started again. */
  steered?: unknown[]
  /** Claude has lost the conversation: this turn's message for a new one, with the visible chat in front of it. */
  reload?: () => Promise<unknown>
  /** The message brought the visible chat along (the quiet line says it was reloaded). */
  hasContext?: boolean
  /** The CLI printed at least one line during this turn. */
  heard?: boolean
  planLimit?: boolean
  limitReset?: number
  scopedLimit?: { model: string; reset?: number }
  done: Promise<void>
  resolve: () => void
  cancelRequested: boolean
  cancelTimer?: ReturnType<typeof setTimeout>
  /** The silence clock cut the quiet request: carry on with `note`, or end with `error` (see unstick). */
  unstick?: { note?: string; error?: string; timer?: ReturnType<typeof setTimeout> }
  /** Claude Code's file was gone when it was started (an update swapping it): when that began, and how many restarts since. */
  missing?: { since: number; restarts: number }
}

interface Proc {
  /** It was started on a saved conversation (`--resume`). */
  resumed: boolean
  /** Plan turns omit Agent and Task at launch, even in a chat that was warmed for editing. */
  plan: boolean
  /** Started ahead of the first message, which has not been written yet. */
  unsent?: boolean
  child: ChildLike
  /** Set once the process is gone (exit or spawn error). */
  exited: Promise<void>
  gone: boolean
  /** It could not start: its file was not there (spawn ENOENT). */
  missing?: boolean
  /** Claude's permission mode right now (switched per turn with `set_permission_mode`). */
  mode: string
  effort?: string
  effortChange?: { id: string; complete(result: 'applied' | 'rejected'): void }
}

let interruptCounter = 0

function liveEffort(configured?: string) {
  return configured && ['high', 'xhigh', 'max'].includes(configured) ? 'medium' : configured
}

export class ClaudeChat implements EngineChat {
  readonly chatId: string
  /** Lets the hook judge commands itself when helm-tools is the runner. */
  private guardJudge(): { judge?: string } {
    // A dot's chat: every command goes to Helm (the send rules live there, not in the hook).
    const judge = this.opts.guard?.runner?.native && !this.opts.dot ? this.opts.guard.judge?.(this.chatId) : undefined
    return judge ? { judge } : {}
  }

  private readonly mapper: ClaudeStreamMapper
  private proc: Proc | undefined
  /** What the current process was told from the dot's memory. */
  private memoryFeed: { proc: Proc | undefined; feed: DotMemoryFeed } | undefined
  private turn: Turn | undefined
  private disposed = false
  private stderrTail = ''
  /** Tools that never ask in this process (launch.ts claudeUnaskedTools). */
  private unasked: ReadonlySet<string> = new Set()
  /** "Ask for approval" prompts waiting for the user: request id -> the tool input to echo back. */
  private readonly approvals = new Map<string, Record<string, unknown>>()
  /**
   * Steered messages written to stdin that the CLI has not read yet. The CLI
   * reads a mid-turn user line at its next API call (verified on 2.1.319: one
   * `result`, the answer follows it). If the turn's last call already started,
   * the CLI runs the line as a SECOND turn (own system/init + result), so the
   * Helm turn stays open until that one ends too.
   */
  private unreadSteers: string[] = []
  /** Waiting for the follow-on turn of an unread steer (ends the turn if it never comes). */
  private steerWait: ReturnType<typeof setTimeout> | undefined
  /** Edit-and-resend / branch: start from the old session cut here (cleared once the new session exists). */
  private pendingCut: CutPoint | undefined
  /** A cut start already got its one retry. */
  private cutRetried = false
  /** The saved conversation this chat was opened on (cleared when Claude says it is gone: never tried again). */
  private resumeId: string | undefined
  /** Claude lost the conversation: the next message starts a new one and carries the visible chat. */
  private carry = false

  constructor(
    private readonly opts: StartChatOptions,
    private readonly emit: EmitEvent,
    private readonly config: ClaudeChatConfig
  ) {
    this.chatId = opts.chatId
    this.mapper = new ClaudeStreamMapper(opts.chatId, opts.resumeSessionId)
    this.pendingCut = opts.resumeAt
    this.resumeId = opts.resumeSessionId
  }

  get sessionId(): string | undefined {
    return this.mapper.sessionId
  }

  /** A process started ahead of the first message. It only reads stdin, so nothing reaches Claude until a message is written. */
  private warming: Promise<Proc | undefined> | undefined

  warm(forLive = false): void {
    if (this.disposed || this.turn || this.proc || this.warming) return
    const warming = this.start({ effort: forLive ? liveEffort(this.opts.effort) : undefined }).catch(() => undefined)
    this.warming = warming
    void warming.then((proc) => {
      if (proc) {
        proc.unsent = true
        if (!this.disposed && !proc.gone) this.opts.helperReady?.()
      }
      if (this.warming !== warming) return // a message came first and took it
      this.warming = undefined
      if (proc && this.disposed) void this.stopProcess(proc)
      else if (proc) this.proc = proc
    })
  }

  /** The process that is starting ahead of a message, or a new one. */
  private async acquire(): Promise<Proc> {
    const warming = this.warming
    this.warming = undefined
    const warmed = await warming
    if (warmed && !warmed.gone) {
      if (warmed.plan === !!this.turn?.plan) return warmed
      await this.stopProcess(warmed)
    }
    return this.startWhenThere()
  }

  /**
   * start(), looking again for a few seconds while Claude Code is not there. Its auto-update swaps the file, so a
   * turn waits quietly and finds it afresh. Stop or closing the chat ends the wait.
   */
  private async startWhenThere(mode: { slashCommands?: boolean } = {}): Promise<Proc> {
    const turn = this.turn
    const proc = await whenProgramThere(() => this.start(mode), { waitMs: this.programWaitMs(), still: () => !this.disposed && !turn?.cancelRequested })
    return proc! // start() throws when Claude Code is missing, it never returns null
  }

  private programWaitMs(): number {
    return this.config.programWaitMs ?? PROGRAM_WAIT_MS
  }

  /** Claude could not be started for this turn: the user's Stop wins, else the plain reason. */
  private startFailed(turn: Turn, err: unknown): void {
    if (this.isCurrent(turn) && turn.cancelRequested) {
      this.endTurn('cancelled')
      return
    }
    this.fail(`Could not start Claude: ${(err as Error).message}`, true)
  }

  async send(message: UserMessage): Promise<void> {
    if (this.turn) throw new ChatBusyError(this.chatId)
    const turn = this.newTurn()
    if (this.disposed) {
      this.fail('This chat was closed. Start a new one.', true)
      return turn.done
    }
    this.mapper.beginTurn()
    this.stderrTail = ''

    turn.plan = !!message.plan
    turn.liveTrace = handoverTrace(message)
    const configured = this.opts.effort
    turn.effort = turn.liveTrace && !turn.plan ? liveEffort(configured) : configured
    if (this.proc && this.proc.plan !== turn.plan) {
      const previous = this.proc
      this.proc = undefined
      await this.stopProcess(previous)
      if (!this.isCurrent(turn)) return turn.done
    }
    if (!this.proc || this.proc.gone) {
      let proc: Proc
      try {
        proc = await this.acquire()
      } catch (err) {
        this.startFailed(turn, err)
        return turn.done
      }
      if (this.disposed) {
        void this.stopProcess(proc) // disposed while starting: never keep the process
        return turn.done
      }
      this.proc = proc
    }
    if (!this.isCurrent(turn)) return turn.done
    if (turn.cancelRequested) {
      this.endTurn('cancelled')
      return turn.done
    }
    turn.liveTrace?.mark('chat_process_ready', 'brain')
    if (this.proc && turn.effort && this.proc.effort !== turn.effort) {
      const applied = await this.applyEffort(this.proc, turn.effort)
      if (!this.isCurrent(turn) || turn.cancelRequested) return turn.done
      // Older CLIs may reject the streaming settings command. A typed turn
      // always gets its configured effort, even after a cold Live launch.
      if (!applied && turn.effort === configured) {
        const previous = this.proc
        this.proc = undefined
        if (previous) await this.stopProcess(previous)
        if (!this.isCurrent(turn) || turn.cancelRequested) return turn.done
        try {
          const replacement = await this.acquire()
          if (!this.isCurrent(turn) || this.disposed) {
            void this.stopProcess(replacement)
            return turn.done
          }
          this.proc = replacement
        } catch (error) {
          this.startFailed(turn, error)
          return turn.done
        }
      }
    }
    // The plan process has no subagent tool. Claude still needs the mode switch for ExitPlanMode.
    const mode = message.plan ? 'plan' : permissionModeFor(this.opts.access)
    const proc = this.proc
    if (proc && proc.mode !== mode) {
      this.write({ type: 'control_request', request_id: `helm-mode-${++interruptCounter}`, request: { subtype: 'set_permission_mode', mode } })
      proc.mode = mode
    }
    const loaded = await loadImages(message)
    if (!this.isCurrent(turn)) return turn.done
    // A dot's memory goes in front of the user's words, never in the system prompt (its bytes stay the same for caching):
    // the core when it changed, the lines ranked for this message once per process.
    if (this.memoryFeed?.proc !== this.proc) this.memoryFeed = { proc: this.proc, feed: new DotMemoryFeed() }
    const fed = this.memoryFeed.feed.wrap(message.text, this.opts.dot?.memory?.(message.text))
    const lineOf = (reload: boolean, memory = message.memoryBlock) => {
      const said = (reload && accountContext({ ...message, text: fed.text })?.text) || fed.text
      const text = memory ? memory + '\n\n' + said : said
      const told = text === message.text ? message : { ...message, text }
      // Plan mode: the plan instruction goes in front of the text (images stay as their own blocks).
      const content = userContent(told.plan ? { ...told, text: planPrompt(told.text) } : told, loaded)
      return { type: 'user', message: { role: 'user', content } }
    }
    turn.hasContext = !!message.subscriptionContext
    // A new conversation has not heard the user's memory notes either.
    turn.reload = async () => lineOf(true, message.memoryBlock || (await this.opts.memory?.begin?.().catch(() => '')) || undefined)
    const line = this.carry ? await turn.reload() : lineOf(false)
    if (!this.isCurrent(turn)) return turn.done
    turn.sent = { mode, line }
    turn.liveTrace?.mark('chat_message_sent', 'brain')
    fed.commit()
    // Claude said the conversation is gone before this message was ready.
    if (this.carry && (!this.proc || this.proc.gone)) void this.restartAndResend(turn, 0)
    else this.write(line)
    return turn.done
  }

  /** The reply's first sign of life and its token counts, for the timing log. */
  private timeReply(line: unknown): void {
    if (!isObj(line) || line.type !== 'stream_event' || (line.parent_tool_use_id !== undefined && line.parent_tool_use_id !== null) || !isObj(line.event)) return
    const e = line.event
    const mark = (m: TimingMark): void => this.emit({ type: 'activity', chatId: this.chatId, activity: { kind: 'timing', ...m } })
    if (e.type === 'message_start') {
      this.reply++
      mark({ mark: 'first-sign' })
    } else if (e.type === 'message_delta' && isObj(e.usage) && typeof e.usage.output_tokens === 'number') {
      const split = e.usage.output_tokens_details
      const thinking = isObj(split) && typeof split.thinking_tokens === 'number' ? split.thinking_tokens : undefined
      mark({ mark: 'tokens', reply: String(this.reply), output: e.usage.output_tokens, ...(thinking !== undefined ? { thinking } : {}) })
    }
  }
  private reply = 0

  private async applyEffort(proc: Proc, effort: string) {
    const id = 'helm-effort-' + ++interruptCounter
    let timer: ReturnType<typeof setTimeout> | undefined
    const reply = new Promise<'applied' | 'rejected' | 'timeout'>(resolve => {
      timer = setTimeout(() => resolve('timeout'), 350)
      proc.effortChange = { id, complete: resolve }
    })
    this.write({ type: 'control_request', request_id: id, request: {
      subtype: 'apply_flag_settings', settings: { effortLevel: effort }
    } })
    const result = await reply
    clearTimeout(timer)
    proc.effortChange = undefined
    // A reply may be late. Restore the typed setting before the next request.
    if (result !== 'rejected') proc.effort = effort
    return result === 'applied'
  }

  async steer(message: UserMessage, steerId: string): Promise<boolean> {
    const turn = this.turn
    const proc = this.proc
    if (!turn || turn.cancelRequested || this.disposed || !proc || proc.gone) return false
    const loaded = await loadImages(message)
    if (this.turn !== turn || this.proc !== proc || turn.cancelRequested || proc.gone) return false
    const line = { type: 'user', message: { role: 'user', content: userContent(message, loaded) } }
    this.write(line)
    ;(turn.steered ??= []).push(line)
    this.unreadSteers.push(steerId)
    return true
  }

  /** The CLI started a new API call: every steered line written before it is being read now. */
  private steersRead(): void {
    const ids = this.unreadSteers
    this.unreadSteers = []
    for (const steerId of ids) this.emit({ type: 'steered', chatId: this.chatId, steerId })
  }

  /**
   * Start Claude again and resend this turn's message. Used when a start from a cut session
   * (`--resume-session-at --fork-session`) died before printing anything (seen once in ~10 live
   * runs, never reproduced: one more try), when Claude Code's file was gone as it started
   * (an update swapping it: quiet tries for a few seconds), and when its conversation is gone (conversationLost).
   */
  private async restartAndResend(turn: Turn, afterMs: number): Promise<void> {
    await new Promise((r) => setTimeout(r, afterMs))
    if (!this.isCurrent(turn) || this.disposed || turn.cancelRequested || !turn.sent) {
      if (this.isCurrent(turn)) this.endTurn('cancelled')
      return
    }
    let proc: Proc
    try {
      proc = await this.acquire()
    } catch (err) {
      this.startFailed(turn, err)
      return
    }
    if (!this.isCurrent(turn) || this.disposed) {
      void this.stopProcess(proc)
      return
    }
    this.proc = proc
    if (turn.cancelRequested) {
      this.endTurn('cancelled')
      return
    }
    if (proc.mode !== turn.sent.mode) {
      this.write({ type: 'control_request', request_id: `helm-mode-${++interruptCounter}`, request: { subtype: 'set_permission_mode', mode: turn.sent.mode } })
      proc.mode = turn.sent.mode
    }
    this.write(turn.sent.line)
    for (const line of turn.steered ?? []) this.write(line)
  }

  /**
   * Claude has no conversation under the saved id any more: its own clean-up removed the file (30 days by default,
   * `cleanupPeriodDays`), another program moved it, or it never reached this account. Never a dead end: the id is
   * dropped for good and the same turn goes on in a new conversation that hears the visible chat.
   */
  private conversationLost(proc: Proc): void {
    this.mapper.forgetSession()
    this.resumeId = undefined
    this.pendingCut = undefined
    this.carry = true
    this.proc = undefined
    void this.stopProcess(proc)
    const turn = this.turn
    if (!turn) return
    if (turn.cancelRequested) {
      this.endTurn('cancelled')
    } else if (turn.compacting) {
      this.emit({ type: 'error', chatId: this.chatId, message: 'Nothing to compress: Claude no longer has the earlier conversation. Your next message reloads it from the messages saved here.' })
      this.endTurn('complete')
    } else if (turn.sent) {
      const sent = turn.sent
      void turn.reload!().then((line) => {
        sent.line = line
        return this.restartAndResend(turn, 0)
      })
    }
    // Not sent yet: send() sees `carry` and starts the new conversation itself.
  }

  /** Still the running turn? (cancel/dispose may have ended it while we awaited). */
  private isCurrent(turn: Turn): boolean {
    return this.turn === turn
  }

  async denyPending(reason: string): Promise<number> {
    const ids = [...this.approvals.keys()]
    for (const id of ids) await this.respond(id, false, reason)
    return ids.length
  }

  async respond(requestId: string, allow: boolean, reason?: string): Promise<void> {
    const input = this.approvals.get(requestId)
    if (!input) return
    this.approvals.delete(requestId)
    this.write({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: allow
          ? { behavior: 'allow', updatedInput: input }
          : { behavior: 'deny', message: reason ?? DENIED_MESSAGE }
      }
    })
    this.emit({ type: 'approval-done', chatId: this.chatId, requestId, allowed: allow })
  }

  /** Stop, close, crash: nobody is going to answer the open prompts any more. */
  private denyOpenApprovals(tellCli: boolean): void {
    for (const requestId of [...this.approvals.keys()]) {
      if (tellCli) void this.respond(requestId, false)
      else {
        this.approvals.delete(requestId)
        this.emit({ type: 'approval-done', chatId: this.chatId, requestId, allowed: false })
      }
    }
  }

  /**
   * /compact. Helm's chat process runs with --disable-slash-commands (lean context:
   * none of the user's skills or commands listed), and Claude only compacts when slash
   * commands are on. So this stops the chat process, runs ONE process with slash
   * commands on that resumes the session and gets "/compact", then lets it go; the
   * next message starts the lean process again with --resume (the session id stays
   * the same and resumes from the compact boundary). Verified live on 2.1.319.
   */
  async compact(): Promise<void> {
    if (this.turn) throw new ChatBusyError(this.chatId)
    const turn = this.newTurn()
    turn.compacting = true
    if (this.disposed) {
      this.fail('This chat was closed. Start a new one.', true)
      return turn.done
    }
    if (!(this.mapper.sessionId ?? this.resumeId)) {
      this.emit({ type: 'error', chatId: this.chatId, message: 'Nothing to compress yet: this chat has no conversation.' })
      this.endTurn('complete')
      return turn.done
    }
    this.mapper.beginTurn()
    this.stderrTail = ''
    const lean = this.proc
    this.proc = undefined
    if (lean) await this.stopProcess(lean)
    // A process started ahead of time has the wrong flags for this.
    const unused = await this.warming
    this.warming = undefined
    if (unused) void this.stopProcess(unused)
    let proc: Proc
    try {
      proc = await this.startWhenThere({ slashCommands: true })
    } catch (err) {
      this.startFailed(turn, err)
      return turn.done
    }
    if (this.disposed || !this.isCurrent(turn)) {
      void this.stopProcess(proc)
      return turn.done
    }
    this.proc = proc
    if (turn.cancelRequested) {
      this.endTurn('cancelled')
    } else {
      this.write({ type: 'user', message: { role: 'user', content: '/compact' } })
    }
    await turn.done
    // Let the compact process go right away (synchronously, before any next send can use it).
    if (this.proc === proc) {
      this.proc = undefined
      void this.stopProcess(proc)
    }
  }

  /**
   * The silence clock: the request has been quiet too long. Interrupt it (the CLI answers with a
   * `result`), then either write the note so the same turn carries on, or end the turn with the error.
   */
  async unstick(how: { note: string } | { error: string }): Promise<void> {
    const turn = this.turn
    const proc = this.proc
    if (!turn || turn.cancelRequested || turn.unstick || turn.compacting || !proc || proc.gone) return
    if ('error' in how && this.unreadSteers.length > 0) {
      // An unread steer would run as a fresh turn after an interrupt: stop the process instead (the screen puts
      // the steered message back in the user's queue, which sends it after this error).
      this.unreadSteers = []
      this.proc = undefined
      void this.stopProcess(proc)
      this.emit({ type: 'error', chatId: this.chatId, message: how.error })
      this.endTurn('error')
      return
    }
    turn.unstick = 'note' in how ? { note: how.note } : { error: how.error }
    if ('error' in how) this.mapper.markCancelling()
    this.write({ type: 'control_request', request_id: `helm-int-${++interruptCounter}`, request: { subtype: 'interrupt' } })
    turn.unstick.timer = setTimeout(() => {
      if (this.turn !== turn || !turn.unstick) return
      // The CLI did not answer the interrupt either: stop it; the next send resumes the session.
      const error = turn.unstick.error ?? STALL_NO_INTERRUPT
      turn.unstick = undefined
      this.proc = undefined
      void this.stopProcess(proc)
      this.fail(error, false)
    }, this.config.interruptTimeoutMs)
  }

  async cancel(): Promise<void> {
    const turn = this.turn
    if (!turn) return
    if (turn.unstick) {
      // The user pressed Stop while Helm was cutting a quiet request: it ends as the user's Stop.
      clearTimeout(turn.unstick.timer)
      turn.unstick = undefined
    }
    if (!turn.cancelRequested) {
      this.denyOpenApprovals(true)
      turn.cancelRequested = true
      this.mapper.markCancelling()
      const proc = this.proc
      if (proc && !proc.gone && this.mapper.ranSubagents) {
        // Interrupting only the main request can leave background agents (and their commands)
        // alive. Stop the process group. Its exit closes open rows before changes are collected.
        proc.child.kill('SIGKILL')
      } else if (proc && !proc.gone && this.unreadSteers.length > 0) {
        // An unread steered line would run as a fresh turn right after the interrupt
        // (verified). Stop the process instead; the next send resumes the session.
        this.unreadSteers = []
        this.proc = undefined
        void this.stopProcess(proc)
        this.endTurn('cancelled')
      } else if (proc && !proc.gone) {
        this.write({ type: 'control_request', request_id: `helm-int-${++interruptCounter}`, request: { subtype: 'interrupt' } })
        turn.cancelTimer = setTimeout(() => {
          if (this.turn !== turn) return
          // The CLI did not answer the interrupt: stop the process; the next send resumes the session.
          this.proc = undefined
          void this.stopProcess(proc)
          this.endTurn('cancelled')
        }, this.config.interruptTimeoutMs)
      }
      // No process yet (still starting): send() notices cancelRequested and ends the turn.
    }
    await turn.done
  }

  childPid(): number | undefined {
    return this.proc && !this.proc.gone ? this.proc.child.pid : undefined
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.denyOpenApprovals(false)
    if (this.turn) this.endTurn('cancelled')
    const proc = this.proc
    this.proc = undefined
    if (proc) await this.stopProcess(proc)
  }

  // ---- process -----------------------------------------------------------

  private async start(mode: { slashCommands?: boolean; effort?: string } = {}): Promise<Proc> {
    const held: { release?: () => void } = {}
    try {
      return await this.launch(mode, held)
    } catch (e) {
      held.release?.()
      throw e
    }
  }

  private async launch(mode: { slashCommands?: boolean; effort?: string }, held: { release?: () => void }): Promise<Proc> {
    if (!(await isDirectory(this.opts.projectDir))) {
      throw new Error(`the project folder ${this.opts.projectDir} does not exist`)
    }
    const projectClaudeMd = await readProjectClaudeMd(this.opts.projectDir)
    let resumeSessionId = this.mapper.sessionId ?? this.resumeId
    let resumeAtMessage: string | undefined
    const cut = this.pendingCut
    if (cut) {
      // Keep up to that message, as a new session. No message = nothing to keep: a fresh session.
      if (cut.after && resumeSessionId) resumeAtMessage = cut.after
      else resumeSessionId = undefined
    }
    const plansInGit = await isDirectory(join(this.opts.projectDir, '.git'))
    const browser = this.opts.browser
    const plan = !!this.turn?.plan
    const subagents = !plan && !this.opts.reader && !this.opts.dot && !browser?.dot && !this.opts.guard?.cage && !mode.slashCommands
    const sites = this.opts.sites
    const role = this.opts.reader
    const model = this.config.forceModel ?? this.opts.model
    const effort = this.turn?.effort ?? mode.effort ?? this.opts.effort
    const knowledge = this.opts.knowledge
    // Found afresh for every process: an update may have moved Claude Code since the last one.
    const rt = this.config.runtime?.()
    if (rt && !rt.launcher) throw new ProgramMissingError(MSG_CLAUDE_MISSING)
    const automation = role || browser?.dot ? undefined : rt?.automationTool
    const checklist = rt?.checklistScript && !role && !browser?.dot && !this.opts.pilotOnly && !this.opts.guard?.cage
      ? { script: rt.checklistScript, nodePath: rt.nodePath } : undefined
    const notes = claudePromptParts({
      role,
      browser,
      computer: !!this.opts.computer,
      computerOff: this.opts.computerOff,
      subagents,
      sites: !!sites,
      knowledge,
      automation: !!automation,
      checklist: !!checklist,
      skillsNote: this.opts.starterSkills?.note,
      connectors: !!this.opts.connectors,
      mac: process.platform === 'darwin',
      // The chat's own level, which every typed turn runs at (Live lowers it for its spoken turns only).
      ...(this.opts.effort === undefined ? {} : { effort: { level: effortName('claude', this.opts.effort, model) ?? null } })
    }).map((p) => p.text)
    const systemPrompt = browser?.dot
      ? [this.opts.instructions, REPLY_GUIDE].join('\n\n')
      : buildStarterContext(projectClaudeMd, notes, this.opts.instructions)
    // Computer use: one MCP server + its env (the tool's own description is all Claude needs).
    const computer = role ? undefined : claudeComputer(this.opts.computer, this.chatId)
    const env = buildChildEnv(
      this.config.sourceEnv,
      browser ? { access: browser, chatId: this.chatId } : undefined,
      { ...(rt ? { ...(!this.opts.liveMode && rt.apiKey ? { apiKey: rt.apiKey } : {}), gitBash: rt.gitBash ?? null } : {}), ...(sites ? { sites } : {}), ...(automation ? { automation } : {}), ...(this.opts.starterSkills?.nodeFallback ? { nodeFallback: this.opts.starterSkills.nodeFallback } : {}), ...(this.opts.starterSkills?.noPythonCache ? { noPythonCache: true } : {}) },
      knowledge ? { access: knowledge, chatId: this.chatId } : undefined
    )
    if (this.opts.liveMode === 'fast') env.MAX_THINKING_TOKENS = '0'
    if (rt?.configDir) env.CLAUDE_CONFIG_DIR = rt.configDir
    if (computer) Object.assign(env, computer.env)
    const search = this.opts.chatSearch
    if (search) Object.assign(env, { HELM_CHATS_SOCKET: search.socket, HELM_CHATS_TOKEN: search.token })
    // A dot's chat: its MCP server lists propose_setup (Claude hands its env to the servers it starts).
    if (this.opts.dot && automation) env.HELM_DOT = '1'
    // Read fresh for every process; written to a private file only if any is on. Claude hands its whole
    // environment to the programs it starts (proved with the real CLI), so each connector program gets
    // Helm's private names blanked.
    const read = role ? undefined : await this.opts.connectors?.servers()
    if (read) held.release = () => this.opts.connectors?.release?.(read)
    const memory = this.opts.memory
    const connectors = read || memory ? {
      ...(read && shieldConnectorEnv(read, env)),
      ...(memory && { 'helm-memory': { type: 'http', url: memory.url, headers: memory.headers, alwaysLoad: true } })
    } : undefined
    const runDir = memory?.runDir ?? this.opts.connectors?.runDir
    let connectorFile: string | undefined
    let systemPromptFile: string | undefined
    if (rt?.promptDir && IS_WIN) {
      // Windows caps a command line at 32k characters: hand the prompt over as a file.
      mkdirSync(rt.promptDir, { recursive: true })
      systemPromptFile = join(rt.promptDir, `${this.chatId.replace(/[^A-Za-z0-9_-]/g, '_')}.md`)
      writeFileSync(systemPromptFile, systemPrompt)
    }
    const launch: ClaudeLaunchOptions = {
      access: this.opts.access,
      ...(this.opts.liveMode === 'fast' ? { noThinking: true } : {}),
      systemPrompt,
      ...(systemPromptFile ? { systemPromptFile } : {}),
      ...(rt && IS_WIN ? { nodePath: rt.nodePath } : {}),
      ...(browser ? { browserBinDir: browser.binDir, dotTools: !!browser.dot, ...(browser.handoff ? { browserHandoff: true } : {}), ...(browser.chrome ? { browserChrome: true } : {}) } : {}),
      noAgents: !subagents,
      ...(sites ? { sitesBinDir: sites.binDir } : {}),
      ...(knowledge ? { knowledgeBinDir: knowledge.binDir } : {}),
      ...(automation ? { automationBinDir: automation.binDir } : {}),
      ...(search ? { chatSearch: { nodePath: search.nodePath, script: search.script } } : {}),
      ...(checklist ? { checklist } : {}),
      ...(this.opts.dot && !role ? { dot: true } : {}),
      ...(computer?.unasked.length ? { computerMcp: { servers: computer.mcpServers, unasked: computer.unasked } } : {}),
      ...(connectors && runDir
        ? { connectors, memoryTools: !!memory, writeMcpConfig: (json: string) => (connectorFile = writeRunFile(runDir, this.chatId, json)) }
        : {}),
      ...(role ? { readOnly: true } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(mode.slashCommands ? { slashCommands: true } : {}),
      ...(resumeSessionId ? { resumeSessionId } : {}),
      ...(resumeAtMessage ? { resumeAtMessage } : {}),
      ...(plansInGit ? { plansInGit } : {}),
      ...(this.opts.locks ? { locksUrl: `${this.opts.locks.url}/claude/${encodeURIComponent(this.chatId)}` } : {}),
      ...(this.opts.guard ? { guardUrl: `${this.opts.guard.url}/claude/${encodeURIComponent(this.chatId)}`, ...(this.opts.guard.runner ? { guardRunner: { ...this.opts.guard.runner, ...this.guardJudge() } } : {}), ...(this.opts.guard.cage ? { cage: true } : {}) } : {})
    }
    const args = buildClaudeArgs(launch)
    this.unasked = new Set(claudeUnaskedTools(launch))
    if (this.opts.pilotOnly) {
      args[args.indexOf('--tools') + 1] = ''
      args[args.indexOf('--mcp-config') + 1] = '{"mcpServers":{}}'
    }
    let command = this.config.claudePath
    let argv = args
    if (rt) {
      if (!rt.launcher) throw new ProgramMissingError(MSG_CLAUDE_MISSING)
      const l = launchCommand(rt.launcher, args, rt.nodePath)
      command = l.command
      argv = l.args
      Object.assign(env, l.env)
    }
    const child = this.config.spawn(command, argv, { cwd: this.opts.projectDir, env })

    let markExited!: () => void
    const proc: Proc = { child, resumed: !!resumeSessionId, plan, effort, gone: false, exited: new Promise<void>((r) => (markExited = r)), mode: permissionModeFor(this.opts.access) }
    const splitter = new LineSplitter()
    let stdoutEnded = false
    let onStdoutEnd: (() => void) | undefined

    const handleLines = (lines: string[]) => {
      for (const line of lines) this.onLine(proc, line)
    }
    child.stdout.on('data', (chunk: Buffer) => handleLines(splitter.push(chunk)))
    child.stdout.on('end', () => {
      stdoutEnded = true
      handleLines(splitter.end())
      onStdoutEnd?.()
    })
    child.stdout.on('error', () => {})
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-4000)
    })
    child.stderr.on('error', () => {})
    child.stdin.on('error', () => {}) // EPIPE after the process died: handled via 'exit'

    const gone = (why: string) => {
      if (proc.gone) return
      proc.gone = true
      markExited()
      const finishTurn = () => {
        if (this.proc !== proc) return // already replaced or let go (cancel timeout, dispose)
        if (!stdoutEnded) handleLines(splitter.end())
        this.proc = undefined
        if (this.turn) this.onProcessGoneMidTurn(why, proc)
      }
      // Give already-written stdout a moment to arrive (the `result` may still be in the pipe).
      if (stdoutEnded) finishTurn()
      else {
        const timer = setTimeout(finishTurn, this.config.exitFlushMs)
        onStdoutEnd = () => {
          clearTimeout(timer)
          finishTurn()
        }
      }
    }
    const dropConnectorFile = () => {
      if (connectorFile) removeRunFile(connectorFile)
      held.release?.()
    }
    child.on('exit', (code, signal) => {
      dropConnectorFile()
      gone(signal ? `signal ${signal}` : `exit code ${code ?? '?'}`)
    })
    child.on('error', (err) => {
      dropConnectorFile()
      if (isSpawnMissing(err)) proc.missing = true
      gone(spawnErrorText(err, command))
    })
    return proc
  }

  /** close stdin -> SIGTERM -> SIGKILL, resolved once the process is gone. */
  private async stopProcess(proc: Proc): Promise<void> {
    if (proc.gone) return
    if (proc.unsent) {
      // Started ahead of time and never used. A normal exit would append bookkeeping lines to a resumed conversation's
      // file; stopped outright, the chat is exactly as if this process never ran.
      proc.child.kill('SIGKILL')
      await Promise.race([proc.exited, new Promise<void>((r) => setTimeout(r, this.config.stopGraceMs * 3))])
      return
    }
    try {
      proc.child.stdin.end()
    } catch {
      /* already closed */
    }
    const grace = this.config.stopGraceMs
    const term = setTimeout(() => proc.child.kill('SIGTERM'), grace)
    const kill = setTimeout(() => proc.child.kill('SIGKILL'), grace * 2)
    let giveUpTimer: ReturnType<typeof setTimeout> | undefined
    const giveUp = new Promise<void>((r) => (giveUpTimer = setTimeout(r, grace * 3)))
    await Promise.race([proc.exited, giveUp])
    clearTimeout(term)
    clearTimeout(kill)
    clearTimeout(giveUpTimer)
  }

  private onProcessGoneMidTurn(why: string, proc?: Proc): void {
    const turn = this.turn
    if (!turn) return
    this.denyOpenApprovals(false)
    const events = this.mapper.flushOpen()
    for (const e of events) this.emit(e)
    if (turn.cancelRequested) {
      this.endTurn('cancelled')
      return
    }
    if (turn.unstick?.error !== undefined) {
      const error = turn.unstick.error
      this.fail(error, false)
      return
    }
    // Claude Code's file vanished between finding it and starting it (an update swapping it): look again,
    // quietly, for a few seconds, then resend the message.
    if (proc?.missing && !turn.heard && turn.sent) {
      const missing = (turn.missing ??= { since: Date.now(), restarts: 0 })
      if (Date.now() - missing.since < this.programWaitMs()) {
        void this.restartAndResend(turn, pauseBefore(missing.restarts++))
        return
      }
    }
    // An older Claude Code says it on stderr only.
    if (proc?.resumed && !turn.heard && LOST_CONVERSATION.test(this.stderrTail)) {
      this.conversationLost(proc)
      return
    }
    if (this.pendingCut && !this.cutRetried && !turn.heard && turn.sent) {
      this.cutRetried = true
      void this.restartAndResend(turn, 800)
      return
    }
    const stderr = firstLine(this.stderrTail.split('\n').filter((l) => l.trim()).slice(-1)[0] ?? '')
    const detail = why.startsWith('Could not') ? why : `Claude stopped unexpectedly (${why})`
    this.fail(stderr ? `${detail}: ${truncate(stderr, 200)}` : `${detail}.`, false)
  }

  // ---- stdout ------------------------------------------------------------

  private onLine(proc: Proc, line: string): void {
    // Lines from a process we already let go of (timed-out cancel, dispose) are dropped.
    if (proc !== this.proc) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return // not JSON (a stray log line): ignore
    }
    const sub = this.config.subscription
    const raw = object(parsed)
    if (proc.resumed && isConversationLost(raw)) {
      this.conversationLost(proc)
      return
    }
    if (raw.type === 'control_response' && proc.effortChange) {
      const response = object(raw.response)
      if (response.request_id === proc.effortChange.id) {
        proc.effortChange.complete(response.subtype === 'success' ? 'applied' : 'rejected')
        return
      }
    }
    if (sub && raw.type === 'system' && raw.subtype === 'init') sub.opened?.()
    if (sub && raw.type === 'rate_limit_event') {
      applyUsage(sub.pool, sub.id, claudeUsage(raw))
      const rate = object(raw.rate_limit_info)
      if (this.turn && rate.status === 'rejected' && typeof rate.rateLimitType === 'string' && rate.rateLimitType.startsWith('seven_day_')) {
        const scope = rate.rateLimitType.slice('seven_day_'.length)
        // The CLI uses "overage_included" for the current model's separate allowance.
        const model = scope === 'overage_included' ? this.config.forceModel ?? this.opts.model : scope
        if (model) this.turn.scopedLimit = { model, reset: quotaTime(rate.resetsAt) }
      }
    }
    if (sub && this.turn && raw.error === 'rate_limit' && claudeLimit(raw)) {
      this.turn.planLimit = true
      return
    }
    if (sub && this.turn && !this.turn.cancelRequested && raw.type === 'result' && raw.is_error === true &&
        (this.turn.planLimit || claudeLimit(raw) || (Array.isArray(raw.errors) && raw.errors.some(claudeLimit)))) {
      this.turn.planLimit = true
      this.turn.limitReset = quotaTime(raw.resetsAt)
    }
    if (this.turn) this.timeReply(parsed)
    if (this.turn && isApiCallStart(parsed)) {
      if (this.turn.liveTrace && !this.turn.modelStream) {
        this.turn.modelStream = true
        this.turn.liveTrace.mark('chat_model_stream', 'brain')
      }
      if (this.unreadSteers.length > 0) this.steersRead()
    }
    if (this.steerWait && isObj(parsed) && parsed.type === 'system' && parsed.subtype === 'init') {
      // The follow-on turn of a late steer started: it reads the steer now.
      clearTimeout(this.steerWait)
      this.steerWait = undefined
      this.steersRead()
    }
    if (this.turn) this.turn.heard = true
    const out = this.mapper.handle(parsed)
    if (out.controlRequest) this.answerControlRequest(out.controlRequest)
    // The cut session exists now: later restarts resume it normally.
    if (this.pendingCut && out.events.some((e) => e.type === 'session')) this.pendingCut = undefined
    if (!this.turn) return // between turns: nothing to show
    for (let event of out.events) {
      if (event.type === 'session' && this.carry) {
        this.carry = false
        event = { ...event, replacesContext: true, reloaded: !!this.turn.hasContext }
      }
      if (this.turn.compacting) {
        // A compress is not a reply: text from the CLI here ("Error during compaction: ...") is the reason it failed.
        if (event.type === 'compacted') this.turn.compacted = true
        if (event.type === 'text-delta') continue
        if (event.type === 'message-done') {
          this.turn.compactSaid = event.text
          continue
        }
      }
      if (event.type === 'message-done') this.turn.lastMessage = { id: event.messageId, text: event.text }
      this.emit(event)
    }
    if (sub && this.turn.planLimit && out.result?.reason === 'error' && !this.turn.cancelRequested) {
      const scoped = this.turn.scopedLimit
      sub.limit(scoped?.reset ?? this.turn.limitReset, scoped?.model)
      this.endTurn('error')
      return
    }
    if (out.result && this.turn.compacting && !this.turn.compacted && !this.turn.cancelRequested && out.result.reason !== 'cancelled') {
      // Never silence: the CLI finished and the session did not shrink.
      this.emit({ type: 'error', chatId: this.chatId, message: compressFailure(out.result.errorMessage ?? this.turn.compactSaid) })
      this.endTurn('error')
      return
    }
    if (out.result && this.turn.unstick && !this.turn.cancelRequested) {
      // The interrupt Helm sent for a quiet request came back.
      const u = this.turn.unstick
      this.turn.unstick = undefined
      clearTimeout(u.timer)
      if (u.error !== undefined) {
        this.emit({ type: 'error', chatId: this.chatId, message: u.error })
        this.endTurn('error')
        return
      }
      this.mapper.beginTurn()
      if (this.unreadSteers.length > 0) {
        // The user's steered message runs as the follow-on turn after the interrupt (verified): it is the carry-on.
        const turn = this.turn
        this.steerWait = setTimeout(() => {
          this.steerWait = undefined
          if (this.turn !== turn) return
          this.unreadSteers = []
          this.endTurn('complete')
        }, STEER_FOLLOW_ON_MS)
        return
      }
      // Carry on in the same turn: the note is the next message of this session (the screen never shows it).
      this.write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: u.note ?? '' }] } })
      return
    }
    if (out.result) {
      if (out.result.reason === 'error' && out.result.errorMessage) {
        const lost = !this.turn.cancelRequested && loginLost(out.result.errorMessage)
        const message = lost ? LOGIN_LOST : out.result.errorMessage
        // An account added in Settings has a login of its own: its row there logs in again.
        const loginAgain = lost && (!sub || sub.id === legacyAccountId('claude'))
        this.emit({ type: 'error', chatId: this.chatId, message, ...(loginAgain ? { loginAgain: 'claude' as const } : {}), ...(isContextOverflow(message) ? { contextOverflow: true } : {}) })
      }
      if (out.result.reason === 'complete' && this.unreadSteers.length > 0 && !this.turn.cancelRequested) {
        // A steer came too late for this call: the CLI answers it as a follow-on turn.
        this.mapper.beginTurn()
        const turn = this.turn
        this.steerWait = setTimeout(() => {
          this.steerWait = undefined
          if (this.turn !== turn) return
          this.unreadSteers = []
          this.endTurn('complete')
        }, STEER_FOLLOW_ON_MS)
        return
      }
      this.endTurn(this.turn.cancelRequested ? 'cancelled' : out.result.reason)
    }
  }

  /**
   * The CLI asks Helm something. "May I run this tool?" becomes an approval card on
   * "Ask for approval" (Bypass permissions answers it itself); the answer goes back in respond(). Outside a turn
   * nobody could answer, so it is denied instead of leaving the CLI waiting.
   */
  private answerControlRequest(req: CliControlRequest): void {
    if (req.subtype === 'can_use_tool' && req.toolName === CLAUDE_PLAN_TOOL) {
      // Plan mode's "here is my plan": show it as the Plan card, and keep Claude from building.
      const turn = this.turn
      const plan = typeof req.input?.plan === 'string' ? req.input.plan.trim() : ''
      const text = plan || turn?.lastMessage?.text || this.mapper.lastText || ''
      if (turn && !turn.cancelRequested && text) {
        turn.planShown = true
        this.emit({ type: 'plan', chatId: this.chatId, text })
      }
      this.write({
        type: 'control_response',
        response: { subtype: 'success', request_id: req.requestId, response: { behavior: 'deny', message: PLAN_SHOWN_MESSAGE } }
      })
      return
    }
    if (req.subtype === 'can_use_tool' && this.turn && !this.turn.cancelRequested && req.toolName &&
        ((req.toolName === CLAUDE_CHECKLIST_TOOL && this.config.runtime?.().checklistScript &&
          !this.opts.reader && !this.opts.browser?.dot && !this.opts.pilotOnly && !this.opts.guard?.cage) ||
          (CLAUDE_TASK_TOOLS as readonly string[]).includes(req.toolName))) {
      // Keeping the plan (task monitor checklist) never needs the user's OK, in any mode.
      this.write({
        type: 'control_response',
        response: { subtype: 'success', request_id: req.requestId, response: { behavior: 'allow', updatedInput: req.input ?? {} } }
      })
      return
    }
    if (req.subtype === 'can_use_tool' && this.opts.starterSkills && [this.opts.starterSkills.dir, ...(this.opts.starterSkills.extraDirs ?? [])].some((d) => isStarterSkillsRead(req.toolName, req.input, d))) {
      // Reading Helm's built-in skills (and installed market skills) never needs the user's OK, in any mode. Only those folders.
      this.write({
        type: 'control_response',
        response: { subtype: 'success', request_id: req.requestId, response: { behavior: 'allow', updatedInput: req.input ?? {} } }
      })
      return
    }
    if (req.subtype === 'can_use_tool' && this.turn && !this.turn.cancelRequested && this.opts.access === 'full' && !this.opts.dot) {
      // Bypass permissions: the program still asks about a few paths of its own. No card: yes, unless this turn only looks.
      // A Hero keeps its own gates.
      const ok = (this.proc?.mode !== 'plan' && !this.opts.reader) || this.unasked.has(req.toolName ?? '')
      this.write({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: req.requestId,
          response: ok ? { behavior: 'allow', updatedInput: req.input ?? {} } : { behavior: 'deny', message: PLAN_ONLY_MESSAGE }
        }
      })
      return
    }
    if (req.subtype === 'can_use_tool' && this.turn && !this.turn.cancelRequested) {
      const name = req.toolName ?? 'a tool'
      const input = req.input ?? {}
      this.approvals.set(req.requestId, input)
      const detail = approvalDetail(name, input)
      this.emit({
        type: 'approval-request',
        chatId: this.chatId,
        requestId: req.requestId,
        kind: toolKind(name),
        title: approvalTitle(name, input),
        ...(detail !== undefined ? { detail } : {}),
        ...(req.toolUseId !== undefined ? { toolId: req.toolUseId } : {})
      })
    } else if (req.subtype === 'can_use_tool') {
      this.write({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: req.requestId,
          response: { behavior: 'deny', message: 'The turn was stopped, so this was not allowed.' }
        }
      })
    } else {
      this.write({
        type: 'control_response',
        response: { subtype: 'error', request_id: req.requestId, error: `Tinihero does not support ${req.subtype}` }
      })
    }
  }

  private write(message: unknown): void {
    if (this.proc) this.proc.unsent = false
    const proc = this.proc
    if (!proc || proc.gone) return
    try {
      proc.child.stdin.write(`${JSON.stringify(message)}\n`)
    } catch {
      /* the process is going away; 'exit' finishes the turn */
    }
  }

  // ---- turn bookkeeping --------------------------------------------------

  private newTurn(): Turn {
    let resolve!: () => void
    const done = new Promise<void>((r) => (resolve = r))
    const turn: Turn = { done, resolve, cancelRequested: false }
    this.turn = turn
    return turn
  }

  private fail(message: string, fatal: boolean): void {
    this.emit({ type: 'error', chatId: this.chatId, message, ...(fatal ? { fatal } : {}) })
    this.endTurn('error')
  }

  /** Emits the one and only turn-done of the current turn. */
  private endTurn(reason: TurnEndReason): void {
    const turn = this.turn
    if (!turn) return
    this.turn = undefined
    if (turn.cancelTimer) clearTimeout(turn.cancelTimer)
    if (turn.unstick?.timer) clearTimeout(turn.unstick.timer)
    if (this.steerWait) clearTimeout(this.steerWait)
    this.steerWait = undefined
    this.unreadSteers = []
    this.denyOpenApprovals(false)
    // A plan turn that never called ExitPlanMode: its answer is the plan.
    if (turn.plan && !turn.planShown && reason === 'complete' && turn.lastMessage?.text.trim()) {
      this.emit({ type: 'plan', chatId: this.chatId, text: turn.lastMessage.text, messageId: turn.lastMessage.id })
    }
    if (this.mapper.lastUuid) this.emit({ type: 'turn-mark', chatId: this.chatId, mark: { after: this.mapper.lastUuid } })
    this.emit({ type: 'turn-done', chatId: this.chatId, reason })
    turn.resolve()
  }
}

/** How long a late steer's follow-on turn may take to start before the Helm turn ends anyway. */
const STEER_FOLLOW_ON_MS = 5_000

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** What Claude Code says when `--resume` names a conversation it does not have (seen on 2.1.357). */
const LOST_CONVERSATION = /^No conversation found with session ID\b/m

function isConversationLost(line: Record<string, unknown>): boolean {
  return line.type === 'result' && line.is_error === true && (line.startup_failure_reason === 'resume_target_not_found' ||
    (Array.isArray(line.errors) && line.errors.some((e) => typeof e === 'string' && LOST_CONVERSATION.test(e))))
}

/**
 * Claude's server refused the login. `claude auth status` reads only what is saved on this computer, so a cancelled
 * or expired login still counts as connected until the first message comes back with one of these.
 */
const LOGIN_LOST_WORDS = /please run \/login|not logged in|login (?:has )?expired|authentication_(?:error|failed)|invalid authentication credentials|oauth token (?:has )?(?:been )?(?:revoked|expired)|api error: 401/i
const loginLost = (message: string): boolean => LOGIN_LOST_WORDS.test(message)
const LOGIN_LOST = 'Claude needs you to log in again.'

/** A top-level `message_start` = the CLI is making a new API call. */
function isApiCallStart(line: unknown): boolean {
  return (
    isObj(line) &&
    line.type === 'stream_event' &&
    (line.parent_tool_use_id === undefined || line.parent_tool_use_id === null) &&
    isObj(line.event) &&
    line.event.type === 'message_start'
  )
}

/** Images Claude can see directly (Anthropic image blocks; 5 MB API limit per image). */
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
}
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

/** An image block for a file, or undefined (not an image, too big, unreadable: sent as a path instead). */
function imageBlock(path: string): ContentBlock | undefined {
  const mime = IMAGE_TYPES[extname(path).toLowerCase()]
  if (!mime) return undefined
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size > MAX_IMAGE_BYTES) return undefined
    return { type: 'image', source: { type: 'base64', media_type: mime, data: readFileSync(path).toString('base64') } }
  } catch {
    return undefined
  }
}

type ImagesLoaded = Map<string, ContentBlock>

/** A message's images, read without blocking. Nothing to wait for when it has none, so the turn starts as before. */
async function loadImages(message: UserMessage): Promise<ImagesLoaded | undefined> {
  const files = message.attachments?.filter((p) => p.length > 0) ?? []
  if (files.length === 0) return undefined
  const loaded: ImagesLoaded = new Map()
  await Promise.all(
    files.map(async (path) => {
      const mime = IMAGE_TYPES[extname(path).toLowerCase()]
      if (!mime) return
      try {
        const st = await stat(path)
        if (!st.isFile() || st.size > MAX_IMAGE_BYTES) return
        loaded.set(path, { type: 'image', source: { type: 'base64', media_type: mime, data: (await readFile(path)).toString('base64') } })
      } catch {
        // unreadable: sent as a path instead
      }
    })
  )
  return loaded
}

/**
 * The stdin `content` for a user message. Images go in as image blocks (Claude
 * sees them; verified live on 2.1.319 with haiku); other files are listed by path
 * for Claude to Read. Every attachment's path is listed so Claude can refer to it.
 */
export function userContent(message: UserMessage, loaded?: ImagesLoaded): string | ContentBlock[] {
  const files = message.attachments?.filter((p) => p.length > 0) ?? []
  if (files.length === 0) return message.text
  const images: ContentBlock[] = []
  const imagePaths: string[] = []
  const others: string[] = []
  for (const f of files) {
    const block = loaded ? loaded.get(f) : imageBlock(f)
    if (block) {
      images.push(block)
      imagePaths.push(f)
    } else others.push(f)
  }
  let text = message.text
  if (imagePaths.length) text += `\n\nAttached images (shown to you; saved at):\n${imagePaths.map((f) => `- ${f}`).join('\n')}`
  if (others.length) text += `\n\nAttached files (read them with the Read tool):\n${others.map((f) => `- ${f}`).join('\n')}`
  if (images.length === 0) return text
  return [{ type: 'text', text }, ...images]
}

function spawnErrorText(err: Error, claudePath: string): string {
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'ENOENT') return `Could not find Claude Code at ${claudePath}`
  return `Could not run Claude Code (${code ?? err.message})`
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}
