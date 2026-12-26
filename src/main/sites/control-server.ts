/**
 * The local API the AI uses to start/stop sites (helm-sites CLI + helm-sites-mcp).
 * Same safety as the browser's: 127.0.0.1 only, random port, a random bearer token
 * handed only to Helm's own AI processes, no browser-origin requests, Host checked.
 *
 *   POST /v1/command {"command": "start", "args": {"path": "...", "phone": false}, "cwd": "/abs/dir"}
 *     200 {"ok": true, "result": ...} | 400/500 {"ok": false, "error": "..."}
 *
 * Electron-free (unit-tested with a real SitesManager).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { listenLocal, type LocalSocket } from '../local-socket'
import type { AddressInfo } from 'node:net'
import { isAbsolute, resolve } from 'node:path'
import { newToken } from '../browser/control-server'
import { FRAMEWORK_LABEL, type SiteRun } from '../../shared/sites'
import { findSites, siteForCwd } from './detect'
import type { SitesManager } from './manager'

const MAX_BODY = 64 * 1024

export class SitesCommandError extends Error {}

export interface SitesCommandResult {
  [k: string]: unknown
}

function describe(run: SiteRun | null, name: string, dir: string, log: string[] = []): SitesCommandResult {
  const r = run ?? { status: 'stopped' as const }
  return {
    name,
    folder: dir,
    status: r.status,
    ...('url' in r && r.url ? { url: r.url } : {}),
    ...('lanUrl' in r && r.lanUrl ? { phoneUrl: r.lanUrl } : {}),
    ...('error' in r && r.error ? { error: r.error } : {}),
    ...(log.length ? { lastLog: log } : {})
  }
}

/** Runs one AI command against the manager. Exported for tests. */
export async function runSitesCommand(manager: SitesManager, command: string, args: Record<string, unknown>, cwd: string | undefined): Promise<unknown> {
  const base = cwd && isAbsolute(cwd) ? cwd : undefined
  const pathArg = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined
  const target = async () => {
    const from = pathArg ? (isAbsolute(pathArg) ? pathArg : base ? resolve(base, pathArg) : undefined) : base
    if (!from) throw new SitesCommandError('Say which site: give its folder path.')
    const { site, candidates } = await siteForCwd(from)
    if (site) return site
    if (candidates.length > 1) {
      throw new SitesCommandError(`Several sites here: ${candidates.map((c) => c.dir).join(', ')}. Pass one as "path".`)
    }
    throw new SitesCommandError(`No website found in ${from} (needs a package.json with a dev/start script, or an index.html).`)
  }
  const tail = (id: string) => manager.logs(id).slice(-15).map((l) => l.text)

  switch (command) {
    case 'list': {
      const found = base ? await findSites([base]) : []
      const runs = manager.runs()
      const ids = new Set([...found.map((s) => s.id), ...runs.filter((r) => r.status !== 'stopped').map((r) => r.id)])
      return [...ids].map((id) => {
        const s = found.find((x) => x.id === id) ?? manager.site(id)
        return { ...describe(manager.run(id), s?.name ?? id, id), framework: s ? FRAMEWORK_LABEL[s.framework] : undefined }
      })
    }
    case 'start': {
      const site = await target()
      const run = await manager.start(site, { phone: args.phone === true, by: 'ai' })
      return describe(run, site.name, site.dir, run.status === 'failed' ? tail(site.id) : [])
    }
    case 'stop': {
      if (args.all === true) {
        const running = manager.runs().filter((r) => r.status !== 'stopped' && r.status !== 'failed')
        await manager.stopAll()
        return { stopped: running.map((r) => r.id) }
      }
      const site = await target()
      await manager.stop(site.id)
      return describe(manager.run(site.id), site.name, site.dir)
    }
    case 'status': {
      const site = await target()
      return describe(manager.run(site.id), site.name, site.dir)
    }
    case 'logs': {
      const site = await target()
      const n = typeof args.lines === 'number' && args.lines > 0 ? Math.min(400, Math.floor(args.lines)) : 60
      return { ...describe(manager.run(site.id), site.name, site.dir), log: manager.logs(site.id).slice(-n).map((l) => l.text) }
    }
    default:
      throw new SitesCommandError(`Unknown command "${command}". Use list, start, stop, status or logs.`)
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('too big'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export class SitesControlServer {
  private server: Server | null = null
  private local: LocalSocket | null = null
  private port = 0
  readonly token: string

  constructor(
    private readonly manager: SitesManager,
    opts: { token?: string } = {}
  ) {
    this.token = opts.token ?? newToken()
  }

  async start(): Promise<{ url: string; token: string; port: number }> {
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((err: unknown) => {
        if (!res.headersSent) send(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
      })
    })
    await new Promise<void>((r, j) => {
      server.once('error', j)
      server.listen(0, '127.0.0.1', () => r())
    })
    this.server = server
    this.port = (server.address() as AddressInfo).port
    this.local = await listenLocal(server, 'sites')
    return { url: `http://127.0.0.1:${this.port}`, token: this.token, port: this.port }
  }

  async stop(): Promise<void> {
    this.local?.close()
    this.local = null
    const s = this.server
    this.server = null
    if (!s) return
    s.closeAllConnections()
    await new Promise<void>((r) => s.close(() => r()))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = req.headers.host ?? ''
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return send(res, 403, { ok: false, error: 'Wrong host' })
    if (req.headers.origin !== undefined) return send(res, 403, { ok: false, error: 'Browser pages may not call the Tinihero sites API' })
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
    if (auth !== this.token) return send(res, 401, { ok: false, error: 'Missing or wrong token (HELM_SITES_TOKEN)' })
    const path = (req.url ?? '').split('?')[0]
    if (req.method === 'GET' && path === '/v1/health') return send(res, 200, { ok: true })
    if (path !== '/v1/command' || req.method !== 'POST') return send(res, 404, { ok: false, error: 'Not found' })
    let body: { command?: unknown; args?: unknown; cwd?: unknown }
    try {
      const parsed: unknown = JSON.parse((await readBody(req)) || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      body = parsed as typeof body
    } catch {
      return send(res, 400, { ok: false, error: 'Body must be a JSON object' })
    }
    const command = typeof body.command === 'string' ? body.command : ''
    const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? (body.args as Record<string, unknown>) : {}
    const cwd = typeof body.cwd === 'string' ? body.cwd : undefined
    try {
      const result = await runSitesCommand(this.manager, command, args, cwd)
      send(res, 200, { ok: true, result: result ?? null })
    } catch (err) {
      send(res, err instanceof SitesCommandError ? 400 : 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
}
