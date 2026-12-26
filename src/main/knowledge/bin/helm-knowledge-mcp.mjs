// @ts-check
/**
 * helm-knowledge-mcp: a tiny stdio MCP server (newline-delimited JSON-RPC 2.0)
 * exposing Helm's knowledge bases as tools for Claude Code. Tools are defined in lib.mjs.
 */
import { ToolError, callKnowledge, connection, toolCall, toolsFor } from './lib.mjs'

const SERVER_INFO = { name: 'helm-knowledge', version: '1.0.0' }
const TOOLS = toolsFor(process.env)
const INSTRUCTIONS = TOOLS.some((t) => t.group === 'read')
  ? 'Tinihero knowledge bases: search and read the documents the user attached to this chat.'
  : 'Tinihero knowledge bases: save what the user asks to.'

/** @param {object} msg */
function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

/** @param {string} name @param {any} input */
async function callTool(name, input) {
  try {
    const { command, args } = toolCall(name, input)
    const result = await callKnowledge(connection(process.env), command, args)
    return { content: [{ type: 'text', text: result.text }] }
  } catch (err) {
    const msg = err instanceof ToolError ? err.message : err instanceof Error ? err.message : String(err)
    return { content: [{ type: 'text', text: msg }], isError: true }
  }
}

/** @param {any} msg */
async function handle(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return
  const { id, method, params } = msg
  const isRequest = id !== undefined && id !== null
  try {
    switch (method) {
      case 'initialize':
        return isRequest &&
          write({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: (params && params.protocolVersion) || '2025-06-18',
              capabilities: { tools: { listChanged: false } },
              serverInfo: SERVER_INFO,
              instructions: INSTRUCTIONS
            }
          })
      case 'ping':
        return isRequest && write({ jsonrpc: '2.0', id, result: {} })
      case 'tools/list':
        return (
          isRequest &&
          write({
            jsonrpc: '2.0',
            id,
            result: { tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) }
          })
        )
      case 'tools/call': {
        const result = await callTool(params && params.name, params && params.arguments)
        return isRequest && write({ jsonrpc: '2.0', id, result })
      }
      default:
        if (isRequest) write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
    }
  } catch (err) {
    if (isRequest) write({ jsonrpc: '2.0', id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } })
  }
}

let buffer = ''
let pending = 0
let ended = false
const maybeExit = () => {
  if (ended && pending === 0) process.exit(0)
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let nl
  while ((nl = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      continue
    }
    pending++
    void handle(msg).finally(() => {
      pending--
      maybeExit()
    })
  }
})
// Claude closes stdin to stop us: finish any tool call still running, then exit.
process.stdin.on('end', () => {
  ended = true
  maybeExit()
})
