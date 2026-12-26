#!/usr/bin/env node
/**
 * How good is Compress context? Measures speed, tokens and what a compressed chat still knows, on the free DeepSeek gate,
 * through the REAL app, hidden, the model caged (real shell, scratch HOME, nothing of the user's in reach).
 *
 *   npm run build
 *   DEEPSEEK_GATE_TOKEN=... DEEPSEEK_GATE_URL=... node scripts/bench-compress.mjs --dev [--exe=<Helm binary>] [--label=before]
 *     --sizes=20,150,400    conversation sizes, thousands of tokens
 *     --efforts=low         the chat's thinking level
 *     --rely                instead: the failure cases (compress mid-turn, Stop, a failing and a hanging summary, twice in a row, a small chat)
 *     --hang                with --rely: also the 5-minute hanging-summary case
 *
 * Results land in the output dir (--out=, default a scratch folder) as bench-compress-<label>.json. Fixture and scoring:
 * scripts/lib/compress-fixture.mjs. Costs nothing: the gate is free and the Claude model is never started here.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { FACTS, QUESTIONS, buildPiSession, grade, questionPrompt } from './lib/compress-fixture.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const label = arg('label') ?? 'before'
const sizes = (arg('sizes') ?? '20,150,400').split(',').map(Number)
const efforts = (arg('efforts') ?? 'low').split(',')
const rely = argv.includes('--rely')
const hang = argv.includes('--hang')
const exe = argv.includes('--dev') ? undefined : resolve(root, arg('exe') ?? 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm')
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}`)
  process.exit(2)
}
if (!process.env.DEEPSEEK_GATE_TOKEN || !process.env.DEEPSEEK_GATE_URL) {
  console.error('bench-compress: needs DEEPSEEK_GATE_TOKEN and DEEPSEEK_GATE_URL in the environment. It never reads them from his files.')
  process.exit(2)
}
const gateToken = process.env.DEEPSEEK_GATE_TOKEN
const gate = new URL(process.env.DEEPSEEK_GATE_URL)
const scratch = mkdtempSync(join(tmpdir(), 'helm-bench-compress-'))
const outDir = arg('out') ?? scratch
mkdirSync(outDir, { recursive: true })

// ------------------------------------------------------- the gate through a recording proxy; summaries can be made to fail
const SUMMARY_MARK = 'context summarization assistant'
const proxyState = { summary: 'pass', heldUntil: 0 }
const calls = []
const held = new Set()
const proxy = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    const text = body.toString('utf8')
    const isSummary = text.includes(SUMMARY_MARK)
    const call = { start: Date.now(), end: 0, reqChars: body.length, summary: isSummary, usage: null, reasoningChars: 0, contentChars: 0, firstDelta: 0, effort: null, model: null, maxTokens: null }
    try {
      const j = JSON.parse(text)
      call.effort = j.reasoning_effort ?? (j.thinking ? JSON.stringify(j.thinking) : null)
      call.model = j.model
      call.maxTokens = j.max_tokens ?? j.max_completion_tokens ?? null
    } catch {
      // not JSON: timings only
    }
    if (req.url.includes('chat/completions')) calls.push(call)
    if (isSummary && proxyState.summary === 'fail') {
      call.end = Date.now()
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'bench: the model server failed' } }))
      return
    }
    if (isSummary && proxyState.summary === 'hang') {
      held.add(res)
      req.on('close', () => held.delete(res))
      return
    }
    const forward = () => {
      const base = gate.pathname.replace(/\/$/, '')
      const path = req.url.startsWith(base) ? req.url : base + req.url
      const lib = gate.protocol === 'https:' ? https : http
      const up = lib.request({ host: gate.hostname, port: gate.port, path, method: req.method, headers: { ...req.headers, host: gate.host } }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers)
        let tail = ''
        r.on('data', (c) => {
          tail += c.toString('utf8')
          const parts = tail.split('\n')
          tail = parts.pop() ?? ''
          for (const line of parts) {
            if (!line.startsWith('data:')) continue
            const raw = line.slice(5).trim()
            if (!raw || raw === '[DONE]') continue
            try {
              const j = JSON.parse(raw)
              if (j.usage) call.usage = j.usage
              const d = j.choices?.[0]?.delta
              if (!d) continue
              const reasoning = d.reasoning_content ?? d.reasoning ?? ''
              if (reasoning) call.reasoningChars += reasoning.length
              if (d.content) call.contentChars += d.content.length
              if (!call.firstDelta && (reasoning || d.content)) call.firstDelta = Date.now()
            } catch {
              // a split line
            }
          }
          res.write(c)
        })
        r.on('end', () => {
          call.end = Date.now()
          res.end()
        })
      })
      up.on('error', (e) => {
        call.end = Date.now()
        call.error = e.message
        res.writeHead(502)
        res.end()
      })
      up.end(body)
    }
    if (isSummary && proxyState.summary === 'slow') {
      setTimeout(forward, proxyState.slowMs ?? 3000)
      return
    }
    forward()
  })
})
await new Promise((r) => proxy.listen(0, '127.0.0.1', r))

// ------------------------------------------------------- the hidden app, caged
const envFile = join(scratch, 'empty.env')
writeFileSync(envFile, '')
const tmp = join(scratch, 'tmp')
mkdirSync(tmp, { recursive: true })
const fakeHome = join(scratch, 'home')
mkdirSync(fakeHome, { recursive: true })
const sessions = join(scratch, 'sessions')
mkdirSync(sessions, { recursive: true })
const project = join(scratch, 'project')
mkdirSync(project, { recursive: true })
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: fakeHome,
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'fake-computer.mjs'),
  HELM_BRAIN_CAGE: '1',
  TMPDIR: `${tmp}/`,
  DEEPSEEK_GATE_TOKEN: gateToken,
  DEEPSEEK_GATE_URL: `http://127.0.0.1:${proxy.address().port}${gate.pathname}`
})
assertSafeRun({ env, cwd: root, realModel: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
await page.reload()
await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => {
  window.__ev = []
  window.helm.chat.onEvent((e) => window.__ev.push({ ...e, at: Date.now() }))
})

const events = (id) => page.evaluate((c) => window.__ev.filter((e) => e.chatId === c), id)
let chatNo = 0
async function open(tokens, effort = 'low') {
  const sessionFile = join(sessions, `s${++chatNo}-${tokens}k.jsonl`)
  const estimated = buildPiSession(sessionFile, tokens * 1000, project)
  const id = await page.evaluate(
    async ({ dir, sessionFile, effort }) => (await window.helm.chat.start({ brain: 'deepseek', projectDir: dir, access: 'full', resumeSessionId: sessionFile, effort })).chatId,
    { dir: project, sessionFile, effort }
  )
  return { id, sessionFile, estimated }
}
const compress = (id) =>
  page.evaluate(async (c) => {
    const t0 = Date.now()
    try {
      await window.helm.chat.compact(c)
      return { ms: Date.now() - t0, ok: true }
    } catch (e) {
      return { ms: Date.now() - t0, ok: false, error: String(e?.message ?? e) }
    }
  }, id)
const send = (id, text) =>
  page.evaluate(
    async ({ id, text }) => {
      const t0 = Date.now()
      try {
        await window.helm.chat.send({ chatId: id, message: { text } })
        return { ms: Date.now() - t0, ok: true }
      } catch (e) {
        return { ms: Date.now() - t0, ok: false, error: String(e?.message ?? e) }
      }
    },
    { id, text }
  )
const lastAnswer = async (id) => (await events(id)).filter((e) => e.type === 'message-done').at(-1)?.text ?? ''
const errors = async (id) => (await events(id)).filter((e) => e.type === 'error').map((e) => e.message)
const compactionEntries = (file) =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((e) => e.type === 'compaction')
const dispose = (id) => page.evaluate((c) => window.helm.chat.dispose(c), id)

const output = { label, gateModel: process.env.DEEPSEEK_MODEL ?? 'gate default', runs: [], rely: [] }
const save = () => writeFileSync(join(outDir, `bench-compress-${label}.json`), JSON.stringify(output, null, 2))

async function measure(tokens, effort) {
  const chat = await open(tokens, effort)
  const from = calls.length
  const r = await compress(chat.id)
  const compacted = (await events(chat.id)).find((e) => e.type === 'compacted')
  const summaryCalls = calls.slice(from).filter((c) => c.summary)
  const entry = compactionEntries(chat.sessionFile).at(-1)
  const summary = entry?.summary ?? ''
  const row = {
    size: `${tokens}k`,
    effort,
    estimated: chat.estimated,
    seconds: +(r.ms / 1000).toFixed(1),
    before: compacted?.tokensBefore,
    after: compacted?.tokensAfter,
    summaryChars: summary.length,
    summaryCalls: summaryCalls.map((c) => ({ seconds: +((c.end - c.start) / 1000).toFixed(1), firstDeltaS: c.firstDelta ? +((c.firstDelta - c.start) / 1000).toFixed(1) : null, promptTokens: c.usage?.prompt_tokens, completionTokens: c.usage?.completion_tokens, reasoningChars: c.reasoningChars, contentChars: c.contentChars, effort: c.effort, maxTokens: c.maxTokens, model: c.model })),
    error: (await errors(chat.id))[0],
    survived: {}
  }
  for (const f of QUESTIONS) row.survived[f.id] = f.re.test(summary)
  console.log(JSON.stringify({ size: row.size, effort, seconds: row.seconds, before: row.before, after: row.after, summaryCalls: row.summaryCalls, error: row.error }))
  if (compacted) {
    // What does the AI still know? (its answer, not just the summary)
    const a = await send(chat.id, questionPrompt())
    const answer = await lastAnswer(chat.id)
    const scores = grade(answer)
    row.followUpSeconds = +(a.ms / 1000).toFixed(1)
    row.answer = answer
    row.scores = scores
    row.score = `${scores.filter((s) => s.ok).length}/${scores.length}`
    row.missed = scores.filter((s) => !s.ok).map((s) => s.id)
    console.log(`  knows ${row.score}, missed: ${row.missed.join(', ') || 'nothing'}; summary alone misses: ${QUESTIONS.filter((f) => !row.survived[f.id]).map((f) => f.id).join(', ') || 'nothing'}`)
  }
  output.runs.push(row)
  save()
  await dispose(chat.id)
}

async function reliability() {
  const log = (name, detail) => {
    console.log(`${name}: ${JSON.stringify(detail)}`)
    output.rely.push({ name, ...detail })
    save()
  }
  // A compress while a turn is running.
  {
    const c = await open(30)
    const s = send(c.id, 'Say the word kiwi and nothing else.')
    await sleep(100)
    const r = await compress(c.id)
    const a = await s
    log('mid-turn', { compress: r, sent: a, entries: compactionEntries(c.sessionFile).length, errors: await errors(c.id) })
    await dispose(c.id)
  }
  // Stop while it compresses (the summary is held open).
  {
    proxyState.summary = 'hang'
    const c = await open(30)
    const p = compress(c.id)
    await sleep(2000)
    const t0 = Date.now()
    await page.evaluate((id) => window.helm.chat.cancel(id), c.id)
    const cancelMs = Date.now() - t0
    const r = await p
    proxyState.summary = 'pass'
    const entries = compactionEntries(c.sessionFile).length
    const a = await send(c.id, 'Say the word kiwi and nothing else.')
    log('stop while compressing', { cancelMs, compress: r, entries, turnDones: (await events(c.id)).filter((e) => e.type === 'turn-done').map((e) => e.reason), followUp: a, answer: (await lastAnswer(c.id)).slice(0, 60), errors: await errors(c.id) })
    await dispose(c.id)
  }
  // The summary fails halfway (server error, Pi retries once).
  {
    proxyState.summary = 'fail'
    const c = await open(30)
    const r = await compress(c.id)
    proxyState.summary = 'pass'
    const entries = compactionEntries(c.sessionFile).length
    const a = await send(c.id, 'Say the word kiwi and nothing else.')
    log('summary fails', { compress: r, entries, errors: await errors(c.id), followUp: a, answer: (await lastAnswer(c.id)).slice(0, 60), turnDones: (await events(c.id)).filter((e) => e.type === 'turn-done').map((e) => e.reason) })
    await dispose(c.id)
  }
  // Twice in a row.
  {
    const c = await open(30)
    const first = await compress(c.id)
    const second = await compress(c.id)
    const a = await send(c.id, 'Say the word kiwi and nothing else.')
    log('twice in a row', { first, second, errors: await errors(c.id), entries: compactionEntries(c.sessionFile).length, followUp: a, answer: (await lastAnswer(c.id)).slice(0, 60) })
    await dispose(c.id)
  }
  // A chat that is already small.
  {
    const c = await open(6)
    const r = await compress(c.id)
    log('small chat', { compress: r, errors: await errors(c.id), entries: compactionEntries(c.sessionFile).length })
    await dispose(c.id)
  }
  // A summary that never comes back: Helm's 5-minute limit runs out while Pi is still at it.
  if (hang) {
    proxyState.summary = 'hang'
    const c = await open(30)
    const r = await compress(c.id)
    const during = await send(c.id, 'Say the word kiwi and nothing else.')
    const errs = await errors(c.id)
    proxyState.summary = 'pass'
    for (const res of held) res.destroy()
    held.clear()
    await sleep(3000)
    const a = await send(c.id, 'Say the word kiwi and nothing else.')
    log('hanging summary', { compress: r, during, errors: errs, entries: compactionEntries(c.sessionFile).length, afterUnstuck: a, answer: (await lastAnswer(c.id)).slice(0, 60), allErrors: await errors(c.id) })
    await dispose(c.id)
  }
}

try {
  if (rely) await reliability()
  else for (const tokens of sizes) for (const effort of efforts) await measure(tokens, effort)
} finally {
  save()
  await app.close().catch(() => undefined)
  for (const res of held) res.destroy()
  proxy.close()
  console.log(`\nResults: ${join(outDir, `bench-compress-${label}.json`)}`)
  console.log(`Facts planted: ${FACTS.filter((f) => f.q).length}`)
}
