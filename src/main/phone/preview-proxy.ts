/**
 * The live preview for the user's phone, served by Helm itself.
 *
 * A dev server is its own Node process: it may listen only on this Mac (many do, whatever flag
 * they get), and the Mac's firewall may block it while Helm is allowed. So the phone never talks
 * to the dev server: Helm listens on the Tailscale address (the same one as the phone link) and
 * forwards every request, and the dev server's live-reload socket, to it on this Mac.
 *
 * Only the paired phone gets in: the link Helm gives it carries a secret, which the first
 * request turns into a cookie (then the address bar is clean again). Anything else gets a plain
 * page. Every phone and running site has its own listener and secret: it closes when that phone is
 * removed or that site stops. Cookies ignore the port, so a site never sees or sets any of these
 * cookies, its own preview's or another's. Host / Origin are rewritten to localhost, so dev servers that check them (Vite's allowed
 * hosts, Next's dev origins) see a local visit. Electron-free.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'

const KEY = 'helm-preview'
/** An answer whose headers are longer than this is not a live-reload socket. */
const MAX_HEAD = 64 * 1024

/** One preview: which phone, which running site, and where that site listens on this Mac. */
export interface PreviewFor {
  device: string
  site: string
  target: number
}

interface Proxy extends PreviewFor {
  server: Server
  host: string
  port: number
  secret: string
  /** Listening (or failed to). */
  ready: Promise<void>
  closed: boolean
  sockets: Set<Socket | Duplex>
}

const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return v.join('=')
  }
  return undefined
}

/** Helm's own preview cookies, of any preview (`helm-preview-<port>`). */
const isOwnCookie = (cookie: string): boolean => cookie.trimStart().startsWith(KEY)

/** A raw answer's head (the live-reload socket's) without any of Helm's own cookies. */
function headWithoutOwnCookies(head: string): string {
  return head
    .split('\r\n')
    .filter((l) => !/^set-cookie:/i.test(l) || !isOwnCookie(l.slice(l.indexOf(':') + 1)))
    .join('\r\n')
}

/** The headers the dev server gets: a visit from this Mac. */
export function localHeaders(headers: IncomingMessage['headers'], target: number, proxyOrigin: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) out[k] = v
  out.host = `localhost:${target}`
  const local = `http://localhost:${target}`
  if (typeof out.origin === 'string' && out.origin === proxyOrigin) out.origin = local
  if (typeof out.referer === 'string' && out.referer.startsWith(proxyOrigin)) out.referer = local + out.referer.slice(proxyOrigin.length)
  // Helm's own cookies are Helm's business, not the site's.
  if (typeof out.cookie === 'string') {
    const rest = out.cookie
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s && !isOwnCookie(s))
    if (rest.length) out.cookie = rest.join('; ')
    else delete out.cookie
  }
  return out
}

/** A redirect to the dev server's own address goes back through Helm. */
export function proxiedLocation(location: string, target: number, proxyOrigin: string): string {
  for (const host of [`localhost:${target}`, `127.0.0.1:${target}`, `[::1]:${target}`, `0.0.0.0:${target}`]) {
    const local = `http://${host}`
    if (location === local || location.startsWith(`${local}/`)) return proxyOrigin + location.slice(local.length)
  }
  return location
}

function plainPage(res: ServerResponse, status: number, title: string, body: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<body style="font:17px -apple-system,system-ui,sans-serif;margin:0;padding:48px 28px;color:#1d1d1f;background:#f6f6f4">` +
      `<h1 style="font-size:22px;margin:0 0 10px">${title}</h1><p style="color:#55554f;line-height:1.45;margin:0">${body}</p></body>`
  )
}

export class PreviewProxies {
  private readonly proxies = new Set<Proxy>()

  /** Helm's address for this phone's preview of this site, with its secret. null = closed before it was up. */
  async open(host: string, of: PreviewFor): Promise<string | null> {
    let p = [...this.proxies].find((x) => x.device === of.device && x.site === of.site)
    if (p && (p.host !== host || p.target !== of.target)) {
      this.closeOne(p)
      p = undefined
    }
    p ??= this.start(host, of)
    await p.ready
    return p.closed ? null : `http://${host.includes(':') ? `[${host}]` : host}:${p.port}/?${KEY}=${p.secret}`
  }

  /** Ends every preview of a phone, or of a site: its listener, and what is open through it. */
  close(of: Partial<Pick<PreviewFor, 'device' | 'site'>>): void {
    for (const p of this.proxies) if (p.device === of.device || p.site === of.site) this.closeOne(p)
  }

  closeAll(): void {
    for (const p of this.proxies) this.closeOne(p)
  }

  private closeOne(p: Proxy): void {
    this.proxies.delete(p)
    p.closed = true
    for (const s of p.sockets) s.destroy()
    p.server.closeAllConnections?.()
    p.server.close()
  }

  /** Known at once (not only when it listens): a second open shares it, and a close in between ends it. */
  private start(host: string, of: PreviewFor): Proxy {
    const { target } = of
    const secret = randomBytes(24).toString('base64url')
    const sockets = new Set<Socket | Duplex>()
    const server = createServer()
    const proxy: Proxy = { ...of, server, host, port: 0, secret, sockets, ready: Promise.resolve(), closed: false }
    const cookieName = () => `${KEY}-${proxy.port}`
    const origin = () => `http://${host.includes(':') ? `[${host}]` : host}:${proxy.port}`
    const allowed = (req: IncomingMessage): boolean => {
      const c = cookieOf(req, cookieName())
      return c !== undefined && same(c, secret)
    }

    server.on('request', (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://x')
      const given = url.searchParams.get(KEY)
      if (given !== null) {
        if (!same(given, secret)) return plainPage(res, 403, 'This link ran out', 'Open the live preview again from Tinihero on your iPhone.')
        url.searchParams.delete(KEY)
        res.writeHead(302, {
          'set-cookie': `${cookieName()}=${secret}; Path=/; HttpOnly; SameSite=Lax`,
          location: url.pathname + url.search,
          'cache-control': 'no-store'
        })
        return void res.end()
      }
      if (!allowed(req)) return plainPage(res, 403, 'Tinihero live preview', 'Open the live preview from Tinihero on your iPhone.')
      const up = request(
        {
          host: 'localhost',
          port: target,
          method: req.method,
          path: req.url,
          headers: localHeaders(req.headers, target, origin())
        },
        (r) => {
          const headers = { ...r.headers }
          if (typeof headers.location === 'string') headers.location = proxiedLocation(headers.location, target, origin())
          if (headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'].filter((c) => !isOwnCookie(c))
          res.writeHead(r.statusCode ?? 502, r.statusMessage, headers)
          r.pipe(res)
        }
      )
      up.on('error', () => {
        if (!res.headersSent) plainPage(res, 502, 'The site is not answering', 'Its dev server on your Mac stopped or is still starting. Pull to reload in a moment, or start it again from Tinihero.')
        else res.destroy()
      })
      // The phone went away, or the preview was closed: stop asking the dev server too.
      res.on('close', () => {
        if (!res.writableFinished) up.destroy()
      })
      req.pipe(up)
    })

    // The dev server's live reload (Vite, Next): the same check, then the raw socket both ways.
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      // Browsers send cookies to every port of a host and let any page open a socket: only this preview's own pages may.
      const from = req.headers.origin
      if (!allowed(req) || (from !== undefined && from !== origin())) return void socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      sockets.add(socket)
      const up = connect({ host: 'localhost', port: target })
      sockets.add(up)
      const drop = () => {
        socket.destroy()
        up.destroy()
        sockets.delete(socket)
        sockets.delete(up)
      }
      up.on('error', drop)
      socket.on('error', drop)
      up.on('close', drop)
      socket.on('close', drop)
      up.on('connect', () => {
        const headers = localHeaders(req.headers, target, origin())
        const lines = [`${req.method} ${req.url} HTTP/1.1`]
        for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${one}`)
        up.write(`${lines.join('\r\n')}\r\n\r\n`)
        if (head.length) up.write(head)
        socket.pipe(up)
        // The answer's head once without Helm's cookies, then the bytes as they come.
        let got = Buffer.alloc(0)
        const onHead = (d: Buffer): void => {
          got = Buffer.concat([got, d])
          const end = got.indexOf('\r\n\r\n')
          if (end < 0) return void (got.length > MAX_HEAD && drop())
          up.off('data', onHead)
          socket.write(headWithoutOwnCookies(got.toString('latin1', 0, end)), 'latin1')
          socket.write(got.subarray(end))
          up.pipe(socket)
        }
        up.on('data', onHead)
      })
    })
    server.on('connection', (s) => {
      sockets.add(s)
      s.on('close', () => sockets.delete(s))
    })
    server.on('clientError', (_e, s) => s.destroy())

    this.proxies.add(proxy)
    proxy.ready = new Promise<void>((resolve, reject) => {
      server.once('error', (err) => {
        this.proxies.delete(proxy)
        reject(err)
      })
      // Closed while it was starting: 'close' comes instead of 'listening' (or, in older Nodes, before it).
      server.once('close', () => resolve())
      server.listen({ host, port: 0 }, () => {
        if (proxy.closed) server.close()
        else proxy.port = (server.address() as { port: number }).port
        resolve()
      })
    })
    return proxy
  }
}
