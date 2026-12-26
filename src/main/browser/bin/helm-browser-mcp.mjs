// @ts-check
/**
 * helm-browser-mcp: a tiny stdio MCP server (newline-delimited JSON-RPC 2.0)
 * exposing Helm's browser as tools for Claude Code. Tools are defined in lib.mjs.
 */
import { BATCH_TOOL, HANDOFF_TOOL, ToolError, batchSteps, callBrowser, connection, formatPageText, needsYou, runBatch, toolCall, toolsFor } from './lib.mjs'
import { DOT_NAME } from './names.mjs'

const SERVER_INFO = { name: 'helm-browser', version: '1.0.0' }
const tools = toolsFor(process.env)
const INSTRUCTIONS = process.env.HELM_DOT_TOOLS === '1'
  ? `Tools for your ${DOT_NAME.Dot}, its own files and connected apps. Use only the capabilities listed by this server. Read a page with browser_page_text (all of it in one step), never by scrolling and screenshots.`
  : "Tinihero's built-in browser: the panel the user sees next to this chat. Navigate, then browser_page_text to read the whole page or snapshot to act on it; click/type by ref."

/** @param {object} msg */
function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

/**
 * One browser result as MCP content: text the model reads, and a picture when there is one.
 * @param {string} command @param {any} result
 */
function contentFor(command, result) {
  if (command === 'snapshot') return [{ type: 'text', text: result.formatted }]
  if (command === 'page_text') return [{ type: 'text', text: formatPageText(result) }]
  const data = result && (result.imageBase64 ?? result.pngBase64)
  if (command === 'screenshot') {
    return [
      { type: 'image', data, mimeType: result.mimeType ?? 'image/png' },
      { type: 'text', text: `${result.phone ? 'Phone screenshot' : 'Screenshot'} of ${result.url} (${result.width}x${result.height})` }
    ]
  }
  if (data) {
    // A scroll with screenshot: true: the new view and where the page is.
    const { imageBase64: _i, pngBase64: _p, mimeType, ...rest } = result
    return [{ type: 'image', data, mimeType: mimeType ?? 'image/png' }, { type: 'text', text: JSON.stringify(rest, null, 2) }]
  }
  return [{ type: 'text', text: JSON.stringify(result, null, 2) }]
}

/** @param {string} name @param {any} input */
async function callTool(name, input) {
  try {
    if (!tools.some((tool) => tool.name === name)) throw new ToolError(`Unknown tool ${name}`)
    if (name === HANDOFF_TOOL.name) {
      const what = input && typeof input.what === 'string' ? input.what : ''
      if (!what.trim()) throw new ToolError('Say what the user should do, like "Log in to Gmail".')
      const w = await needsYou(connection(process.env), what)
      return { content: [{ type: 'text', text: w.say }] }
    }
    if (name === BATCH_TOOL.name) {
      const steps = batchSteps(input, tools)
      const done = await runBatch(connection(process.env), steps)
      const content = done.flatMap((d, i) => [
        { type: 'text', text: `${i + 1}. ${d.tool}${d.ok ? '' : ` failed: ${d.error}`}` },
        ...(d.ok ? contentFor(d.command, d.result) : [])
      ])
      if (done.length < steps.length) content.push({ type: 'text', text: `Steps ${done.length + 1}-${steps.length} did not run.` })
      return { content, ...(done.some((d) => !d.ok) ? { isError: true } : {}) }
    }
    const { command, args } = name.startsWith('dot_') ? { command: name, args: input ?? {} } : toolCall(name, input)
    const result = await callBrowser(connection(process.env), command, args)
    if (command === 'dot_desktop' && result?.mimeType === 'image/jpeg') {
      return { content: [
        { type: 'image', data: result.image, mimeType: 'image/jpeg' },
        { type: 'text', text: `Desktop screenshot at ${result.width}×${result.height}. Use these pixel coordinates for click.` }
      ] }
    }
    return { content: contentFor(command, result) }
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
            result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }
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
