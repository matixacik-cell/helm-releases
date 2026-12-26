/**
 * The phone link's HTTP + WebSocket server. Listens on ONE address (the Tailscale one, chosen
 * by ./index.ts), never on every interface.
 *
 *   GET  /v1/hello  {helm: true, v}: is a Helm there (no names, nothing private)
 *   POST /v1/pair   {code, name} -> {ok, token, device, mac}: only while Settings > Phone shows a code
 *   GET  /v1/link   WebSocket; the first message is {k:'hello', token, v}, else it closes
 *   POST /v1/upload a photo or file for the user's next message (token; only with `uploads`): -> {ok, ref}
 *
 * Everything a phone sends after hello is checked (`isPhoneIn`) and handed to `onMessage`;
 * the window answers through `send`.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import {
  isPhoneHello,
  isPhoneIn,
  PHONE_FRAME_MAX,
  PHONE_IMAGE_MAX,
  PHONE_IMAGE_PATH,
  PHONE_IMAGE_TYPES,
  PHONE_LINK_VERSION,
  PHONE_UPLOAD_MAX,
  PHONE_UPLOAD_PATH,
  PHONE_UPLOAD_TYPES,
  type PairAnswer,
  type PhoneIn,
  type PhoneOut,
  type PhoneUploadAnswer
} from '@shared/phone-link'
import type { PhoneDevices } from './devices'
import { acceptUpgrade, type WsConn } from './ws'
import { DOTS_PAIR } from '@shared/dots-pairing'
import type { PairRequests } from './dot-pair-requests'
import { SCREEN_IN_MAX, SCREEN_PATH } from '@shared/dot-screen'
import { DOT_NAME } from '@shared/edition'

export interface PhoneServerOpts {
  devices: PhoneDevices
  macName: () => string
  onMessage: (device: string, msg: PhoneIn) => void
  /** A phone came, went, or paired. */
  onChange: () => void
  onPaired: (device: string, name: string) => void
  /** The file of a picture a phone may fetch (null = not one of those). */
  image?: (chat: string, item: string) => string | null
  /** Where photos and files from a phone are kept (none = this server takes no uploads). */
  uploads?: string
  keepAliveMs?: number
  helloMs?: number
  pairingRequests?: PairRequests
  /**
   * The dot runner (src/runner/): messages beyond the phone's (an owner desktop's, shared/dots-link.ts),
   * checked by `isExtra` and handed to `onExtra`; `maxFrame` lets those be bigger than a phone's.
   */
  isExtra?: (m: unknown) => boolean
  onExtra?: (device: string, msg: unknown) => void
  maxFrame?: number
  /**
   * The dot runner: `GET /v1/screen` (a dot's computer on screen, shared/dot-screen.ts), the same
   * hello and token; after it, every message of that socket goes to the handler.
   */
  screen?: (device: string, conn: WsConn) => { message(m: unknown): void }
}

/** Pairing tries per minute, from anyone (the code is 6 digits: 5 wrong ones kill it anyway). */
const PAIR_PER_MIN = 20
const PORT_TRIES = 10

export class PhoneServer {
  private server: Server | null = null
  private readonly conns = new Map<string, WsConn>()
  private readonly screens = new Set<WsConn>()
  private pairTimes: number[] = []
  /** Upload refs -> the phone that sent it and the saved file (the newest 300). */
  private readonly uploaded = new Map<string, { device: string; path: string }>()
  host: string | null = null
  port: number | null = null

  constructor(private readonly opts: PhoneServerOpts) {}

  /** Listen on `host`, `port` or one of the next few. Resolves with the port it got. */
  async listen(host: string, port: number): Promise<number> {
    await this.close()
    let lastErr: unknown
    for (let p = port; p < port + PORT_TRIES; p++) {
      const server = createServer((req, res) => void this.onRequest(req, res))
      server.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head))
      server.on('clientError', (_err, socket) => socket.destroy())
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen({ host, port: p, exclusive: true }, () => {
            server.off('error', reject)
            resolve()
          })
        })
        this.server = server
        this.host = host
        // Port 0 = any free one (tests): the one it really got.
        const at = server.address()
        this.port = typeof at === 'object' && at ? at.port : p
        return this.port
      } catch (err) {
        lastErr = err
        server.close()
        if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') break
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
  }

  async close(): Promise<void> {
    for (const c of this.conns.values()) c.close(1001, 'Tinihero stopped listening')
    this.conns.clear()
    for (const c of this.screens) c.close(1001, 'Tinihero stopped listening')
    this.screens.clear()
    const s = this.server
    this.server = null
    this.host = null
    this.port = null
    if (s) {
      s.closeAllConnections?.()
      await new Promise<void>((r) => s.close(() => r()))
    }
  }

  get listening(): boolean {
    return this.server !== null
  }

  online(device: string): boolean {
    return this.conns.get(device)?.open === true
  }

  send(device: string, msg: PhoneOut): boolean {
    const c = this.conns.get(device)
    return c ? c.send(JSON.stringify(msg)) : false
  }

  /** Any JSON message (the dot runner's own kinds). */
  sendAny(device: string, msg: object): boolean {
    const c = this.conns.get(device)
    return c ? c.send(JSON.stringify(msg)) : false
  }

  /** Removed in Settings: its socket closes now. */
  drop(device: string): void {
    const c = this.conns.get(device)
    this.conns.delete(device)
    c?.close(4401, 'not paired')
  }

  /* ------------------------------------------------------------------ http */

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x')
    const json = (status: number, body: unknown) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store'
      })
      res.end(JSON.stringify(body))
    }
    const requests = this.opts.pairingRequests
    if (req.method === 'GET' && url.pathname === '/v1/hello') return json(200, {
      helm: true, v: PHONE_LINK_VERSION, ...(requests ? { dotsPairing: true } : {})
    })
    if (requests && (Object.values(DOTS_PAIR) as string[]).includes(url.pathname)) {
      return this.pairing(req, url.pathname, requests, json)
    }
    if (req.method === 'POST' && url.pathname === '/v1/pair') {
      const now = Date.now()
      this.pairTimes = this.pairTimes.filter((t) => now - t < 60_000)
      if (this.pairTimes.length >= PAIR_PER_MIN) return json(429, { ok: false, why: 'too-many' } satisfies PairAnswer)
      this.pairTimes.push(now)
      const body = await readBody(req, 4096)
      let r: { code?: unknown; name?: unknown } = {}
      try {
        r = JSON.parse(body ?? '') as typeof r
      } catch {
        return json(400, { ok: false, why: 'wrong-code' } satisfies PairAnswer)
      }
      const answer = this.opts.devices.pair(typeof r.code === 'string' ? r.code : '', typeof r.name === 'string' ? r.name : '')
      if (answer.ok) {
        const d = this.opts.devices.list().find((x) => x.id === answer.device)
        this.opts.onPaired(answer.device, d?.name ?? 'iPhone')
        this.opts.onChange()
        return json(200, { ...answer, mac: this.opts.macName() })
      }
      return json(answer.why === 'too-many' ? 429 : 403, answer)
    }
    if (req.method === 'GET' && url.pathname === PHONE_IMAGE_PATH) return this.serveImage(req, res, url)
    if (req.method === 'POST' && url.pathname === PHONE_UPLOAD_PATH) return this.takeUpload(req, url, json)
    json(404, { error: 'not found' })
  }

  private async pairing(req: IncomingMessage, path: string, requests: PairRequests, json: (code: number, body: unknown) => void): Promise<void> {
    if (req.headers.origin !== undefined) return json(403, { why: 'Use Tinihero to pair.' })
    const authorized = path === DOTS_PAIR.pending || path === DOTS_PAIR.approve
    const token = /^Bearer ([\w-]{1,200})$/.exec(req.headers.authorization ?? '')?.[1]
    const device = authorized && token ? this.opts.devices.check(token) : null
    if (authorized && !device) return json(401, { why: 'Pair this device first.' })
    if (req.method === 'GET' && path === DOTS_PAIR.pending) return json(200, { requests: requests.list() })
    if (req.method !== 'POST' || path === DOTS_PAIR.pending) return json(405, { why: 'Unsupported method.' })
    let body: Record<string, unknown>
    try {
      const parsed = JSON.parse((await readBody(req, 2048)) ?? '')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
      body = parsed
    } catch { return json(400, { why: 'Invalid pairing request.' }) }
    const address = req.socket.remoteAddress ?? ''
    try {
      if (path === DOTS_PAIR.request) {
        if (typeof body.name !== 'string' || body.name.length > 200) return json(400, { why: 'Give this device a name.' })
        const result = await requests.request(address, req.socket.localAddress ?? '', body.name)
        return 'why' in result ? json(403, result) : json(200, { ...result.view, proof: result.proof })
      }
      const id = typeof body.id === 'string' && /^[a-f0-9]{10}$/.test(body.id) ? body.id : ''
      if (!id) return json(400, { why: 'Invalid request ID.' })
      if (path === DOTS_PAIR.approve) {
        return requests.approve(id, `paired device ${device!.id}`)
          ? json(200, { ok: true }) : json(404, { why: 'That request has expired or was already approved.' })
      }
      const proof = typeof body.proof === 'string' && /^[\w-]{43}$/.test(body.proof) ? body.proof : ''
      if (!proof) return json(400, { why: 'Invalid pairing proof.' })
      const result = requests.status(id, proof, address)
      if (result.state !== 'approved') return json(result.state === 'expired' ? 410 : 200, { state: result.state })
      if (result.first) {
        this.opts.onPaired(result.answer.device, result.name)
        this.opts.onChange()
      }
      return json(200, { state: 'approved', token: result.answer.token, device: result.answer.device, mac: this.opts.macName() })
    } catch {
      return json(503, { why: `The ${DOT_NAME.Dots} computer could not complete pairing.` })
    }
  }

  /** A picture the AI made, for a paired phone only (its token), never by path. */
  private async serveImage(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const fail = (status: number) => {
      res.writeHead(status, { 'cache-control': 'no-store' })
      res.end()
    }
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
    if (!auth || !this.opts.devices.check(auth)) return fail(401)
    const path = this.opts.image?.(url.searchParams.get('chat') ?? '', url.searchParams.get('item') ?? '')
    const type = path ? PHONE_IMAGE_TYPES[extname(path).slice(1).toLowerCase()] : undefined
    if (!path || !type) return fail(404)
    const info = await stat(path).catch(() => null)
    if (!info?.isFile() || info.size > PHONE_IMAGE_MAX) return fail(404)
    res.writeHead(200, { 'content-type': type, 'content-length': String(info.size), 'cache-control': 'private, max-age=86400' })
    const stream = createReadStream(path)
    stream.on('error', () => res.destroy())
    stream.pipe(res)
  }

  /** A photo or file from a paired phone: kept in `uploads` under a random name, answered with its ref. */
  private async takeUpload(req: IncomingMessage, url: URL, json: (status: number, body: PhoneUploadAnswer) => void): Promise<void> {
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
    const device = auth ? this.opts.devices.check(auth) : null
    if (!device) return json(401, { ok: false, why: 'not paired' })
    if (!this.opts.uploads) return json(404, { ok: false, why: 'This computer does not take photos from the phone yet.' })
    const ext = (url.searchParams.get('type') ?? '').toLowerCase()
    if (!Object.prototype.hasOwnProperty.call(PHONE_UPLOAD_TYPES, ext)) return json(415, { ok: false, why: 'Only photos and PDFs can be sent.' })
    const body = await readBytes(req, PHONE_UPLOAD_MAX)
    if (!body?.length) return json(413, { ok: false, why: 'That file is too big to send (25 MB at most).' })
    const ref = `up_${randomBytes(12).toString('hex')}`
    const path = join(this.opts.uploads, `${ref}.${ext}`)
    try {
      await mkdir(this.opts.uploads, { recursive: true, mode: 0o700 })
      await writeFile(path, body, { mode: 0o600 })
    } catch {
      return json(500, { ok: false, why: 'The Mac could not save it.' })
    }
    this.uploaded.set(ref, { device: device.id, path })
    while (this.uploaded.size > 300) this.uploaded.delete(this.uploaded.keys().next().value as string)
    json(200, { ok: true, ref })
  }

  /** A message's upload refs as the saved files' paths: only this phone's own uploads; others are dropped. */
  private withUploads(device: string, msg: PhoneIn): PhoneIn {
    if (!('attachments' in msg) || !msg.attachments) return msg
    const paths = msg.attachments.map((r) => this.uploaded.get(r)).filter((u) => u?.device === device).map((u) => u!.path)
    const { attachments: _refs, ...rest } = msg
    return (paths.length ? { ...rest, attachments: paths } : rest) as PhoneIn
  }

  /** Uploads older than a week go (they were sent long ago). */
  async pruneUploads(now = Date.now()): Promise<void> {
    if (!this.opts.uploads) return
    const names = await readdir(this.opts.uploads).catch(() => [] as string[])
    for (const n of names) {
      if (!n.startsWith('up_')) continue
      const p = join(this.opts.uploads, n)
      const s = await stat(p).catch(() => null)
      if (s && now - s.mtimeMs > 7 * 86_400_000) await rm(p, { force: true })
    }
  }

  /* ------------------------------------------------------------------ websocket */

  private onUpgrade(req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): void {
    const url = new URL(req.url ?? '/', 'http://x')
    const screen = url.pathname === SCREEN_PATH ? this.opts.screen : undefined
    if (url.pathname !== '/v1/link' && !screen) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }
    if (screen) return this.onScreen(req, socket, head, screen)
    const conn = acceptUpgrade(req, socket, head, {
      max: this.opts.maxFrame ?? PHONE_FRAME_MAX,
      ...(this.opts.keepAliveMs !== undefined ? { keepAliveMs: this.opts.keepAliveMs } : {})
    })
    if (!conn) return
    let device: string | null = null
    const helloTimer = setTimeout(() => {
      if (!device) conn.close(4401, 'no hello')
    }, this.opts.helloMs ?? 5000)
    conn.on('message', (text) => {
      let msg: unknown
      try {
        msg = JSON.parse(text)
      } catch {
        return
      }
      if (!device) {
        clearTimeout(helloTimer)
        const d = isPhoneHello(msg) ? this.opts.devices.check(msg.token) : null
        if (!d) return conn.close(4401, 'not paired')
        device = d.id
        // The same phone again (it woke up, or came back on another network): the newest wins.
        const old = this.conns.get(device)
        this.conns.set(device, conn)
        old?.close(4000, 'replaced')
        this.opts.devices.seen(device)
        conn.send(
          JSON.stringify({
            k: 'hello',
            v: PHONE_LINK_VERSION,
            mac: this.opts.macName(),
            device,
            calls: true
          } satisfies PhoneOut)
        )
        this.opts.onChange()
        return
      }
      if (!isPhoneIn(msg)) {
        if (this.opts.isExtra?.(msg)) this.opts.onExtra?.(device, msg)
        return
      }
      if (msg.k === 'ping') {
        conn.send(JSON.stringify({ k: 'pong' } satisfies PhoneOut))
        return
      }
      this.opts.onMessage(device, this.withUploads(device, msg))
    })
    conn.on('close', () => {
      clearTimeout(helloTimer)
      if (device && this.conns.get(device) === conn) {
        this.conns.delete(device)
        this.opts.onChange()
      }
    })
  }

  /** A dot's screen (the dot runner): the link's hello, then the handler gets every message. */
  private onScreen(req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer, open: NonNullable<PhoneServerOpts['screen']>): void {
    const conn = acceptUpgrade(req, socket, head, { max: SCREEN_IN_MAX, ...(this.opts.keepAliveMs !== undefined ? { keepAliveMs: this.opts.keepAliveMs } : {}) })
    if (!conn) return
    this.screens.add(conn)
    let handler: { message(m: unknown): void } | null = null
    const helloTimer = setTimeout(() => {
      if (!handler) conn.close(4401, 'no hello')
    }, this.opts.helloMs ?? 5000)
    conn.on('message', (text) => {
      let msg: unknown
      try {
        msg = JSON.parse(text)
      } catch {
        return
      }
      if (handler) return handler.message(msg)
      clearTimeout(helloTimer)
      const d = isPhoneHello(msg) ? this.opts.devices.check(msg.token) : null
      if (!d) return conn.close(4401, 'not paired')
      conn.send(JSON.stringify({ k: 'hello', v: PHONE_LINK_VERSION, mac: this.opts.macName(), device: d.id } satisfies PhoneOut))
      handler = open(d.id, conn)
    })
    conn.on('close', () => {
      clearTimeout(helloTimer)
      this.screens.delete(conn)
    })
  }
}

function readBytes(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let len = 0
    req.on('data', (c: Buffer) => {
      len += c.length
      if (len > max) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(null))
  })
}

function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let len = 0
    req.on('data', (c: Buffer) => {
      len += c.length
      if (len > max) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(null))
  })
}
