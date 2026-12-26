#!/usr/bin/env node
/**
 * A fake Claude Code CLI for hidden e2e tests (HELM_CLAUDE_PATH=scripts/lib/fake-claude.mjs):
 * no model, no usage. It speaks the stream-json protocol Helm drives the real CLI with,
 * starts the MCP servers from --mcp-config like Claude Code does, and plays a script
 * from the user's message: every "computer {json}" line is one call of the computer tool
 * (through Helm's real helm-computer MCP server), in order. {{Label}} in the JSON becomes
 * the id of the element labelled "Label" in an earlier answer. Then it answers
 * "TOOL OUTPUT: <the last answer>". An "mcp <server>" line connects to that --mcp-config server like Claude Code
 * (stdio, or HTTP with its `headers` / `headersHelper`), lists its tools and calls the first one. `--version` and `auth status --json` answer like the CLI.
 * With a file `$TMPDIR/fake-claude-sessions` it keeps each conversation where the real one does
 * (`<config>/projects/<folder key>/<session>.jsonl`), and `--resume` of one that is gone ends like 2.1.357.
 * With a file `$TMPDIR/fake-claude-login` it starts signed out and `auth login` behaves like 2.1.358: the link, then
 * "Paste code here". The file's one word says how it ends: `browser` (the page answers by itself), `code` (it waits
 * for a code on stdin; one without # is turned down and asked again) or `fail`.
 * With a file `$TMPDIR/fake-claude-refused` every message fails like a login that was cancelled elsewhere; `auth login` removes it.
 * Log (the MCP tools list, each call and answer): HELM_FAKE_CLAUDE_LOG, else $TMPDIR/helm-fake-claude.jsonl.
 */
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { idFor } from './fake-openai.mjs'

const argv = process.argv.slice(2)
if (argv.includes('--version')) {
  process.stdout.write('2.1.319 (Claude Code)\n')
  process.exit(0)
}
if (argv[0] === 'auth') {
  const plan = join(process.env.TMPDIR || process.env.TEMP || '/nowhere', 'fake-claude-login')
  const config = process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME ?? '', '.claude')
  const login = join(config, 'fake-login.json')
  if (argv[1] === 'login') {
    const signIn = (code) => {
      mkdirSync(config, { recursive: true })
      writeFileSync(login, JSON.stringify({ args: argv, code }))
      rmSync(join(process.env.TMPDIR || process.env.TEMP || '/nowhere', 'fake-claude-refused'), { force: true })
      process.stdout.write('Login successful.\n')
      process.exit(0)
    }
    const how = existsSync(plan) ? readFileSync(plan, 'utf8').trim() : 'browser'
    process.stdout.write("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?code=true&client_id=fake-tinihero-test\nPaste code here if prompted > ")
    if (how === 'browser') setTimeout(() => signIn(null), 700)
    if (how === 'fail') setTimeout(() => {
      process.stderr.write("Couldn't log in: Request failed with status code 403\n")
      process.exit(1)
    }, 300)
    for await (const line of createInterface({ input: process.stdin })) {
      if (/^[\w-]+#[\w-]+$/.test(line.trim())) signIn(line.trim())
      process.stderr.write("That doesn't look like the full code. Copy all of it, including the # in the middle.\n")
    }
    await new Promise(() => setInterval(() => {}, 1000))
  }
  const on = !existsSync(plan) || existsSync(login)
  process.stdout.write(JSON.stringify(on ? { loggedIn: true, authMethod: 'claude.ai', ...(existsSync(plan) ? { email: 'amy@example.com', subscriptionType: 'max' } : {}) } : { loggedIn: false, authMethod: 'none' }) + '\n')
  process.exit(0)
}

// Helm starts Claude with a clean env (no HELM_* test knobs): the log goes to its TMPDIR,
// which the e2e points at its scratch folder.
const isWin = process.platform === 'win32'
const tmp = process.env.TMPDIR || (isWin && process.env.TEMP) || ''
const logFile = process.env.HELM_FAKE_CLAUDE_LOG || (tmp ? join(tmp, 'helm-fake-claude.jsonl') : '')
// The real CLI starts npx.cmd and friends on Windows; plain spawn cannot.
const start = isWin ? await import('cross-spawn').then((m) => m.default, () => spawn) : spawn
const log = (o) => {
  if (logFile) appendFileSync(logFile, JSON.stringify(o) + '\n')
}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
// Like the real CLI: --resume keeps the session id.
const session = argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : randomUUID()
const keeps = tmp && existsSync(join(tmp, 'fake-claude-sessions'))
const sessionDir = join(process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME ?? '', '.claude'), 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
const sessionFile = join(sessionDir, `${session}.jsonl`)
if (keeps && argv.includes('--resume') && !existsSync(sessionFile)) {
  const error = `No conversation found with session ID: ${session}`
  log({ lost: session })
  process.stderr.write(`${error}\n`)
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: session, usage: {}, modelUsage: {}, errors: [error], startup_failure_reason: 'resume_target_not_found' })
  process.exit(1)
}
const cfgAt = argv.indexOf('--mcp-config')
// Like the real CLI: inline JSON, or the path of a JSON file (Helm uses a file once a connector is on).
const cfgValue = cfgAt >= 0 ? argv[cfgAt + 1] : '{}'
const cfgIsFile = !cfgValue.trimStart().startsWith('{')
const cfgMode = cfgIsFile ? statSync(cfgValue).mode & 0o777 : null
const servers = JSON.parse(cfgIsFile ? readFileSync(cfgValue, 'utf8') : cfgValue).mcpServers ?? {}

/** "mcp <name>": what Claude Code would do with one --mcp-config server: connect, list, call the first tool. */
async function useServer(name) {
  const def = servers[name]
  if (!def) return `no server ${name}`
  if (def.command) {
    const c = mcpClient(def)
    const list = await c.ready
    const tools = (list.result?.tools ?? []).map((t) => t.name)
    c.kill()
    return `tools of ${name}: ${tools.join(',')}`
  }
  let headers = { ...(def.headers ?? {}) }
  if (def.headersHelper) {
    // Like Claude Code: through a shell, with the server's name and address, at connect time.
    const r = spawnSync(def.headersHelper, { shell: true, encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_MCP_SERVER_NAME: name, CLAUDE_CODE_MCP_SERVER_URL: def.url }, timeout: 10_000 })
    if (r.status !== 0) return `headersHelper failed for ${name}`
    headers = { ...headers, ...JSON.parse(r.stdout) }
  }
  const rpc = async (id, method, params) => {
    const res = await fetch(def.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  }
  try {
    await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '1' } })
    const tools = (await rpc(2, 'tools/list', {})).result?.tools?.map((t) => t.name) ?? []
    const call = tools[0] ? await rpc(3, 'tools/call', { name: tools[0], arguments: { q: 'from the chat' } }) : null
    return `tools of ${name}: ${tools.join(',')}; ${call?.result?.content?.[0]?.text ?? ''}`
  } catch (e) {
    return `could not use ${name}: ${e.message}`
  }
}

/** One MCP server (stdio, newline JSON-RPC), started on first use. */
function mcpClient(def) {
  const child = start(def.command, def.args ?? [], { env: { ...process.env, ...(def.env ?? {}) }, stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map()
  let n = 0
  createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line)
    waiting.get(msg.id)?.(msg)
    waiting.delete(msg.id)
  })
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = ++n
      waiting.set(id, resolve)
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  const ready = call('initialize', { protocolVersion: '2025-06-18' }).then(() => call('tools/list', {}))
  return { ready, call, pid: child.pid, kill: () => child.kill() }
}
let computer
async function computerServer() {
  if (!computer) {
    const def = servers['helm-computer']
    if (!def) throw new Error('no helm-computer MCP server in --mcp-config')
    computer = mcpClient(def)
    const list = await computer.ready
    log({ tools: list.result.tools })
  }
  return computer
}

let interrupted = false
let running = Promise.resolve()
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.type === 'control_request') {
    if (msg.request?.subtype === 'interrupt') interrupted = true
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
    return
  }
  if (msg.type === 'user') running = running.then(() => turn(msg.message))
})
rl.on('close', () => void running.then(() => {
  computer?.kill()
  process.exit(0)
}))

const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)
/** Like the real CLI: every PreToolUse hook whose matcher fits is asked; a deny stops the tool. Returns the reason. */
async function preToolUse(tool, input) {
  const hooks = JSON.parse(flag('--settings') ?? '{}').hooks?.PreToolUse ?? []
  for (const h of hooks) {
    if (!new RegExp(`^(?:${h.matcher})$`).test(tool)) continue
    for (const x of h.hooks) {
      const body = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: process.cwd() })
      let j
      if (x.type === 'command') {
        // Like the real CLI: the command gets the question on stdin; exit 2 blocks, its stderr is the reason.
        const r = spawnSync('/bin/sh', ['-c', x.command], { input: body, encoding: 'utf8' })
        if (r.status === 2) return r.stderr.trim() || 'Blocked by a hook.'
        j = JSON.parse(r.stdout || '{}')
      } else {
        const r = await fetch(x.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
        j = await r.json()
      }
      if (j?.hookSpecificOutput?.permissionDecision === 'deny') return j.hookSpecificOutput.permissionDecisionReason
    }
  }
  return null
}
const textOf = (content) => (typeof content === 'string' ? content : (content ?? []).map((b) => b.text ?? '').join('\n'))
let inited = false

/** "/compact" as the real 2.1.319 streams it (src/main/engines/compact-effort.test.ts). `$TMPDIR/helm-fake-claude-compact` picks a failure. */
async function compactTurn() {
  log({ compact: true, fullArgv: argv })
  const mode = (() => {
    try {
      return readFileSync(join(process.env.TMPDIR ?? '', 'helm-fake-claude-compact'), 'utf8').trim()
    } catch {
      return 'ok'
    }
  })()
  const result = (extra = {}) => out({ type: 'result', subtype: 'success', is_error: false, result: '', session_id: session, usage: {}, modelUsage: {}, ...extra })
  // Without slash commands the real CLI says this, as an ordinary answer, and compacts nothing.
  if (argv.includes('--disable-slash-commands')) {
    const say = "/compact isn't available in this environment."
    out({ type: 'assistant', message: { id: `msg_${randomUUID()}`, role: 'assistant', content: [{ type: 'text', text: say }] }, session_id: session, parent_tool_use_id: null })
    return result({ result: say })
  }
  if (mode === 'hang') return new Promise(() => undefined)
  if (mode === 'exit') process.exit(1)
  if (mode === 'too-small') {
    out({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'Not enough messages to compact.', session_id: session })
    return result({ is_error: true, subtype: 'error_during_execution', result: 'Error: Not enough messages to compact.' })
  }
  if (mode === 'silent') return result()
  await new Promise((r) => setTimeout(r, 400))
  out({ type: 'system', subtype: 'status', status: 'compacting', session_id: session })
  await new Promise((r) => setTimeout(r, 400))
  out({ type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: session })
  out({ type: 'system', subtype: 'compact_boundary', session_id: session, compact_metadata: { trigger: 'manual', pre_tokens: 44000, ...(mode === 'no-post' ? {} : { post_tokens: 3000 }) } })
  out({ type: 'user', message: { role: 'user', content: 'This session is being continued from a previous conversation...' }, session_id: session, parent_tool_use_id: null })
  out({ type: 'user', message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' }, session_id: session, parent_tool_use_id: null })
  result()
}

const workDir = process.cwd()
async function turn(message) {
  interrupted = false
  // Like the real 2.1.319: its folder is gone, so it says this and quits (with exit code 0).
  if (!existsSync(workDir)) {
    process.stderr.write(`Error: Can't access working directory ${workDir}: Path "${workDir}" does not exist\n`)
    process.exit(0)
  }
  if (keeps) {
    mkdirSync(sessionDir, { recursive: true })
    appendFileSync(sessionFile, JSON.stringify({ type: 'user', message, sessionId: session }) + '\n')
  }
  if (!inited) {
    inited = true
    out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-fake', tools: [], mcp_servers: Object.keys(servers).map((name) => ({ name, status: 'connected' })), uuid: randomUUID() })
  }
  if (tmp && existsSync(join(tmp, 'fake-claude-refused'))) {
    out({ type: 'result', subtype: 'success', is_error: true, num_turns: 1, session_id: session, usage: {}, modelUsage: {}, result: 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has been revoked."}}' })
    return
  }
  const fixture = process.env.TMPDIR && join(process.env.TMPDIR, 'fake-dot-reply')
  if (fixture && existsSync(fixture)) {
    const { setup, streamClaude } = await import('./dot-reply-frames.mjs')
    return streamClaude({ out, session, server: mcpClient(servers['helm-browser']), ...setup })
  }
  const recording = process.env.TMPDIR && join(process.env.TMPDIR, 'fake-recorded-reply')
  if (recording && existsSync(recording)) {
    const { recorded, replayClaude } = await import('./recorded-reply.mjs')
    return replayClaude({ out, session, ...recorded(recording) })
  }
  if (textOf(message.content).trim() === '/compact') return compactTurn()
  log({ said: textOf(message.content), pictures: Array.isArray(message.content) ? message.content.filter(b => b.type === 'image').length : 0, resumed: flag('--resume') ?? null })
  log({ lean: argv.includes('--disable-slash-commands'), fullArgv: argv, argv: { tools: flag('--tools'), servers: Object.keys(servers), serverKeys: Object.fromEntries(Object.entries(servers).map(([n, d]) => [n, Object.keys(d).sort()])), settings: JSON.parse(flag('--settings') ?? '{}') }, mcpConfig: { isFile: cfgIsFile, mode: cfgMode, path: cfgIsFile ? cfgValue : null }, rawArgv: argv.join(' ') })
  // "usage <n>": this turn reports n tokens of context, like a long conversation does.
  const reported = Number(/^usage (\d+)$/m.exec(textOf(message.content))?.[1] ?? 0)
  // "computer {json}" = the computer tool; "bash <command>" = Claude's Bash tool (it asks Helm's PreToolUse hooks like the real CLI).
  const script = textOf(message.content)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^computer \{.+\}$/.test(l) || l.startsWith('bash ') || /^mcp \S+(?: \S+ \{.*\})?$/.test(l))
  let seen = ''
  let last = 'Hello from the fake Claude.'
  for (const [i, line] of script.entries()) {
    if (interrupted) break
    const id = `toolu_fake_${i}_${Date.now()}`
    if (line.startsWith('bash ')) {
      const command = line.slice(5)
      out({ type: 'assistant', message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }, session_id: session, parent_tool_use_id: null, uuid: randomUUID() })
      const denied = await preToolUse('Bash', { command })
      let answer = denied ?? ''
      let isError = !!denied
      if (!denied) {
        const r = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
        answer = `${r.stdout}${r.stderr}`
        isError = r.status !== 0
      }
      log({ bash: command, answer, isError, denied: !!denied })
      last = answer || 'ran'
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: answer, is_error: isError }] }, session_id: session, parent_tool_use_id: null, uuid: randomUUID() })
      continue
    }
    if (line.startsWith('mcp ')) {
      const [, server, tool, json] = /^mcp (\S+)(?: (\S+) (.+))?$/.exec(line)
      if (!tool) {
        const answer = await useServer(server)
        log({ mcp: server, answer })
        last = answer
        continue
      }
      const c = mcpClient(servers[server])
      const name = `mcp__${server}__${tool}`
      const input = JSON.parse(json)
      try {
        await c.ready
        out({ type: 'assistant', message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, session_id: session, parent_tool_use_id: null })
        const res = await c.call('tools/call', { name: tool, arguments: input })
        last = res.result?.content?.filter((part) => part.type === 'text').map((part) => part.text).join('\n') ?? ''
        log({ mcp: server, tool, answer: last, isError: !!res.result?.isError })
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: last, is_error: !!res.result?.isError }] }, session_id: session, parent_tool_use_id: null })
      } finally {
        c.kill()
      }
      continue
    }
    const raw = line.slice('computer '.length)
    const input = JSON.parse(raw.replace(/\{\{([^}]+)\}\}/g, (_m, label) => idFor(seen, label) ?? 'e0'))
    out({ type: 'assistant', message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'mcp__helm-computer__computer', input }] }, session_id: session, parent_tool_use_id: null, uuid: randomUUID() })
    const refused = await preToolUse('mcp__helm-computer__computer', input)
    if (refused) {
      log({ input, answer: refused, denied: true })
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: refused, is_error: true }] }, session_id: session, parent_tool_use_id: null, uuid: randomUUID() })
      continue
    }
    const server = await computerServer()
    const started = Date.now()
    const res = await server.call('tools/call', { name: 'computer', arguments: input })
    const ms = Date.now() - started
    const content = res.result?.content ?? [{ type: 'text', text: res.error?.message ?? 'error' }]
    const answer = textOf(content.filter((b) => b.type === 'text'))
    log({ input, answer, images: content.filter((b) => b.type === 'image').length, isError: !!res.result?.isError, ms, mcpPid: server.pid })
    seen += `\n${answer}`
    // Overlay views quote the untrusted app text. Resolve {{Label}} against
    // the actual returned IDs, just as for an ordinary tree result.
    if (input.action === 'overlay' && answer.includes('Untrusted view\n')) {
      const tree = JSON.parse(answer.slice(answer.indexOf('Untrusted view\n') + 'Untrusted view\n'.length))
      seen += `\n${tree}`
    }
    last = answer
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: !!res.result?.isError }] }, session_id: session, parent_tool_use_id: null, uuid: randomUUID() })
  }
  const say = interrupted ? '' : `TOOL OUTPUT: ${last.slice(0, 600)}`
  if (say) out({ type: 'assistant', message: { id: `msg_${randomUUID()}`, role: 'assistant', content: [{ type: 'text', text: say }] }, session_id: session, parent_tool_use_id: null, uuid: randomUUID() })
  out({ type: 'result', subtype: 'success', is_error: false, result: say, session_id: session, ...(interrupted ? { terminal_reason: 'aborted_streaming' } : {}), usage: { input_tokens: 10, output_tokens: 5, ...(reported ? { iterations: [{ input_tokens: reported, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 5 }] } : {}) }, ...(reported ? { modelUsage: { 'claude-fake': { contextWindow: 1_000_000 } } } : {}) })
}
