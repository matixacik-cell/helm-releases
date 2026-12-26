import type { EngineEvent } from '@shared/engine'
import { subagentTitle } from '@shared/step-titles'

type Data = Record<string, unknown>
interface Agent {
  id: string
  description: string
  model?: string
  report?: string
  done?: boolean
  /** A wait or sendInput can repeat an older result while another turn runs. */
  turns: Set<string>
  lastTurn?: string
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

/**
 * Codex app-server 0.177.3. A completed spawn means the *launch* succeeded.
 * Only its child turn or a terminal state in a later wait has the result.
 * Newer collaboration mode gives us an agent path instead of a prompt.
 */
export class CodexAgents {
  private calls = new Map<string, Agent>()
  private threads = new Map<string, Agent>()
  /** In v2 both send_message (no turn) and followup_task report "interacted". */
  private interactions = new Set<string>()

  constructor(private readonly chatId: string) {}

  get running(): boolean {
    return this.interactions.size > 0 || [...this.calls.values()].some((a) => !a.done)
  }

  get unconfirmed(): string[] {
    return [...this.interactions]
  }

  confirmInteraction(thread: string, active: boolean): EngineEvent[] {
    const events: EngineEvent[] = []
    const a = this.threads.get(thread)
    if (this.interactions.delete(thread) && active && a?.done) this.start(a, events)
    return events
  }

  owns(thread: string): boolean {
    return this.threads.has(thread)
  }

  model(thread: string): string | undefined {
    return this.threads.get(thread)?.model
  }

  clear(): void {
    this.calls.clear()
    this.threads.clear()
    this.interactions.clear()
  }

  private start(a: Agent, events: EngineEvent[]): void {
    a.done = false
    delete a.report
    events.push({ type: 'tool-start', chatId: this.chatId, id: a.id, kind: 'other', title: subagentTitle(a.description), tool: 'spawn_agent' })
  }

  private finish(a: Agent, ok: boolean, events: EngineEvent[], detail?: string, summary?: string): void {
    if (a.done) return
    a.done = true
    const report = detail || a.report
    events.push({
      type: 'tool-end', chatId: this.chatId, id: a.id, ok, title: subagentTitle(a.description, true),
      ...(report ? { detail: report } : {}), ...(!ok ? { summary: summary || 'Failed' } : {})
    })
  }

  stop(cancelled: boolean): EngineEvent[] {
    this.interactions.clear()
    const events: EngineEvent[] = []
    for (const agent of this.calls.values()) this.finish(agent, false, events, undefined, cancelled ? 'Stopped' : 'Did not finish')
    return events
  }

  /** One flat step even if spawn, wait, close and a child turn all report the same agent. */
  item(item: Data, completed: boolean, events: EngineEvent[]): void {
    const id = text(item.id)
    if (!id) return
    const activity = item.type === 'subAgentActivity'
    const spawn = activity ? item.kind === 'started' : item.tool === 'spawnAgent'
    const target = activity ? text(item.agentThreadId) : Array.isArray(item.receiverThreadIds) ? text(item.receiverThreadIds[0]) : ''
    const follow = item.tool === 'sendInput' || item.tool === 'followupTask'
    const description = text(item.prompt) || text(item.agentPath).split('/').pop()?.replace(/[_-]/g, ' ') || ''
    if (activity && item.kind === 'interacted' && target) {
      // Wait for the child's active signal before reopening its step. A plain
      // message to an idle agent has no child turn and no new report.
      if (!this.threads.has(target)) {
        const a = { id, description, turns: new Set<string>(), done: true }
        this.threads.set(target, a)
        this.calls.set(id, a)
      }
      if (completed && this.threads.get(target)?.done) this.interactions.add(target)
      return
    }
    const failed = item.status === 'failed' || item.status === 'interrupted'
    if (spawn || (follow && completed && target && !failed)) {
      // A follow-up can target an agent from an earlier message, or reuse a
      // finished step in this turn. Its receipt still contains the OLD result.
      let a = follow ? this.threads.get(target) : this.calls.get(id)
      if (!a) {
        a = { id, description, turns: new Set() }
        this.calls.set(id, a)
        this.start(a, events)
      } else if (follow && a.done) {
        this.start(a, events)
      }
      if (text(item.model)) a.model = text(item.model)
      if (target) this.threads.set(target, a)
      if (completed && (!target || failed)) {
        this.finish(a, false, events, undefined, item.status === 'interrupted' ? 'Stopped' : 'Failed')
      }
    }
    if (!completed || follow) return
    if (activity) {
      const a = target && this.threads.get(target)
      if (a && !a.turns.size && (item.kind === 'completed' || item.kind === 'interrupted')) this.finish(a, item.kind === 'completed', events, undefined, 'Stopped')
      return
    }
    for (const [thread, state] of Object.entries((item.agentsStates ?? {}) as Record<string, Data>)) {
      const a = this.threads.get(thread)
      if (!a || a.turns.size || !state) continue
      const status = text(state.status)
      // A late wait can repeat the last report in the gap between a
      // successful sendInput and the start notification for the new turn.
      if (a.lastTurn && status === 'completed') continue
      if (['completed', 'errored', 'interrupted', 'shutdown', 'notFound'].includes(status)) {
        this.finish(a, status === 'completed', events, text(state.message), status === 'interrupted' || status === 'shutdown' ? 'Stopped' : undefined)
      }
    }
  }

  /** Child words, plans, errors and tools must never replace the main answer. */
  child(thread: string, method: string, params: Data, events: EngineEvent[]): void {
    const a = this.threads.get(thread)
    if (!a) return
    const turn = (params.turn ?? {}) as Data
    const id = text(turn.id)
    const active = method === 'thread/status/changed' && (params.status as Data | undefined)?.type === 'active'
    if (active || method === 'turn/started') {
      this.interactions.delete(thread)
      if (a.done) this.start(a, events)
      if (id) a.turns.add(id)
    }
    const item = (params.item ?? {}) as Data
    if (method === 'item/completed' && item.type === 'agentMessage' && text(item.text)) a.report = text(item.text)
    if (method === 'turn/completed') {
      if (id && a.lastTurn === id) return
      a.turns.delete(id)
      a.lastTurn = id
      if (a.turns.size) return
      const error = (turn.error ?? {}) as Data
      this.finish(a, turn.status === 'completed', events, text(error.message), turn.status === 'interrupted' ? 'Stopped' : undefined)
    }
  }
}
