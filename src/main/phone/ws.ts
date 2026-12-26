/**
 * A small WebSocket server side (RFC 6455) for the phone link: the upgrade handshake, text
 * frames both ways, ping/pong and close. No dependency (Helm bundles none for this), no
 * extensions. Binary messages only go out (a dot's screen, shared/dot-screen.ts); one coming in
 * closes the link. Frames from the phone must be masked and stay under `max`.
 */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export interface WsEvents {
  message: [text: string]
  close: [code: number]
}

export class WsConn extends EventEmitter<WsEvents> {
  private buf: Buffer = Buffer.alloc(0)
  private parts: Buffer[] = []
  private partsLen = 0
  private closed = false
  private lastHeard = Date.now()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly socket: Duplex,
    private readonly max: number,
    keepAliveMs = 25_000
  ) {
    super()
    socket.on('data', (d: Buffer) => this.onData(d))
    // The HTTP server keeps sockets half-open: a phone that just vanishes (app killed, FIN with no
    // close frame) only sends 'end', and 'close' would never come.
    socket.on('end', () => this.destroy())
    socket.on('close', () => this.gone(1006))
    socket.on('error', () => this.gone(1006))
    if (keepAliveMs > 0) {
      this.timer = setInterval(() => {
        // Nothing heard for two rounds (not even a pong): the phone is gone (asleep, out of range).
        if (Date.now() - this.lastHeard > keepAliveMs * 2.5) return this.destroy()
        this.frame(0x9, Buffer.alloc(0))
      }, keepAliveMs)
      this.timer.unref?.()
    }
  }

  /** Bytes read before this connection existed (see acceptUpgrade). */
  feed(d: Buffer): void {
    this.onData(d)
  }

  get open(): boolean {
    return !this.closed
  }

  send(text: string): boolean {
    if (this.closed) return false
    this.frame(0x1, Buffer.from(text, 'utf8'))
    return true
  }

  /** A binary message (a picture of a dot's screen). */
  sendBinary(data: Buffer): boolean {
    if (this.closed) return false
    this.frame(0x2, data)
    return true
  }

  /** Bytes written but not yet sent (a slow viewer: skip a picture rather than fall behind). */
  get backlog(): number {
    return (this.socket as Duplex & { writableLength?: number }).writableLength ?? 0
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return
    const r = Buffer.from(reason.slice(0, 100), 'utf8')
    const body = Buffer.alloc(2 + r.length)
    body.writeUInt16BE(code, 0)
    r.copy(body, 2)
    this.frame(0x8, body)
    this.gone(code)
    this.socket.end()
    setTimeout(() => this.socket.destroy(), 1000).unref?.()
  }

  destroy(): void {
    this.gone(1006)
    this.socket.destroy()
  }

  private gone(code: number): void {
    if (this.closed) return
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.emit('close', code)
  }

  private frame(opcode: number, payload: Buffer): void {
    if (this.socket.destroyed) return
    const len = payload.length
    const head = len < 126 ? Buffer.alloc(2) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10)
    head[0] = 0x80 | opcode
    if (len < 126) head[1] = len
    else if (len < 65536) {
      head[1] = 126
      head.writeUInt16BE(len, 2)
    } else {
      head[1] = 127
      head.writeBigUInt64BE(BigInt(len), 2)
    }
    this.socket.write(Buffer.concat([head, payload]))
  }

  private onData(d: Buffer): void {
    this.lastHeard = Date.now()
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d
    for (;;) {
      if (this.closed || this.buf.length < 2) return
      const b0 = this.buf[0]!
      const b1 = this.buf[1]!
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let len = b1 & 0x7f
      let off = 2
      if ((b0 & 0x70) !== 0 || !masked) return this.close(1002, 'protocol error')
      if (len === 126) {
        if (this.buf.length < 4) return
        len = this.buf.readUInt16BE(2)
        off = 4
      } else if (len === 127) {
        if (this.buf.length < 10) return
        const big = this.buf.readBigUInt64BE(2)
        if (big > BigInt(this.max)) return this.close(1009, 'too big')
        len = Number(big)
        off = 10
      }
      if (len > this.max) return this.close(1009, 'too big')
      if (this.buf.length < off + 4 + len) return
      const mask = this.buf.subarray(off, off + 4)
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len))
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i & 3]!
      this.buf = this.buf.subarray(off + 4 + len)
      this.onFrame(fin, opcode, payload)
    }
  }

  private onFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === 0x8) return this.close(payload.length >= 2 ? payload.readUInt16BE(0) : 1000)
    if (opcode === 0x9) return this.frame(0xa, payload)
    if (opcode === 0xa) return
    if (opcode === 0x2) return this.close(1003, 'text only')
    // A new text message must not start inside another one; a continuation needs one to continue.
    if (opcode === 0x1 ? this.parts.length > 0 : opcode !== 0x0 || this.parts.length === 0) return this.close(1002, 'protocol error')
    this.parts.push(payload)
    this.partsLen += payload.length
    if (this.partsLen > this.max) return this.close(1009, 'too big')
    if (!fin) return
    const text = Buffer.concat(this.parts).toString('utf8')
    this.parts = []
    this.partsLen = 0
    this.emit('message', text)
  }
}

/** Answer a WebSocket upgrade. null = not a WebSocket request (the socket got a 400). */
export function acceptUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, opts: { max: number; keepAliveMs?: number }): WsConn | null {
  const key = req.headers['sec-websocket-key']
  const upgrade = String(req.headers.upgrade ?? '').toLowerCase()
  if (upgrade !== 'websocket' || typeof key !== 'string' || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return null
  }
  const accept = createHash('sha1')
    .update(key + GUID)
    .digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  const conn = new WsConn(socket, opts.max, opts.keepAliveMs)
  // Bytes that came in the same packet as the handshake (a hello sent right away): read them once
  // the caller has its listeners on, never before (an early emit would drop the hello).
  if (head.length) {
    const early = Buffer.from(head)
    queueMicrotask(() => conn.feed(early))
  }
  return conn
}
