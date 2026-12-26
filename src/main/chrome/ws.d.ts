/** The part of `ws` 8.23 Helm uses (no @types/ws in the tree). */
declare module 'ws' {
  import type { IncomingMessage } from 'node:http'
  import type { Duplex } from 'node:stream'
  import { EventEmitter } from 'node:events'

  export class WebSocket extends EventEmitter {
    static readonly OPEN: number
    readonly readyState: number
    readonly bufferedAmount: number
    ping(): void
    terminate(): void
    constructor(url: string, options?: { headers?: Record<string, string>; perMessageDeflate?: boolean; maxPayload?: number })
    send(data: string): void
    close(code?: number, reason?: string): void
    on(event: 'message', listener: (data: Buffer | string) => void): this
    on(event: 'close', listener: (code: number, reason: Buffer) => void): this
    on(event: 'open' | 'pong', listener: () => void): this
    on(event: 'error', listener: (err: Error) => void): this
    on(event: 'unexpected-response', listener: (req: unknown, res: IncomingMessage) => void): this
  }

  export class WebSocketServer extends EventEmitter {
    constructor(options: { noServer?: boolean; host?: string; port?: number; maxPayload?: number })
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, callback: (ws: WebSocket) => void): void
    close(callback?: () => void): void
  }
}
