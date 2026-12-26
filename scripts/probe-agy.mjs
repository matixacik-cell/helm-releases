#!/usr/bin/env node
/**
 * The REAL Antigravity CLI (Google AI plan), the way Helm drives it, for a person to run once
 * on their own Mac: no Helm window, no model turn (so no plan usage) unless --prompt is given.
 *   1. takes the agy you name with --agy=<path> (or Homebrew's), or with --install=<dir> gets it
 *      from Google's release manifest into <dir> (sha512 checked, nothing else on the computer).
 *      It never looks in Helm's profile or the home folder for one;
 *   2. `agy acp`: initialize, then session/new. Not signed in -> ACP authenticate
 *      "oauth-personal": agy opens Google's sign-in page in the browser (click once);
 *   3. prints what Helm reads from the signed-in session: the Model picker (config options or
 *      `models`), the modes, the `_meta` (account + plan), and Helm's own parse of them;
 *   4. --prompt: one tiny prompt ("Say hi in three words.") to prove a turn streams.
 * Writes the raw answers to --out=<file.json> when given.
 *
 *   node scripts/probe-agy.mjs [--agy=<path>] [--install=<dir>] [--prompt] [--out=<file>]
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const has = (k) => process.argv.includes(`--${k}`)
const RELEASES = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app'

async function install(dir) {
  const key = `${process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'windows' : 'linux'}_${process.arch === 'arm64' ? 'arm64' : 'amd64'}`
  const m = await (await fetch(`${RELEASES}/manifests/${key}.json`)).json()
  console.log(`Google's manifest: agy ${m.version}`)
  const bytes = Buffer.from(await (await fetch(m.url)).arrayBuffer())
  if (createHash('sha512').update(bytes).digest('hex') !== m.sha512) throw new Error('checksum mismatch: not used')
  mkdirSync(dir, { recursive: true })
  const bin = join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy')
  if (/\.t(ar\.)?gz/.test(m.url)) {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-'))
    writeFileSync(join(tmp, 'a.tgz'), bytes)
    await new Promise((r, j) => spawn('/usr/bin/tar', ['-xzf', join(tmp, 'a.tgz'), '-C', tmp, 'antigravity']).on('exit', (c) => (c ? j(new Error('tar failed')) : r())))
    renameSync(join(tmp, 'antigravity'), bin)
    rmSync(tmp, { recursive: true, force: true })
  } else writeFileSync(bin, bytes)
  chmodSync(bin, 0o755)
  return bin
}

let agy = arg('agy')
if (!agy && arg('install')) agy = await install(arg('install'))
agy ??= ['/opt/homebrew/bin/agy', '/usr/local/bin/agy'].find((p) => existsSync(p))
if (!agy) {
  console.error('No agy found. Pass --install=<dir> (Google release, checksum checked) or --agy=<path>.')
  process.exit(2)
}
console.log(`Using ${agy}`)

// The env Helm gives it (acpEnv): basics + PATH, never a key or project that would beat the plan login.
const env = {}
for (const k of ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'SHELL', 'TERM', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) if (process.env[k]) env[k] = process.env[k]
env.PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
env.NO_COLOR = '1'
const cwd = mkdtempSync(join(tmpdir(), 'agy-probe-ws-'))
const child = spawn(agy, ['acp', '--disable-telemetry'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
const raw = { notes: [] }
let buf = ''
let id = 0
const waits = new Map()
child.stdout.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!line) continue
    let m
    try {
      m = JSON.parse(line)
    } catch {
      continue
    }
    if (m.id != null && waits.has(m.id) && !m.method) {
      waits.get(m.id)(m)
      waits.delete(m.id)
    } else if (m.method === 'session/request_permission') {
      raw.notes.push({ permission: m.params })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'cancelled' } } }) + '\n')
    } else if (m.method) {
      raw.notes.push(m.params?.update?.sessionUpdate ?? m.method)
      if (m.params?.update?.sessionUpdate === 'agent_message_chunk') process.stdout.write(m.params.update.content?.text ?? '')
    }
  }
})
child.stderr.on('data', (d) => {
  const t = String(d)
  const url = /https:\/\/\S+/.exec(t)?.[0]
  if (url) console.log(`\nSign-in link agy printed: ${url}`)
})
const req = (method, params, ms = 120_000) =>
  new Promise((resolve) => {
    const n = ++id
    waits.set(n, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n')
    setTimeout(() => waits.has(n) && (waits.delete(n), resolve({ error: { message: `no answer to ${method} in ${ms / 1000}s` } })), ms).unref()
  })

try {
  raw.initialize = await req('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 60_000)
  console.log(`agy says: ${raw.initialize.result?.agentInfo?.name} ${raw.initialize.result?.agentInfo?.version}`)
  let s = await req('session/new', { cwd, mcpServers: [] })
  if (s.error) {
    console.log(`session/new: ${s.error.message}  -> signing in with "Log in with Google" (a browser page opens; sign in there)`)
    raw.authenticate = await req('authenticate', { methodId: 'oauth-personal' }, 10 * 60_000)
    console.log(`authenticate: ${raw.authenticate.error ? raw.authenticate.error.message : 'done'}`)
    s = await req('session/new', { cwd, mcpServers: [] })
  }
  raw.sessionNew = s
  if (s.error) throw new Error(`session/new after sign-in: ${s.error.message}`)
  const r = s.result ?? {}
  // Helm's own parsers (src/main/subscriptions/acp.ts), loaded straight from the source.
  const { createJiti } = await import('jiti')
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const jiti = createJiti(import.meta.url, { alias: { '@shared': join(root, 'src', 'shared') } })
  const { acpModels, acpModelOption, ACP_DEFS } = await jiti.import(join(root, 'src', 'main', 'subscriptions', 'acp.ts')).catch((e) => (console.log(`(Tinihero's parsers not loaded: ${e.message})`), {}))
  console.log('\nsession/new keys:', Object.keys(r).join(', '))
  console.log('modes:', JSON.stringify(r.modes?.availableModes?.map((m) => m.id) ?? null))
  console.log('configOptions:', JSON.stringify((r.configOptions ?? []).map((o) => ({ id: o.id, category: o.category, current: o.currentValue, options: (o.options ?? []).length }))))
  console.log('models:', JSON.stringify(r.models?.availableModels?.map((m) => m.modelId) ?? null))
  console.log('_meta:', JSON.stringify(r._meta ?? null).slice(0, 600))
  if (acpModels) {
    console.log("Tinihero's model list:", JSON.stringify(acpModels(r).map((m) => `${m.id} (${m.label})`)))
    console.log("Tinihero's model picker option:", JSON.stringify(acpModelOption(r)?.id ?? null))
    console.log("Tinihero's 'Connected as':", ACP_DEFS.gemini.account({}, r), '· plan:', ACP_DEFS.gemini.plan(r))
  }
  if (has('prompt')) {
    console.log('\nOne tiny turn:')
    raw.prompt = await req('session/prompt', { sessionId: r.sessionId, prompt: [{ type: 'text', text: 'Say hi in three words.' }] }, 180_000)
    console.log(`\nstopReason: ${raw.prompt.result?.stopReason ?? raw.prompt.error?.message}`)
  }
  if (r.sessionId) await req('session/close', { sessionId: r.sessionId }, 10_000)
} catch (e) {
  console.error(`\nFAILED: ${e.message}`)
  process.exitCode = 1
} finally {
  if (arg('out')) writeFileSync(arg('out'), JSON.stringify(raw, null, 2))
  child.kill('SIGTERM')
  child.stdin.destroy()
  child.stdout.destroy()
  child.stderr.destroy()
  setTimeout(() => child.kill('SIGKILL'), 3000).unref()
  rmSync(cwd, { recursive: true, force: true })
}
