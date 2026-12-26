/**
 * The local control API the AI uses to drive the built-in browser.
 *
 * - Listens on 127.0.0.1 only, on a random free port.
 * - Every request needs `Authorization: Bearer <token>`; the token is random per
 *   launch and only handed to Helm's own AI child processes (env vars).
 * - Rejects anything a web page could send: requests with an Origin header, or a
 *   Host header that is not 127.0.0.1/localhost on our port (DNS-rebinding guard).
 *
 * Protocol:
 *   POST /v1/command  {"chat": "<chat id>", "command": "snapshot", "args": {...}}
 *     200 {"ok": true, "result": ...}
 *     400 {"ok": false, "error": "..."}  bad command / arguments / element not found
 *     401 bad or missing token, 403 browser-origin request, 404 unknown path, 413 body too big
 *   GET /v1/health -> {"ok": true}
 *
 * Electron-free (only node:http), so it is unit-tested with a fake runner.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { listenLocal, type LocalSocket } from '../local-socket'
import type { AddressInfo } from 'node:net'
import { BadCommandError, parseCommand, type Command } from './commands'
import { DOT_NAME } from '@shared/edition'

export interface BrowserCommandRunner {
  /** chatId is null when the caller did not say which chat (falls back to the visible one). */
  run(chatId: string | null, command: Command): Promise<unknown>
  /** Commands beyond the panel's (the dots computer's hand-off, src/runner/computer/): null = not one of them. */
  extra?(chatId: string | null, name: string, args: unknown): Promise<unknown> | null
}

export interface ControlServerInfo {
  /** e.g. http://127.0.0.1:53124 (no trailing slash) */
  url: string
  token: string
  port: number
  socket?: string
}

const MAX_BODY = 256 * 1024
export const CHAT_ID_PATTERN = /^[\w.:-]{1,128}$/

export function newToken(): string {
  return randomBytes(32).toString('hex')
}

function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header) return false
  const m = /^Bearer (.+)$/.exec(header)
  if (!m) return false
  const a = Buffer.from(m[1] ?? '')
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(json)
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Request body too big'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export class ControlServer {
  private server: Server | null = null
  private local: LocalSocket | null = null
  private info: ControlServerInfo | null = null
  readonly token: string

  constructor(
    private readonly runner: BrowserCommandRunner,
    private readonly opts: { token?: string; scoped?: boolean; socket?: boolean } = {}
  ) {
    this.token = opts.token ?? newToken()
  }

  tokenFor(chatId: string): string {
    return this.opts.scoped ? createHmac('sha256', this.token).update(chatId).digest('hex') : this.token
  }

  get address(): ControlServerInfo | null {
    return this.info
  }

  async start(): Promise<ControlServerInfo> {
    if (this.info) return this.info
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((err: unknown) => {
        if (!res.headersSent) send(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
      })
    })
    server.keepAliveTimeout = 5_000
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const { port } = server.address() as AddressInfo
    this.server = server
    if (this.opts.socket !== false) this.local = await listenLocal(server, 'browser')
    this.info = { url: `http://127.0.0.1:${port}`, token: this.token, port, ...(this.local ? { socket: this.local.path } : {}) }
    return this.info
  }

  async stop(): Promise<void> {
    this.local?.close()
    this.local = null
    const s = this.server
    this.server = null
    this.info = null
    if (!s) return
    s.closeAllConnections()
    await new Promise<void>((resolve) => s.close(() => resolve()))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const port = this.info?.port
    const host = req.headers.host ?? ''
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      send(res, 403, { ok: false, error: 'Wrong host' })
      return
    }
    if (req.headers.origin !== undefined) {
      send(res, 403, { ok: false, error: 'Browser pages may not call the Tinihero browser API' })
      return
    }
    if (!this.opts.scoped && !tokenMatches(req.headers.authorization, this.token)) {
      send(res, 401, { ok: false, error: 'Missing or wrong token (HELM_BROWSER_TOKEN)' })
      return
    }

    const path = (req.url ?? '').split('?')[0]
    if (req.method === 'GET' && path === '/v1/health') {
      const allowed = !this.opts.scoped || tokenMatches(req.headers.authorization, this.token)
      send(res, allowed ? 200 : 401, { ok: allowed })
      return
    }
    if (path !== '/v1/command') {
      send(res, 404, { ok: false, error: 'Not found' })
      return
    }
    if (req.method !== 'POST') {
      send(res, 405, { ok: false, error: 'Use POST' })
      return
    }

    let body: { chat?: unknown; command?: unknown; args?: unknown }
    try {
      const raw = await readBody(req)
      const parsed: unknown = JSON.parse(raw || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      body = parsed as typeof body
    } catch (err) {
      const status = (err as { status?: number }).status ?? 400
      send(res, status, { ok: false, error: status === 413 ? 'Request body too big' : 'Body must be a JSON object' })
      return
    }

    let chatId: string | null = null
    if (body.chat !== undefined && body.chat !== null && body.chat !== '') {
      if (typeof body.chat !== 'string' || !CHAT_ID_PATTERN.test(body.chat)) {
        send(res, 400, { ok: false, error: 'Bad "chat" id' })
        return
      }
      chatId = body.chat
    }

    if (this.opts.scoped && (!chatId || !tokenMatches(req.headers.authorization, this.tokenFor(chatId)))) {
      send(res, 401, { ok: false, error: `This token is not authorized for that ${DOT_NAME.Dot}.` })
      return
    }

    const extra = typeof body.command === 'string' ? (this.runner.extra?.(chatId, body.command, body.args) ?? null) : null
    if (extra) {
      try {
        send(res, 200, { ok: true, result: (await extra) ?? null })
      } catch (err) {
        send(res, err instanceof BadCommandError ? 400 : 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
      return
    }

    let command: Command
    try {
      command = parseCommand(body.command, body.args)
    } catch (err) {
      send(res, 400, { ok: false, error: (err as Error).message })
      return
    }

    try {
      const result = await this.runner.run(chatId, command)
      send(res, 200, { ok: true, result: result ?? null })
    } catch (err) {
      const status = err instanceof BadCommandError ? 400 : 500
      send(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
}
