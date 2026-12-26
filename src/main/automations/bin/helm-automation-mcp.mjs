// @ts-check
/**
 * helm-automation-mcp: a tiny stdio MCP server (newline-delimited JSON-RPC 2.0)
 * with two tools for Claude Code: propose_automation and propose_instructions
 * (lib.mjs). Creates nothing.
 */
import { INSTRUCTIONS_TOOL, SETUP_TOOL, TOOL_NAME, propose, proposeInstructions, proposeSetup, toolsFor } from './lib.mjs'

const SERVER_INFO = { name: 'helm-automation', version: '1.0.0' }
const INSTRUCTIONS = 'Suggest scheduled automations, or new Tinihero instructions, to the user as a card they confirm.'

/** @param {object} msg */
function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

/** @param {string} name @param {any} input */
function callTool(name, input) {
  try {
    if (name === TOOL_NAME) return { content: [{ type: 'text', text: propose(input) }] }
    if (name === INSTRUCTIONS_TOOL) return { content: [{ type: 'text', text: proposeInstructions(input) }] }
    if (name === SETUP_TOOL && process.env.HELM_DOT === '1') return { content: [{ type: 'text', text: proposeSetup(input) }] }
    throw new Error(`Unknown tool: ${name}`)
  } catch (err) {
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
  }
}

/** @param {any} msg */
function handle(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return
  const { id, method, params } = msg
  const isRequest = id !== undefined && id !== null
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
      return isRequest && write({ jsonrpc: '2.0', id, result: { tools: toolsFor() } })
    case 'tools/call':
      return isRequest && write({ jsonrpc: '2.0', id, result: callTool(params && params.name, params && params.arguments) })
    default:
      if (isRequest) write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
  }
}

let buffer = ''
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
    handle(msg)
  }
})
process.stdin.on('end', () => process.exit(0))
