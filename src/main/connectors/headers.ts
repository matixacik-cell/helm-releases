/**
 * Fresh sign-in headers for Claude, without a token in any file: a 127.0.0.1 endpoint on a
 * random port, asked by `bin/helm-mcp-headers.mjs`, which Claude runs as the server's `headersHelper`.
 * Every Claude process gets its own ticket: good only for the servers it was started with, each at the
 * address it had then, and only until that process ends. The helper's command line names a 0600 file
 * that holds the address and the ticket, never the ticket itself.
 */
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { removeRunFile, writeRunFile } from './service'

/** Looks a server's secrets up only if it is still at `url`. */
export type HeaderSource = (server: string, url: string) => Promise<Record<string, string> | null>

export class HeadersEndpoint {
  private server: Server | null = null
  /** ticket -> server name -> address */
  private readonly tickets = new Map<string, Map<string, string>>()
  url = ''

  constructor(private readonly source: HeaderSource) {}

  async start(): Promise<string> {
    if (this.server) return this.url
    const server = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      const name = u.searchParams.get('server') ?? ''
      const url = this.tickets.get(req.headers.authorization?.replace(/^Bearer /, '') ?? '')?.get(name)
      if (req.method !== 'GET' || u.pathname !== '/headers' || !url) {
        res.writeHead(404)
        return res.end()
      }
      void this.source(name, url)
        .catch(() => null)
        .then((headers) => {
          if (!headers) {
            res.writeHead(401)
            return res.end()
          }
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify(headers))
        })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const addr = server.address()
    this.url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/headers`
    this.server = server
    return this.url
  }

  /** One Claude process's access to these servers (name -> address), through a private file for the helper script. */
  grant(servers: Record<string, string>, runDir: string): { file: string; release(): void } {
    const ticket = randomBytes(24).toString('base64url')
    const file = writeRunFile(runDir, 'headers', JSON.stringify({ url: this.url, ticket }))
    this.tickets.set(ticket, new Map(Object.entries(servers)))
    return {
      file,
      release: () => {
        this.tickets.delete(ticket)
        removeRunFile(file)
      }
    }
  }

  stop(): void {
    this.tickets.clear()
    this.server?.closeAllConnections?.()
    this.server?.close()
    this.server = null
  }
}

const shellWord = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The `headersHelper` command: Helm's Node runner on the helper script. Claude runs it through a shell. On Windows
 * that can be cmd or Git Bash, so there it is one program (the .cmd next to the script) and quotes both read alike.
 */
export function headersHelperCommand(file: string, runner: { node: string; script: string }, windows = process.platform === 'win32'): string {
  if (windows) return [runner.script.replace(/\.mjs$/, '.cmd'), runner.node, file].map((p) => `"${p.replace(/\\/g, '/')}"`).join(' ')
  return `ELECTRON_RUN_AS_NODE=1 ${shellWord(runner.node)} ${shellWord(runner.script)} ${shellWord(file)}`
}
