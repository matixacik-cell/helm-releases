#!/usr/bin/env node
/**
 * What a plain Helm chat's FIRST request to the model holds, per part, on the real programs (free: local stand-ins,
 * made-up keys, a temp HOME, no login, no model):
 *   - Claude: the real Claude Code program with Helm's exact launch (context-dump.test.ts) against scripts/lib/fake-anthropic.mjs
 *   - Pi:     Helm's bundled Pi with Helm's exact launch against scripts/lib/fake-openai.mjs
 *   - Codex:  the real Codex program (`codex exec`, Helm's developer instructions) against a stand-in Responses API
 * Prints one table per brain: the program's own prompt, Helm's instructions, tool definitions, first-message extras.
 *
 *   node scripts/safe-run.mjs node scripts/measure-context.mjs [--only=claude,pi,codex] [--claude-checklist] [--json=<file>]
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSafeRun } from './lib/safe-run.mjs'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, d) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d
const only = arg('only', 'claude,pi,codex').split(',')
const claudeBin = arg('claude', '/opt/homebrew/bin/claude')
const codexBin = arg('codex', 'codex')
const proveChecklist = process.argv.includes('--claude-checklist')
assertSafeRun({ env: process.env, cwd: process.cwd() })

const bodyOf = (l) => { try { return typeof l.body === 'string' ? JSON.parse(l.body) : l.body } catch { return undefined } }
const tok = (s) => Math.ceil((typeof s === 'string' ? s : JSON.stringify(s ?? '')).length / 4)
const scratch = mkdtempSync(join(tmpdir(), 'helm-measure-context-'))
const home = join(scratch, 'home')
mkdirSync(home)
const work = join(scratch, 'work')
mkdirSync(work)
const baseEnv = { PATH: process.env.PATH, HOME: home, TMPDIR: scratch + '/', LANG: 'en_US.UTF-8' }
const results = {}

function run(cmd, args, o = {}) {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { cwd: work, env: o.env ?? baseEnv, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    c.stdout.on('data', (d) => { out += d; o.onOut?.(String(d), c) })
    c.stderr.on('data', (d) => (err += d))
    if (o.stdin !== undefined) c.stdin.write(o.stdin)
    if (o.closeStdin !== false) c.stdin.end()
    const t = setTimeout(() => c.kill('SIGKILL'), o.timeoutMs ?? 90_000)
    c.on('exit', (code) => { clearTimeout(t); resolve({ code, out, err }) })
    o.started?.(c)
  })
}

// 1. Helm's exact launches for a plain chat (the engines' own functions, through vitest).
const { startFakeAnthropic } = await import(join(repo, 'scripts/lib/fake-anthropic.mjs'))
const { startFakeOpenAI } = await import(join(repo, 'scripts/lib/fake-openai.mjs'))
const openai = only.includes('pi') ? await startFakeOpenAI({ keepBodies: true, model: 'measure-model' }) : null
const dump = join(scratch, 'dump')
const v = spawnSync(process.execPath, [join(repo, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'config/vitest.config.mts', '--maxWorkers=2', 'src/main/engines/context-dump.test.ts'], {
  cwd: repo,
  env: { ...process.env, HELM_CONTEXT_DUMP: dump, ...(openai ? { HELM_CONTEXT_PI_URL: openai.url } : {}) },
  encoding: 'utf8',
  timeout: 120_000
})
if (!existsSync(join(dump, 'claude-args.json'))) throw new Error(`the dump did not run:\n${v.stdout}\n${v.stderr}`)

// 2. Claude: the real program, Helm's argv, one "hello" on stdin (stream-json, like Helm).
if (only.includes('claude')) {
  const api = await startFakeAnthropic({ keepBodies: true })
  // Helm's own CLAUDE_CODE_* switches, then the stand-in.
  const helmEnv = JSON.parse(readFileSync(join(dump, 'claude-env.json'), 'utf8'))
  const env = { ...baseEnv, ...helmEnv, ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-ant-local-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', HELM_CHAT_ID: 'measure' }
  const args = JSON.parse(readFileSync(join(dump, 'claude-args.json'), 'utf8'))
  const tool = 'mcp__helm-plan__checklist'
  const text = proveChecklist ? `call-tool ${tool} {"steps":[{"text":"Read the fixture","status":"done"}]}` : 'hello'
  const result = await run(claudeBin, [...args, '--model', 'claude-opus-4-5'], {
    env,
    closeStdin: false,
    stdin: JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n',
    onOut: (d, c) => { if (/"type":"result"/.test(d)) c.stdin.end() }
  })
  api.close()
  if (proveChecklist) {
    if (api.requests[0]?.toolNames.includes(tool) || !result.out.includes('Checklist updated.')) {
      throw new Error('Claude did not discover and run the deferred checklist.')
    }
    console.log('Claude discovered and ran the deferred checklist on the local stand-in.')
  }
  const b = api.requests.filter((r) => r.body?.tools?.length).at(0)?.body
  if (!b) results.claude = { error: 'no request reached the stand-in' }
  else {
    const system = (Array.isArray(b.system) ? b.system.map((x) => x.text) : [b.system]).join('\n')
    const helm = readFileSync(join(dump, 'claude-prompt.md'), 'utf8')
    const own = b.tools.filter((t) => !t.name.startsWith('mcp__'))
    const mcp = b.tools.filter((t) => t.name.startsWith('mcp__'))
    const servers = {}
    for (const t of mcp) servers[t.name.split('__')[1]] = (servers[t.name.split('__')[1]] ?? 0) + tok(t)
    const extras = (b.messages[0]?.content ?? []).filter((c) => c.type === 'text' && c.text !== text).map((c) => c.text).join('\n')
    results.claude = {
      'Claude Code’s own prompt': tok(system) - tok(helm),
      'Tinihero’s instructions': tok(helm),
      'first-message notes (date, env, deferred tools, server notes)': tok(extras),
      [`built-in tools (${own.map((t) => t.name).join(', ')})`]: tok(own),
      ...Object.fromEntries(Object.entries(servers).map(([s, n]) => [`${s} tools`, n]))
    }
    console.log(`Claude first request: ${b.tools.length} tool definitions (${own.length} built-in, ${mcp.length} MCP)`)
    writeFileSync(join(scratch, 'claude-body.json'), JSON.stringify(b, null, 1))
  }
}

// 3. Pi: Helm's bundled copy, Helm's argv, a custom server = the fake OpenAI.
if (only.includes('pi') && openai) {
  const cli = join(repo, 'build/pi/dist/bundle/cli.js')
  const args = JSON.parse(readFileSync(join(dump, 'pi-args.json'), 'utf8'))
  const env = { ...baseEnv, PI_CODING_AGENT_DIR: join(dump, 'pi-agent'), HELM_CUSTOM_API_KEY: 'sk-local-fake', HELM_CHAT_ID: 'measure', PI_SKIP_VERSION_CHECK: '1' }
  const piRun = await run(process.execPath, [cli, ...args], {
    env,
    closeStdin: false,
    stdin: JSON.stringify({ type: 'prompt', message: 'hello' }) + '\n',
    timeoutMs: 60_000,
    onOut: (_d, c) => { if (openai.log.some((l) => bodyOf(l)?.messages)) setTimeout(() => c.kill('SIGKILL'), 300) }
  })
  openai.close()
  const b = openai.log.map(bodyOf).find((x) => x?.messages)
  if (!b) results.pi = { error: `no request reached the stand-in (${openai.log.length} logged): ${(piRun.out + piRun.err).slice(-600)}` }
  else {
    const sys = b.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const helm = readFileSync(join(dump, 'pi-prompt.md'), 'utf8')
    results.pi = {
      'Pi’s own prompt': tok(sys) - tok(helm),
      'Tinihero’s instructions': tok(helm),
      [`built-in tools (${(b.tools ?? []).map((t) => t.function?.name ?? t.name).join(', ')})`]: tok(b.tools ?? [])
    }
    writeFileSync(join(scratch, 'pi-body.json'), JSON.stringify(b, null, 1))
  }
}

// 4. Codex: the real program with Helm's developer instructions, against a stand-in Responses API.
if (only.includes('codex')) {
  const bodies = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      try { bodies.push(JSON.parse(raw)) } catch { /* not JSON */ }
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'measure only', type: 'invalid_request_error' } }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const codexHome = join(scratch, 'codex-home')
  mkdirSync(codexHome)
  writeFileSync(join(codexHome, 'config.toml'), `model = "gpt-5.5"\nmodel_provider = "measure"\n[model_providers.measure]\nname = "measure"\nbase_url = "http://127.0.0.1:${server.address().port}/v1"\nwire_api = "responses"\nenv_key = "MEASURE_OPENAI_KEY"\nrequest_max_retries = 0\nstream_max_retries = 0\n`)
  const dev = readFileSync(join(dump, 'codex-prompt.md'), 'utf8')
  await run(codexBin, ['exec', '--skip-git-repo-check', '-c', `developer_instructions=${JSON.stringify(dev)}`, 'hello'], {
    env: { ...baseEnv, CODEX_HOME: codexHome, MEASURE_OPENAI_KEY: 'sk-local-fake' },
    timeoutMs: 60_000
  })
  server.close()
  const b = bodies.find((x) => x.input)
  if (!b) results.codex = { error: 'no request reached the stand-in' }
  else {
    const texts = b.input.flatMap((i) => (i.content ?? []).map((c) => ({ role: i.role, text: c.text ?? '' })))
    const helm = texts.find((t) => t.text === dev)
    const user = texts.filter((t) => t.role === 'user' && t.text !== 'hello')
    results.codex = {
      'Codex’s own prompt': tok(b.instructions ?? '') + texts.filter((t) => t.role === 'developer' && t !== helm).reduce((n, t) => n + tok(t.text), 0),
      'Tinihero’s instructions': helm ? tok(helm.text) : 0,
      'first-message notes (environment)': user.reduce((n, t) => n + tok(t.text), 0),
      [`built-in tools (${(b.tools ?? []).map((t) => t.name ?? t.type).join(', ')})`]: tok(b.tools ?? [])
    }
    writeFileSync(join(scratch, 'codex-body.json'), JSON.stringify(b, null, 1))
  }
}

for (const [brain, parts] of Object.entries(results)) {
  console.log(`\n${brain}`)
  if (parts.error) { console.log(`  ${parts.error}`); continue }
  let sum = 0
  for (const [k, n] of Object.entries(parts)) { sum += n; console.log(`  ${String(n).padStart(6)}  ${k}`) }
  console.log(`  ${String(sum).padStart(6)}  total before the first word (about 4 characters per token)`)
}
const json = arg('json')
if (json) writeFileSync(json, JSON.stringify(results, null, 2))
if (!process.argv.includes('--keep')) rmSync(scratch, { recursive: true, force: true })
else console.log(`\nkept ${scratch}`)
