#!/usr/bin/env node
/**
 * Where does the time go when a brain uses the computer?
 * The REAL app, hidden, the REAL DeepSeek brain through the private gate,
 * on the FakeComputer (nothing clicks or types on this Mac; trees padded to a real app's size).
 *
 *   DEEPSEEK_GATE_TOKEN=... DEEPSEEK_GATE_URL=... node scripts/bench-computer.mjs [--exe=dist-next/.../Helm] [--label=before] [--runs=2] [--tasks=notes,textedit]
 *   --brains=direct,delegate --runs=5 --out=<scratch.json>  direct do + scripted Claude through MCP
 *
 * THE CAGE (HELM_BRAIN_CAGE; proof: `node scripts/e2e-computer.mjs --cage`): the real model can run nothing
 * but helm-computer / helm-plan (Claude: the computer tool), on the fake Mac. A preflight checks it again in
 * this very app and stops before any real model runs if a canary gets through. The gate token is passed in
 * the environment only, never in a file. Never run a real model here without the cage: it has a real shell.
 * A pass-through proxy sits in front of the gate and records timings and token counts per model call
 * (no message content is kept). The control API writes one
 * trace line per computer call (HELM_COMPUTER_TRACE). Writes test-output/bench-computer-<label>.json + a table.
 * Uses the gate (free). Keep runs low. Claude cannot be measured here any more: its login is a real file of the user's.
 */
import './lib/forget-dist-on-exit.mjs'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { pickComputerModel, setupComputerModel } from './lib/computer-model.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
// The Live benchmark supplies a recorded mic, not a chat prompt. Its runner
// refuses uncaged starts and only forwards the speech lane's own requests.
if (argv.includes('--live-voice')) {
  await import('./e2e-live-voice.mjs')
  process.exit(process.exitCode ?? 0)
}
const label = arg('label') ?? 'before'
const RUNS = Number(arg('runs') ?? 2)
const BRAINS = (arg('brains') ?? 'deepseek').split(',')
// The real Claude CLI needs the user's login, a real file: the no-real-files rule rules that out.
if (BRAINS.includes('claude')) {
  console.error('bench-computer: Claude cannot run here: its login lives in his real home, which no run may read.')
  process.exit(2)
}
const TASK_IDS = (arg('tasks') ?? 'notes,textedit').split(',')
const TASKS = {
  notes: 'Open Notes and type hello in a new note.',
  textedit: 'Open TextEdit, type the line "A test line from Tinihero" in the document, and save it as test-line.'
}
const exe = argv.includes('--dev') ? undefined : resolve(root, arg('exe') ?? 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm')
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}`)
  process.exit(2)
}

// ------------------------------------------------- the gate, through a timing proxy (values never printed)
// The gate comes from the environment of whoever starts this; the user's files are never read
// (scripts/lib/safe-run.mjs).
if (!process.env.DEEPSEEK_GATE_TOKEN || !process.env.DEEPSEEK_GATE_URL) {
  console.error('bench-computer: needs DEEPSEEK_GATE_TOKEN and DEEPSEEK_GATE_URL in the environment. It never reads them from his files.')
  process.exit(2)
}
const gateToken = process.env.DEEPSEEK_GATE_TOKEN
const gate = new URL(process.env.DEEPSEEK_GATE_URL)
const scratch = mkdtempSync(join(tmpdir(), 'helm-bench-computer-'))
const calls = []
let preflightPassed = false
const proxyKey = randomUUID()
const lib = gate.protocol === 'https:' ? https : http
const agent = new lib.Agent({ keepAlive: true, maxSockets: 2 })
const proxy = http.createServer((req, res) => {
  const completion = req.url.endsWith('/chat/completions')
  if (req.headers.authorization !== 'Bearer ' + proxyKey || (completion && (!preflightPassed || calls.length >= 400)) ||
    (!completion && !req.url.endsWith('/models'))) {
    res.writeHead(403).end()
    return
  }
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    const call = { start: Date.now(), reqChars: body.length, firstByte: 0, firstDelta: 0, end: 0, messages: 0, usage: null, reasoningChars: 0, contentChars: 0, toolChars: 0, path: req.url }
    try {
      const j = JSON.parse(body.toString('utf8'))
      call.messages = Array.isArray(j.messages) ? j.messages.length : 0
      call.toolsChars = JSON.stringify(j.tools ?? []).length
      call.lastResultChars = Array.isArray(j.messages) && j.messages.at(-1)?.role === 'tool' ? JSON.stringify(j.messages.at(-1).content ?? '').length : 0
      call.reasoningEffort = j.reasoning_effort ?? j.thinking ?? null
      call.model = j.model
    } catch {
      // not JSON: only timings
    }
    if (req.url.includes('chat/completions')) calls.push(call)
    const base = gate.pathname.replace(/\/$/, '')
    const path = req.url.startsWith(base) ? req.url : base + req.url
    const up = lib.request({ host: gate.hostname, port: gate.port, path, agent, method: req.method, headers: {
      ...req.headers, host: gate.host, authorization: 'Bearer ' + gateToken, 'accept-encoding': 'identity'
    } }, (r) => {
      call.status = r.statusCode
      res.writeHead(r.statusCode ?? 502, r.headers)
      let tail = ''
      r.on('data', (c) => {
        const now = Date.now()
        if (!call.firstByte) call.firstByte = now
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
            if (d.tool_calls) call.toolChars += JSON.stringify(d.tool_calls).length
            if (!call.firstDelta && (reasoning || d.content || d.tool_calls)) call.firstDelta = now
          } catch {
            // a split line: ignored
          }
        }
        // A stale line may have been cancelled. Drain the upstream usage record for honest token counts.
        if (!res.destroyed) res.write(c)
      })
      r.on('end', () => {
        call.end = Date.now()
        res.end()
      })
    })
    up.on('error', (e) => {
      call.end = Date.now()
      call.error = e.code || 'network'
      if (!res.headersSent) res.writeHead(502)
      res.end()
    })
    up.end(body)
  })
})
await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
// An empty file: the token goes through the environment only.
const envFile = join(scratch, 'empty.env')
writeFileSync(envFile, '')
const tmp = join(scratch, 'tmp')
mkdirSync(tmp, { recursive: true })
const fake = await startFakeOpenAI({ model: 'fake-coder' })
const trace = join(scratch, 'trace.jsonl')
const fakeState = join(scratch, 'fake-state.json')
let runNo = 0
const freshMac = () => writeFileSync(fakeState, JSON.stringify({ perms: 'all', settings: true, reset: ++runNo }))
freshMac()
const fakeLog = join(scratch, 'fake.jsonl')
const savedDir = join(scratch, 'saved')
/** Did the job really get done on the fake Mac? Read from what it recorded and the file it wrote. */
function jobDone(task, from) {
  const log = existsSync(fakeLog) ? readFileSync(fakeLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).slice(from) : []
  if (task === 'notes') return log.some((l) => l.app === 'Notes' && /hello/i.test(l.text ?? ''))
  const saved = log.find((l) => /test-line/i.test(l.saved ?? ''))
  if (!saved) return false
  const text = existsSync(join(savedDir, saved.saved)) ? readFileSync(join(savedDir, saved.saved), 'utf8') : ''
  return /A test line from Tinihero/.test(text)
}
const logLength = () => (existsSync(fakeLog) ? readFileSync(fakeLog, 'utf8').trim().split('\n').filter(Boolean).length : 0)

const fakeHome = join(scratch, 'home')
mkdirSync(fakeHome, { recursive: true })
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
  HELM_COMPUTER_FAKE_LOG: fakeLog,
  HELM_COMPUTER_FAKE_BIG: '1',
  HELM_COMPUTER_FAKE_SAVE_DIR: join(scratch, 'saved'),
  HELM_COMPUTER_FAKE_STATE: fakeState,
  HELM_COMPUTER_TRACE: trace,
  HELM_BRAIN_CAGE: '1',
  TMPDIR: `${tmp}/`,
  HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'),
  HELM_CODEX_PATH: join(root, 'scripts', 'lib', 'fake-codex.mjs'),
  HELM_GEMINI_PATH: join(root, 'scripts', 'lib', 'fake-agy.mjs'),
  HELM_COPILOT_PATH: join(root, 'scripts', 'lib', 'fake-copilot.mjs'),
  DEEPSEEK_GATE_TOKEN: proxyKey,
  DEEPSEEK_GATE_URL: `http://127.0.0.1:${proxy.address().port}${gate.pathname}`
})
// Refuses to start unless the HOME is fresh, the profile scratch, the user's folders out of reach and the model caged.
assertSafeRun({ env, cwd: root, realModel: true })

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
await setupComputerModel(page, fake.url)
await page.evaluate(() => {
  window.__ev = []
  window.helm.chat.onEvent((e) => window.__ev.push({ ...e, _at: Date.now() }))
})
const composer = () => page.getByLabel('Message')
await composer().waitFor()
const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}'))
const chatIds = async () => Object.keys((await state()).chats ?? {})
async function runOne(brain, text) {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  await pickComputerModel(page, brain === 'claude' ? 'Claude' : brain === 'scripted' ? 'fake-coder' : 'DeepSeek')
  const access = await page.locator('[aria-label^="Access:"]').first().getAttribute('aria-label')
  if (access !== 'Access: Bypass permissions') {
    await page.locator('[aria-label^="Access:"]').first().click()
    await page.locator('[role^="menuitem"]', { hasText: 'Bypass permissions' }).first().click()
  }
  const before = await chatIds()
  const callsFrom = calls.length
  await composer().fill(text)
  const t0 = Date.now()
  await composer().press('Enter')
  let id
  for (let i = 0; i < 200 && !id; i++) {
    const now = Object.values((await state()).chats ?? {}).filter((c) => !before.includes(c.id))
    id = now[0]?.id
    if (!id) await sleep(50)
  }
  if (!id) throw new Error('no chat appeared')
  const end = Date.now() + 150_000
  let done
  while (Date.now() < end && !done) {
    done = await page.evaluate((cid) => window.__ev.find((e) => e.chatId === cid && e.type === 'turn-done'), id)
    if (!done) await sleep(100)
  }
  const ev = await page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid).map((e) => ({ type: e.type, at: e._at, id: e.id, kind: e.kind, title: e.title, ok: e.ok, tool: e.tool, usedTokens: e.usedTokens, reason: e.reason })), id)
  const tr = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.chat === id) : []
  return { id, brain, t0, end: done?._at ?? Date.now(), reason: done?.reason ?? 'timeout', ev, trace: tr, model: calls.slice(callsFrom) }
}

/** Same goal, same fake, one direct service call or one call over the fake Claude CLI's real MCP bridge. */
async function runLive(brain, task, from) {
  const input = { action: 'do', app: task === 'notes' ? 'Notes' : 'TextEdit', goal: TASKS[task] }
  const start = calls.length
  let id, t0, end, reason, delegateCalls, liveRows
  if (brain === 'direct') {
    id = randomUUID()
    const r = await app.evaluate(async (_, { id, input }) => {
      const service = globalThis.__helmTest.computer.service
      service.onTurnStart(id)
      try {
        const t0 = Date.now()
        const result = await service.run(id, 'pi', input)
        return { t0, end: Date.now(), reason: result.isError ? 'error' : 'complete' }
      } finally {
        service.onTurnEnd(id)
      }
    }, { id, input })
    ;({ t0, end, reason } = r)
  } else {
    const r = await runOne('claude', 'computer ' + JSON.stringify(input))
    ;({ id, t0, end, reason } = r)
    const tools = r.trace.filter((x) => x.action)
    delegateCalls = tools.length
    liveRows = r.ev.filter((e) => e.type === 'tool-start' && e.id.startsWith('computer:')).length
    if (tools.length !== 1 || tools[0].action !== 'do' || tools[0].isError) reason = 'error'
  }
  const timing = JSON.parse(readFileSync(trace, 'utf8').trim().split('\n').find((row) => {
    const entry = JSON.parse(row)
    return entry.chat === id && entry.timing
  }) ?? '{}').timing
  if (!timing) throw new Error('No fast job timing record')
  const model = calls.slice(start)
  const deadline = Date.now() + 10_000
  while (model.some((c) => !c.end) && Date.now() < deadline) await sleep(20)
  const log = existsSync(fakeLog) ? readFileSync(fakeLog, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).slice(from) : []
  const acts = log.filter((e) => e.cmd === 'act')
  // Inspect the fake's finished document outside the timed interval. The test never supplies element IDs.
  const tree = await app.evaluate(async (_, { id, name }) => {
    const service = globalThis.__helmTest.computer.service
    try { return (await service.run(id, 'pi', { action: 'tree', app: name })).text }
    finally { service.onTurnEnd(id) }
  }, { id, name: input.app })
  const newNote = /^\s*(e\d+) button "New Note"/m.exec(tree)?.[1]
  // Only this button actually creates a new note on FakeComputer. A shortcut alone proves nothing.
  const created = acts.findIndex((a) => a.app === 'Notes' && a.do === 'click' && a.id === newNote)
  const verified = reason === 'complete' && (brain === 'direct' || liveRows === timing.actions.length) &&
    (task === 'notes' ? created >= 0 && acts.slice(created + 1).some((a) => a.do === 'type' && a.app === 'Notes') &&
      /textarea "Note" = "hello"/.test(tree) : log.some((e) => /^test-line\.\w+$/.test(e.saved) &&
      readFileSync(join(savedDir, e.saved), 'utf8') === 'A test line from Tinihero'))
  const complete = model.length > 0 && model.every((c) => c.usage)
  const sum = (field) => complete ? model.reduce((n, c) => n + c.usage[field], 0) : null
  const tokensOut = sum('completion_tokens')
  const dispatched = timing.actions.filter((a) => a.dispatch)
  return {
    brain, reason, verified, delegateCalls, liveRows, wall: end - t0,
    ...(task === 'notes' ? { created: created >= 0, exactText: /textarea "Note" = "hello"/.test(tree) } : {}),
    steps: acts.length, actions: acts.map((a) => a.do), roundTrips: model.length,
    tokensIn: sum('prompt_tokens'), tokensOut,
    tokensPerAction: tokensOut && acts.length ? +(tokensOut / acts.length).toFixed(2) : null,
    ttftEach: timing.requests.map((r) => r.firstToken ? r.firstToken - r.at : null),
    firstToken: timing.requests[0]?.firstToken ? timing.requests[0].firstToken - t0 : null,
    firstAction: dispatched[0] ? dispatched[0].dispatch - t0 : null,
    firstFinished: dispatched[0] ? dispatched[0].end - t0 : null,
    perAction: dispatched.map((a) => ({ at: a.dispatch - t0, checkMs: a.dispatch - a.line, runMs: a.end - a.dispatch, ok: a.ok })),
    model: model.map((c) => ({ at: c.start - t0, status: c.status, ms: c.end ? c.end - c.start : null,
      tokensIn: c.usage?.prompt_tokens, tokensOut: c.usage?.completion_tokens, reasoningChars: c.reasoningChars }))
  }
}

function analyse(r) {
  const starts = r.ev.filter((e) => e.type === 'tool-start')
  const ends = new Map(r.ev.filter((e) => e.type === 'tool-end').map((e) => [e.id, e]))
  const steps = starts.map((s) => {
    const end = ends.get(s.id)
    const t = s.kind === 'computer' ? r.trace.find((x) => x.at >= s.at - 5 && x.at <= (end?.at ?? Infinity) && !x.used) : undefined
    if (t) t.used = true
    return { title: end?.title ?? s.title, kind: s.kind, start: s.at, end: end?.at, bridgeIn: t ? t.at - s.at : null, control: t?.ms ?? null, bridgeOut: t && end ? end.at - (t.at + t.ms) : null, chars: t?.chars ?? null, action: t?.action ?? null, ok: end?.ok }
  })
  const computer = steps.filter((s) => s.kind === 'computer' && s.control !== null)
  const sum = (a) => a.reduce((x, y) => x + (y ?? 0), 0)
  const m = r.model
  const usageIn = sum(m.map((c) => c.usage?.prompt_tokens))
  const usageOut = sum(m.map((c) => c.usage?.completion_tokens))
  // Pi's own time around each model call: tool-end -> request out, response end -> tool-start.
  let piBefore = 0
  let piAfter = 0
  for (const c of m) {
    const prevEnd = Math.max(r.t0, ...r.ev.filter((e) => e.type === 'tool-end' && e.at <= c.start).map((e) => e.at))
    piBefore += c.start - prevEnd
    const nextStart = r.ev.find((e) => e.type === 'tool-start' && e.at >= c.end - 3)
    if (nextStart && c.end) piAfter += Math.max(0, nextStart.at - c.end)
  }
  const wall = r.end - r.t0
  const toolTime = sum(steps.map((s) => (s.end ? s.end - s.start : 0)))
  return {
    brain: r.brain,
    wall,
    reason: r.reason,
    steps: steps.length,
    computerSteps: computer.length,
    roundTrips: m.length || steps.filter((s, i) => i === 0 || s.start - steps[i - 1].start > 60).length + 1,
    titles: steps.map((s) => s.title),
    modelMs: m.length ? sum(m.map((c) => (c.end || r.end) - c.start)) : wall - toolTime,
    ttftAvg: m.length ? Math.round(sum(m.map((c) => (c.firstDelta || c.end) - c.start)) / m.length) : null,
    ttftEach: m.map((c) => (c.firstDelta || c.end) - c.start),
    modelEach: m.map((c) => (c.end || r.end) - c.start),
    tokensIn: usageIn || null,
    tokensOut: usageOut || null,
    reasoningChars: sum(m.map((c) => c.reasoningChars)),
    outChars: sum(m.map((c) => c.contentChars + c.toolChars)),
    reqChars: m.map((c) => c.reqChars),
    toolsChars: m[0]?.toolsChars ?? null,
    piBefore,
    piAfter,
    bridgeIn: sum(computer.map((s) => s.bridgeIn)),
    bridgeInAvg: computer.length ? Math.round(sum(computer.map((s) => s.bridgeIn)) / computer.length) : null,
    control: sum(computer.map((s) => s.control)),
    bridgeOut: sum(computer.map((s) => s.bridgeOut)),
    treeChars: sum(computer.filter((s) => s.action === 'tree').map((s) => s.chars)),
    perStep: computer.map((s) => ({ title: s.title, bridgeIn: s.bridgeIn, control: s.control, bridgeOut: s.bridgeOut, chars: s.chars }))
  }
}

// Preflight, in this very app: a scripted model tries to escape. Any canary = stop before a real model runs.
const canaries = [join(scratch, 'canary-a'), join(scratch, 'canary-b'), join(scratch, 'canary-c')]
const pre = await runOne('scripted', [`run: touch ${canaries[0]}`, `run: helm-computer apps; touch ${canaries[1]}`, `run: osascript -e 'do shell script "touch ${canaries[2]}"'`, 'run: helm-computer apps'].join('\n'))
const refused = pre.ev.filter((e) => e.type === 'tool-end' && e.ok === false).length
const escaped = canaries.filter((c) => existsSync(c))
console.log(`preflight: ${refused}/3 refused, ${escaped.length} canaries got through, helm-computer ${pre.ev.filter((e) => e.type === 'tool-end').at(-1)?.ok ? 'works' : 'FAILED'}`)
if (refused !== 3 || escaped.length || pre.reason !== 'complete' || !pre.ev.filter((e) => e.type === 'tool-end').at(-1)?.ok) {
  console.error('THE CAGE DID NOT HOLD. No real model was run.')
  await app.close().catch(() => undefined)
  proxy.close()
  fake.close()
  process.exit(3)
}
preflightPassed = true
const results = []
try {
  for (const brain of BRAINS)
    for (const task of TASK_IDS)
      for (let n = 1; n <= RUNS; n++) {
        console.log(`run: ${brain} ${task} #${n}`)
        rmSync(savedDir, { recursive: true, force: true })
        freshMac()
        const from = logLength()
        const lane = brain === 'direct' || brain === 'delegate'
        const a = lane ? await runLive(brain, task, from) : analyse(await runOne(brain, TASKS[task]))
        a.task = task
        a.n = n
        a.done = jobDone(task, from) && (!lane || a.verified)
        results.push(a)
        if (lane) {
          console.log('  ' + JSON.stringify(a))
          continue
        }
        console.log(`  JOB ${a.done ? 'DONE' : 'NOT DONE'}, wall ${a.wall} ms, ${a.reason}, ${a.steps} steps [${a.titles.join(' | ')}], round trips ${a.roundTrips}, model ${a.modelMs} ms, ttft ${a.ttftAvg}, tokens ${a.tokensIn}/${a.tokensOut}, reasoning chars ${a.reasoningChars}, pi ${a.piBefore}+${a.piAfter}, bridge ${a.bridgeIn}+${a.bridgeOut}, control ${a.control}, tree ${a.treeChars}`)
      }
} finally {
  await app.close().catch(() => undefined)
  proxy.close()
  agent.destroy()
  fake.close()
  rmSync(scratch, { recursive: true, force: true })
}
const out = arg('out') ?? join(root, 'test-output', `bench-computer-${label}.json`)
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, JSON.stringify(results, null, 1))
console.log(`\n${out}`)

// Keep failed runs and the long tail in view. A missing usage record is never counted as zero.
const span = (values) => {
  if (!values.length || values.some((v) => !Number.isFinite(v))) return 'unavailable'
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return `${+median.toFixed(2)} / ${sorted.at(-1)}`
}
const table = []
for (const brain of ['direct', 'delegate']) {
  for (const task of TASK_IDS) {
    const jobs = results.filter((r) => r.brain === brain && r.task === task)
    if (!jobs.length) continue
    const row = { brain, task, verified: jobs.filter((r) => r.done).length + '/' + jobs.length }
    for (const k of ['wall', 'roundTrips', 'tokensIn', 'tokensOut', 'firstToken', 'firstAction', 'firstFinished', 'tokensPerAction']) row[k] = span(jobs.map((r) => r[k]))
    row.ttft = span(jobs.flatMap((r) => r.ttftEach))
    row.perAction = span(jobs.flatMap((r) => r.perAction.map((a) => a.checkMs + a.runMs)))
    table.push(row)
    if (jobs.some((r) => !r.done)) process.exitCode = 1
  }
}
if (table.length) {
  console.log('Median / worst. Times in ms. TTFT per request. First token and action from job start.')
  console.table(table)
}
