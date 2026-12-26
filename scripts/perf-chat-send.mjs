#!/usr/bin/env node
/**
 * Helm's own share of a plain chat, hidden and free: a FAKE OpenRouter that answers at once stands in
 * (HELM_OPENROUTER_URL), so every second measured is Helm's. Real composer, real keys, no-folder chats.
 *   npm run build && node scripts/safe-run.mjs node scripts/perf-chat-send.mjs [--dev] [--runs=5] [--instant] [--slow] [--out=<json>]
 * --instant = Enter right after the words appear (no typing time, so no brain is started ahead).
 * --slow = also a reply that thinks 7 s and one that starts after 7 s: their log rows and the words under them.
 * Prints per message: Enter -> request at the server, last word -> done, and the rows Helm wrote (live-timing.log).
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const flag = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3)
const dev = process.argv.includes('--dev')
const instant = process.argv.includes('--instant')
const runs = Number(flag('runs') ?? 5)
const scratch = mkdtempSync(join(tmpdir(), 'helm-perf-send-'))
const KEY = `sk-or-v1-fakekey${process.pid}xyz`
const fake = await startFakeOpenAI({
  keepBodies: true,
  models: [
    { id: 'fakelab/thinker:free', name: 'FakeLab: Thinker (free)', pricing: { prompt: '0', completion: '0' }, context_length: 65536, created: 10, supported_parameters: ['tools', 'reasoning', 'max_tokens'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }
  ]
})
const userData = join(scratch, 'userData')
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
writeFileSync(join(scratch, 'helm.env'), `OPENROUTER_API_KEY=${KEY}\n`)
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_UPDATE_DELAY_MS: '600000',
  HELM_OPENROUTER_URL: fake.url,
  HELM_API_KEY_MODELS_FIXTURE: new URL(fake.url).origin
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(50)
  }
}
/** The rows Helm wrote, one object per message: { rows: [...lines], model_name, <event>: { at, value } }. */
function logged() {
  let text = ''
  try { text = readFileSync(join(userData, 'live-timing.log'), 'utf8') } catch { return [] }
  const by = new Map()
  for (const line of text.split('\n').filter(Boolean)) {
    const [id, mode, , event, at, value] = line.split(' ')
    if (mode !== 'chat') continue
    const run = by.get(id) ?? { rows: [] }
    run.rows.push(line)
    run[event] = { at: Number(at), value: Number(value) }
    by.set(id, run)
  }
  return [...by.values()]
}

const exe = join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm')
const app = await _electron.launch({ ...(dev ? { args: [root] } : { executablePath: exe, args: [] }), env, cwd: root, timeout: 240_000 })
const pid = app.process().pid
let failed = false
let guard
const out = { instant, messages: [] }
try {
  // Rules of a shared Mac: few frames, and the run ends itself above 2 GB.
  const calm = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => { if (w.webContents.isOffscreen()) w.webContents.setFrameRate(5) }))
  const page = await app.firstWindow()
  await calm()
  guard = setInterval(async () => {
    const kb = await app.evaluate(({ app: a }) => a.getAppMetrics().reduce((n, m) => n + m.memory.workingSetSize, 0)).catch(() => 0)
    out.peakMb = Math.max(out.peakMb ?? 0, Math.round(kb / 1024))
    if (kb > 2 * 1024 * 1024) { console.log('over 2 GB: stopping'); process.kill(pid, 'SIGKILL') }
  }, 2000)
  page.setDefaultTimeout(60_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await calm()
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push({ t: Date.now(), type: e.type, slow: e.slow }))
    window.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.__enter = Date.now() }, true)
  })
  const box = () => page.getByLabel('Message')
  async function pick() {
    const item = page.locator('[role^="menuitem"]', { hasText: 'FakeLab: Thinker' }).first()
    await waitFor(async () => {
      await page.locator('[aria-label^="Brain:"]').click({ force: true })
      await page.locator('[data-provider="openrouter"]').click({ force: true }).catch(() => undefined)
      if (await item.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
      await page.keyboard.press('Escape')
      await sleep(500)
      return false
    }, 60_000, 'the model in the menu')
    await item.click({ force: true })
    out.picker = (await page.locator('[aria-label^="Brain:"]').first().innerText()).replace(/\s+/g, ' ')
  }
  async function say(text, which) {
    const posts = fake.log.filter((l) => l.method === 'POST').length
    const before = logged().length
    await page.evaluate(() => { window.__ev = [] })
    if (instant) await box().fill(text)
    else await box().pressSequentially(text, { delay: 90 }) // about how fast the user types
    await box().press('Enter')
    const post = await waitFor(() => fake.log.filter((l) => l.method === 'POST')[posts], 90_000, 'the request')
    const run = await waitFor(() => logged()[before], 90_000, 'the log rows')
    const ev = await waitFor(() => page.evaluate(() => window.__ev.some((e) => e.type === 'turn-done') && { enter: window.__enter, ev: window.__ev }), 10_000, 'the end on screen')
    const last = ev.ev.filter((e) => e.type === 'text-delta').at(-1)?.t
    const done = ev.ev.find((e) => e.type === 'turn-done')
    const body = JSON.parse(post.body)
    const m = {
      which,
      enterToRequest: post.at - ev.enter,
      requestLeftRow: run.chat_request_left?.value,
      lastWordToDone: done.t - last,
      total: done.t - ev.enter,
      thinkingFields: Object.fromEntries(Object.entries(body).filter(([k]) => /reason|think|effort/.test(k))),
      ...(done.slow ? { slow: done.slow } : {}),
      rows: run.rows
    }
    out.messages.push(m)
    console.log(`${which.padEnd(12)} Enter->request ${m.enterToRequest} ms (log ${m.requestLeftRow})   last word->done ${m.lastWordToDone} ms   total ${m.total} ms   ${JSON.stringify(m.thinkingFields)}`)
    return m
  }
  for (let i = 1; i <= runs; i++) {
    await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
    await box().waitFor()
    if (i === 1) await pick()
    await say('Say hello please', `run ${i} first`)
    await sleep(2500) // the user reads the answer
    await say('And who are you then', `run ${i} second`)
    await sleep(800)
  }
  if (process.argv.includes('--slow')) {
    for (const [text, words] of [['think slowly for 7', 'Thought for'], ['start late 7', 'for the model to start']]) {
      const m = await say(text, text)
      await sleep(600)
      m.under = await page.locator('[data-worked]').last().innerText()
      console.log(`  under the answer: ${m.under}   ${m.under.includes(words) ? 'as expected' : 'no extra words'}`)
      console.log('  ' + m.rows.join('\n  '))
      if (flag('shot')) await page.screenshot({ path: flag('shot').replace(/\.png$/, `-${text.split(' ')[0]}.png`) })
    }
  }
  const mid = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
  for (const w of ['first', 'second']) {
    const ms = out.messages.filter((m) => m.which.endsWith(w))
    const line = { enterToRequest: ms.map((m) => m.enterToRequest), lastWordToDone: ms.map((m) => m.lastWordToDone) }
    out[w] = { ...line, middle: { enterToRequest: mid(line.enterToRequest), lastWordToDone: mid(line.lastWordToDone) } }
    console.log(`${w} message, middle of ${ms.length}: Enter->request ${out[w].middle.enterToRequest} ms, last word->done ${out[w].middle.lastWordToDone} ms`)
  }
  console.log(`model button: ${out.picker}   peak memory ${out.peakMb} MB`)
} catch (e) {
  failed = true
  console.log('stopped early:', e?.message ?? e)
} finally {
  clearInterval(guard)
  await app.close().catch(() => undefined)
  try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  fake.close()
  rmSync(scratch, { recursive: true, force: true })
}
if (flag('out')) writeFileSync(flag('out'), JSON.stringify(out, null, 2) + '\n')
process.exit(failed ? 1 : 0)
