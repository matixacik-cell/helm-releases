// @ts-check
/**
 * helm-computer-mcp: a tiny stdio MCP server (newline-delimited JSON-RPC 2.0) with ONE
 * tool, `computer`, for Claude Code. Screenshots come back as images.
 */
import { readFileSync } from 'node:fs'
import { ComputerToolError, TOOL, callComputer, connection, imageTiming } from './lib.mjs'

const SERVER_INFO = { name: 'helm-computer', version: '1.0.0' }

const timings = new WeakMap()

/** @param {object} msg */
function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

/** @param {any} input */
async function callTool(input) {
  try {
    // A Pi chat's model that cannot see pictures is answered as Pi (an app's screenshot comes as its text); every
    // other caller gets pictures inline, like Claude (HELM_COMPUTER_BRAIN is set by Pi's MCP registration).
    const c = connection(process.env)
    const brain = process.env.HELM_COMPUTER_BRAIN === 'pi' && !c.images ? 'pi' : 'claude'
    const r = await callComputer(c, brain, input)
    /** @type {any[]} */
    const content = []
    if (r.image) {
      try {
        const start = Date.now()
        content.push({ type: 'image', data: readFileSync(r.image.path).toString('base64'), mimeType: r.image.mime })
        if (r.measure) {
          const end = Date.now()
          timings.set(content, () => imageTiming(c, [start, end, Date.now()]))
        }
      } catch {
        // the picture is gone: the text still says what happened
      }
    }
    content.push({ type: 'text', text: r.text })
    return { content, ...(r.isError ? { isError: true } : {}) }
  } catch (err) {
    const msg = err instanceof ComputerToolError || err instanceof Error ? err.message : String(err)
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
            result: { protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO }
          })
        )
      case 'ping':
        return isRequest && write({ jsonrpc: '2.0', id, result: {} })
      case 'tools/list':
        return isRequest && write({ jsonrpc: '2.0', id, result: { tools: [TOOL] } })
      case 'tools/call': {
        if (params?.name !== TOOL.name) return isRequest && write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Unknown tool ${params?.name}` }], isError: true } })
        const result = await callTool(params.arguments ?? {})
        if (isRequest) {
          write({ jsonrpc: '2.0', id, result })
          timings.get(result.content)?.()
        }
        return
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
