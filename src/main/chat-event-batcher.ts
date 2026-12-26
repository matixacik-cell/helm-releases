/**
 * Sends chat events to the windows at most once per frame, like the terminal's output batching.
 * Everything keeps its order; text deltas that follow each other in one message become one event.
 */
import type { EngineEvent } from '@shared/engine'

export const CHAT_EVENT_FLUSH_MS = 16

export class ChatEventBatcher {
  private queue: EngineEvent[] = []
  /** Where each chat's newest queued event is: only that one can absorb the next delta. */
  private readonly newest = new Map<string, number>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly send: (events: EngineEvent[]) => void,
    private readonly flushMs = CHAT_EVENT_FLUSH_MS
  ) {}

  push(event: EngineEvent): void {
    const at = this.newest.get(event.chatId)
    const last = at === undefined ? undefined : this.queue[at]
    if (event.type === 'text-delta' && last?.type === 'text-delta' && last.messageId === event.messageId) {
      this.queue[at!] = { ...last, text: last.text + event.text }
      return
    }
    this.newest.set(event.chatId, this.queue.length)
    this.queue.push(event)
    this.timer ??= setTimeout(() => this.flush(), this.flushMs)
  }

  /** Send what is waiting now. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.queue.length) return
    const events = this.queue
    this.queue = []
    this.newest.clear()
    this.send(events)
  }
}
