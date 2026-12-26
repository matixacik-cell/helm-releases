// @ts-check
/**
 * helm-sites-mcp: a tiny stdio MCP server (newline-delimited JSON-RPC 2.0)
 * exposing Helm's Sites (dev servers) as tools for Claude Code. Tools are in lib.mjs.
 */
import { TOOLS, ToolError, callSites, connection, toolCall } from './lib.mjs'

const SERVER_INFO = { name: 'helm-sites', version: '1.0.0' }
const INSTRUCTIONS = "Tinihero's Sites: start/stop website dev servers through Tinihero and get their URLs. Use instead of running dev servers by hand."

/** @param {object} msg */
function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

/** @param {string} name @param {any} input */
async function callTool(name, input) {
  try {
    const { command, args } = toolCall(name, input)
    const result = await callSites(connection(process.env), command, args, process.cwd())
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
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
        return (
          isRequest &&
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
        )
      case 'ping':
        return isRequest && write({ jsonrpc: '2.0', id, result: {} })
      case 'tools/list':
        return isRequest && write({ jsonrpc: '2.0', id, result: { tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) } })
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
process.stdin.on('end', () => {
  ended = true
  maybeExit()
})
