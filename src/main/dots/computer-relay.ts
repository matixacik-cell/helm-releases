import { dotIdOfChat, type Dot } from '@shared/dots'
import type { EmitEvent, EngineEvent } from '@shared/engine'
import { BadCommandError, type Command } from '../browser/commands'
import type { RemoteDots } from './remote'
import type { DotComputerTools } from './tools'
import { DOT_NAME } from '@shared/edition'

interface Computer {
  id: string
  browser: boolean
  terminal: boolean
  desktop?: boolean
}

export class DotComputerRelay implements DotComputerTools {
  private readonly computers = new Map<string, Computer>()
  private readonly cards = new Map<string, Extract<EngineEvent, { type: 'approval-request' }>>()

  constructor(private readonly remote: () => RemoteDots | null, private readonly emit: EmitEvent) {}

  async prepare(dot: Dot): Promise<void> {
    const remote = this.remote()
    if (!remote?.supportsLocalComputer) return
    try {
      const computer = await remote.computerCall(dot.id, 'attach', { name: dot.name, look: dot.look }) as Computer
      if (remote.supportsLocalComputer) this.computers.set(dot.id, computer)
    } catch {
      this.computers.delete(dot.id)
    }
  }

  available(dot: string): { browser: boolean; terminal: boolean; desktop?: boolean } {
    return this.computers.get(dot) ?? { browser: false, terminal: false }
  }

  remoteId(dot: string): string | undefined {
    return this.computers.get(dot)?.id
  }

  /** This Mac's dot whose computer the dots computer calls `remoteId`. */
  localId(remoteId: string): string | undefined {
    for (const [dot, c] of this.computers) if (c.id === remoteId) return dot
    return undefined
  }

  private call(chatId: string | null, operation: string, args?: unknown): Promise<unknown> {
    const remote = this.remote()
    const dot = chatId ? dotIdOfChat(chatId) : null
    if (!remote || !dot || !this.computers.has(dot)) return Promise.reject(new BadCommandError(`This ${DOT_NAME.Dot}’s computer is unavailable.`))
    return remote.computerCall(dot, operation, args)
  }

  run(chatId: string | null, command: Command): Promise<unknown> {
    const { name, ...rest } = command
    const target = 'target' in rest ? rest.target : undefined
    const args = { ...rest, ...(target ? 'ref' in target ? { ref: target.ref } : { element: target.text } : {}) }
    if ('timeoutMs' in args) Object.assign(args, { timeout_ms: args.timeoutMs })
    return this.call(chatId, 'browser', { command: name, args })
  }

  extra(chatId: string | null, name: string, args: unknown): Promise<unknown> {
    return this.call(chatId, 'browser', { command: name, args })
  }

  desktop(chatId: string, args: Record<string, unknown>): Promise<unknown> {
    return this.call(chatId, 'desktop', args)
  }

  terminal(chatId: string, command: unknown): Promise<unknown> {
    return this.call(chatId, 'terminal', { command })
  }

  async start(chatId: string): Promise<void> {
    const dot = dotIdOfChat(chatId)
    if (dot && this.computers.has(dot)) await this.call(chatId, 'start')
  }

  end(chatId: string): void {
    const dot = dotIdOfChat(chatId)
    if (dot && this.computers.has(dot)) void this.call(chatId, 'stop').catch(() => undefined)
  }

  onEvent(event: EngineEvent): void {
    const dot = dotIdOfChat(event.chatId)
    if (!dot || !this.computers.has(dot)) return
    if (event.type === 'approval-request') this.cards.set(event.requestId, event)
    else if (event.type === 'approval-done') this.cards.delete(event.requestId)
    else return
    this.emit(event)
  }

  respond(chatId: string, request: string, allow: boolean): Promise<unknown> | undefined {
    if (this.cards.get(request)?.chatId === chatId) return this.call(chatId, 'respond', { request, allow })
    return undefined
  }

  offline(): void {
    this.computers.clear()
    for (const [requestId, card] of this.cards) this.emit({ type: 'approval-done', chatId: card.chatId, requestId, allowed: false })
    this.cards.clear()
  }
}
