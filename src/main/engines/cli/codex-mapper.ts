/**
 * Codex app-server notifications -> Helm's timeline events (the same rows Claude and Pi
 * make: text, tool steps, plan checklist, context meter, errors, turn end).
 *
 * Shapes from `codex app-server generate-ts` (Codex 0.167.2): ThreadItem types
 * agentMessage, reasoning, commandExecution, fileChange, mcpToolCall, dynamicToolCall,
 * webSearch, imageView, imageGeneration, plan, contextCompaction...; notifications item/started,
 * item/completed, item/agentMessage/delta, turn/plan/updated, thread/tokenUsage/updated,
 * turn/completed, error. Pure: no process, no Electron (unit-tested).
 */
import { memoryStepTitle } from '@shared/memory'
import type { EngineEvent, ToolKind, TodoItem, TurnEndReason } from '@shared/engine'
import { DENIED_SUMMARY } from '@shared/engine'
import { COMPUTER_MCP_SERVER, COMPUTER_TOOL_NAME } from '@shared/computer'
import { baseName, clipTitle, computerResultTitle, computerTitle, describeCommand, webToolTitle } from '@shared/step-titles'
import { CodexAgents } from './codex-agents'
import type { TokenSpend } from '@shared/token-activity'
import { isContextOverflow } from '@shared/context-recovery'

type Item = Record<string, unknown> & { type?: string; id?: string }

export interface CodexMapperOptions {
  chatId: string
  /** Model id for the token grid. */
  model?: string
  now?: () => number
}

/** `/bin/zsh -lc 'npm test'` -> `npm test` (Codex wraps commands in a login shell). */
export function unwrapShell(command: string): string {
  const m = /^\s*(?:\S*\/)?(?:ba|z)?sh(?:\.exe)?\s+-l?c\s+([\s\S]+)$/.exec(command)
  if (!m) return command.trim()
  const rest = m[1]!.trim()
  if ((rest.startsWith("'") && rest.endsWith("'")) || (rest.startsWith('"') && rest.endsWith('"'))) return rest.slice(1, -1).replace(/'\\''/g, "'")
  return rest
}

/** What kind of step a command is, from Codex's own parse of it. */
function commandKind(item: Item): ToolKind {
  const actions = Array.isArray(item.commandActions) ? (item.commandActions as { type?: string }[]) : []
  if (actions.length && actions.every((a) => a.type === 'read')) return 'read'
  if (actions.length && actions.every((a) => a.type === 'search' || a.type === 'listFiles' || a.type === 'read')) return 'search'
  return 'bash'
}

type Change = { path?: string; kind?: { type?: string } | string }
function changeKind(c: Change): string | undefined {
  return typeof c.kind === 'string' ? c.kind : c.kind?.type
}

/** "Edited app.ts", "Created index.html", "Edited 3 files". */
export function fileChangeTitle(item: Item): { title: string; kind: ToolKind; detail?: string } {
  const changes = Array.isArray(item.changes) ? (item.changes as Change[]) : []
  const paths = changes.map((c) => c.path ?? '').filter(Boolean)
  if (changes.length === 1) {
    const c = changes[0]!
    const k = changeKind(c)
    const name = baseName(c.path ?? 'a file')
    return k === 'add'
      ? { title: clipTitle(`Created ${name}`), kind: 'write', detail: c.path! }
      : k === 'delete'
        ? { title: clipTitle(`Deleted ${name}`), kind: 'edit', detail: c.path! }
        : { title: clipTitle(`Edited ${name}`), kind: 'edit', detail: c.path! }
  }
  if (changes.length === 0) return { title: 'Edited files', kind: 'edit' }
  return { title: `Edited ${changes.length} files`, kind: 'edit', detail: paths.join('\n') }
}

/** A step's row title, kind and detail as it starts. */
export function itemStep(item: Item): { kind: ToolKind; title: string; detail?: string; tool: string } | undefined {
  switch (item.type) {
    case 'commandExecution': {
      const cmd = unwrapShell(String(item.command ?? ''))
      return { kind: commandKind(item), title: describeCommand(cmd).title, detail: cmd, tool: 'shell' }
    }
    case 'fileChange': {
      const f = fileChangeTitle(item)
      return { ...f, tool: 'apply_patch' }
    }
    case 'mcpToolCall':
      if (item.server === 'helm-chats') return { kind: 'search', title: item.tool === 'search_chats' ? 'Searched past chats' : 'Read a past chat', tool: String(item.tool) }
      if (isComputerCall(item)) {
        const args = (item.arguments && typeof item.arguments === 'object' ? item.arguments : {}) as Parameters<typeof computerTitle>[0]
        return { kind: 'computer', title: computerTitle(args), tool: `mcp__${COMPUTER_MCP_SERVER}__${COMPUTER_TOOL_NAME}` }
      }
      return { kind: 'other', title: memoryStepTitle(`mcp__${String(item.server)}__${String(item.tool)}`) ?? clipTitle(`Used ${String(item.server ?? 'a tool')}: ${String(item.tool ?? '')}`), tool: `mcp__${String(item.server ?? '')}__${String(item.tool ?? '')}` }
    case 'dynamicToolCall':
      return { kind: 'other', title: clipTitle(`Used ${String(item.tool ?? 'a tool')}`), tool: String(item.tool ?? 'tool') }
    case 'webSearch': {
      const a = item.action as { type?: string; url?: string | null; query?: string | null } | null | undefined
      if (a?.type === 'openPage' || a?.type === 'findInPage') return { kind: 'search', title: webToolTitle('fetch', a.url ?? undefined), ...(a.url ? { detail: a.url } : {}), tool: 'web_search' }
      const q = (typeof item.query === 'string' && item.query) || a?.query || undefined
      return { kind: 'search', title: webToolTitle('search', q ?? undefined), ...(q ? { detail: q } : {}), tool: 'web_search' }
    }
    case 'imageView':
      return { kind: 'read', title: clipTitle(`Looked at ${baseName(String(item.path ?? 'an image'))}`), detail: String(item.path ?? ''), tool: 'view_image' }
    case 'imageGeneration': {
      const prompt = typeof item.revisedPrompt === 'string' && item.revisedPrompt.trim() ? item.revisedPrompt.trim() : undefined
      return { kind: 'other', title: 'Making an image', ...(prompt ? { detail: prompt } : {}), tool: 'image_generation' }
    }
    default:
      return undefined
  }
}

/**
 * The file Codex saved for a finished image generation, when it is a real image path.
 * Inline `result` bytes are not a path: the chat writes those to disk first.
 */
export function generatedImagePath(item: Item): string | undefined {
  const p = typeof item.savedPath === 'string' ? item.savedPath.trim() : ''
  if (!p || p.includes('\0') || p.includes('\n')) return undefined
  if (!(p.startsWith('/') || p.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(p))) return undefined
  if (!/\.(png|jpe?g|gif|webp)$/i.test(p)) return undefined
  return p
}

/** A call of Helm's own computer tool (the helm-computer MCP server the chat gives the thread). */
export function isComputerCall(item: Item): boolean {
  return item.type === 'mcpToolCall' && item.server === COMPUTER_MCP_SERVER && item.tool === COMPUTER_TOOL_NAME
}

/** The text of an MCP result (its text blocks), for a computer step's real title. */
function mcpResultText(item: Item): string {
  const content = (item.result as { content?: unknown } | null | undefined)?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((c) => (c && typeof c === 'object' && (c as { type?: unknown }).type === 'text' ? String((c as { text?: unknown }).text ?? '') : ''))
    .join('\n')
    .trim()
}

/** How a finished step went: ok + one short line. */
export function itemResult(item: Item): { ok: boolean; summary?: string } {
  const status = String(item.status ?? 'completed')
  if (status === 'declined') return { ok: false, summary: DENIED_SUMMARY }
  switch (item.type) {
    case 'commandExecution': {
      const code = typeof item.exitCode === 'number' ? item.exitCode : null
      const ok = status === 'completed' && (code === null || code === 0)
      if (!ok) return { ok, summary: code !== null ? `exit ${code}` : 'Failed' }
      const out = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : ''
      const lines = out ? out.replace(/\n$/, '').split('\n').length : 0
      return { ok, ...(lines ? { summary: `${lines} line${lines === 1 ? '' : 's'}` } : {}) }
    }
    case 'mcpToolCall': {
      const err = item.error as { message?: string } | null | undefined
      const isErr = (item.result as { isError?: unknown } | null | undefined)?.isError === true
      if (status === 'failed' || err) return { ok: false, summary: clipTitle(err?.message ?? 'Failed', 60) }
      if (isComputerCall(item)) {
        // Line 1 of a computer result is its title ("Clicked in Finder"), line 2 the status (as on Claude and Pi).
        const text = mcpResultText(item)
        if (isErr) return { ok: false, summary: clipTitle(text.split('\n')[0] || 'Failed', 60) }
        const line2 = text.split('\n')[1]?.trim()
        return { ok: true, ...(line2 ? { summary: clipTitle(line2, 60) } : {}) }
      }
      return { ok: true }
    }
    case 'dynamicToolCall':
      return { ok: item.success !== false && status !== 'failed' }
    case 'imageGeneration': {
      if (status === 'failed' || item.failure) {
        const kind = (item.failure as { type?: string } | null)?.type
        return { ok: false, summary: kind === 'usageLimitExceeded' ? 'Image limit reached' : 'Could not make the image' }
      }
      return { ok: true, summary: 'image' }
    }
    default:
      return { ok: status !== 'failed' }
  }
}

function todoStatus(s: unknown): TodoItem['status'] {
  return s === 'completed' ? 'done' : s === 'inProgress' ? 'in_progress' : 'pending'
}

export class CodexMapper {
  /** Assistant messages that streamed deltas (so `message-done` does not repeat the text). */
  private streamed = new Map<string, string>()
  private started = new Set<string>()
  private sawText = false
  /** The error line already shown this turn (Codex sends `error` and then a failed turn with the same words). */
  private shownError: string | undefined
  private lastUsage: { input: number; cacheWrite: number; output: number } | undefined
  private spendCount = 0
  /** The plan text of this turn (plan mode). */
  planText = ''
  /** The final assistant message of the turn. */
  lastMessage: { id: string; text: string } | undefined

  readonly agents: CodexAgents

  constructor(private readonly o: CodexMapperOptions) {
    this.agents = new CodexAgents(o.chatId)
  }

  /** A new turn begins: per-turn memory is cleared. */
  beginTurn(): void {
    this.agents.clear()
    this.streamed.clear()
    this.started.clear()
    this.sawText = false
    this.shownError = undefined
    this.planText = ''
    this.lastMessage = undefined
  }

  get chatId(): string {
    return this.o.chatId
  }

  /** One notification -> the events it makes (and a token spend line, when it reports one). */
  map(method: string, params: Record<string, unknown>, childThread?: string): { events: EngineEvent[]; spend?: TokenSpend } {
    const chatId = this.o.chatId
    const out: EngineEvent[] = []
    if (childThread && !this.agents.owns(childThread)) return { events: out }
    if (method === 'item/started' || method === 'item/completed') {
      const item = (params.item ?? {}) as Item
      if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') {
        this.agents.item(item, method === 'item/completed', out)
        return { events: out }
      }
    }
    if (childThread && method !== 'thread/tokenUsage/updated') {
      this.agents.child(childThread, method, params, out)
      return { events: out }
    }
    switch (method) {
      case 'item/agentMessage/delta': {
        const id = String(params.itemId ?? '')
        const delta = typeof params.delta === 'string' ? params.delta : ''
        if (!id || !delta) break
        this.streamed.set(id, (this.streamed.get(id) ?? '') + delta)
        this.sawText = true
        out.push({ type: 'text-delta', chatId, messageId: id, text: delta })
        break
      }
      case 'item/started': {
        const item = (params.item ?? {}) as Item
        const id = String(item.id ?? '')
        const step = itemStep(item)
        if (step && id && !this.started.has(id)) {
          this.started.add(id)
          out.push({ type: 'tool-start', chatId, id, kind: step.kind, title: step.title, ...(step.detail ? { detail: step.detail } : {}), tool: step.tool })
        }
        break
      }
      case 'item/completed': {
        const item = (params.item ?? {}) as Item
        const id = String(item.id ?? '')
        if (item.type === 'agentMessage') {
          const text = typeof item.text === 'string' ? item.text : (this.streamed.get(id) ?? '')
          if (!this.streamed.has(id) && text) out.push({ type: 'text-delta', chatId, messageId: id, text })
          this.streamed.delete(id)
          if (text) {
            this.sawText = true
            this.lastMessage = { id, text }
            out.push({ type: 'message-done', chatId, messageId: id, text })
          }
          break
        }
        if (item.type === 'plan') {
          this.planText = typeof item.text === 'string' ? item.text : ''
          break
        }
        const step = itemStep(item)
        if (!step || !id) break
        if (!this.started.has(id)) {
          // A step that only reported its end (e.g. a quick web search): start it now.
          this.started.add(id)
          out.push({ type: 'tool-start', chatId, id, kind: step.kind, title: step.title, ...(step.detail ? { detail: step.detail } : {}), tool: step.tool })
        }
        const r = itemResult(item)
        // fileChange's paths are known for sure only now: a better title.
        const better =
          item.type === 'fileChange' ? step.title : item.type === 'imageGeneration' && r.ok ? 'Made an image' : isComputerCall(item) && r.ok ? computerResultTitle(mcpResultText(item)) : undefined
        out.push({ type: 'tool-end', chatId, id, ok: r.ok, ...(r.summary ? { summary: r.summary } : {}), ...(better ? { title: better } : {}) })
        // Codex tells the model the picture is already on screen. It is, only once Helm keeps the file.
        if (item.type === 'imageGeneration' && r.ok) {
          const path = generatedImagePath(item)
          if (path) out.push({ type: 'generated-image', chatId, id, path })
        }
        break
      }
      case 'turn/plan/updated': {
        const plan = Array.isArray(params.plan) ? (params.plan as { step?: unknown; status?: unknown }[]) : []
        out.push({ type: 'todos', chatId, mode: 'replace', items: plan.map((p, i) => ({ id: `p${i + 1}`, text: String(p.step ?? ''), status: todoStatus(p.status) })) })
        break
      }
      case 'thread/tokenUsage/updated': {
        const u = (params.tokenUsage ?? {}) as { last?: Record<string, unknown>; modelContextWindow?: unknown }
        const last = u.last ?? {}
        const n = (v: unknown) => (typeof v === 'number' && v > 0 ? v : 0)
        const prompt = n(last.inputTokens)
        const output = n(last.outputTokens)
        // The latest prompt already includes cached input. Any retained
        // reasoning is measured when a later prompt includes it.
        const used = prompt + Math.max(0, output - n(last.reasoningOutputTokens))
        const limit = n(u.modelContextWindow)
        if (!childThread && limit > 0) out.push({ type: 'usage', chatId, usedTokens: used, limitTokens: limit })
        const input = Math.max(0, prompt - n(last.cachedInputTokens))
        const cacheWrite = n(last.cacheWriteInputTokens)
        if (input + cacheWrite + output > 0) {
          this.lastUsage = { input, cacheWrite, output }
          const at = (this.o.now ?? Date.now)()
          return {
            events: out,
            spend: {
              key: `x:${chatId}:${String(params.turnId ?? '')}:${++this.spendCount}`, at,
              model: (childThread ? this.agents.model(childThread) : undefined) ?? this.o.model ?? 'codex',
              input, cacheWrite, output
            }
          }
        }
        break
      }
      case 'error': {
        if (params.willRetry === true) break
        const event = codexErrorEvent(chatId, params.error, 'Codex hit an error.')
        if (event.message === this.shownError) break
        this.shownError = event.message
        out.push(event)
        break
      }
      case 'thread/compacted':
        out.push({ type: 'compacted', chatId })
        break
      default:
        break
    }
    return { events: out }
  }

  /** turn/completed -> why it ended (+ an error line for a failed turn). */
  turnEnd(params: Record<string, unknown>): { reason: TurnEndReason; events: EngineEvent[] } {
    const turn = (params.turn ?? {}) as { status?: unknown; error?: unknown }
    const chatId = this.o.chatId
    if (turn.status === 'interrupted') return { reason: 'cancelled', events: [] }
    if (turn.status === 'failed') {
      const event = codexErrorEvent(chatId, turn.error, 'Codex stopped with an error.')
      return { reason: 'error', events: event.message === this.shownError ? [] : [event] }
    }
    return { reason: 'complete', events: [] }
  }

  get answered(): boolean {
    return this.sawText
  }
}

export function codexErrorEvent(chatId: string, value: unknown, fallback: string): Extract<EngineEvent, { type: 'error' }> {
  const error = value as { message?: unknown; codexErrorInfo?: unknown; data?: { codexErrorInfo?: unknown } } | undefined
  const raw = typeof value === 'string' ? value : typeof error?.message === 'string' ? error.message : fallback
  const overflow = error?.codexErrorInfo === 'contextWindowExceeded' || error?.data?.codexErrorInfo === 'contextWindowExceeded' || isContextOverflow(raw)
  return { type: 'error', chatId, message: plainError(raw), ...(overflow ? { contextOverflow: true } : {}) }
}

/**
 * Codex's error text -> one plain line. Plan limits and sign-in problems get words a
 * person can act on; anything else keeps Codex's own first line.
 */
export function plainError(message: string): string {
  const m = message.trim()
  if (/usage limit|rate limit|429|too many requests|quota/i.test(m)) return 'Your ChatGPT plan hit its usage limit for now. Try again later, or pick another model.'
  if (/401|unauthori[sz]ed|not logged in|sign in again|log in again|refresh token|token (expired|could not be refreshed)/i.test(m))
    return 'ChatGPT needs you to sign in again: Settings > Subscriptions > ChatGPT > Add account.'
  if (/model.*(not (found|supported|available))|does not exist|unsupported model/i.test(m)) return 'That model is not on your ChatGPT plan. Pick another one in the model menu.'
  if (/network|ENOTFOUND|ECONNRESET|timed out|stream disconnected/i.test(m)) return "Can't reach ChatGPT. Check your internet connection and try again."
  const first = m.split(/\r?\n/)[0] ?? m
  return first.length > 220 ? `${first.slice(0, 219)}…` : first || 'Codex hit an error.'
}
