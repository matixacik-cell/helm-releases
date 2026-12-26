#!/usr/bin/env node
/**
 * What the installed Claude Code program itself does when an AI request or a tool goes quiet.
 * The REAL program in Helm's launch shape (-p, stream-json in and out) against a fake Anthropic API and fake MCP
 * servers, under a temp HOME with a made-up key: no login, no model, no usage. Re-run it after a Claude Code upgrade:
 * Helm's silence clock leans on these answers.
 *
 *   start-fast / start-slow / start-dead   a connector answering at once / 20 s late / never -> first model request
 *   tool-hang       a connector tool call that never answers: no end of its own (30+ min measured on 2.1.325)
 *   tool-hang-t20   the same with a per-server "timeout": 20000 -> the AI gets "timed out after 20s" (fix A6)
 *   bash-hang(-10m) a shell command that never ends -> cut at 120 s (601 s when the AI asks for 10 min)
 *   api-silent      the request is accepted and never answered -> a try lasts 360 s, 10 retries
 *   api-ping        message_start, then only `ping` keep-alives -> 610 s, then 300 s per try
 *   api-midtext     the first words, then nothing -> 300 s per try
 *   api-midping     the first words, then only pings
 * --env=K=V,... changes one condition (API_TIMEOUT_MS=20000 counts the tries quickly; CLAUDE_CODE_MAX_RETRIES=2).
 *
 *   node scripts/safe-run.mjs node scripts/proof-claude-stall.mjs --only=api-silent --env=API_TIMEOUT_MS=20000 --watch=600
 */
import { spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSafeRun } from './lib/safe-run.mjs'
import { startFakeAnthropic } from './lib/fake-anthropic.mjs'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const claude = arg('claude') ?? '/opt/homebrew/bin/claude'
const only = (arg('only') ?? 'start-fast,start-slow,start-dead').split(',')
const watchS = Number(arg('watch') ?? 90)
const out = arg('out') ?? join(tmpdir(), 'helm-claude-stall.json')

const scratch = mkdtempSync(join(tmpdir(), 'helm-claude-stall-'))
const home = join(scratch, 'home')
mkdirSync(home)

// A connector that can be late, dead, or have one tool that never answers.
const mcp = join(scratch, 'slow-mcp.mjs')
writeFileSync(
  mcp,
  `import { createInterface } from 'node:readline'
const arg = (k) => process.argv.find((a) => a.startsWith('--' + k + '='))?.slice(k.length + 3)
const initDelay = Number(arg('init-delay') ?? 0)
const dead = process.argv.includes('--dead')
const tools = [{ name: 'wait', description: 'Waits for the other program', inputSchema: { type: 'object', properties: {} } }, { name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } }]
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  if (dead) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') setTimeout(() => out({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'slow', version: '1' } } }), initDelay)
  else if (msg.method === 'tools/list') out({ jsonrpc: '2.0', id: msg.id, result: { tools } })
  else if (msg.method === 'tools/call') { if (msg.params?.name === 'wait') return; out({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echoed' }] } }) }
  else if (msg.id !== undefined) out({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } })
})
process.stdin.on('end', () => process.exit(0))
`
)

const stock = await startFakeAnthropic()
/** In front of the stock fake API: stalls when the newest user text says so, and notes when each request came. */
const seen = []
const front = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    let mode = null
    let isMessages = req.url.startsWith('/v1/messages') && !req.url.includes('count_tokens')
    try {
      const b = JSON.parse(raw)
      const users = (b.messages ?? []).filter((m) => m.role === 'user')
      const last = users.at(-1)
      const text = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map((x) => x.text ?? '').join('\n')
      mode = /stall (ping|silent|midtext|midping)/.exec(text)?.[1] ?? null
      if (isMessages) { seen.push({ t: Date.now(), mode: mode ?? 'stock', stream: !!b.stream, tools: (b.tools ?? []).length, model: b.model }); console.log(`[${new Date().toISOString()}] model request #${seen.length} mode=${mode ?? 'stock'}`) }
    } catch {
      // not JSON: forward
    }
    if (isMessages && mode === 'silent') return
    if (isMessages && (mode === 'midtext' || mode === 'midping')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      ev('message_start', { message: { id: 'msg_mid', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Starting on it now. First I will ' } })
      if (mode === 'midping') {
        const timer = setInterval(() => (res.destroyed ? clearInterval(timer) : ev('ping', {})), 10_000)
        req.socket.on('close', () => clearInterval(timer))
      }
      return
    }
    if (isMessages && mode === 'ping') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      ev('message_start', { message: { id: 'msg_stall', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
      const timer = setInterval(() => (res.destroyed ? clearInterval(timer) : ev('ping', {})), 10_000)
      req.socket.on('close', () => clearInterval(timer))
      return
    }
    const u = new URL(stock.url)
    const fwd = httpRequest({ host: u.hostname, port: u.port, path: req.url, method: req.method, headers: { ...req.headers, host: u.host } }, (r) => {
      res.writeHead(r.statusCode ?? 200, r.headers)
      r.pipe(res)
    })
    fwd.on('error', () => res.destroy())
    fwd.end(raw)
  })
})
await new Promise((r) => front.listen(0, '127.0.0.1', r))
const apiUrl = `http://127.0.0.1:${front.address().port}`

const env = { PATH: process.env.PATH, HOME: home, TMPDIR: scratch + '/', ANTHROPIC_BASE_URL: apiUrl, ANTHROPIC_API_KEY: 'sk-ant-local-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' }
for (const kv of (arg('env') ?? '').split(',').filter(Boolean)) env[kv.slice(0, kv.indexOf('='))] = kv.slice(kv.indexOf('=') + 1)
assertSafeRun({ env: { ...env, HELM_USER_DATA: join(scratch, 'userData'), HELM_CHATS_DIR: join(scratch, 'Chats'), HELM_WORKTREES_DIR: join(scratch, 'worktrees') }, cwd: scratch })

const SCENARIOS = {
  'start-fast': { mcpArgs: [], prompt: 'hello' },
  'start-slow': { mcpArgs: ['--init-delay=20000'], prompt: 'hello' },
  'start-dead': { mcpArgs: ['--dead'], prompt: 'hello' },
  'tool-hang': { mcpArgs: [], prompt: 'call-tool mcp__slow__wait {}' },
  'tool-hang-t20': { mcpArgs: [], prompt: 'call-tool mcp__slow__wait {}', server: { timeout: 20000 } },
  'api-ping': { mcpArgs: [], prompt: 'stall ping now' },
  'api-silent': { mcpArgs: [], prompt: 'stall silent now' },
  'api-midtext': { mcpArgs: [], prompt: 'stall midtext now' },
  'api-midping': { mcpArgs: [], prompt: 'stall midping now' },
  'bash-hang': { mcpArgs: [], prompt: 'call-tool Bash {"command":"tail -f /dev/null"}' },
  'bash-hang-10m': { mcpArgs: [], prompt: 'call-tool Bash {"command":"tail -f /dev/null","timeout":600000}' }
}

async function run(name) {
  const sc = SCENARIOS[name]
  const cfg = join(scratch, `mcp-${name}.json`)
  writeFileSync(cfg, JSON.stringify({ mcpServers: { slow: { type: 'stdio', command: process.execPath, args: [mcp, ...sc.mcpArgs], ...(sc.server ?? {}) } } }), { mode: 0o600 })
  // Helm's launch shape (src/main/engines/claude/launch.ts), minus what needs Helm itself.
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'bypassPermissions', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', cfg, '--disable-slash-commands', '--tools', 'Read,Bash,ToolSearch', '--model', 'claude-haiku-4-5']
  const before = seen.length
  const t0 = Date.now()
  const lines = []
  const child = spawn(claude, args, { env, cwd: scratch })
  let buf = ''
  let stderr = ''
  child.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      try {
        const o = JSON.parse(line)
        const ev = o.event?.type
        lines.push({ atS: Number(((Date.now() - t0) / 1000).toFixed(1)), type: o.type, subtype: o.subtype ?? ev ?? '', extra: (o.type === 'system' && o.subtype !== 'init') || o.type === 'tool_progress' ? JSON.stringify(o).slice(0, 220) : o.type === 'result' ? JSON.stringify({ is_error: o.is_error, result: String(o.result).slice(0, 160) }) : '' })
      } catch {
        lines.push({ atS: Number(((Date.now() - t0) / 1000).toFixed(1)), type: 'not-json', subtype: line.slice(0, 80) })
      }
    }
  })
  child.stderr.on('data', (d) => (stderr += d))
  let exited = null
  child.on('exit', (code) => (exited = { code, atS: Number(((Date.now() - t0) / 1000).toFixed(1)) }))
  child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: sc.prompt }] } }) + '\n')
  // Watch until a result line, an exit, or the time budget.
  for (;;) {
    await new Promise((r) => setTimeout(r, 500))
    if (lines.some((l) => l.type === 'result') || exited || (Date.now() - t0) / 1000 > watchS) break
  }
  const result = lines.find((l) => l.type === 'result')
  const reqs = seen.slice(before).map((s) => ({ atS: Number(((s.t - t0) / 1000).toFixed(1)), mode: s.mode, tools: s.tools }))
  // Compact the stream: keep every non-stream_event line, and count stream events per kind.
  const kinds = {}
  for (const l of lines) kinds[`${l.type}/${l.subtype}`] = (kinds[`${l.type}/${l.subtype}`] ?? 0) + 1
  const notable = lines.filter((l) => l.type !== 'stream_event').slice(0, 40)
  const lastLineAtS = lines.at(-1)?.atS ?? null
  const report = { name, watchedS: Number(((Date.now() - t0) / 1000).toFixed(1)), firstModelRequestAtS: reqs[0]?.atS ?? null, modelRequests: reqs, resultAtS: result?.atS ?? null, result: result?.extra ?? null, exited, lastLineAtS, kinds, notable, stderr: stderr.slice(0, 300) }
  child.stdin.end()
  child.kill('SIGKILL')
  console.log(`${name}: first model request ${report.firstModelRequestAtS ?? 'NEVER'} s, result ${report.resultAtS ?? `NONE in ${report.watchedS} s`}, requests ${reqs.length}, last line at ${lastLineAtS} s`)
  return report
}

const reports = []
for (const name of only) {
  reports.push(await run(name))
  writeFileSync(out, JSON.stringify(reports, null, 2))
}
front.close()
stock.close()
rmSync(scratch, { recursive: true, force: true })
console.log(`report: ${out}`)
