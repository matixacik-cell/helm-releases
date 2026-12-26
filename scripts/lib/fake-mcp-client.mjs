/**
 * A tiny stdio MCP client for Helm's fake agent programs (fake-codex.mjs, fake-acp.mjs): it starts
 * the server a chat hands the program (command, args, env) the way the real programs do, and calls
 * one tool. Only the env given travels (plus PATH/HOME/TMPDIR), as Codex and the ACP programs do.
 */
import { spawn } from 'node:child_process'

/**
 * @param {{ command: string, args?: string[], env?: Record<string, string> }} server
 * @param {string} tool
 * @param {Record<string, unknown>} args
 * @param {number} [timeoutMs]
 * @returns {Promise<{ content: { type: string, text?: string }[], isError?: boolean }>}
 */
export async function callMcpTool(server, tool, args, timeoutMs = 120_000) {
  const base = {}
  for (const k of ['PATH', 'HOME', 'TMPDIR', 'SystemRoot', 'USERPROFILE']) if (process.env[k]) base[k] = process.env[k]
  const child = spawn(server.command, server.args ?? [], { env: { ...base, ...(server.env ?? {}) }, stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''
  let nextId = 1
  const waiting = new Map()
  let stderr = ''
  child.stderr.on('data', (d) => (stderr += String(d)))
  child.stdout.on('data', (d) => {
    buf += String(d)
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (msg.id != null && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg)
        waiting.delete(msg.id)
      }
    }
  })
  const exited = new Promise((r) => child.on('exit', () => r({ error: { message: `the server stopped${stderr ? `: ${stderr.trim().split('\n').at(-1)}` : ''}` } })))
  const request = (method, params) => {
    const id = nextId++
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    return Promise.race([new Promise((r) => waiting.set(id, r)), exited, new Promise((r) => setTimeout(() => r({ error: { message: `${method} timed out` } }), timeoutMs))])
  }
  try {
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agent', version: '1' } })
    if (init.error) return { content: [{ type: 'text', text: init.error.message }], isError: true }
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    const list = await request('tools/list', {})
    if (!list.result?.tools?.some((t) => t.name === tool)) return { content: [{ type: 'text', text: `no ${tool} tool` }], isError: true }
    const r = await request('tools/call', { name: tool, arguments: args })
    if (r.error) return { content: [{ type: 'text', text: r.error.message }], isError: true }
    return r.result
  } finally {
    child.kill()
  }
}

/** The text blocks of an MCP result, joined. */
export const mcpText = (result) => (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n')
