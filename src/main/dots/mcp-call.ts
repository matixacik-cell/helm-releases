/**
 * One MCP tool call from main, for the email watcher: start the connector (or reach it over
 * HTTP), list its tools, call one, stop. The watcher polls with this; the AI never runs here.
 *
 * Like connectors/check.ts, nothing a server prints is ever shown: stderr is ignored, and a
 * failure is a fixed sentence (a server's text can hold a token).
 */
import type { ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { killTree, spawnGroupOptions } from '../platform'
import { spawnProgram } from '../spawn-program'
import type { ResolvedServer } from '@shared/connectors'

const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'helm-dots', version: '1' } }
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface McpTool {
  name: string
}

/** The text of a tool result (its text parts joined). */
export function resultText(result: unknown): string {
  if (!isObject(result)) return ''
  const content = Array.isArray(result.content) ? result.content : []
  const parts = content.filter((c): c is { type: string; text: string } => isObject(c) && c.type === 'text' && typeof c.text === 'string').map((c) => c.text)
  if (parts.length) return parts.join('\n')
  return isObject(result.structuredContent) ? JSON.stringify(result.structuredContent) : ''
}

type Rpc = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

/** Pick the tool (`pick` sees the server's list) and call it. Throws a fixed sentence on failure. */
export async function callConnectorTool(
  server: ResolvedServer,
  pick: (tools: McpTool[]) => { name: string; args: Record<string, unknown> } | null,
  opts: { env: Record<string, string | undefined>; cwd: string; timeoutMs?: number }
): Promise<{ tool: string; text: string; isError: boolean }> {
  return connectorSession(server, opts, async (rpc) => {
    const tools = await connectorTools(rpc)
    const chosen = pick(tools)
    if (!chosen) throw new Error('This connector has no tool to search with.')
    const result = await rpc('tools/call', { name: chosen.name, arguments: chosen.args })
    return { tool: chosen.name, text: resultText(result), isError: result.isError === true }
  })
}

export async function connectorTools(rpc: Rpc): Promise<(McpTool & { description?: string; inputSchema?: unknown })[]> {
  const listed = await rpc('tools/list', {})
  return (Array.isArray(listed.tools) ? listed.tools : []).filter(isObject).filter((t) => typeof t.name === 'string').map((t) => ({
    name: String(t.name), ...(typeof t.description === 'string' ? { description: t.description } : {}), inputSchema: t.inputSchema
  }))
}

export async function connectorSession<T>(
  server: ResolvedServer,
  opts: { env: Record<string, string | undefined>; cwd: string; timeoutMs?: number },
  use: (rpc: Rpc) => Promise<T>
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 30_000
  const run = async (rpc: Rpc) => {
    await rpc('initialize', INIT)
    return use(rpc)
  }
  if (server.type === 'stdio') return withStdio(server, opts, timeoutMs, run)
  return withHttp(server, timeoutMs, run)
}

function withStdio<T>(server: Extract<ResolvedServer, { type: 'stdio' }>, opts: { env: Record<string, string | undefined>; cwd: string }, timeoutMs: number, run: (rpc: Rpc) => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess
    try {
      child = spawnProgram(server.command, server.args, { cwd: opts.cwd, env: { ...opts.env, ...server.env } as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'], ...spawnGroupOptions() })
    } catch {
      reject(new Error('The connector could not start.'))
      return
    }
    let id = 0
    const waiting = new Map<number, (m: Record<string, unknown>) => void>()
    let done = false
    const finish = (err: Error | null, value?: T) => {
      if (done) return
      done = true
      clearTimeout(timer)
      stop(child)
      if (err) reject(err)
      else resolve(value as T)
    }
    const timer = setTimeout(() => finish(new Error(`The connector did not answer within ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs)
    child.on('error', () => finish(new Error('The connector could not start.')))
    child.on('exit', () => finish(new Error('The connector stopped before it answered.')))
    createInterface({ input: child.stdout! }).on('line', (line) => {
      let msg: unknown
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (!isObject(msg) || typeof msg.id !== 'number') return
      waiting.get(msg.id)?.(msg)
      waiting.delete(msg.id)
    })
    const rpc: Rpc = (method, params) =>
      new Promise((ok, fail) => {
        const n = ++id
        waiting.set(n, (m) => {
          if (!isObject(m.result)) return fail(new Error('The connector answered with an error.'))
          if (method === 'initialize') child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
          ok(m.result)
        })
        child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`)
      })
    run(rpc).then(
      (v) => finish(null, v),
      (e: unknown) => finish(e instanceof Error ? e : new Error('The connector call failed.'))
    )
  })
}

export class DotConnectorSignedOut extends Error {
  constructor(readonly app: string) {
    super('The connector needs to be signed in again.')
  }
}

async function withHttp<T>(server: Extract<ResolvedServer, { type: 'http' }>, timeoutMs: number, run: (rpc: Rpc) => Promise<T>): Promise<T> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  let session: string | null = null
  let id = 0
  const post = async (body: unknown) => {
    const res = await fetch(server.url, {
      method: 'POST',
      redirect: 'manual',
      signal: ctl.signal,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(server.headers ?? {}), ...(session ? { 'mcp-session-id': session } : {}) },
      body: JSON.stringify(body)
    })
    session = res.headers.get('mcp-session-id') ?? session
    const text = await res.text()
    if (res.status === 401) throw new DotConnectorSignedOut(server.name)
    if (res.status >= 400) throw new Error('The connector answered with an error.')
    const payload = (res.headers.get('content-type') ?? '').includes('event-stream')
      ? text
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .pop()
      : text
    try {
      return payload ? (JSON.parse(payload) as unknown) : null
    } catch {
      return null
    }
  }
  const rpc: Rpc = async (method, params) => {
    const msg = await post({ jsonrpc: '2.0', id: ++id, method, params })
    if (!isObject(msg) || !isObject(msg.result)) throw new Error('The connector answered with an error.')
    if (method === 'initialize') await post({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => undefined)
    return msg.result
  }
  try {
    return await run(rpc)
  } catch (err) {
    throw ctl.signal.aborted ? new Error(`The connector did not answer within ${Math.round(timeoutMs / 1000)} seconds.`) : err instanceof Error ? err : new Error('The connector call failed.')
  } finally {
    clearTimeout(timer)
  }
}

function stop(child: ChildProcess): void {
  try {
    child.stdin?.end()
  } catch {
    /* closed */
  }
  killTree(child.pid, 'SIGTERM', () => child.kill('SIGTERM'))
  const hard = setTimeout(() => killTree(child.pid, 'SIGKILL', () => child.kill('SIGKILL')), 1500)
  hard.unref?.()
  child.once('exit', () => clearTimeout(hard))
}
