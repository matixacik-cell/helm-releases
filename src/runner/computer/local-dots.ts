import { createHash } from 'node:crypto'
import { dotChatId, dotIdOfChat } from '@shared/dots'
import type { EngineEvent } from '@shared/engine'
import { BadCommandError, parseCommand } from '../../main/browser/commands'
import type { GuardAsks } from '../../main/dots/asks'
import type { StartLook } from './start-page'
import type { DotComputers } from './computers'
import { DOT_NAME } from '@shared/edition'

interface LocalDot {
  device: string
  original: string
  name: string
  look?: StartLook
  turn?: AbortController
  asks: Set<string>
}

export class LocalDotComputers {
  private readonly dots = new Map<string, LocalDot>()

  get(id: string): LocalDot | undefined {
    return this.dots.get(id)
  }

  owns(device: string, id: string): boolean {
    return this.dots.get(id)?.device === device
  }

  disconnect(device: string, asks: GuardAsks): void {
    for (const [id, dot] of this.dots) {
      if (dot.device === device) this.end(id, dot, asks)
    }
  }

  private end(id: string, dot: LocalDot, asks: GuardAsks): void {
    dot.turn?.abort()
    delete dot.turn
    asks.denyChat(dotChatId(id), 'stopped')
  }

  forward(event: EngineEvent, send: (device: string, event: EngineEvent) => void): boolean {
    const id = dotIdOfChat(event.chatId)
    const dot = id ? this.dots.get(id) : undefined
    if (!dot) return false
    if (event.type === 'approval-request') dot.asks.add(event.requestId)
    if (event.type === 'approval-done') dot.asks.delete(event.requestId)
    send(dot.device, { ...event, chatId: dotChatId(dot.original) })
    return true
  }

  async call(device: string, original: string, operation: string, value: unknown, computers: DotComputers, asks: GuardAsks): Promise<unknown> {
    if (!/^[\w-]{1,48}$/.test(original)) throw new BadCommandError(`Invalid ${DOT_NAME.Dot} id.`)
    const key = createHash('sha256').update(device).update('\0').update(original).digest('hex').slice(0, 24)
    const id = `local-${key}`
    const chatId = dotChatId(id)
    let dot = this.dots.get(id)
    const args = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    if (operation === 'attach') {
      const name = typeof args.name === 'string' ? args.name.trim().slice(0, 32) : ''
      if (!name) throw new BadCommandError(`Give the ${DOT_NAME.Dot}’s name.`)
      const look = args.look && typeof args.look === 'object' ? args.look as StartLook : undefined
      if (!dot) this.dots.set(id, { device, original, name, look, asks: new Set() })
      else { dot.name = name; dot.look = look }
      computers.sync([id])
      return { id, ...computers.available(id) }
    }
    if (!dot || dot.device !== device) throw new BadCommandError(`Attach this ${DOT_NAME.Dot}’s computer first.`)
    switch (operation) {
      case 'start':
        this.end(id, dot, asks)
        dot.turn = new AbortController()
        return null
      case 'stop':
        this.end(id, dot, asks)
        return null
      case 'respond': {
        const request = typeof args.request === 'string' ? args.request : ''
        return dot.asks.has(request) && asks.respond(request, args.allow === true)
      }
      case 'desktop': {
        if (!dot.turn) throw new BadCommandError(`This ${DOT_NAME.Dot}’s turn is no longer running.`)
        return computers.desktop(chatId, args, dot.turn.signal)
      }
      case 'terminal': {
        if (!dot.turn) throw new BadCommandError(`This ${DOT_NAME.Dot}’s turn is no longer running.`)
        return computers.terminal(chatId, args.command, (card, signal) => asks.ask(chatId, card, AbortSignal.any([signal, AbortSignal.timeout(55_000)])), dot.turn.signal)
      }
      case 'browser': {
        if (!dot.turn) throw new BadCommandError(`This ${DOT_NAME.Dot}’s turn is no longer running.`)
        const command = typeof args.command === 'string' ? args.command : ''
        return computers.extra(chatId, command, args.args) ?? computers.run(chatId, parseCommand(command, args.args))
      }
      default:
        throw new BadCommandError(`Unknown ${DOT_NAME.Dot} computer action.`)
    }
  }
}
