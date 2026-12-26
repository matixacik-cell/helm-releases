/**
 * Maps the Claude CLI's stream-json lines to Helm's EngineEvents.
 * Pure (no processes, no IO), so tests replay recorded lines straight into it.
 *
 * Mapping = docs report section A4 (helm-engine-probe/report.md):
 * - session:      `system/init.session_id` (repeats every turn; emitted the first time and when it changes)
 * - text-delta:   `stream_event` content_block_delta / text_delta (top level only)
 * - message-done: the `assistant` line carrying a text block (authoritative text)
 * - tool-start:   the `assistant` line carrying a tool_use block (input is complete there)
 * - tool-end:     `user` line with tool_result (+ structured `tool_use_result` for the summary)
 * - usage:        last API call's usage (message_delta), limit = result.modelUsage[model].contextWindow
 * - turn end: the last result after all native agents and report turns have finished.
 * Child tool traffic stays inside a single step. Permission requests always go to the chat.
 */
import { CLAUDE_COMPUTER_TOOL } from '@shared/computer'
import { subagentTitle, computerResultTitle, knowledgeAddFailed, knowledgeAddInput } from '@shared/step-titles'
import type { EngineEvent, TodoItem, TodoStatus, TurnActivity, TurnEndReason } from '@shared/engine'
import { resultText, toolCode, toolDetail, toolKind, toolResultCode, toolSummary, toolTitle } from './tools'
import { CLAUDE_INSTRUCTIONS_TOOL, CLAUDE_PROPOSE_TOOL, CLAUDE_SETUP_TOOL, instructionsFrom, proposalFrom, setupFrom } from '../../automations/tool'
import { CLAUDE_KNOWLEDGE_ADD_TOOL as CLAUDE_KNOWLEDGE_ADD } from '../../knowledge/engine-glue'
import { CLAUDE_CHECKLIST_TOOL } from '../../plan'
import { checklistItems } from '../../plan/bin/checklist.mjs'

/**
 * Claude Code's plan tools (2.1.319: TodoWrite is gone, these replace it). Their
 * calls never become tool rows: TaskCreate / TaskUpdate results become `todos`
 * events (the task monitor's checklist); TaskList / TaskGet are silent.
 */
export const CLAUDE_TASK_TOOLS = ['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'] as const
const TASK_TOOL_SET = new Set<string>([...CLAUDE_TASK_TOOLS, CLAUDE_CHECKLIST_TOOL])

function todoStatus(v: unknown): TodoStatus | undefined {
  switch (v) {
    case 'pending':
      return 'pending'
    case 'in_progress':
      return 'in_progress'
    case 'completed':
      return 'done'
    case 'deleted':
      return 'removed'
    default:
      return undefined
  }
}

/** TaskCreate / TaskUpdate call + its result -> plan items (undefined = nothing to show). */
export function taskTodos(name: string, input: Obj, result: unknown, content: unknown): TodoItem[] | undefined {
  if (name === 'TaskCreate') {
    const r = isObj(result) && isObj(result.task) ? result.task : undefined
    const text = str(input.subject) ?? str(r?.subject)
    let id = r ? (str(r.id) ?? (typeof r.id === 'number' ? String(r.id) : undefined)) : undefined
    if (!id) {
      // "Task #1 created successfully: ..." when the structured result is missing.
      const raw = typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (isObj(b) ? (str(b.text) ?? '') : '')).join('') : ''
      id = /Task #(\w+)/.exec(raw)?.[1]
    }
    if (!id || !text) return undefined
    return [{ id, text, status: todoStatus(input.status) ?? 'pending' }]
  }
  if (name === 'TaskUpdate') {
    const id = str(input.taskId) ?? (typeof input.taskId === 'number' ? String(input.taskId) : undefined)
    if (!id) return undefined
    const to = isObj(result) && isObj(result.statusChange) ? result.statusChange.to : undefined
    const status = todoStatus(input.status) ?? todoStatus(to)
    const text = str(input.subject)
    if (!status && !text) return undefined
    // A text-only update keeps its status (the reducer merges by id).
    return [{ id, ...(text ? { text } : {}), ...(status ? { status } : {}) }]
  }
  return undefined
}

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** A tool call being written is reported at most this often (the screen's "Writing x (n lines so far)"). */
export const ACTIVITY_EVERY_MS = 1000

/** Context window shown before the first result tells us the real one. */
export const DEFAULT_CONTEXT_WINDOW = 1_000_000

/** The `result` line, boiled down. */
export interface TurnResult {
  reason: TurnEndReason
  /** Plain message when reason is 'error'. */
  errorMessage?: string
  sessionId?: string
}

/** A request the CLI sends us (e.g. a permission prompt) that must be answered on stdin. */
export interface CliControlRequest {
  requestId: string
  subtype: string
  toolName?: string
  /** can_use_tool: the tool's input (echoed back as `updatedInput` on allow). */
  input?: Record<string, unknown>
  /** can_use_tool: the tool_use id (= the tool-start row's id). */
  toolUseId?: string
}

export interface MapOutput {
  events: EngineEvent[]
  result?: TurnResult
  controlRequest?: CliControlRequest
}

interface TextSegment {
  messageId: string
  text: string
  done: boolean
}

interface PendingTool {
  agent?: { description: string; background: boolean }
  name: string
  /** Plan tools keep their input for the result (they never show a row). */
  input?: Obj
  /** propose_automation: no row; its answer becomes the proposal card. */
  proposal?: boolean
  /** propose_instructions: no row; its answer becomes the instructions card. */
  instructions?: boolean
  /** propose_setup (a dot's chat): no row; its answer becomes the setup cards. */
  setup?: boolean
  /** knowledge_add: its input names the step if nothing was saved. */
  saving?: Obj
  /** An edit or write: its call, for the real line numbers in the result. */
  edit?: Obj
}

/** Sum of one API call's usage = how full the context is after that call. */
export function usedTokensOf(usage: unknown): number | undefined {
  if (!isObj(usage)) return undefined
  const total =
    num(usage.input_tokens) +
    num(usage.cache_read_input_tokens) +
    num(usage.cache_creation_input_tokens) +
    num(usage.output_tokens)
  return total > 0 ? total : undefined
}

export class ClaudeStreamMapper {
  sessionId: string | undefined
  model: string | undefined
  limitTokens = DEFAULT_CONTEXT_WINDOW

  /** Per-turn state. */
  private apiMessageId = ''
  private segments = new Map<number, TextSegment>()
  private pendingTools = new Map<string, PendingTool>()
  /** 2.1.348 can report success before a child finishes or just before the next
   * system/init. queued_turn_count excludes task reports. Wait for Claude to
   * actually pick up the report, including when several arrive together. */
  private reportQueued = false
  private parentError: TurnResult | undefined
  ranSubagents = false
  private reportedOutput = 0
  private usageSeenThisTurn = false
  private lastUsed: number | undefined
  private cancelling = false
  private syntheticError: string | undefined
  private fallbackCounter = 0
  private announced = false
  /** Output tokens of each API message of this turn (the live line). */
  private outputByMessage = new Map<string, number>()
  /** uuid of this turn's last top-level message: the turn's cut point (`turn-mark`). */
  lastUuid: string | undefined
  /** Text of this turn's last assistant text message (plan fallback). */
  lastText: string | undefined
  /** Open thinking blocks (index -> when the last sign of thinking was sent) and tool calls being written. */
  private thinking = new Map<number, number>()
  private writing = new Map<number, { tool: string; json: string; sentAt: number; lines: number }>()

  constructor(
    readonly chatId: string,
    sessionId?: string,
    /** The clock for throttling `activity` (tests pass their own). */
    private readonly now: () => number = Date.now
  ) {
    this.sessionId = sessionId
  }

  private activity(activity: TurnActivity, out: MapOutput): void {
    out.events.push({ type: 'activity', chatId: this.chatId, activity })
  }

  /** Call before writing each user message. */
  beginTurn(): void {
    this.apiMessageId = ''
    this.segments.clear()
    this.pendingTools.clear()
    this.reportQueued = false
    this.parentError = undefined
    this.ranSubagents = false
    this.reportedOutput = 0
    this.usageSeenThisTurn = false
    this.outputByMessage.clear()
    this.cancelling = false
    this.syntheticError = undefined
    this.lastUuid = undefined
    this.lastText = undefined
    this.thinking.clear()
    this.writing.clear()
  }

  /** Claude no longer has this conversation: the next one is announced as new. */
  forgetSession(): void {
    this.sessionId = undefined
    this.announced = false
  }

  /** The user asked to stop: failed tool results now read "Stopped". */
  markCancelling(): void {
    this.cancelling = true
  }

  /** Feed one parsed stdout line. */
  handle(line: unknown): MapOutput {
    const out: MapOutput = { events: [] }
    if (!isObj(line)) return out
    // A tool still running (every 30 s; it names its tool as the "parent"): a sign of life, never progress.
    if (line.type === 'tool_progress') {
      const tool = str(line.tool_name)
      if (tool) this.activity({ kind: 'tool-wait', tool, seconds: num(line.elapsed_time_seconds) }, out)
      return out
    }
    if (line.type === 'control_request') {
      this.onControlRequest(line, out)
      return out
    }
    // Sub-agent traffic never reaches the chat UI.
    if (line.parent_tool_use_id !== undefined && line.parent_tool_use_id !== null) return out

    if ((line.type === 'assistant' || line.type === 'user') && typeof line.uuid === 'string' && line.error == null) {
      this.lastUuid = line.uuid
    }
    switch (line.type) {
      case 'system':
        if (line.subtype === 'init' || (line.subtype === 'status' && line.status === 'requesting')) this.reportQueued = false
        if (line.subtype === 'task_started' || line.subtype === 'task_notification') this.onAgentTask(line, out)
        else if (line.subtype === 'init') this.onInit(line, out)
        else if (line.subtype === 'compact_boundary') this.onCompacted(line, out)
        else if (line.subtype === 'status' && line.status === 'requesting') this.activity({ kind: 'request' }, out)
        else if (line.subtype === 'api_retry') {
          // Claude tries the request again by itself (attempt 1 = the first retry, so try 2).
          const status = typeof line.error_status === 'number' ? line.error_status : undefined
          const max = typeof line.max_retries === 'number' ? line.max_retries : undefined
          this.activity({ kind: 'retry', attempt: num(line.attempt) + 1, ...(max !== undefined ? { of: max + 1 } : {}), ...(status !== undefined ? { error: `error ${status}` } : {}) }, out)
        }
        break
      case 'keep_alive':
        this.activity({ kind: 'keepalive' }, out)
        break
      case 'stream_event':
        if (isObj(line.event)) this.onStreamEvent(line.event, out)
        break
      case 'assistant':
        this.onAssistant(line, out)
        break
      case 'user':
        this.onUser(line, out)
        break
      case 'result':
        this.onResult(line, out)
        break
      default:
        // control_response, rate_limit_event, keep_alive...: nothing for the chat UI.
        break
    }
    return out
  }

  /**
   * Close anything still open (used when the turn ends without a `result`,
   * e.g. the process died): open text becomes message-done, running tools end.
   */
  flushOpen(out: EngineEvent[] = []): EngineEvent[] {
    for (const seg of this.segments.values()) {
      if (!seg.done && seg.text.length > 0) {
        out.push({ type: 'message-done', chatId: this.chatId, messageId: seg.messageId, text: seg.text })
      }
      seg.done = true
    }
    this.segments.clear()
    for (const [id, pending] of this.pendingTools) {
      if (pending.input) continue // a plan tool: no row to close
      out.push({
        type: 'tool-end',
        chatId: this.chatId,
        id,
        ok: false,
        ...(pending.agent ? { title: subagentTitle(pending.agent.description, true) } : {}),
        summary: this.cancelling ? 'Stopped' : 'Did not finish'
      })
    }
    this.pendingTools.clear()
    return out
  }

  private onInit(line: Obj, out: MapOutput): void {
    const model = str(line.model)
    if (model) this.model = model
    this.noteSession(str(line.session_id), out)
  }

  /** /compact finished: `compact_metadata {trigger, pre_tokens, post_tokens}` (verified on 2.1.319). */
  private onCompacted(line: Obj, out: MapOutput): void {
    const meta = isObj(line.compact_metadata) ? line.compact_metadata : {}
    const before = num(meta.pre_tokens)
    const after = num(meta.post_tokens)
    out.events.push({
      type: 'compacted',
      chatId: this.chatId,
      ...(before > 0 ? { tokensBefore: before } : {}),
      ...(after > 0 ? { tokensAfter: after } : {})
    })
    if (after > 0) this.pushUsage(after, out)
  }

  private noteSession(sessionId: string | undefined, out: MapOutput): void {
    if (!sessionId || (this.announced && sessionId === this.sessionId)) return
    this.announced = true
    this.sessionId = sessionId
    out.events.push({ type: 'session', chatId: this.chatId, sessionId })
  }

  private onStreamEvent(event: Obj, out: MapOutput): void {
    switch (event.type) {
      case 'ping':
        // "Still here" from the AI service: what it sends while the model thinks without showing words, and also while
        // a request is stuck. Never progress on its own.
        this.activity({ kind: 'keepalive' }, out)
        break
      case 'message_start': {
        const message = isObj(event.message) ? event.message : {}
        this.apiMessageId = str(message.id) ?? `call${++this.fallbackCounter}`
        break
      }
      case 'content_block_start': {
        const block = isObj(event.content_block) ? event.content_block : {}
        const index = num(event.index)
        if (block.type === 'text') {
          this.segments.set(index, { messageId: `${this.apiMessageId}:${index}`, text: '', done: false })
        } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
          this.thinking.set(index, this.now())
          this.activity({ kind: 'thinking', open: true }, out)
        } else if (block.type === 'tool_use') {
          this.writing.set(index, { tool: str(block.name) ?? 'tool', json: '', sentAt: -Infinity, lines: 0 })
        }
        break
      }
      case 'content_block_delta': {
        const delta = isObj(event.delta) ? event.delta : {}
        const index = num(event.index)
        if (delta.type === 'thinking_delta') {
          // Thinking words (models that show them): a sign of real work every few seconds, not per word.
          const sent = this.thinking.get(index)
          if (sent !== undefined && this.now() - sent >= ACTIVITY_EVERY_MS * 5) {
            this.thinking.set(index, this.now())
            this.activity({ kind: 'thinking', open: true }, out)
          }
          break
        }
        if (delta.type === 'input_json_delta') {
          const w = this.writing.get(index)
          const part = str(delta.partial_json)
          if (!w || !part) break
          w.json += part
          const now = this.now()
          if (now - w.sentAt < ACTIVITY_EVERY_MS) break
          // Lines of what it writes so far: the escaped newlines in the call's JSON.
          const lines = (w.json.match(/\\n/g) ?? []).length + 1
          if (lines === w.lines) break
          w.sentAt = now
          w.lines = lines
          const file = /"(?:file_path|path)"\s*:\s*"([^"]+)"/.exec(w.json)?.[1]
          this.activity({ kind: 'writing', tool: w.tool, ...(file ? { file } : {}), lines }, out)
          break
        }
        if (delta.type !== 'text_delta') break
        const text = str(delta.text)
        const seg = this.segments.get(num(event.index))
        if (!text || !seg || seg.done) break
        seg.text += text
        out.events.push({ type: 'text-delta', chatId: this.chatId, messageId: seg.messageId, text })
        break
      }
      case 'content_block_stop': {
        const index = num(event.index)
        this.writing.delete(index)
        if (this.thinking.delete(index)) this.activity({ kind: 'thinking', open: false }, out)
        const seg = this.segments.get(index)
        if (seg && !seg.done && seg.text.length > 0) {
          seg.done = true
          out.events.push({ type: 'message-done', chatId: this.chatId, messageId: seg.messageId, text: seg.text })
        }
        this.segments.delete(index)
        break
      }
      case 'message_delta': {
        const used = usedTokensOf(event.usage)
        // Cumulative per API message: a later delta of the same message replaces the number.
        if (isObj(event.usage) && num(event.usage.output_tokens) > 0) this.outputByMessage.set(this.apiMessageId, num(event.usage.output_tokens))
        if (used !== undefined) this.pushUsage(used, out)
        break
      }
      default:
        break
    }
  }

  private onAssistant(line: Obj, out: MapOutput): void {
    const message = isObj(line.message) ? line.message : {}
    const content = Array.isArray(message.content) ? message.content : []
    // A synthetic assistant line (e.g. model_not_found) is an error, not a reply.
    if (line.error !== undefined && line.error !== null) {
      const text = content.map((b) => (isObj(b) ? (str(b.text) ?? '') : '')).join('\n').trim()
      this.syntheticError = text || str(line.error)
      return
    }
    for (const block of content) {
      if (!isObj(block)) continue
      if (block.type === 'text') this.onAssistantText(str(message.id), str(block.text) ?? '', out, servedOf(message))
      else if (block.type === 'tool_use') this.onToolUse(block, out)
    }
  }

  private onAssistantText(apiId: string | undefined, text: string, out: MapOutput, servedBy?: string): void {
    const served = servedBy ? { servedBy } : {}
    if (text.trim()) this.lastText = text
    // Streamed already? Finish the open segment of this API message with the full text.
    for (const seg of this.segments.values()) {
      if (!seg.done && (!apiId || seg.messageId.startsWith(`${apiId}:`))) {
        seg.done = true
        const finalText = text || seg.text
        if (finalText.length > 0) {
          out.events.push({ type: 'message-done', chatId: this.chatId, messageId: seg.messageId, text: finalText, ...served })
        }
        return
      }
    }
    if (text.trim().length === 0) return
    // No partial messages for this block: send the whole text as one delta, then done.
    const messageId = `${apiId ?? 'msg'}:a${++this.fallbackCounter}`
    out.events.push({ type: 'text-delta', chatId: this.chatId, messageId, text })
    out.events.push({ type: 'message-done', chatId: this.chatId, messageId, text, ...served })
  }

  private onToolUse(block: Obj, out: MapOutput): void {
    const id = str(block.id)
    const name = str(block.name) ?? 'tool'
    if (!id || this.pendingTools.has(id)) return
    // Plan mode's ExitPlanMode becomes the Plan card (chat.ts), not a tool row.
    if (name === 'ExitPlanMode') return
    const input = isObj(block.input) ? block.input : {}
    if (name === 'Agent' || name === 'Task') {
      this.ranSubagents = true
      const description = str(input.description) || str(input.prompt) || ''
      this.pendingTools.set(id, { name, agent: { description, background: false } })
      out.events.push({ type: 'tool-start', chatId: this.chatId, id, kind: 'other', title: subagentTitle(description), tool: name })
      return
    }
    if (TASK_TOOL_SET.has(name)) {
      this.pendingTools.set(id, { name, input })
      return
    }
    if (name === CLAUDE_PROPOSE_TOOL) {
      this.pendingTools.set(id, { name, proposal: true })
      return
    }
    if (name === CLAUDE_INSTRUCTIONS_TOOL) {
      this.pendingTools.set(id, { name, instructions: true })
      return
    }
    if (name === CLAUDE_SETUP_TOOL) {
      this.pendingTools.set(id, { name, setup: true })
      return
    }
    const code = toolCode(name, input)
    this.pendingTools.set(id, { name, ...(name === CLAUDE_KNOWLEDGE_ADD ? { saving: input } : {}), ...(code ? { edit: input } : {}) })
    const detail = toolDetail(name, input)
    out.events.push({
      type: 'tool-start',
      chatId: this.chatId,
      id,
      kind: toolKind(name),
      title: toolTitle(name, input),
      ...(detail !== undefined ? { detail } : {}),
      tool: name,
      ...(code ? { code } : {})
    })
  }

  private onAgentTask(line: Obj, out: MapOutput): void {
    const id = str(line.tool_use_id)
    if (!id) return
    const agent = this.pendingTools.get(id)?.agent
    if (!agent) return
    if (line.subtype === 'task_started') {
      agent.background = line.is_backgrounded === true
    } else if (agent.background) {
      this.reportQueued = true
      this.finishAgent(id, agent.description, line.status === 'completed', str(line.summary) ?? '', out)
    }
  }

  private finishAgent(id: string, description: string, ok: boolean, text: string, out: MapOutput): void {
    this.pendingTools.delete(id)
    const detail = text.trim()
    out.events.push({
      type: 'tool-end', chatId: this.chatId, id, ok, title: subagentTitle(description, true),
      ...(detail ? { detail } : {}), ...(!ok ? { summary: this.cancelling ? 'Stopped' : 'Failed' } : {})
    })
  }

  private onUser(line: Obj, out: MapOutput): void {
    const message = isObj(line.message) ? line.message : {}
    const content = Array.isArray(message.content) ? message.content : []
    for (const block of content) {
      if (!isObj(block) || block.type !== 'tool_result') continue
      const id = str(block.tool_use_id)
      if (!id) continue
      const pending = this.pendingTools.get(id)
      if (!pending) continue
      const ok = block.is_error !== true
      if (pending.agent) {
        const result = isObj(line.tool_use_result) ? line.tool_use_result : {}
        if (ok && (result.isAsync === true || result.status === 'async_launched')) {
          // The launch receipt is internal bookkeeping. The report comes on task_notification.
          pending.agent.background = true
          continue
        }
        // The text in the outer block includes Claude's private hand-back instructions.
        const report = resultText(result.content) || resultText(block.content)
        this.finishAgent(id, pending.agent.description, ok, report, out)
        continue
      }
      this.pendingTools.delete(id)
      if (pending.setup) {
        const proposal = ok ? setupFrom(resultText(block.content)) : undefined
        if (proposal) out.events.push({ type: 'dot-setup', chatId: this.chatId, id, proposal })
        continue
      }
      if (pending.instructions) {
        const proposal = ok ? instructionsFrom(resultText(block.content)) : undefined
        if (proposal) out.events.push({ type: 'instructions-proposal', chatId: this.chatId, id, proposal })
        continue
      }
      if (pending.proposal) {
        const proposal = ok ? proposalFrom(resultText(block.content)) : undefined
        if (proposal) out.events.push({ type: 'automation-proposal', chatId: this.chatId, id, proposal })
        continue
      }
      if (pending.input) {
        const replace = pending.name === CLAUDE_CHECKLIST_TOOL
        const items = !ok ? undefined : replace
          ? checklistItems(pending.input)
          : taskTodos(pending.name, pending.input, line.tool_use_result, block.content)
        if (items && (replace || items.length)) out.events.push({ type: 'todos', chatId: this.chatId, mode: replace ? 'replace' : 'merge', items })
        continue
      }
      const summary =
        !ok && this.cancelling ? 'Stopped' : toolSummary(pending.name, ok, line.tool_use_result, block.content)
      // A computer step's real title is known only now ("Clicked in Finder").
      const title = !ok && pending.name === CLAUDE_KNOWLEDGE_ADD ? knowledgeAddFailed(knowledgeAddInput(pending.saving ?? {})) : ok && (pending.name === CLAUDE_COMPUTER_TOOL || pending.name === CLAUDE_KNOWLEDGE_ADD) ? computerResultTitle(resultText(block.content)) : undefined
      const code = ok && pending.edit ? toolResultCode(pending.name, pending.edit, line.tool_use_result) : undefined
      out.events.push({
        type: 'tool-end',
        chatId: this.chatId,
        id,
        ok,
        ...(summary !== undefined ? { summary } : {}),
        ...(title ? { title } : {}),
        ...(code ? { code } : {})
      })
    }
  }

  private onResult(line: Obj, out: MapOutput): void {
    this.noteSession(str(line.session_id), out)

    // Context limit for the meter: the chat's model, else the biggest window listed.
    const limitBefore = this.limitTokens
    if (isObj(line.modelUsage)) {
      const entries = Object.entries(line.modelUsage).filter(([, v]) => isObj(v)) as [string, Obj][]
      const mine = entries.find(([name]) => name === this.model)?.[1]
      const window = mine ? num(mine.contextWindow) : Math.max(0, ...entries.map(([, v]) => num(v.contextWindow)))
      if (window > 0) this.limitTokens = window
    }

    // Usage without partial messages: the last iteration of this turn.
    if (!this.usageSeenThisTurn && isObj(line.usage) && Array.isArray(line.usage.iterations)) {
      const used = usedTokensOf(line.usage.iterations[line.usage.iterations.length - 1])
      if (used !== undefined) this.pushUsage(used, out)
    } else if (this.usageSeenThisTurn && this.lastUsed !== undefined && this.limitTokens !== limitBefore) {
      // The real limit just arrived from modelUsage: re-send the meter with it.
      out.events.push({ type: 'usage', chatId: this.chatId, usedTokens: this.lastUsed, limitTokens: this.limitTokens })
    }

    if (this.ranSubagents && isObj(line.model_usage_since_last_result)) {
      // Includes all child models. Neither their separate context windows nor
      // their duplicated transcript entries belong in the parent's context meter.
      for (const usage of Object.values(line.model_usage_since_last_result)) {
        if (isObj(usage)) this.reportedOutput += num(usage.outputTokens)
      }
      this.outputByMessage.clear()
      if (this.reportedOutput && this.lastUsed !== undefined) this.pushUsage(this.lastUsed, out)
    }

    const terminal = str(line.terminal_reason) ?? ''
    const aborted = terminal.startsWith('aborted')
    let result: TurnResult
    if (this.cancelling || aborted) {
      result = { reason: 'cancelled' }
    } else if (line.is_error === true) {
      result = { reason: 'error', errorMessage: this.errorText(line) }
    } else {
      result = { reason: 'complete' }
    }
    // A parent error does not terminate a background process. Keep its
    // approval channel open, then report that error after the last child.
    if (result.reason !== 'cancelled' && (this.reportQueued || [...this.pendingTools.values()].some((p) => p.agent?.background))) {
      if (result.reason === 'error') this.parentError ??= result
      return
    }
    if (result.reason === 'complete' && this.parentError) result = this.parentError
    this.flushOpen(out.events)
    if (this.sessionId) result.sessionId = this.sessionId
    out.result = result
  }

  private errorText(line: Obj): string {
    const text = str(line.result)?.trim()
    if (text) return text
    if (this.syntheticError) return this.syntheticError
    if (Array.isArray(line.errors)) {
      const joined = line.errors.filter((e) => typeof e === 'string').join('; ').trim()
      if (joined) return joined
    }
    const reason = str(line.terminal_reason) ?? str(line.subtype) ?? 'unknown'
    return `Claude stopped with an error (${reason}).`
  }

  private onControlRequest(line: Obj, out: MapOutput): void {
    const requestId = str(line.request_id)
    const request = isObj(line.request) ? line.request : {}
    if (!requestId) return
    const toolName = str(request.tool_name)
    const toolUseId = str(request.tool_use_id)
    out.controlRequest = {
      requestId,
      subtype: str(request.subtype) ?? 'unknown',
      ...(toolName !== undefined ? { toolName } : {}),
      ...(isObj(request.input) ? { input: request.input } : {}),
      ...(toolUseId !== undefined ? { toolUseId } : {})
    }
  }

  private pushUsage(used: number, out: MapOutput): void {
    this.usageSeenThisTurn = true
    this.lastUsed = used
    let output = this.reportedOutput
    for (const n of this.outputByMessage.values()) output += n
    out.events.push({ type: 'usage', chatId: this.chatId, usedTokens: used, limitTokens: this.limitTokens, ...(output > 0 ? { turnOutputTokens: output } : {}) })
  }
}

/** The model Anthropic's API says answered (`message.model`); "<synthetic>" lines are Claude Code's own. */
function servedOf(message: Obj): string | undefined {
  const model = typeof message.model === 'string' ? message.model.trim() : ''
  return model && !model.startsWith('<') ? model : undefined
}
