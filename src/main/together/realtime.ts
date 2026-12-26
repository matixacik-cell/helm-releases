/**
 * A small Supabase Realtime client: the Phoenix channel protocol (JSON, vsn 1.0.0) over
 * the WebSocket built into Node/Electron. Only what "Work together" needs: join a
 * topic, presence (track + presence_state / presence_diff), broadcast, heartbeat, and
 * reconnect with backoff. Nothing is stored anywhere: presence lives only while a
 * socket is connected.
 *
 * One socket serves every room. It opens with the first channel and closes with the
 * last one, so an idle Helm (nothing shared) keeps no connection and runs no timers.
 * Electron-free; unit-tested against scripts/lib/fake-realtime.mjs.
 */

export interface WebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
  onerror: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
}
export type WebSocketFactory = (url: string) => WebSocketLike

export interface RealtimeConfig {
  /** Project URL: https://<ref>.supabase.co (tests: http://127.0.0.1:<port>). */
  url: string
  /** The publishable (anon) key. Public by design; still never logged. */
  key: string
}

export type SocketStatus = 'connecting' | 'online' | 'offline'

/** ws(s)://<host>/realtime/v1/websocket?apikey=...&vsn=1.0.0 */
export function socketUrl(cfg: RealtimeConfig): string {
  const base = cfg.url.trim().replace(/\/+$/, '').replace(/^http/i, 'ws')
  return `${base}/realtime/v1/websocket?apikey=${encodeURIComponent(cfg.key)}&vsn=1.0.0`
}

/** Reconnect wait: 1 s, 2 s, 4 s ... capped at 30 s, each ±20 % so two Helms do not retry in step. */
export function backoffMs(attempt: number, rand: () => number = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.max(0, Math.min(attempt, 10)))
  return Math.round(base * (0.8 + 0.4 * rand()))
}

/** A JWT-style anon key goes in the join as access_token; a new `sb_publishable_` key does not. */
export const isJwt = (key: string): boolean => /^[\w-]+\.[\w-]+\.[\w-]+$/.test(key)

interface Msg {
  topic: string
  event: string
  payload: Record<string, unknown>
  ref?: string | null
  join_ref?: string | null
}

export interface ChannelHandlers {
  /** The join payload (built fresh for every join and rejoin). */
  joinPayload(): Record<string, unknown>
  /** A message on this topic (presence_state, presence_diff, broadcast ...). */
  onMessage(event: string, payload: Record<string, unknown>): void
  /** Joined (first time and after every reconnect): presence must be tracked again. */
  onJoined(): void
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(t: unknown): void
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(t: unknown): void
}
const realTimers: Timers = {
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return t
  },
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => {
    const t = setInterval(fn, ms)
    t.unref?.()
    return t
  },
  clearInterval: (t) => clearInterval(t as ReturnType<typeof setInterval>)
}

export interface RealtimeOptions {
  factory?: WebSocketFactory
  timers?: Timers
  heartbeatMs?: number
  rand?: () => number
}

class Channel {
  joined = false
  joinRef: string | null = null
  retry: unknown = null
  attempts = 0
  constructor(
    readonly topic: string,
    readonly handlers: ChannelHandlers
  ) {}
}

const OPEN = 1

export class RealtimeClient {
  private ws: WebSocketLike | null = null
  private readonly channels = new Map<string, Channel>()
  private ref = 0
  private heartbeat: unknown = null
  private pendingHeartbeat: string | null = null
  private reconnectTimer: unknown = null
  private attempts = 0
  private _status: SocketStatus = 'offline'
  private readonly statusListeners = new Set<(s: SocketStatus) => void>()
  private readonly factory: WebSocketFactory
  private readonly timers: Timers
  private readonly heartbeatMs: number
  private readonly rand: () => number

  constructor(
    private readonly cfg: RealtimeConfig,
    opts: RealtimeOptions = {}
  ) {
    this.factory = opts.factory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike)
    this.timers = opts.timers ?? realTimers
    this.heartbeatMs = opts.heartbeatMs ?? 25_000
    this.rand = opts.rand ?? Math.random
  }

  get status(): SocketStatus {
    return this._status
  }

  onStatus(cb: (s: SocketStatus) => void): () => void {
    this.statusListeners.add(cb)
    return () => this.statusListeners.delete(cb)
  }

  /** Join `realtime:<room>`. Rejoins on its own after a reconnect. */
  join(room: string, handlers: ChannelHandlers): void {
    const topic = `realtime:${room}`
    if (this.channels.has(topic)) return
    const ch = new Channel(topic, handlers)
    this.channels.set(topic, ch)
    if (this.ws?.readyState === OPEN) this.sendJoin(ch)
    else this.connect()
  }

  /** Send on a joined topic (dropped while offline: presence is re-tracked on rejoin). */
  push(room: string, event: string, payload: Record<string, unknown>): boolean {
    const ch = this.channels.get(`realtime:${room}`)
    if (!ch?.joined || this.ws?.readyState !== OPEN) return false
    this.send({ topic: ch.topic, event, payload, ref: this.nextRef(), join_ref: ch.joinRef })
    return true
  }

  /** Leave a room; the socket closes when no room is left. */
  leave(room: string): void {
    const topic = `realtime:${room}`
    const ch = this.channels.get(topic)
    if (!ch) return
    this.channels.delete(topic)
    if (ch.retry) this.timers.clearTimeout(ch.retry)
    if (ch.joined && this.ws?.readyState === OPEN) this.send({ topic, event: 'phx_leave', payload: {}, ref: this.nextRef(), join_ref: ch.joinRef })
    if (this.channels.size === 0) this.shutdown()
  }

  /** Close everything (app quit). */
  close(): void {
    this.channels.clear()
    this.shutdown()
  }

  /* ------------------------------------------------------------ socket */

  private connect(): void {
    if (this.ws || this.reconnectTimer || this.channels.size === 0) return
    this.setStatus('connecting')
    let ws: WebSocketLike
    try {
      ws = this.factory(socketUrl(this.cfg))
    } catch {
      this.scheduleReconnect()
      return
    }
    this.ws = ws
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.attempts = 0
      this.pendingHeartbeat = null
      this.heartbeat = this.timers.setInterval(() => this.beat(), this.heartbeatMs)
      for (const ch of this.channels.values()) this.sendJoin(ch)
    }
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return
      this.receive(ev.data)
    }
    ws.onerror = () => {
      // onclose follows; nothing to do here
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.dropSocket()
      this.scheduleReconnect()
    }
  }

  private beat(): void {
    if (this.pendingHeartbeat) {
      // The last heartbeat was never answered: the connection is dead (sleep, Wi-Fi change).
      const ws = this.ws
      this.dropSocket()
      try {
        ws?.close()
      } catch {
        // already gone
      }
      this.scheduleReconnect()
      return
    }
    this.pendingHeartbeat = this.nextRef()
    this.send({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: this.pendingHeartbeat })
  }

  private dropSocket(): void {
    if (this.heartbeat) this.timers.clearInterval(this.heartbeat)
    this.heartbeat = null
    this.pendingHeartbeat = null
    const ws = this.ws
    this.ws = null
    if (ws) {
      ws.onopen = ws.onclose = ws.onmessage = ws.onerror = null
    }
    for (const ch of this.channels.values()) {
      ch.joined = false
      if (ch.retry) this.timers.clearTimeout(ch.retry)
      ch.retry = null
    }
    if (this.channels.size > 0) this.setStatus('offline')
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.channels.size === 0) {
      if (this.channels.size === 0) this.setStatus('offline')
      return
    }
    this.setStatus('offline')
    const wait = backoffMs(this.attempts++, this.rand)
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, wait)
  }

  private shutdown(): void {
    if (this.reconnectTimer) this.timers.clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    const ws = this.ws
    this.dropSocket()
    try {
      ws?.close(1000, 'bye')
    } catch {
      // already closed
    }
    this.attempts = 0
    this.setStatus('offline')
  }

  private setStatus(s: SocketStatus): void {
    if (s === this._status) return
    this._status = s
    for (const cb of this.statusListeners) cb(s)
  }

  /* ------------------------------------------------------------ channels */

  private sendJoin(ch: Channel): void {
    const ref = this.nextRef()
    ch.joinRef = ref
    ch.joined = false
    const payload = { ...ch.handlers.joinPayload(), ...(isJwt(this.cfg.key) ? { access_token: this.cfg.key } : {}) }
    this.send({ topic: ch.topic, event: 'phx_join', payload, ref, join_ref: ref })
  }

  private rejoinLater(ch: Channel): void {
    if (ch.retry || !this.channels.has(ch.topic)) return
    ch.joined = false
    ch.retry = this.timers.setTimeout(() => {
      ch.retry = null
      if (this.channels.get(ch.topic) === ch && this.ws?.readyState === OPEN) this.sendJoin(ch)
    }, backoffMs(ch.attempts++, this.rand))
  }

  private receive(data: unknown): void {
    let msg: Msg
    try {
      msg = JSON.parse(typeof data === 'string' ? data : String(data)) as Msg
    } catch {
      return
    }
    if (!msg || typeof msg.topic !== 'string' || typeof msg.event !== 'string') return
    const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {}
    if (msg.topic === 'phoenix') {
      if (msg.event === 'phx_reply' && msg.ref === this.pendingHeartbeat) this.pendingHeartbeat = null
      return
    }
    const ch = this.channels.get(msg.topic)
    if (!ch) return
    if (msg.event === 'phx_reply' && msg.ref === ch.joinRef) {
      if (payload.status === 'ok') {
        ch.joined = true
        ch.attempts = 0
        this.setStatus('online')
        ch.handlers.onJoined()
      } else {
        this.rejoinLater(ch)
      }
      return
    }
    if (msg.event === 'phx_error' || msg.event === 'phx_close') {
      // Which join this close is about: on vsn 1.0.0 the server names it with ref (join_ref is never sent).
      // A close for an older join of this room must not touch the join that replaced it: treating it as
      // ours made the channel rejoin every second, forever, and drop every answer while "not joined".
      const about = msg.ref ?? msg.join_ref
      if (about && about !== ch.joinRef) return
      this.rejoinLater(ch)
      return
    }
    if (msg.event === 'phx_reply') return
    ch.handlers.onMessage(msg.event, payload)
  }

  private send(msg: Msg): void {
    try {
      this.ws?.send(JSON.stringify(msg))
    } catch {
      // the close handler reconnects
    }
  }

  private nextRef(): string {
    this.ref = (this.ref + 1) % 1_000_000_000
    return String(this.ref)
  }
}
