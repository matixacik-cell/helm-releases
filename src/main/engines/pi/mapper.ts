/**
 * Maps Pi RPC agent events (stdout JSON lines) to Helm's EngineEvent union.
 * Pure state machine: no process, no I/O, so fixtures can be replayed through
 * it directly.
 *
 * Turn end is `agent_settled` (NOT `agent_end`, which fires once per retry).
 * The mapper never emits `turn-done` itself: `handle()` returns the reason and
 * the chat emits exactly one `turn-done` per send.
 */
import { computerCommandInput, computerResultTitle, knowledgeAddCommand, knowledgeAddFailed, subagentTitle } from '@shared/step-titles'
import { mapCodeText } from '@shared/step-code'
import { DENIED_MESSAGE, DENIED_SUMMARY, type EmitEvent, type TurnActivity, type TurnEndReason } from '@shared/engine'
import { piSpendOf, type TokenSpend } from '@shared/token-activity'
import { NO_ANSWER_START, NO_ANSWER_SUMMARY, PI_REPLY_CUT, REPLY_CUT_SUMMARY } from '@shared/waits'
import { CONTEXT_WINDOW } from './config'
import { scanTextToolCalls, textCallSafeLength } from '@shared/text-tool-calls'
import { dotIdOfChat } from '@shared/dots'
import { isContextOverflow } from '@shared/context-recovery'
import { friendlyPiError, type ProviderMessages, type TextScrubber } from './errors'
import { readRefusal } from './provider-cause'
import { SUBAGENT_TOOL } from './subagent'
import { resultText, toolCode, toolDetail, toolKind, toolResultCode, toolSummary, toolTitle } from './tools'
import { isPlanCommand, mentionsPlan, parsePlanOutput } from '../../plan'
import { instructionsFrom, isInstructionsCommand, isProposeCommand, isSetupCommand, proposalFrom, setupFrom } from '../../automations/tool'

type Json = Record<string, unknown>

interface AssistantMessage {
  id: string
  /** Text already sent as text-delta (as Pi wrote it, before scrubbing: compared with message_end). */
  emitted: string
  /** Leading whitespace held back (Pi sends a lone "\n\n" text before tool calls). */
  held: string
  /** The end of the text so far, while it could still be the start of a secret. */
  tail: string
  /** Every delta as Pi sent it, and how much of it went on (tool-call markup never does). */
  raw: string
  fed: number
}

export interface PiEventMapperOptions {
  chatId: string
  emit: EmitEvent
  scrub: (s: string) => string
  /** Scrubs answer text. Default: `scrub`, with nothing held back between deltas. */
  textScrub?: TextScrubber
  /** Message id factory (tests pass a deterministic one). */
  newMessageId?: () => string
  /** One model reply's token numbers (Profile's grid). */
  onSpend?: (spend: TokenSpend) => void
  /** One reply's output tokens, and how many were thinking (undefined = the service did not say). */
  onTokens?: (reply: string, output: number, thinking?: number) => void
  /** The error words of this chat's provider right now (missing/undefined = the DeepSeek gate's own). */
  messages?: () => ProviderMessages | undefined
  /** The clock for throttling `activity` (tests pass their own). */
  now?: () => number
}

/** A tool call being written is reported at most this often (the screen's "Writing x (n lines so far)"). */
export const PI_ACTIVITY_EVERY_MS = 1000

function obj(v: unknown): Json | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined
}

function textOf(message: Json): string {
  const content = message.content
  if (!Array.isArray(content)) return ''
  return content
    .map((b) => {
      const block = obj(b)
      return block?.type === 'text' && typeof block.text === 'string' ? block.text : ''
    })
    .join('')
}

/** What a subagent was asked to do, for its row. */
const agentTask = (args: Json): string => String(args.description || args.prompt || '')

let idCounter = 0

export class PiEventMapper {
  /** Context window for the meter (updated from get_state). */
  limitTokens = CONTEXT_WINDOW
  private readonly chatId: string
  private readonly emit: EmitEvent
  private readonly scrub: (s: string) => string
  private readonly textScrub: TextScrubber
  private readonly newMessageId: () => string
  private readonly onSpend: ((spend: TokenSpend) => void) | undefined
  private readonly onTokens: PiEventMapperOptions['onTokens']
  private readonly messages: (() => ProviderMessages | undefined) | undefined
  private readonly now: () => number
  /** Tool calls being written (content index -> tool, when last reported, lines then). */
  private readonly writing = new Map<number, { tool: string; sentAt: number; lines: number; json: string }>()
  private thinkingOpen = false
  /** This reply showed thinking. */
  private thought = false

  private current: AssistantMessage | undefined
  private pendingError: string | undefined
  private cancelRequested = false
  /** Output tokens of this turn so far, subagents included (the live line). */
  private turnOutput = 0
  /** The chat's own context, as last reported: a subagent's never counts there. */
  private usedTokens = 0
  /** Running tools: id -> name + args (tool_execution_end does not repeat the args). */
  private readonly openTools = new Map<string, { name: string; args: Json; hidden?: boolean }>()

  constructor(opts: PiEventMapperOptions) {
    this.chatId = opts.chatId
    this.emit = opts.emit
    this.scrub = opts.scrub
    this.onSpend = opts.onSpend
    this.onTokens = opts.onTokens
    this.messages = opts.messages
    this.now = opts.now ?? Date.now
    this.textScrub = opts.textScrub ?? { scrub: opts.scrub, hold: () => 0 }
    const prefix = `pi-${Date.now().toString(36)}-${(idCounter++).toString(36)}`
    let n = 0
    this.newMessageId = opts.newMessageId ?? (() => `${prefix}-${n++}`)
  }

  /** Reset per-turn state; call right before sending a prompt. */
  beginTurn(): void {
    this.current = undefined
    this.pendingError = undefined
    this.cancelRequested = false
    this.turnOutput = 0
    this.openTools.clear()
    this.writing.clear()
    this.thinkingOpen = false
  }

  private activity(activity: TurnActivity): void {
    this.emit({ type: 'activity', chatId: this.chatId, activity })
  }

  /** Thinking blocks and tool calls being written: signs of real work (the silence clock, the live line). */
  private onAssistantEvent(ame: Json): void {
    const index = typeof ame.contentIndex === 'number' ? ame.contentIndex : 0
    if (ame.type === 'thinking_start') {
      this.thinkingOpen = true
      this.thought = true
      this.activity({ kind: 'thinking', open: true })
    } else if (ame.type === 'thinking_end') {
      this.thinkingOpen = false
      this.activity({ kind: 'thinking', open: false })
    } else if (ame.type === 'toolcall_start') {
      const block = obj((obj(ame.partial)?.content as unknown[] | undefined)?.[index])
      this.writing.set(index, { tool: typeof block?.name === 'string' ? block.name : 'tool', sentAt: -Infinity, lines: 0, json: '' })
    } else if (ame.type === 'toolcall_delta' && typeof ame.delta === 'string') {
      const w = this.writing.get(index)
      if (!w) return
      w.json += ame.delta
      const now = this.now()
      if (now - w.sentAt < PI_ACTIVITY_EVERY_MS) return
      const lines = (w.json.match(/\\n/g) ?? []).length + 1
      if (lines === w.lines) return
      w.sentAt = now
      w.lines = lines
      const file = /"(?:path|file_path)"\s*:\s*"([^"]+)"/.exec(w.json)?.[1]
      this.activity({ kind: 'writing', tool: w.tool, ...(file ? { file } : {}), lines })
    } else if (ame.type === 'toolcall_end') {
      this.writing.delete(index)
    }
  }

  /** The user pressed stop: the coming "aborted" errors are not shown as errors. */
  markCancelled(): void {
    this.cancelRequested = true
  }

  get cancelled(): boolean {
    return this.cancelRequested
  }

  /**
   * Feed one Pi event. Returns the turn's end reason when the turn settled
   * (`agent_settled`), otherwise undefined.
   */
  handle(ev: Json): TurnEndReason | undefined {
    switch (ev.type) {
      case 'message_start': {
        const message = obj(ev.message)
        if (message?.role === 'assistant') {
          this.startMessage()
          this.activity({ kind: 'request' })
        }
        return undefined
      }
      case 'message_update': {
        const ame = obj(ev.assistantMessageEvent)
        if (ame?.type === 'text_delta' && typeof ame.delta === 'string') this.textDelta(ame.delta)
        // thinking_* deltas are deliberately NOT shown as answer text (only that it thinks).
        else if (ame) this.onAssistantEvent(ame)
        return undefined
      }
      case 'message_end': {
        const message = obj(ev.message)
        if (message?.role === 'assistant') this.endMessage(message)
        return undefined
      }
      case 'tool_execution_start': {
        const id = String(ev.toolCallId ?? '')
        const name = String(ev.toolName ?? '')
        const args = obj(ev.args) ?? {}
        if (!id) return undefined
        // A bare `helm-plan ...` keeps no tool row: the task monitor's checklist shows it.
        const command = name === 'bash' && typeof args.command === 'string' ? args.command : ''
        // So does `helm-automation propose`: the proposal card shows instead.
        if (command && (isPlanCommand(command) || isProposeCommand(command) || isInstructionsCommand(command) || isSetupCommand(command))) {
          this.openTools.set(id, { name, args, hidden: true })
          return undefined
        }
        this.openTools.set(id, { name, args })
        if (name === SUBAGENT_TOOL) {
          this.emit({ type: 'tool-start', chatId: this.chatId, id, kind: 'other', title: this.scrub(subagentTitle(agentTask(args))), tool: name })
          return undefined
        }
        const detail = toolDetail(name, args)
        const code = toolCode(name, args)
        this.emit({
          type: 'tool-start',
          chatId: this.chatId,
          id,
          kind: command && computerCommandInput(command) ? 'computer' : toolKind(name),
          title: this.scrub(toolTitle(name, args)),
          ...(detail !== undefined ? { detail: this.scrub(detail) } : {}),
          tool: name,
          ...(code ? { code: mapCodeText(code, this.scrub) } : {})
        })
        return undefined
      }
      case 'tool_execution_update': {
        // A subagent finished one reply: its tokens count into this chat, its context does not.
        const reply = ev.toolName === SUBAGENT_TOOL ? obj(obj(obj(ev.partialResult)?.details)?.reply) : undefined
        if (reply) this.countReply(reply)
        return undefined
      }
      case 'tool_execution_end': {
        const id = String(ev.toolCallId ?? '')
        const started = id ? this.openTools.get(id) : undefined
        if (!started) return undefined
        this.openTools.delete(id)
        const ok = ev.isError !== true
        if (started.name === SUBAGENT_TOOL) {
          const error = obj(obj(ev.result)?.details)?.error
          const detail = ok ? resultText(ev.result).trim() : this.cancelRequested ? '' : friendlyPiError(typeof error === 'string' ? error : resultText(ev.result), this.scrub, this.messages?.())
          this.emit({
            type: 'tool-end', chatId: this.chatId, id, ok, title: this.scrub(subagentTitle(agentTask(started.args), true)),
            ...(detail ? { detail: this.scrub(detail) } : {}), ...(!ok ? { summary: this.cancelRequested ? 'Stopped' : 'Failed' } : {})
          })
          return undefined
        }
        const command = started.name === 'bash' && typeof started.args.command === 'string' ? started.args.command : ''
        if (ok && command && mentionsPlan(command)) {
          const items = parsePlanOutput(resultText(ev.result))
          if (items) this.emit({ type: 'todos', chatId: this.chatId, mode: 'replace', items: items.map((i) => ({ ...i, text: this.scrub(i.text ?? '') })) })
        }
        if (ok && command && isProposeCommand(command)) {
          const p = proposalFrom(resultText(ev.result))
          if (p) {
            const proposal = { ...p, name: this.scrub(p.name), prompt: this.scrub(p.prompt), ...(p.folder ? { folder: this.scrub(p.folder) } : {}) }
            this.emit({ type: 'automation-proposal', chatId: this.chatId, id, proposal })
          }
        }
        if (ok && command && isSetupCommand(command)) {
          const p = setupFrom(resultText(ev.result))
          if (p) this.emit({ type: 'dot-setup', chatId: this.chatId, id, proposal: JSON.parse(this.scrub(JSON.stringify(p))) as typeof p })
        }
        if (ok && command && isInstructionsCommand(command)) {
          const p = instructionsFrom(resultText(ev.result))
          if (p) {
            const sections = Object.fromEntries(Object.entries(p.sections).map(([k, v]) => [k, this.scrub(v ?? '')]))
            this.emit({ type: 'instructions-proposal', chatId: this.chatId, id, proposal: { sections } })
          }
        }
        if (started.hidden) return undefined
        // A computer step: line 1 of its output is its real title ("Clicked in Finder"), line 2 the status.
        const computer = command && computerCommandInput(command) ? resultText(ev.result) : undefined
        const saved = command ? knowledgeAddCommand(command) : undefined
        const savedLine = saved ? resultText(ev.result).replace(/^Error: /, '').split('\n') : undefined
        const raw = saved ? (ok ? savedLine![1]?.trim() || undefined : savedLine![0]?.trim()) : computer !== undefined ? (ok ? computer.split('\n')[1]?.trim() || undefined : computer.split('\n')[0]?.trim()) : toolSummary(started.name, obj(ev.args) ?? started.args, ev.result, !ok)
        // Pressing Deny blocks the tool with DENIED_MESSAGE (meant for the model): show a short label instead.
        // The same for Helm's other answers meant for the model: an unanswered card, a reply cut off by its size cap.
        const summary = !ok && raw?.startsWith(DENIED_MESSAGE.slice(0, 30)) ? DENIED_SUMMARY : !ok && raw?.startsWith(NO_ANSWER_START.slice(0, 30)) ? NO_ANSWER_SUMMARY : !ok && raw && PI_REPLY_CUT.test(raw) ? REPLY_CUT_SUMMARY : raw
        const title = saved ? (ok ? computerResultTitle(savedLine![0] ?? '') : knowledgeAddFailed(saved)) : ok && computer !== undefined ? computerResultTitle(computer) : undefined
        const code = ok ? toolResultCode(started.name, started.args, ev.result) : undefined
        this.emit({
          type: 'tool-end',
          chatId: this.chatId,
          id,
          ok,
          ...(summary !== undefined ? { summary: this.scrub(summary) } : {}),
          ...(title ? { title: this.scrub(title) } : {}),
          ...(code ? { code: mapCodeText(code, this.scrub) } : {})
        })
        return undefined
      }
      case 'auto_retry_start': {
        // Pi will try again; only the final failure is shown. The silence clock hears about it (try 2 = the first retry).
        this.pendingError = undefined
        const attempt = typeof ev.attempt === 'number' ? ev.attempt : 1
        const max = typeof ev.maxAttempts === 'number' ? ev.maxAttempts : undefined
        this.activity({ kind: 'retry', attempt: attempt + 1, ...(max !== undefined ? { of: max + 1 } : {}) })
        return undefined
      }
      case 'auto_retry_end':
        if (ev.success === false && typeof ev.finalError === 'string') this.pendingError = ev.finalError
        else if (ev.success === true) this.pendingError = undefined
        return undefined
      case 'extension_error': {
        const raw = typeof ev.error === 'string' ? ev.error : 'extension error'
        this.emit({ type: 'error', chatId: this.chatId, message: this.scrub(`Pi extension error: ${raw}`) })
        return undefined
      }
      case 'agent_settled':
        this.flushTail()
        return this.settle()
      default:
        return undefined
    }
  }

  /** Close any tool rows still open (e.g. the child died); used before an error turn-done. */
  closeOpenTools(summary: string): void {
    for (const [id, t] of this.openTools) {
      if (t.hidden) continue
      this.emit({ type: 'tool-end', chatId: this.chatId, id, ok: false, summary, ...(t.name === SUBAGENT_TOOL ? { title: this.scrub(subagentTitle(agentTask(t.args), true)) } : {}) })
    }
    this.openTools.clear()
  }

  private startMessage(): void {
    this.flushTail()
    this.thought = false
    this.current = { id: this.newMessageId(), emitted: '', held: '', tail: '', raw: '', fed: 0 }
  }

  private emitText(id: string, text: string): void {
    if (text) this.emit({ type: 'text-delta', chatId: this.chatId, messageId: id, text: this.textScrub.scrub(text) })
  }

  /** The message will get no more text: whatever waited goes out, scrubbed. */
  private flushTail(): void {
    const cur = this.current
    if (!cur?.tail) return
    const tail = cur.tail
    cur.tail = ''
    cur.emitted += tail
    this.emitText(cur.id, tail)
  }

  private textDelta(delta: string): void {
    if (!this.current) this.startMessage()
    const cur = this.current!
    // A tool call written as text (`<invoke name=...>`, `<tool_call>`...) never reaches the screen:
    // Helm's text-tools extension runs it for real or asks again (text-tools.ts).
    cur.raw += delta
    const safe = textCallSafeLength(cur.raw)
    if (safe <= cur.fed) return
    const ready = cur.raw.slice(cur.fed, safe)
    cur.fed = safe
    this.feedText(cur, ready)
  }

  private feedText(cur: AssistantMessage, delta: string): void {
    if (cur.emitted.length === 0 && (cur.held + delta).trim().length === 0) {
      cur.held += delta
      return
    }
    const text = cur.emitted.length === 0 ? cur.held + delta : delta
    cur.held = ''
    const pending = cur.tail + text
    const keep = this.textScrub.hold(pending)
    const ready = pending.slice(0, pending.length - keep)
    cur.tail = pending.slice(pending.length - keep)
    cur.emitted += ready
    this.emitText(cur.id, ready)
  }

  private emitUsage(): void {
    this.emit({ type: 'usage', chatId: this.chatId, usedTokens: this.usedTokens, limitTokens: this.limitTokens, ...(this.turnOutput > 0 ? { turnOutputTokens: this.turnOutput } : {}) })
  }

  /** One reply of a subagent: into Profile's grid and this turn's count. */
  private countReply(reply: Json): void {
    const spend = piSpendOf(reply)
    if (!spend) return
    this.onSpend?.(spend)
    this.turnOutput += spend.output
    if (this.usedTokens > 0) this.emitUsage()
  }

  private endMessage(message: Json): void {
    const cur = this.current ?? { id: this.newMessageId(), emitted: '', held: '', tail: '', raw: '', fed: 0 }
    this.current = undefined
    const said = textOf(message)
    // Normally Helm's extension already took any text-form tool call out; this is the fallback.
    const scan = scanTextToolCalls(said)
    const text = scan.found ? scan.clean : said
    if (text.trim().length > 0) {
      // Catch up if some text never arrived as deltas (message_end is authoritative). Held-back text is part of it.
      if (text !== cur.emitted && text.startsWith(cur.emitted)) this.emitText(cur.id, text.slice(cur.emitted.length))
      else this.emitText(cur.id, cur.tail)
      // Pi keeps the server's own `model` when it differs from the name asked for (pi-ai `responseModel`).
      const servedBy = typeof message.responseModel === 'string' && message.responseModel.trim() ? message.responseModel.trim() : undefined
      this.emit({ type: 'message-done', chatId: this.chatId, messageId: cur.id, text: this.textScrub.scrub(text), ...(servedBy ? { servedBy } : {}) })
    } else this.emitText(cur.id, cur.tail)

    const spend = piSpendOf(message)
    if (spend) this.onSpend?.(spend)

    const usage = obj(message.usage)
    const total = typeof usage?.totalTokens === 'number' ? usage.totalTokens : 0
    if (typeof usage?.output === 'number' && usage.output > 0) {
      this.turnOutput += usage.output
      // Pi says 0 both for "none" and for "the service did not tell": after visible thinking, 0 means the second.
      const thinking = typeof usage.reasoning === 'number' && (usage.reasoning > 0 || !this.thought) ? usage.reasoning : undefined
      this.onTokens?.(cur.id, usage.output, thinking)
    }
    if (total > 0) {
      this.usedTokens = total
      this.emitUsage()
    }

    const stop = message.stopReason
    if (stop === 'error' || stop === 'aborted') {
      const raw = typeof message.errorMessage === 'string' ? message.errorMessage : 'unknown error'
      const isAbort = stop === 'aborted' || /operation was aborted|^aborted$/i.test(raw)
      if (!(isAbort && this.cancelRequested)) this.pendingError = raw
    }
  }

  private settle(): TurnEndReason {
    if (this.cancelRequested) {
      this.closeOpenTools('stopped')
      this.pendingError = undefined
      return 'cancelled'
    }
    this.closeOpenTools('stopped')
    if (this.pendingError !== undefined) {
      // The words of the provider this chat really uses (an OpenRouter limit is not "DeepSeek is busy").
      const m = this.messages?.()
      const message = friendlyPiError(this.pendingError, this.scrub, m, !!dotIdOfChat(this.chatId))
      const overflow = isContextOverflow(this.pendingError)
      const planLimit = readRefusal(this.pendingError)?.cause === 'plan-limit'
      this.pendingError = undefined
      this.emit({ type: 'error', chatId: this.chatId, message, ...(overflow ? { contextOverflow: true } : {}), ...(planLimit ? { planLimit: true } : {}) })
      return 'error'
    }
    return 'complete'
  }
}
