/**
 * The readiness check: does a connector start and list its tools within 10 seconds?
 * Local = the MCP handshake over stdin/stdout, then stopped. Remote = the same over
 * HTTP, or "it answered" when the handshake needs a sign-in Claude Code holds.
 *
 * Every message here is a fixed sentence. A server's stderr, an exception's text or a
 * URL can all contain a token, so none of them is ever read back into a result.
 */
import type { ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { killTree, spawnGroupOptions } from '../platform'
import { spawnProgram } from '../spawn-program'
import type { ConnectorCheck } from '@shared/connectors'
import { expandVars, type ParsedServer } from './config'

export const CHECK_TIMEOUT_MS = 10_000
const MAX_TOOL_PAGES = 50

interface CheckOptions {
  /** The same clean environment a chat's Claude gets, so "Ready" means ready there. */
  env: Record<string, string | undefined>
  cwd: string
  timeoutMs?: number
}

const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'helm', version: '1' } }
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown, env: CheckOptions['env']): Record<string, string> =>
  isObject(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string').map(([k, x]) => [k, expandVars(x as string, env)])) : {}

export async function checkServer(server: ParsedServer, opts: CheckOptions): Promise<ConnectorCheck> {
  const started = Date.now()
  const timeoutMs = opts.timeoutMs ?? CHECK_TIMEOUT_MS
  const done = (r: Omit<ConnectorCheck, 'ms'>): ConnectorCheck => ({ ...r, ms: Date.now() - started })
  try {
    if (server.transport === 'stdio') return done(await checkLocal(server, opts, timeoutMs))
    if (server.transport === 'http') return done(await checkHttp(server, opts, timeoutMs))
    return done(await checkReachable(server, opts, timeoutMs))
  } catch {
    return done({ state: 'failed', tools: null, detail: 'The check could not run.' })
  }
}

const timedOut = (ms: number): Omit<ConnectorCheck, 'ms'> => ({ state: 'failed', tools: null, detail: `Did not answer within ${Math.round(ms / 1000)} seconds.` })

function checkLocal(server: ParsedServer, opts: CheckOptions, timeoutMs: number): Promise<Omit<ConnectorCheck, 'ms'>> {
  return new Promise((resolve) => {
    const env = { ...opts.env, ...strings(server.raw.env, opts.env) } as Record<string, string>
    let child: ChildProcess
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (r: Omit<ConnectorCheck, 'ms'>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stop(child)
      resolve(r)
    }
    try {
      const args = Array.isArray(server.raw.args) ? server.raw.args.map((a) => expandVars(String(a), opts.env)) : []
      // stderr is ignored on purpose: servers print their config (and keys) there.
      child = spawnProgram(expandVars(String(server.raw.command), opts.env), args, { cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'ignore'], ...spawnGroupOptions() })
    } catch {
      resolve({ state: 'failed', tools: null, detail: 'Could not start this command.' })
      return
    }
    timer = setTimeout(() => finish(timedOut(timeoutMs)), timeoutMs)
    child.on('error', (e: NodeJS.ErrnoException) =>
      finish({ state: 'failed', tools: null, detail: e.code === 'ENOENT' ? 'Command not found on this computer.' : 'Could not start this command.' })
    )
    child.on('exit', () => finish({ state: 'failed', tools: null, detail: 'It started, then stopped by itself.' }))
    child.stdin?.on('error', () => {})
    const waiting = new Map<number, (msg: Record<string, unknown>) => void>()
    let nextId = 0
    const call = (method: string, params: unknown) =>
      new Promise<Record<string, unknown>>((res) => {
        const id = ++nextId
        waiting.set(id, res)
        child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    createInterface({ input: child.stdout! }).on('line', (line) => {
      let msg: unknown
      try {
        msg = JSON.parse(line)
      } catch {
        return // Log lines on stdout are not ours to read.
      }
      if (isObject(msg) && typeof msg.id === 'number') {
        waiting.get(msg.id)?.(msg)
        waiting.delete(msg.id)
      }
    })
    void (async () => {
      const init = await call('initialize', INIT)
      if (!isObject(init.result)) return finish({ state: 'failed', tools: null, detail: 'It started but did not speak MCP.' })
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
      const tools = await countTools((cursor) => call('tools/list', cursor ? { cursor } : {}))
      finish(tools === null ? { state: 'failed', tools: null, detail: 'It would not list its tools.' } : { state: 'ready', tools, detail: 'Started and listed its tools.' })
    })()
  })
}

async function countTools(list: (cursor?: string) => Promise<Record<string, unknown>>): Promise<number | null> {
  let count = 0
  let cursor: string | undefined
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const reply = await list(cursor)
    const result = reply.result
    if (!isObject(result) || !Array.isArray(result.tools)) return null
    count += result.tools.length
    if (typeof result.nextCursor !== 'string' || !result.nextCursor) return count
    cursor = result.nextCursor
  }
  return count
}

function stop(child: ChildProcess | undefined): void {
  if (!child) return
  try {
    child.stdin?.end()
  } catch {
    /* already closed */
  }
  killTree(child.pid, 'SIGTERM', () => child.kill('SIGTERM'))
  const hard = setTimeout(() => killTree(child.pid, 'SIGKILL', () => child.kill('SIGKILL')), 1500)
  hard.unref?.()
  child.once('exit', () => clearTimeout(hard))
}

const SIGN_IN: Omit<ConnectorCheck, 'ms'> = { state: 'reachable', tools: null, detail: 'Reachable. It asks for a sign-in, which Claude Code keeps.' }

/** One JSON-RPC call over streamable HTTP: the reply is JSON or a short event stream. */
async function rpc(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<{ status: number; session: string | null; message: Record<string, unknown> | null }> {
  // redirect: manual, so the user's headers never follow a redirect to another host.
  const res = await fetch(url, { method: 'POST', redirect: 'manual', signal, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) })
  const text = await res.text()
  const session = res.headers.get('mcp-session-id')
  const payload = (res.headers.get('content-type') ?? '').includes('event-stream')
    ? text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .pop()
    : text
  let message: unknown = null
  try {
    message = payload ? JSON.parse(payload) : null
  } catch {
    message = null
  }
  return { status: res.status, session, message: isObject(message) ? message : null }
}

async function checkHttp(server: ParsedServer, opts: CheckOptions, timeoutMs: number): Promise<Omit<ConnectorCheck, 'ms'>> {
  const url = expandVars(String(server.raw.url), opts.env)
  const headers = strings(server.raw.headers, opts.env)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const init = await rpc(url, headers, { jsonrpc: '2.0', id: 1, method: 'initialize', params: INIT }, ctl.signal)
    if (init.status === 401 || init.status === 403) return SIGN_IN
    if (init.status >= 300 && init.status < 400) return { state: 'reachable', tools: null, detail: 'Reachable. It redirects, so Tinihero did not list its tools.' }
    if (init.status >= 500) return { state: 'failed', tools: null, detail: 'The server answered with an error.' }
    if (init.status >= 400 || !isObject(init.message?.result)) return { state: 'failed', tools: null, detail: 'It answered, but not like an MCP server.' }
    const session: Record<string, string> = init.session ? { 'mcp-session-id': init.session } : {}
    await rpc(url, { ...headers, ...session }, { jsonrpc: '2.0', method: 'notifications/initialized' }, ctl.signal).catch(() => undefined)
    let id = 1
    const tools = await countTools(async (cursor) => (await rpc(url, { ...headers, ...session }, { jsonrpc: '2.0', id: ++id, method: 'tools/list', params: cursor ? { cursor } : {} }, ctl.signal)).message ?? {})
    return tools === null ? { state: 'reachable', tools: null, detail: 'Reachable, but it would not list its tools.' } : { state: 'ready', tools, detail: 'Connected and listed its tools.' }
  } catch {
    return ctl.signal.aborted ? timedOut(timeoutMs) : { state: 'failed', tools: null, detail: 'Could not reach this server.' }
  } finally {
    clearTimeout(timer)
  }
}

/** SSE and WebSocket servers: only whether the address answers. */
async function checkReachable(server: ParsedServer, opts: CheckOptions, timeoutMs: number): Promise<Omit<ConnectorCheck, 'ms'>> {
  const url = expandVars(String(server.raw.url), opts.env).replace(/^ws/i, 'http')
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { redirect: 'manual', signal: ctl.signal, headers: { accept: 'text/event-stream', ...strings(server.raw.headers, opts.env) } })
    void res.body?.cancel().catch(() => undefined)
    if (res.status === 401 || res.status === 403) return SIGN_IN
    return res.status >= 500 ? { state: 'failed', tools: null, detail: 'The server answered with an error.' } : { state: 'reachable', tools: null, detail: 'Reachable.' }
  } catch {
    return ctl.signal.aborted ? timedOut(timeoutMs) : { state: 'failed', tools: null, detail: 'Could not reach this server.' }
  } finally {
    clearTimeout(timer)
    ctl.abort()
  }
}
