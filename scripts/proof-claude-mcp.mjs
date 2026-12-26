#!/usr/bin/env node
/**
 * Proof for the connectors, free: the REAL Claude Code program against the fake Anthropic API
 * (scripts/lib/fake-anthropic.mjs) and fake MCP servers, under a temp HOME with a made-up key (no login, no usage).
 *   1. without ToolSearch in --tools, every connector tool definition goes up with every request;
 *   2. with it, none do (Claude searches for them when needed), except servers marked `alwaysLoad` (Helm's own);
 *   3. a deferred connector tool is still found and called;
 *   4. headersHelper runs for a server given through Helm's --mcp-config <file>, and its header reaches the server;
 *   5. Claude hands its whole environment to a program connector (Helm's HELM_* tokens, the API key), and an
 *      empty value in the server's `env` blanks a name (what Helm's shieldConnectorEnv relies on).
 *
 *   node scripts/safe-run.mjs node scripts/proof-claude-mcp.mjs [--claude=/opt/homebrew/bin/claude]
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSafeRun } from './lib/safe-run.mjs'
const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const claude = process.argv.find((a) => a.startsWith('--claude='))?.slice(9) ?? '/opt/homebrew/bin/claude'
const { startFakeAnthropic } = await import(join(repo, 'scripts/lib/fake-anthropic.mjs'))
const { startFakeRemoteMcp } = await import(join(repo, 'scripts/lib/fake-remote-mcp.mjs'))
const api = await startFakeAnthropic()
const remote = await startFakeRemoteMcp({ auth: 'key', key: 'helper-token-123', tools: ['echo', 'search'] })
const scratch = mkdtempSync(join(tmpdir(), 'helm-exp-ts-'))
const home = join(scratch, 'home'); mkdirSync(home)
const helperLog = join(scratch, 'helper.log')
const helper = join(scratch, 'helper.mjs')
writeFileSync(helper, `import {appendFileSync} from 'node:fs'; appendFileSync(${JSON.stringify(helperLog)}, JSON.stringify({name: process.env.CLAUDE_CODE_MCP_SERVER_NAME, url: process.env.CLAUDE_CODE_MCP_SERVER_URL})+'\\n'); process.stdout.write(JSON.stringify({Authorization: 'Bearer helper-token-123'}))`)
const fakeMcp = join(repo, 'scripts/lib/fake-mcp-server.mjs')
const tools30 = Array.from({ length: 30 }, (_, i) => `tool_${i}`).join(',')
const envLog = join(scratch, 'env.jsonl')
const PRIVATE = { HELM_BROWSER_TOKEN: 'tok-browser-e2e', HELM_SITES_TOKEN: 'tok-sites-e2e' }
const config = { mcpServers: { plainenv: { type: 'stdio', command: process.execPath, args: [fakeMcp, '--tools=pe', `--env-log=${envLog}`, '--tag=plain'] }, shielded: { type: 'stdio', command: process.execPath, args: [fakeMcp, '--tools=se', `--env-log=${envLog}`, '--tag=shielded'], env: { HELM_BROWSER_TOKEN: '', HELM_SITES_TOKEN: '', ANTHROPIC_API_KEY: '' } }, local30: { type: 'stdio', command: process.execPath, args: [fakeMcp, `--tools=${tools30}`] }, helmown: { type: 'stdio', command: process.execPath, args: [fakeMcp, '--tools=own_a,own_b'], alwaysLoad: true }, remote1: { type: 'http', url: remote.url, headersHelper: `"${process.execPath}" "${helper}"` } } }
const cfgFile = join(scratch, 'mcp.json'); writeFileSync(cfgFile, JSON.stringify(config), { mode: 0o600 })
// Only the local fake API, a made-up key and a fresh temp HOME: no login, never a real model.
const env = { PATH: process.env.PATH, HOME: home, TMPDIR: scratch + '/', ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-ant-local-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', ...PRIVATE }
// The rule's knobs (no Helm runs here; Claude ignores them).
assertSafeRun({ env: { ...env, HELM_USER_DATA: join(scratch, 'userData'), HELM_CHATS_DIR: join(scratch, 'Chats'), HELM_WORKTREES_DIR: join(scratch, 'worktrees') }, cwd: scratch })
async function run(tools, prompt) {
  const before = api.requests.length
  const args = ['-p', '--output-format', 'json', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', cfgFile, '--disable-slash-commands', '--tools', tools, '--permission-mode', 'bypassPermissions', '--model', 'claude-haiku-4-5', prompt]
  const out = await new Promise((res) => { const c = spawn(claude, args, { env, cwd: scratch }); let o = '', e = ''; c.stdout.on('data', (d) => o += d); c.stderr.on('data', (d) => e += d); c.on('exit', (code) => res({ code, o, e })) ; setTimeout(() => c.kill(), 90000) })
  const reqs = api.requests.slice(before).filter((r) => r.toolNames?.length)
  let result = null; try { result = JSON.parse(out.o).result } catch { result = out.o.slice(0, 300) + out.e.slice(0, 300) }
  return { code: out.code, result, perRequest: reqs.map((r) => ({ tools: r.toolNames.length, mcp: r.toolNames.filter((n) => n.startsWith('mcp__') && !n.startsWith('mcp__helmown__')).length, own: r.toolNames.filter((n) => n.startsWith('mcp__helmown__')).length, names: r.toolNames.filter((n) => !n.startsWith('mcp__')) })), mentions: reqs.some((r) => JSON.stringify(r.shape).includes('local30')) }
}
const a = await run('Read,Bash', 'hello')
const b = await run('Read,Bash,ToolSearch', 'hello')
const c = await run('Read,Bash,ToolSearch', 'call-tool mcp__remote1__echo {"q":"hi"}')
const envRuns = existsSync(envLog) ? readFileSync(envLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
const privateOf = (tag) => envRuns.filter((r) => r.argv.includes(`--tag=${tag}`)).flatMap((r) => r.set.filter((k) => k.startsWith('HELM_') || k === 'ANTHROPIC_API_KEY'))
const helperRuns = existsSync(helperLog) ? readFileSync(helperLog, 'utf8').trim().split('\n').length : 0
const checks = [
  ['without ToolSearch, every connector tool goes up front (32 + 2)', a.perRequest[0]?.mcp === 34],
  ['with ToolSearch, a server marked alwaysLoad (Tinihero\'s own) still goes up front', b.perRequest[0]?.own === 2],
  ['with ToolSearch, none of the connectors do', b.perRequest.length > 0 && b.perRequest.every((r) => r.mcp === 0) && b.perRequest[0].names.includes('ToolSearch')],
  ['a deferred connector tool is found and called', /fake-remote echo answered/.test(String(c.result)) && remote.calls.length === 1],
  ['headersHelper ran for the --mcp-config server', helperRuns > 0],
  ['its header reached the server', remote.calls[0]?.auth === 'Bearer helper-token-123'],
  ['Claude passes its private environment to a program connector', privateOf('plain').includes('HELM_BROWSER_TOKEN') && privateOf('plain').includes('ANTHROPIC_API_KEY')],
  ['an empty env value blanks it (Tinihero blanks its private names per server)', envRuns.some((r) => r.argv.includes('--tag=shielded')) && privateOf('shielded').length === 0]
]
for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
console.log(JSON.stringify({ requests: { without: a.perRequest.map((r) => [r.tools, r.mcp]), with: b.perRequest.map((r) => [r.tools, r.mcp]), call: c.perRequest.map((r) => [r.tools, r.mcp]) }, helperRuns }))
process.exitCode = checks.every(([, ok]) => ok) ? 0 : 1
api.close(); await remote.close(); rmSync(scratch, { recursive: true, force: true })
