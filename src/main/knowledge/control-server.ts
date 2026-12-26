/**
 * The local control API the AI's knowledge tools call (same safety as the
 * browser's and the helpers'): 127.0.0.1 only, random port, random per-launch
 * bearer token (constant-time compare), no Origin header (web pages), Host must
 * be ours (DNS rebinding), 64 KB body cap.
 *
 *   POST /v1/command {"chat": "<chat id>", "command": "search", "args": {"query": "..."}}
 *     200 {"ok": true, "result": {"text": "<what the AI reads>"}}
 *   GET /v1/health
 */
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { listenLocal, type LocalSocket } from '../local-socket'
import type { AddressInfo } from 'node:net'
import { CHAT_ID_PATTERN, newToken } from '../browser/control-server'
import { BadKnowledgeCommand, parseKnowledgeCommand, type KnowledgeService } from './service'
import { KnowledgeError } from './store'

const MAX_BODY = 64 * 1024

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

export interface KnowledgeControlInfo {
  url: string
  token: string
  port: number
}

export class KnowledgeControlServer {
  private server: Server | null = null
  private local: LocalSocket | null = null
  private info: KnowledgeControlInfo | null = null
  readonly token: string

  constructor(
    private readonly service: KnowledgeService,
    opts: { token?: string } = {}
  ) {
    this.token = opts.token ?? newToken()
  }

  async start(): Promise<KnowledgeControlInfo> {
    if (this.info) return this.info
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((err: unknown) => send(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }))
    })
    server.headersTimeout = 30_000
    server.keepAliveTimeout = 5_000
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const { port } = server.address() as AddressInfo
    this.server = server
    this.local = await listenLocal(server, 'knowledge')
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
    if (req.headers.origin !== undefined) return send(res, 403, { ok: false, error: 'Web pages may not call the Tinihero knowledge API' })
    if (!tokenMatches(req.headers.authorization, this.token)) return send(res, 401, { ok: false, error: 'Missing or wrong token (HELM_KNOWLEDGE_TOKEN)' })
    const path = (req.url ?? '').split('?')[0]
    if (req.method === 'GET' && path === '/v1/health') return send(res, 200, { ok: true })
    if (path !== '/v1/command') return send(res, 404, { ok: false, error: 'Not found' })
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Use POST' })
    let body: { chat?: unknown; command?: unknown; args?: unknown }
    try {
      const parsed: unknown = JSON.parse((await readBody(req)) || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      body = parsed as typeof body
    } catch (err) {
      const status = (err as { status?: number }).status ?? 400
      return send(res, status, { ok: false, error: status === 413 ? 'That is too much text to send at once (64 KB at most). Save it in a file first, then add the file.' : 'Body must be a JSON object' })
    }
    if (typeof body.chat !== 'string' || !CHAT_ID_PATTERN.test(body.chat)) return send(res, 400, { ok: false, error: 'Missing or bad "chat" (HELM_KNOWLEDGE_CHAT)' })
    try {
      const command = parseKnowledgeCommand(body.command, body.args)
      const r = await this.service.run(body.chat, command)
      send(res, 200, { ok: true, result: { text: r.text } })
    } catch (err) {
      const status = err instanceof BadKnowledgeCommand || err instanceof KnowledgeError ? 400 : 500
      send(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
}
