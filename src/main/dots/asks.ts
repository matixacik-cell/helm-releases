/**
 * The shell guard's cards on the dots computer: sending, posting and spending wait for the user's Allow
 * (shared/dot-gate.ts), and deleting outside the dot's folder asks. On the user's Mac these cards are
 * computer use's (ComputerService.askShell); here they are the same card, answered from the user's Mac or
 * the user's phone through the link. `ask:<uuid>` request ids, so they never clash with a brain's own.
 */
import { randomUUID } from 'node:crypto'
import type { EngineEvent } from '@shared/engine'

interface Waiting {
  chatId: string
  resolve(allow: boolean, reason?: string): void
}

export class GuardAsks {
  private readonly asks = new Map<string, Waiting>()

  constructor(private readonly emit: (e: EngineEvent) => void) {}

  /** true = allowed; false or a string (the reason the brain hears) = not. */
  ask(chatId: string, card: { title: string; detail: string }, gone?: AbortSignal): Promise<boolean | string> {
    if (gone?.aborted) return Promise.resolve(false)
    const requestId = `ask:${randomUUID()}`
    return new Promise((resolve) => {
      const onGone = (): void => void this.respond(requestId, false)
      gone?.addEventListener('abort', onGone, { once: true })
      this.asks.set(requestId, {
        chatId,
        resolve: (allow, reason) => {
          gone?.removeEventListener('abort', onGone)
          resolve(allow || (reason ?? false))
        }
      })
      this.emit({ type: 'approval-request', chatId, requestId, kind: 'bash', title: card.title, ...(card.detail ? { detail: card.detail } : {}), heading: 'Tinihero asks first', allowLabel: 'Allow' })
    })
  }

  /**
   * A dot needs the user in its computer (src/runner/computer/): a "<Dot> needs you" card with Take
   * control. Done answers it allowed (the dot carries on), Cancel denied (it stops that step).
   */
  handoff(chatId: string, card: { title: string; heading: string }): { id: string; done: Promise<boolean | string> } {
    const requestId = `ask:${randomUUID()}`
    const done = new Promise<boolean | string>((resolve) => {
      this.asks.set(requestId, { chatId, resolve: (allow, reason) => resolve(allow || (reason ?? false)) })
    })
    this.emit({ type: 'approval-request', chatId, requestId, kind: 'computer', title: card.title, heading: card.heading, allowLabel: 'Done', takeover: true })
    return { id: requestId, done }
  }

  /** false = not one of these cards. */
  respond(requestId: string, allow: boolean, reason?: string): boolean {
    const a = this.asks.get(requestId)
    if (!a) return false
    this.asks.delete(requestId)
    this.emit({ type: 'approval-done', chatId: a.chatId, requestId, allowed: allow })
    a.resolve(allow, reason)
    return true
  }

  /** Every card of this chat still waiting, answered Deny with `reason`. */
  denyChat(chatId: string, reason?: string): number {
    let n = 0
    for (const [id, a] of [...this.asks]) if (a.chatId === chatId && this.respond(id, false, reason)) n++
    return n
  }

  get size(): number {
    return this.asks.size
  }
}
