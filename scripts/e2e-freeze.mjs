#!/usr/bin/env node
/**
 * The "frozen for 40 minutes" regression test. Hidden, free: the packaged (or --dev) Helm
 * with the silence clock shortened by HELM_STALL_MS=20000 (quiet shown at 4 s, cut at 20 s, given up at 40 s), on
 * fake AI servers that stall on purpose:
 *   p  Pi (bundled) on an OpenAI-style server that only sends OpenRouter's keep-alive lines, twice: the quiet line,
 *      Helm asks again, gives up with honest words, and the question the user queued goes out with a truthful note.
 *   c  the REAL Claude program on a fake Anthropic server that never answers, once: Helm asks again and the turn
 *      finishes normally (the cut is never shown as an error).
 *   s  the real Claude program, an answer that starts and then only pings: "Stop and send" on the user's queued
 * question      stops the stuck reply and sends it at once, with a note saying the user stopped a quiet reply.
 *   w  the real Claude program thinking (no words, only pings) and then writing a long file slowly: the live line
 *      says "thinking" and "Writing notes.txt (n lines so far)", never "No word", and nothing is cut.
 * Made-up key, temp HOME: no login, no model, no usage.
 *
 * Shots of each moment go to test-output/screenshots/freezes/ (--no-shots skips them).
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-freeze.mjs --dev [--only=p,c,s,w] [--keep] [--no-shots]
 */
import { createServer, request as httpRequest } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeAnthropic } from './lib/fake-anthropic.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'
import './lib/forget-dist-on-exit.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = new Set((arg('only') ?? 'p,c,s,w').split(','))
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
const STALL_MS = 20_000
const shotsDir = join(root, 'test-output', 'screenshots', 'freezes')

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-freeze-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const t00 = Date.now()
const say = (s) => console.log(`[${((Date.now() - t00) / 1000).toFixed(0).padStart(4)}s] ${s}`)
const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
async function until(fn, ms = 20_000, every = 200) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(every)
  }
}
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p.type === 'text' ? p.text : p.type === 'tool_result' ? '[tool_result]' : '')).join('\n') : '')
/** The user's own questions always reach the stock model; everything else in a stalling conversation stalls. */
const HIS_QUESTION = /are you still working|what happened/

/**
 * Which stall a request gets: the conversation's FIRST user message names it ("stall silent", "stall keepalive
 * twice"). "twice" = the request carrying Helm's carry-on note stalls again; otherwise that one is answered.
 */
function stallOf(userTexts) {
  const first = userTexts.find((t) => /stall \w+/.test(t)) ?? ''
  const mode = /stall (\w+)/.exec(first)?.[1]
  const last = userTexts.at(-1) ?? ''
  if (!mode || HIS_QUESTION.test(last)) return null
  if (/Note from Tinihero: the AI service sent nothing/.test(last) && !/twice/.test(first)) return null
  // After a tool result (the slow write ran), the stock model finishes the turn.
  if (mode === 'slowwrite' && /\[tool_result\]/.test(last)) return null
  return mode
}

/** An OpenAI-style front: keep-alive comment lines only, like OpenRouter while a free model is queued. */
async function startOpenAIFront(stockUrl) {
  const log = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      let mode = null
      let users = []
      if (req.method === 'POST' && /\/chat\/completions$/.test(req.url ?? '')) {
        try {
          users = (JSON.parse(body).messages ?? []).filter((m) => m.role === 'user').map((m) => textOf(m.content))
          mode = stallOf(users)
        } catch {
          // forward
        }
        log.push({ t: Date.now(), mode: mode ?? 'stock', last: users.at(-1) ?? '' })
      }
      if (!mode) {
        const u = new URL(stockUrl)
        const fwd = httpRequest({ host: u.hostname, port: u.port, path: req.url, method: req.method, headers: { ...req.headers, host: u.host } }, (r) => {
          res.writeHead(r.statusCode ?? 200, r.headers)
          r.pipe(res)
        })
        fwd.on('error', () => res.destroy())
        fwd.end(body)
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      res.write(': OPENROUTER PROCESSING\n\n')
      const timer = setInterval(() => (res.destroyed ? clearInterval(timer) : res.write(': OPENROUTER PROCESSING\n\n')), 2000)
      req.socket.on('close', () => clearInterval(timer))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}/v1`, log, close: () => server.close() }
}

/** An Anthropic-style front for the real Claude program: silent, pings only, or thinking then a slow long write. */
async function startClaudeFront(stockUrl) {
  const log = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      const isMessages = (req.url ?? '').startsWith('/v1/messages') && !(req.url ?? '').includes('count_tokens')
      let mode = null
      let body = null
      try {
        body = JSON.parse(raw)
        if (isMessages) mode = stallOf((body.messages ?? []).filter((m) => m.role === 'user').map((m) => textOf(m.content)))
      } catch {
        // forward
      }
      if (isMessages) log.push({ t: Date.now(), mode: mode ?? 'stock', body })
      if (isMessages && mode) {
        if (mode === 'silent') return
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const ev = (type, data) => !res.destroyed && res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
        ev('message_start', { message: { id: `msg_${log.length}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
        const pings = setInterval(() => (res.destroyed ? clearInterval(pings) : ev('ping', {})), 2000)
        req.socket.on('close', () => clearInterval(pings))
        if (mode === 'midping') {
          ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
          ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Starting on the site now. First I will ' } })
          return
        }
        if (mode === 'slowwrite') {
          // 8 s of thinking with no words (the user's Opus shows none), then a 60-line file written over about 9 s.
          void (async () => {
            ev('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } })
            await sleep(8000)
            ev('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig' } })
            ev('content_block_stop', { index: 0 })
            ev('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_slow', name: 'Write', input: {} } })
            ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{"file_path":"notes.txt","content":"' } })
            for (let i = 1; i <= 60; i++) {
              await sleep(150)
              ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: `line ${i}\\n` } })
            }
            ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '"}' } })
            ev('content_block_stop', { index: 1 })
            ev('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 400 } })
            ev('message_stop', {})
            clearInterval(pings)
            res.end()
          })()
        }
        return
      }
      const u = new URL(stockUrl)
      const fwd = httpRequest({ host: u.hostname, port: u.port, path: req.url, method: req.method, headers: { ...req.headers, host: u.host } }, (r) => {
        res.writeHead(r.statusCode ?? 200, r.headers)
        r.pipe(res)
      })
      fwd.on('error', () => res.destroy())
      fwd.end(raw)
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}`, log, close: () => server.close() }
}

let app
const servers = []
try {
  const dir = join(scratch, 'run')
  const home = join(dir, 'home')
  const userData = join(dir, 'userData')
  mkdirSync(join(dir, 'tmp'), { recursive: true })
  mkdirSync(home, { recursive: true })
  const envFile = join(dir, 'helm.env')
  writeFileSync(envFile, '')
  const stockOpenAI = await startFakeOpenAI({ model: 'fake-coder' })
  const openaiFront = await startOpenAIFront(stockOpenAI.url)
  const stockAnthropic = await startFakeAnthropic()
  const claudeFront = await startClaudeFront(stockAnthropic.url)
  servers.push(stockOpenAI, openaiFront, stockAnthropic, claudeFront)
  const wrapper = join(dir, 'claude-real.sh')
  writeFileSync(wrapper, `#!/bin/sh\nexport HOME='${home}' ANTHROPIC_BASE_URL='${claudeFront.url}' ANTHROPIC_API_KEY=sk-ant-local-fake CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1\nexec /opt/homebrew/bin/claude "$@" 2>>'${dir}/claude.stderr'\n`, { mode: 0o755 })
  const env = { ...sanitizeEnv(process.env).env }
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
  Object.assign(env, {
    HOME: home,
    HELM_HIDDEN: '1',
    HELM_USER_DATA: userData,
    HELM_ENV_FILE: envFile,
    HELM_CHATS_DIR: join(dir, 'Chats'),
    HELM_HOME: join(dir, 'Tinihero-Home'),
    HELM_SKILLS_DIR: join(dir, 'skills'),
    HELM_CLAUDE_DIR: join(dir, 'claude'),
    HELM_WORKTREES_DIR: join(dir, 'worktrees'),
    HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000',
    HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'fake-computer.mjs'),
    HELM_CLAUDE_PATH: wrapper,
    HELM_CLAUDE_MODEL: 'haiku',
    HELM_STALL_MS: String(STALL_MS),
    TMPDIR: `${join(dir, 'tmp')}/`
  })
  assertSafeRun({ env, cwd: root })
  app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  // The custom OpenAI-style server as a Pi model (Settings > Subscriptions > your own server).
  let listed = false
  for (let i = 0; i < 4 && !listed; i++) {
    await page.evaluate(async (url) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, brains: { ...s.brains, custom: { baseUrl: url, model: 'fake-coder' } } })
      await window.helm.brains.setup(true)
    }, openaiFront.url)
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    listed = !!(await until(() => page.evaluate(async () => JSON.stringify(await window.helm.brains.setup(true)).includes('fake-coder')), 15_000, 1000))
  }
  if (!listed) throw new Error('the fake OpenAI server never showed up as a model')
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push({ ...e, __t: Date.now() }))
  })
  const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? '{}'))
  const composer = () => page.getByLabel('Message')
  const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
  /** A new task on this model, under this tab of the model picker (the picker remembers the last pick). */
  async function newTask(model, tabId) {
    await page.getByRole('button', { name: /^New Task/ }).first().click()
    await composer().waitFor()
    const item = page.locator('[role^="menuitem"]', { hasText: model }).first()
    const found = await until(async () => {
      await page.locator('[aria-label^="Brain:"]').click({ force: true })
      const tab = page.locator(`[data-provider-tabs] [role="tab"][data-provider="${tabId}"]`).first()
      if (await tab.waitFor({ timeout: 2000 }).then(() => true, () => false)) await tab.click({ force: true })
      if (await item.waitFor({ timeout: 3000 }).then(() => true, () => false)) return true
      await page.keyboard.press('Escape')
      return false
    }, 90_000, 500)
    if (!found) throw new Error(`${model} is not in the model menu`)
    await item.click({ force: true })
  }
  async function start(text, model = 'Claude Haiku 5.5', tabId = 'anthropic') {
    const before = Object.keys((await state()).chats ?? {})
    await newTask(model, tabId)
    await composer().fill(text)
    await composer().press('Enter')
    const id = await until(async () => Object.values((await state()).chats ?? {}).find((c) => !before.includes(c.id))?.id, 30_000)
    if (!id) throw new Error('no chat appeared')
    return id
  }
  const line = () =>
    page.evaluate(() => {
      const l = document.querySelector('[data-live-line]')
      const q = document.querySelector('[data-queue-head]')
      return { quiet: l?.getAttribute('data-quiet') ?? null, doing: l?.getAttribute('data-doing') ?? null, word: l?.getAttribute('data-word') ?? null, queue: q?.textContent ?? null, stopAndSend: !!document.querySelector('[data-queue-item] button')?.textContent?.includes('Stop and send') }
    })
  const ask = async (text) => {
    await composer().fill(text, { timeout: 120_000 })
    await composer().press('Enter')
  }
  const shot = async (name) => {
    if (argv.includes('--no-shots')) return
    try {
      mkdirSync(shotsDir, { recursive: true })
      const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
      writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(b64, 'base64'))
    } catch (e) {
      say(`shot ${name} failed: ${String(e).slice(0, 120)}`)
    }
  }
  const errorsOf = async (id) => (await events(id)).filter((e) => e.type === 'error').map((e) => e.message)
  const doneOf = async (id) => (await events(id)).find((e) => e.type === 'turn-done')

  if (only.has('p')) {
    say('p: Pi on a server that only sends keep-alives, twice')
    const t0 = Date.now()
    const id = await start('stall keepalive twice please build the site', 'fake-coder', 'custom')
    const quiet = await until(async () => ((await line()).quiet === 'model' ? line() : null), 15_000, 250)
    record('p: the quiet line shows within seconds, no funny word', !!quiet && /^No word from the AI service for \d+s$/.test(quiet.doing) && quiet.word === '', JSON.stringify(quiet))
    await ask('are you still working on it?')
    const head = await until(async () => ((await line()).queue?.startsWith('The reply has been quiet') ? line() : null), 15_000, 250)
    record('p: the user\'s queued question says the reply is quiet and offers Stop and send', !!head?.stopAndSend, JSON.stringify(head))
    await shot('freeze-quiet-queued')
    const restarted = await until(() => openaiFront.log.find((l) => /Note from Tinihero: the AI service sent nothing/.test(l.last)), 35_000, 250)
    record('p: Tinihero cut the quiet request and asked again after about 20 s', !!restarted && (restarted.t - t0) / 1000 > 15 && (restarted.t - t0) / 1000 < 35, restarted ? `${((restarted.t - t0) / 1000).toFixed(1)} s` : 'never')
    const asked = await until(async () => ((await line()).doing?.includes('Tinihero asked again') ? line() : null), 15_000, 250)
    record('p: the line says Tinihero asked again', !!asked, JSON.stringify(asked))
    await shot('freeze-asked-again')
    const done = await until(() => doneOf(id), 40_000, 250)
    const errors = await errorsOf(id)
    record('p: then the turn ends with honest words (no DeepSeek, no Tailscale)', done?.reason === 'error' && errors.length === 1 && /^The AI service sent nothing for .*even after Tinihero asked again/.test(errors[0]) && !/DeepSeek|Tailscale/.test(errors.join(' ')), `${done?.reason} ${JSON.stringify(errors)} after ${done ? ((done.__t - t0) / 1000).toFixed(0) : '?'} s`)
    const question = await until(() => openaiFront.log.find((l) => /are you still working/.test(l.last)), 20_000, 250)
    record('p: the user\'s queued question then went out by itself, with the truth about the wait', !!question && /got no answer from the AI service for .* and Tinihero stopped it/.test(question.last), question?.last.slice(0, 200) ?? 'never sent')
    await until(async () => (await events(id)).filter((e) => e.type === 'turn-done').length >= 2, 20_000)
    await shot('freeze-gave-up')
  }

  if (only.has('c')) {
    say('c: the real Claude program on a server that never answers, once')
    const t0 = Date.now()
    const id = await start('stall silent please build the site')
    const quiet = await until(async () => ((await line()).quiet === 'model' ? line() : null), 15_000, 250)
    record('c: the quiet line names Claude', !!quiet && /^No word from Claude for \d+s$/.test(quiet.doing), JSON.stringify(quiet))
    await shot('freeze-claude-quiet')
    const done = await until(() => doneOf(id), 60_000, 250)
    const note = claudeFront.log.find((l) => l.mode === 'stock' && JSON.stringify(l.body?.messages ?? []).includes('Note from Tinihero: the AI service sent nothing'))
    record('c: Tinihero interrupted the quiet request and the carry-on note reached the model', !!note, note ? `${((note.t - t0) / 1000).toFixed(1)} s` : 'never')
    record('c: the turn then finished normally: no error, no Stop', done?.reason === 'complete' && (await errorsOf(id)).length === 0, `${done?.reason} ${JSON.stringify(await errorsOf(id))}`)
  }

  if (only.has('s')) {
    say('s: the real Claude program, an answer that starts and then only pings: Stop and send')
    const id = await start('stall midping twice please build the site')
    const quiet = await until(async () => ((await line()).quiet === 'model' ? line() : null), 15_000, 250)
    record('s: words then pings only: still quiet (keep-alives are not work)', !!quiet, JSON.stringify(quiet))
    await ask('hello? what happened?')
    await page.locator('[data-queue-item] button', { hasText: 'Stop and send' }).first().click({ timeout: 30_000 })
    const tClick = Date.now()
    const sent = await until(() => claudeFront.log.find((l) => l.t >= tClick - 500 && JSON.stringify(l.body?.messages ?? []).includes('what happened')), 20_000, 200)
    record('s: Stop and send: the user\'s question reached the model within seconds', !!sent && (sent.t - tClick) / 1000 < 10, sent ? `${((sent.t - tClick) / 1000).toFixed(1)} s` : 'never')
    record('s: and it carried the truth: no answer for a while, the user stopped it', !!sent && /no answer from the AI service for .* and the user stopped it/.test(JSON.stringify(sent.body.messages)), '')
    const second = await until(async () => (await events(id)).filter((e) => e.type === 'turn-done').length >= 2, 30_000)
    record('s: the question was answered', !!second)
  }

  if (only.has('w')) {
    say('w: thinking with no words, then a long file written slowly')
    const id = await start('stall slowwrite please write the notes')
    const seen = new Set()
    const shotWhen = new Set()
    let quietSeen = null
    const t0 = Date.now()
    while (Date.now() - t0 < 45_000) {
      const l = await line()
      if (l.doing) seen.add(l.doing.replace(/\d+ lines/, 'N lines'))
      if (l.doing?.includes('is thinking') && !shotWhen.has('t')) {
        shotWhen.add('t')
        await shot('freeze-thinking')
      }
      if (/^Writing notes\.txt \(\d+ lines/.test(l.doing ?? '') && !shotWhen.has('w')) {
        shotWhen.add('w')
        await shot('freeze-writing')
      }
      if (l.quiet === 'model') quietSeen = l.doing
      if (await doneOf(id)) break
      await sleep(250)
    }
    record('w: thinking is shown as thinking', [...seen].some((d) => d === 'Thinking' || /is thinking, no words yet/.test(d)), JSON.stringify([...seen]))
    record('w: a long file being written shows "Writing notes.txt (N lines so far)"', seen.has('Writing notes.txt (N lines so far)'), JSON.stringify([...seen]))
    record('w: never "No word from Claude" while it really works, and nothing was cut', !quietSeen && !claudeFront.log.some((l) => JSON.stringify(l.body?.messages ?? []).includes('Note from Tinihero: the AI service sent nothing') && /slowwrite/.test(JSON.stringify(l.body.messages))), quietSeen ?? '')
    record('w: the turn finished', !!(await doneOf(id)))
  }

  // C1: every turn left one line in turns.log.
  const log = existsSync(join(userData, 'turns.log')) ? readFileSync(join(userData, 'turns.log'), 'utf8') : ''
  const lines = log.trim().split('\n').filter(Boolean)
  record('turns.log: one line per turn, with the quiet stretches and how they ended', lines.length > 0 && (!only.has('p') || lines.some((l) => / restarted gave-up quiet=model:/.test(l))) && !/build the site|are you still/.test(log), lines.slice(-4).join(' | '))
  // B3: the silent notifications the user would have got (hidden runs record them).
  const notes = await app.evaluate(() => globalThis.__helmTest.notifier.log.map((n) => n.body))
  record('notifications: the cut is news, and so is the give-up', !only.has('p') || (notes.some((b) => /went quiet for .* Tinihero asked it again/.test(b)) && notes.some((b) => /^Stopped: no answer from the AI service/.test(b))), JSON.stringify(notes))
} catch (e) {
  record('run', false, String(e?.stack ?? e).slice(0, 1500))
} finally {
  const pid = app?.process().pid
  await app?.close().catch(() => undefined)
  try {
    if (pid) process.kill(pid, 'SIGKILL')
  } catch {
    // already gone
  }
  for (const s of servers) s?.close?.()
  if (!argv.includes('--keep')) {
    await sleep(500)
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } else console.log(`kept: ${scratch}`)
}
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
