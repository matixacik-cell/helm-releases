/**
 * Helm's side of "Control your Chrome": a WebSocket server on 127.0.0.1 only (never the network)
 * that the Helm for Chrome extension (./extension) connects to. A connection counts only when its
 * Origin is Helm's own extension (chrome-extension://<fixed id>; no web page can send that) AND
 * its first message carries this install's secret (written into the user's copy of the extension,
 * ./setup.ts). One extension at a time; a newer one (a restarted service worker) replaces it.
 *
 * Electron-free (node:http + ws), unit-tested in bridge.test.ts.
 */
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

export type ChromeLinkState = 'off' | 'waiting' | 'connected' | 'stopped' | 'error'

export interface ChromeLinkStatus {
  state: ChromeLinkState
  /** The extension's version once connected. */
  version?: string
  /** Why it is 'error' (the port is taken...). */
  error?: string
}

export interface ChromeBridgeOptions {
  extensionId: string
  secret: string
  port: number
  onStatus?: (s: ChromeLinkStatus) => void
}

const HELLO_MS = 5_000

const same = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export class ChromeBridge {
  private http: Server | undefined
  private wss: WebSocketServer | undefined
  private link: WebSocket | undefined
  private version: string | undefined
  private stopped = false
  private error: string | undefined
  private seq = 0
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

  constructor(private readonly o: ChromeBridgeOptions) {}

  get origin(): string {
    return `chrome-extension://${this.o.extensionId}`
  }

  status(): ChromeLinkStatus {
    if (this.error) return { state: 'error', error: this.error }
    if (!this.http) return { state: 'off' }
    if (!this.link) return { state: 'waiting' }
    return { state: this.stopped ? 'stopped' : 'connected', ...(this.version ? { version: this.version } : {}) }
  }

  private changed(): void {
    this.o.onStatus?.(this.status())
  }

  /** Listen on 127.0.0.1:<port>. Resolves with the port (rejects, status 'error', when it is taken). */
  async start(): Promise<number> {
    if (this.http) return (this.http.address() as AddressInfo).port
    const http = createServer((_req, res) => res.writeHead(404).end())
    const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 })
    http.on('upgrade', (req, sock, head) => {
      if (!this.allowed(req)) {
        sock.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        sock.destroy()
        return
      }
      wss.handleUpgrade(req, sock, head, (ws) => this.greet(ws))
    })
    try {
      await new Promise<void>((resolve, reject) => {
        http.once('error', reject)
        http.listen(this.o.port, '127.0.0.1', () => resolve())
      })
    } catch (err) {
      this.error = (err as NodeJS.ErrnoException).code === 'EADDRINUSE'
        ? `Port ${this.o.port} on this computer is taken by another program.`
        : `Tinihero could not listen for Chrome (${(err as Error).message}).`
      this.changed()
      throw err
    }
    this.error = undefined
    this.http = http
    this.wss = wss
    this.changed()
    return (http.address() as AddressInfo).port
  }

  /** Only Helm's own extension, only to 127.0.0.1 on our port (no DNS-rebinding host). */
  private allowed(req: IncomingMessage): boolean {
    const port = (this.http?.address() as AddressInfo | null)?.port ?? this.o.port
    const host = req.headers.host ?? ''
    return req.headers.origin === this.origin && (host === `127.0.0.1:${port}` || host === `localhost:${port}`) && (req.url ?? '').startsWith('/chrome')
  }

  private greet(ws: WebSocket): void {
    const timer = setTimeout(() => ws.close(4001, 'no hello'), HELLO_MS)
    let known = false
    ws.on('message', (raw) => {
      let m: Record<string, unknown>
      try {
        m = JSON.parse(String(raw)) as Record<string, unknown>
      } catch {
        return
      }
      if (!known) {
        if (m.type !== 'hello' || typeof m.secret !== 'string' || !same(m.secret, this.o.secret)) {
          ws.close(4003, 'wrong secret')
          return
        }
        known = true
        clearTimeout(timer)
        this.adopt(ws, typeof m.version === 'string' ? m.version : undefined)
        return
      }
      if (ws !== this.link) return
      if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }))
      else if (m.type === 'reply') this.settle(m)
      else if (m.type === 'stop' || m.type === 'resume') {
        this.stopped = m.type === 'stop'
        this.changed()
      }
    })
    ws.on('close', () => {
      clearTimeout(timer)
      if (ws !== this.link) return
      this.link = undefined
      this.version = undefined
      for (const p of this.pending.values()) {
        clearTimeout(p.timer)
        p.reject(new Error('Chrome went away in the middle of that (the extension restarted or Chrome closed). Try again.'))
      }
      this.pending.clear()
      this.changed()
    })
  }

  private adopt(ws: WebSocket, version: string | undefined): void {
    const old = this.link
    this.link = ws
    this.version = version
    if (old && old !== ws) old.close(4000, 'replaced')
    // Helm's Stop holds across a restarted extension.
    if (this.stopped) ws.send(JSON.stringify({ type: 'stop' }))
    this.changed()
  }

  private settle(m: Record<string, unknown>): void {
    const p = this.pending.get(Number(m.id))
    if (!p) return
    this.pending.delete(Number(m.id))
    clearTimeout(p.timer)
    if (m.ok === true) p.resolve(m.result)
    else p.reject(new Error(typeof m.error === 'string' ? m.error : 'Chrome could not do that.'))
  }

  get connected(): boolean {
    return !!this.link
  }

  /** One operation in Chrome (extension/background.js `run`). */
  request<T = unknown>(op: string, args: Record<string, unknown> = {}, timeoutMs = 45_000): Promise<T> {
    const link = this.link
    if (!link) return Promise.reject(new Error('NOT_CONNECTED'))
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Chrome did not answer in time.'))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      link.send(JSON.stringify({ type: 'cmd', id, op, args }))
    })
  }

  /** Helm's own Stop / Resume (Settings > Browser): the extension shows it and refuses every action. */
  setStopped(stopped: boolean): void {
    this.stopped = stopped
    this.link?.send(JSON.stringify({ type: stopped ? 'stop' : 'resume' }))
    this.changed()
  }

  get isStopped(): boolean {
    return this.stopped
  }

  async stop(): Promise<void> {
    this.link?.close(1001, 'Tinihero stopped')
    this.link = undefined
    await new Promise<void>((r) => (this.wss ? this.wss.close(() => r()) : r()))
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()))
    this.http = undefined
    this.wss = undefined
    this.changed()
  }
}
