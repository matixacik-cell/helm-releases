/**
 * The local API the `computer` tool calls (same safety as the browser's and the
 * helpers'): 127.0.0.1 only, random port, random per-launch bearer token compared in
 * constant time, no Origin header (web pages), Host must be ours, 256 KB body cap.
 *
 *   POST /v1/computer {"chat": "<chat id>", "brain": "claude"|"pi", "input": {...}}
 *     200 {"ok": true, "result": {"text", "title", "isError", "image"?: {"path", "mime"}}}
 *     400 bad body, 401 token, 403 origin/host
 *   GET /v1/health
 *
 * A call can wait minutes (the user's approval card), so there is no request timeout.
 */
import { appendFileSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { listenLocal, type LocalSocket } from '../local-socket'
import type { AddressInfo } from 'node:net'
import type { ComputerResult } from '@shared/computer'
import { CHAT_ID_PATTERN, newToken } from '../browser/control-server'
import type { Brain } from './service'

const MAX_BODY = 256 * 1024

export interface ComputerRunner {
  trace?(chatId: string): import('./live/timing').LiveTrace | undefined
  /** `opts.images`: a Pi model that sees pictures (its screenshot comes back as a picture file, not text). */
  run(chatId: string, brain: Brain, input: unknown, opts?: { images?: boolean }): Promise<ComputerResult>
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const m = header ? /^Bearer (.+)$/.exec(header) : null
  if (!m) return false
  const a = Buffer.from(m[1] ?? '')
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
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

export class ComputerControlServer {
  private server: Server | null = null
  private local: LocalSocket | null = null
  private info: { url: string; token: string; port: number } | null = null
  readonly token: string

  constructor(
    private readonly runner: ComputerRunner,
    opts: { token?: string } = {}
  ) {
    this.token = opts.token ?? newToken()
  }

  async start(): Promise<{ url: string; token: string; port: number }> {
    if (this.info) return this.info
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((err: unknown) => send(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }))
    })
    server.requestTimeout = 0
    server.headersTimeout = 30_000
    server.keepAliveTimeout = 5_000
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const { port } = server.address() as AddressInfo
    this.server = server
    this.local = await listenLocal(server, 'computer')
    this.info = { url: `http://127.0.0.1:${port}`, token: this.token, port }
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
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, { ok: false, error: 'Wrong host' })
    if (req.headers.origin !== undefined) return send(res, 403, { ok: false, error: 'Web pages may not call the Tinihero computer API' })
    if (!tokenMatches(req.headers.authorization, this.token)) return send(res, 401, { ok: false, error: 'Missing or wrong token (HELM_COMPUTER_TOKEN)' })
    const path = (req.url ?? '').split('?')[0]
    if (req.method === 'GET' && path === '/v1/health') return send(res, 200, { ok: true })
    if (path !== '/v1/computer') return send(res, 404, { ok: false, error: 'Not found' })
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Use POST' })
    let body: { timing?: number[]; chat?: unknown; brain?: unknown; input?: unknown; images?: unknown }
    try {
      const parsed: unknown = JSON.parse((await readBody(req)) || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      body = parsed as typeof body
    } catch (err) {
      const status = (err as { status?: number }).status ?? 400
      return send(res, status, { ok: false, error: status === 413 ? 'Request body too big' : 'Body must be a JSON object' })
    }
    if (typeof body.chat !== 'string' || !CHAT_ID_PATTERN.test(body.chat)) return send(res, 400, { ok: false, error: 'Missing or bad "chat" (HELM_COMPUTER_CHAT)' })
    const trace = this.runner.trace?.(body.chat)
    if (Array.isArray(body.timing)) {
      const [start, end, sent] = body.timing
      if (trace && start && end && sent && start <= end && end <= sent && sent <= Date.now()) {
        trace.mark('encode_start', 'brain', start)
        trace.mark('encode_end', 'brain', end)
        trace.mark('handover', 'brain', sent)
      }
      return send(res, 200, { ok: true })
    }
    const brain: Brain = body.brain === 'pi' ? 'pi' : 'claude'
    const started = Date.now()
    const result = await this.runner.run(body.chat, brain, body.input, body.images === true ? { images: true } : {})
    // Test knob: one line per call for scripts/bench-computer.mjs (timings and sizes only).
    if (process.env.HELM_COMPUTER_TRACE) appendFileSync(process.env.HELM_COMPUTER_TRACE, `${JSON.stringify({ at: started, ms: Date.now() - started, chat: body.chat, brain, action: (body.input as { action?: string } | null)?.action, chars: result.text.length, isError: result.isError })}\n`)
    send(res, 200, { ok: true, result: trace && result.image ? { ...result, measure: true } : result })
  }
}
