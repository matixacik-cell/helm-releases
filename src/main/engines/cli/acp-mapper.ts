/**
 * ACP `session/update` notifications -> Helm's timeline events. Shapes from the Agent Client
 * Protocol schema (@agentclientprotocol/sdk; Antigravity CLI and Copilot CLI): sessionUpdate =
 * agent_message_chunk, agent_thought_chunk, tool_call, tool_call_update, plan, usage_update,
 * available_commands_update, user_message_chunk. Pure (unit-tested).
 */
import type { EngineEvent, ToolKind, TodoItem } from '@shared/engine'
import { DENIED_SUMMARY } from '@shared/engine'
import { COMPUTER_MCP_SERVER, COMPUTER_TOOL_NAME } from '@shared/computer'
import { baseName, clipTitle, computerResultTitle, computerTitle, describeCommand } from '@shared/step-titles'

type Update = Record<string, unknown> & { sessionUpdate?: string }

/** ACP tool kinds -> Helm's. */
export function acpKind(kind: unknown): ToolKind {
  switch (kind) {
    case 'read':
      return 'read'
    case 'edit':
    case 'delete':
    case 'move':
      return 'edit'
    case 'search':
    case 'fetch':
      return 'search'
    case 'execute':
      return 'bash'
    default:
      return 'other'
  }
}

/** A step's title: a shell command in plain words, else the program's own short title. */
export function acpTitle(u: Update): { title: string; detail?: string } {
  const raw = (u.rawInput ?? {}) as Record<string, unknown>
  const cmd = typeof raw.command === 'string' ? raw.command : undefined
  const locs = Array.isArray(u.locations) ? (u.locations as { path?: string }[]) : []
  const path = locs[0]?.path ?? (typeof raw.file_path === 'string' ? raw.file_path : typeof raw.path === 'string' ? raw.path : undefined)
  if (u.kind === 'execute' && cmd) return { title: describeCommand(cmd).title, detail: cmd }
  const title = typeof u.title === 'string' && u.title.trim() ? u.title.trim() : 'Used a tool'
  // "WriteFile" / "ReadFile src/a.ts" style titles: say it with the file name when there is one.
  if (u.kind === 'edit' && path && !title.includes(baseName(path))) return { title: clipTitle(`Edited ${baseName(path)}`), detail: path }
  if (u.kind === 'read' && path && !title.includes(baseName(path))) return { title: clipTitle(`Read ${baseName(path)}`), detail: path }
  return { title: clipTitle(title.split('\n')[0]!), ...(cmd ? { detail: cmd } : path ? { detail: path } : {}) }
}

const COMPUTER_VERBS = new Set(['apps', 'find', 'tree', 'act', 'shot'])

/**
 * Helm's computer tool (the helm-computer MCP server), however the program names it:
 * Gemini CLI titled an MCP step `computer(action: apps)` and put the server in the permission's
 * `_meta`; other programs give the tool's name ("helm-computer / computer") or its input. A
 * shell command is never it.
 */
export function isHelmComputerTool(tool: Record<string, unknown>): boolean {
  const raw = tool.rawInput && typeof tool.rawInput === 'object' ? (tool.rawInput as Record<string, unknown>) : {}
  if (typeof raw.command === 'string' || tool.kind === 'execute') return false
  const meta = (tool._meta as { 'gemini-cli'?: { mcp?: { server_name?: unknown } } } | undefined)?.['gemini-cli']?.mcp
  if (meta?.server_name === COMPUTER_MCP_SERVER) return true
  const names = [tool.title, tool.name, raw.name, raw.tool, raw.toolName].filter((x): x is string => typeof x === 'string').map((n) => n.trim())
  if (names.some((n) => n === COMPUTER_TOOL_NAME || n.startsWith(`${COMPUTER_TOOL_NAME}(`) || /helm[-_]computer/.test(n))) return true
  return typeof raw.action === 'string' && COMPUTER_VERBS.has(raw.action)
}

/** The computer step's input: the program's rawInput, or what Gemini's `computer(action: act, app: Notes)` title says. */
export function computerToolInput(tool: Record<string, unknown>): { action?: string; app?: string; actions?: { do: string }[] } {
  const raw = tool.rawInput && typeof tool.rawInput === 'object' ? (tool.rawInput as Record<string, unknown>) : {}
  if (typeof raw.action === 'string') return raw as { action: string }
  const title = typeof tool.title === 'string' ? tool.title : ''
  const action = /\baction: *"?([a-z]+)/.exec(title)?.[1]
  const app = /\bapp: *"?([^",)]+)/.exec(title)?.[1]?.trim()
  return { ...(action ? { action } : {}), ...(app ? { app } : {}) }
}

function contentText(c: unknown): string {
  const x = c as { type?: string; text?: string } | undefined
  return x?.type === 'text' && typeof x.text === 'string' ? x.text : ''
}

export class AcpMapper {
  private turn = 0
  private msgIndex = 0
  /** The assistant message being streamed (a tool step in between starts a new one). */
  private open: { id: string; text: string } | undefined
  private started = new Set<string>()
  private ended = new Set<string>()
  /** The last finished message of the turn (plan mode shows it as the plan). */
  lastMessage: { id: string; text: string } | undefined

  constructor(private readonly chatId: string) {}

  beginTurn(): void {
    this.turn++
    this.msgIndex = 0
    this.open = undefined
    this.lastMessage = undefined
    this.started.clear()
    this.ended.clear()
    this.computer.clear()
  }

  private closeMessage(out: EngineEvent[]): void {
    if (!this.open) return
    if (this.open.text) {
      out.push({ type: 'message-done', chatId: this.chatId, messageId: this.open.id, text: this.open.text })
      this.lastMessage = { ...this.open }
    }
    this.open = undefined
  }

  /** The turn ended: the open message is done. */
  endTurn(): EngineEvent[] {
    const out: EngineEvent[] = []
    this.closeMessage(out)
    return out
  }

  map(update: Update): EngineEvent[] {
    const chatId = this.chatId
    const out: EngineEvent[] = []
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = contentText(update.content)
        if (!text) break
        if (!this.open) this.open = { id: `acp-${this.turn}-${++this.msgIndex}`, text: '' }
        this.open.text += text
        out.push({ type: 'text-delta', chatId, messageId: this.open.id, text })
        break
      }
      case 'tool_call': {
        const id = String(update.toolCallId ?? '')
        if (!id) break
        this.closeMessage(out)
        if (!this.started.has(id)) {
          this.started.add(id)
          out.push(this.start(id, update))
        }
        out.push(...this.end(id, update))
        break
      }
      case 'tool_call_update': {
        const id = String(update.toolCallId ?? '')
        if (!id) break
        if (!this.started.has(id)) {
          // An update for a step whose start we never saw: start it now.
          this.closeMessage(out)
          this.started.add(id)
          out.push(this.start(id, update))
        }
        out.push(...this.end(id, update))
        break
      }
      case 'plan': {
        const entries = Array.isArray(update.entries) ? (update.entries as { content?: unknown; status?: unknown }[]) : []
        const status = (s: unknown): TodoItem['status'] => (s === 'completed' ? 'done' : s === 'in_progress' ? 'in_progress' : 'pending')
        out.push({ type: 'todos', chatId, mode: 'replace', items: entries.map((e, i) => ({ id: `p${i + 1}`, text: String(e.content ?? ''), status: status(e.status) })) })
        break
      }
      case 'usage_update': {
        const used = typeof update.used === 'number' ? update.used : 0
        const size = typeof update.size === 'number' ? update.size : 0
        if (size > 0) out.push({ type: 'usage', chatId, usedTokens: used, limitTokens: size })
        break
      }
      default:
        break
    }
    return out
  }

  /** Steps that are Helm's computer tool (their row is a computer row; the result names the real title). */
  private computer = new Set<string>()

  private start(id: string, u: Update): EngineEvent {
    if (isHelmComputerTool(u)) {
      this.computer.add(id)
      return { type: 'tool-start', chatId: this.chatId, id, kind: 'computer', title: computerTitle(computerToolInput(u)), tool: `mcp__${COMPUTER_MCP_SERVER}__${COMPUTER_TOOL_NAME}` }
    }
    const t = acpTitle(u)
    return { type: 'tool-start', chatId: this.chatId, id, kind: acpKind(u.kind), title: t.title, ...(t.detail ? { detail: t.detail } : {}), tool: String(u.kind ?? 'tool') }
  }

  private end(id: string, u: Update): EngineEvent[] {
    if (this.ended.has(id)) return []
    if (u.status !== 'completed' && u.status !== 'failed') return []
    this.ended.add(id)
    const ok = u.status === 'completed'
    const content = Array.isArray(u.content) ? (u.content as { type?: string; content?: unknown }[]) : []
    const text = content.map((c) => (c.type === 'content' ? contentText(c.content) : '')).join('\n').trim()
    const summary = ok ? undefined : /cancel|denied|declin|not allowed|rejected/i.test(text) ? DENIED_SUMMARY : text ? clipTitle(text.split('\n')[0]!, 60) : 'Failed'
    // A computer step's line 1 is its real title ("Clicked in Finder"), line 2 the status (as on Claude and Pi).
    if (this.computer.has(id) && ok) {
      const title = computerResultTitle(text)
      const status = text.split('\n')[1]?.trim()
      return [{ type: 'tool-end', chatId: this.chatId, id, ok, ...(status ? { summary: clipTitle(status, 60) } : {}), ...(title ? { title } : {}) }]
    }
    return [{ type: 'tool-end', chatId: this.chatId, id, ok, ...(summary ? { summary } : {}) }]
  }
}

/** The plan is used up for now. */
export const ACP_LIMIT = /quota|rate limit|429|resource.?exhausted|usage limit|premium request/i

/** A program's error -> one plain line (plan limits and sign-in get words a person can act on). */
export function acpPlainError(label: string, message: string): string {
  const m = message.trim()
  if (ACP_LIMIT.test(m)) return `Your ${label} plan hit its usage limit for now. Try again later, or pick another model.`
  if (/auth|401|403|log ?in|sign in|credential/i.test(m)) {
    const action = label === 'Kimi' ? 'Log in' : label === 'GitHub Copilot' ? 'Settings' : 'Add account'
    return `${label} needs you to sign in again: Settings > Subscriptions > ${label} > ${action}.`
  }
  if (/model.*(not (found|supported|available))|unknown model|invalid model/i.test(m)) return `That model is not on your ${label} plan. Pick another one in the model menu.`
  if (/network|ENOTFOUND|ECONNRESET|timed out|fetch failed/i.test(m)) return `Can't reach ${label}. Check your internet connection and try again.`
  const first = m.split(/\r?\n/)[0] ?? m
  return first.length > 220 ? `${first.slice(0, 219)}…` : first || `${label} hit an error.`
}
