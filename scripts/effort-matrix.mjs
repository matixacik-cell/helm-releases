// Which effort levels the app offers for every model it knows, and what each one puts in the request: the bundled Pi with
// the app's own models.json, one stand-in server on 127.0.0.1, made-up keys. Free, no window, about 20 seconds.
//   node scripts/safe-run.mjs node scripts/effort-matrix.mjs [--provider=qwen,zai] [--json=<file>]
// A line marked SAME offers levels that make no difference to the request.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { createJiti } from 'jiti'

const root = fileURLToPath(new URL('..', import.meta.url))
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const jiti = createJiti(import.meta.url, { alias: { '@shared': join(root, 'src/shared') } })
const load = (path) => jiti.import(join(root, path))
const { PI_MODEL_FACTS } = await load('src/shared/pi-model-facts.gen.ts')
const models = await load('src/shared/models.ts')
const { providerInfo } = await load('src/shared/providers.ts')
const { buildModelsJson, buildSettingsJson } = await load('src/main/engines/pi/config.ts')

const own = [{ model: 'bleeding_edge' }, { model: 'some-model' }]
const router = ['auto', 'some', 'switch', 'always', 'plain'].map((name) => ({
  id: `lab/${name}`, name, free: false, context: 100000, tools: true, reasoning: name !== 'plain',
  ...({ some: { efforts: ['off', 'low', 'high', 'max'] }, switch: { efforts: ['off', 'high'] }, always: { efforts: ['high'] } })[name]
}))
const want = arg('provider')?.split(',')
const ids = [...Object.keys(PI_MODEL_FACTS), ...router.map((m) => `openrouter/${m.id}`)].filter((id) => !want || want.includes(id.split('/')[0]))
const byProvider = Map.groupBy(ids, (id) => id.slice(0, id.indexOf('/')))
// A model a maker lists tomorrow, which the app knows nothing about.
for (const [provider, list] of byProvider) if (provider !== 'openrouter') list.push(`${provider}/zz-new-model`)

let last
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  last = JSON.parse(body || '{}')
  // Refused on purpose: the request is all that counts, and a refusal ends the turn at once.
  res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"stop"}}')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

/** Only the fields that say how hard to think. */
const thinking = (b) => {
  const g = b.generationConfig?.thinkingConfig
  // New Claude and GPT models keep a fixed level on top (their prompt cache) and take the real one from the last marker.
  const marker = [...(b.messages ?? []), ...(Array.isArray(b.input) ? b.input : [])].findLast((m) => m.output_config?.effort || m.reasoning?.effort)
  const out = { marker: marker && (marker.output_config ?? marker.reasoning).effort, reasoning_effort: b.reasoning_effort, reasoning: b.reasoning && { effort: b.reasoning.effort, enabled: b.reasoning.enabled }, thinking: b.thinking && { type: b.thinking.type, budget: b.thinking.budget_tokens }, effort: b.output_config?.effort, enable_thinking: b.enable_thinking, budget: b.thinking_budget, prompt_mode: b.prompt_mode, google: g }
  return JSON.stringify(out, (_k, v) => (v && typeof v === 'object' && !Object.values(v).some((x) => x !== undefined) ? undefined : v))
}

async function run(label, config, list, env) {
  const dir = mkdtempSync(join(tmpdir(), 'effort-matrix-'))
  mkdirSync(join(dir, 'agent'))
  writeFileSync(join(dir, 'agent/models.json'), JSON.stringify(config))
  writeFileSync(join(dir, 'agent/settings.json'), JSON.stringify({ ...buildSettingsJson(undefined, { gate: false }), retry: { enabled: false } }))
  const pi = spawn(process.execPath, [join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'), '--mode', 'rpc', '--no-session', '--no-tools', '--no-extensions', '--no-skills', '--offline'], { cwd: dir, env: { PATH: '', HOME: dir, PI_CODING_AGENT_DIR: join(dir, 'agent'), ...env }, stdio: ['pipe', 'pipe', 'ignore'] })
  const waiting = []
  const settle = (match, value) => { const i = waiting.findIndex((w) => match(w)); if (i >= 0) waiting.splice(i, 1)[0].done(value) }
  createInterface({ input: pi.stdout }).on('line', (line) => {
    let e
    try { e = JSON.parse(line) } catch { return }
    if (e.type === 'response') settle((w) => w.id === e.id, e)
    if (e.type === 'agent_settled' || e.type === 'agent_end') settle((w) => w.id === 'end', e)
  })
  let n = 0
  const wait = (id) => new Promise((done, fail) => { const t = setTimeout(() => fail(Error(`${label}: no answer to ${id}`)), 20_000); waiting.push({ id, done: (v) => { clearTimeout(t); done(v) } }) })
  const ask = (cmd) => { const id = `r${++n}`; const p = wait(id); pi.stdin.write(JSON.stringify({ id, ...cmd }) + '\n'); return p }
  const rows = []
  try {
    for (const id of list) {
      const cut = id.indexOf('/')
      const set = await ask({ type: 'set_model', provider: id.slice(0, cut), modelId: id.slice(cut + 1) })
      const offered = models.effortsFor('deepseek', id)
      const sent = {}
      if (!set.success) sent.error = set.error
      else for (const e of offered.length ? offered : [{ id: 'off', label: '(none)' }]) {
        await ask({ type: 'set_thinking_level', level: models.piThinkingLevel(e.id, id) })
        last = undefined
        const end = wait('end')
        await ask({ type: 'prompt', message: 'hi' })
        await end
        sent[e.label] = last ? thinking(last) ?? 'nothing' : 'no request'
      }
      rows.push({ id, offered: offered.map((e) => e.label), sent, same: new Set(Object.values(sent)).size < offered.length })
    }
  } finally {
    pi.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
  return rows
}

const rows = []
try {
  for (const [provider, list] of byProvider) {
    const env = { [providerInfo(provider).envKey]: 'ZZ-TEST-key' }
    if (provider === 'openrouter') {
      models.applyBrainSetup({ claude: { path: null, loggedIn: false, auth: 'login' }, keys: ['openrouter'], gate: false, pi: true, gitBash: true, openrouter: { models: router } })
      rows.push(...await run(provider, buildModelsJson('', { gate: false, openrouter: { baseUrl: base, models: router } }), list, env))
    } else {
      const known = list.map((id) => ({ id: id.slice(provider.length + 1), label: id, hint: '' }))
      rows.push(...await run(provider, buildModelsJson('', { gate: false, apiKeys: [{ provider, tail: '', models: known }], apiKeyFixtureBase: base }), list, env))
    }
  }
  if (!want || want.includes('own')) for (const c of own) rows.push(...await run('own', buildModelsJson('', { gate: false, custom: { baseUrl: base, model: c.model } }), [`helm-custom/${c.model}`], { HELM_CUSTOM_API_KEY: 'ZZ-TEST-key' }))
} finally {
  server.close()
  server.closeAllConnections()
}
for (const r of rows) console.log(`${r.same ? 'SAME ' : '     '}${r.id}\n        ${Object.entries(r.sent).map(([k, v]) => `${k}: ${v}`).join('\n        ')}`)
if (arg('json')) writeFileSync(arg('json'), JSON.stringify(rows, null, 1))
