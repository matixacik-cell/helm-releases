#!/usr/bin/env node
/**
 * Many new chats, one right after another, each with a message sent at once: every one gets an answer. Hidden, free: a
 * fake OpenRouter (HELM_OPENROUTER_URL), the real composer, the bundled Pi, no-folder chats.
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-new-chats.mjs [--dev] [--exe=<Helm>] [--chats=9] [--trace]
 * A chat with no answer after 2 minutes prints what happened to its message, step by step (lib/chat-trace.mjs).
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { failurePicture } from './lib/failure-picture.mjs'
import { printTrace, traceChats } from './lib/chat-trace.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = process.argv.includes('--dev')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm'))
const count = Number(arg('chats') ?? 9)
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-new-chats-'))
const free = { pricing: { prompt: '0', completion: '0' }, context_length: 65536, architecture: { input_modalities: ['text'], output_modalities: ['text'] } }
const fake = await startFakeOpenAI({
  keepBodies: true,
  models: [
    { id: 'fakelab/one:free', name: 'FakeLab: One (free)', created: 11, ...free },
    { id: 'fakelab/two:free', name: 'FakeLab: Two (free)', created: 10, ...free }
  ]
})
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
writeFileSync(join(scratch, 'helm.env'), `OPENROUTER_API_KEY=sk-or-v1-fakekey${process.pid}\n`)
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_UPDATE_DELAY_MS: '600000',
  HELM_OPENROUTER_URL: fake.url,
  HELM_API_KEY_MODELS_FIXTURE: new URL(fake.url).origin
})
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(40)) if (await fn()) return true
  return false
}

/** Helm's own memory in MB: the main program, the largest page, everything together. */
const memory = () => app.evaluate(({ app }) => {
  const m = app.getAppMetrics().map((p) => ({ type: p.type, mb: Math.round(p.memory.workingSetSize / 1024) }))
  const top = (t) => Math.max(0, ...m.filter((p) => p.type === t).map((p) => p.mb))
  return { main: top('Browser'), page: top('Tab'), all: m.reduce((n, p) => n + p.mb, 0) }
})
const WAIT_MS = 120_000
/** On a Mac somebody works on, the test ends itself long before Helm could take the memory. */
const LIMIT_MB = process.platform === 'darwin' ? 1500 : Infinity

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
const pid = app.process().pid
const output = []
app.process().stdout?.on('data', (d) => output.push(String(d)))
app.process().stderr?.on('data', (d) => output.push(String(d)))
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(60_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await traceChats(app)
  const composer = page.getByLabel('Message')
  const pick = async (label) => {
    const item = page.locator('[role^="menuitem"]', { hasText: label }).first()
    for (let i = 0; i < 10; i++) {
      await page.locator('[aria-label^="Brain:"]').click({ force: true })
      await page.locator('[data-provider="openrouter"]').click({ force: true, timeout: 3_000 }).catch(() => undefined)
      if (await item.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return item.click({ force: true })
      await page.keyboard.press('Escape')
    }
    throw new Error(`${label} never showed in the model menu`)
  }
  const took = []
  const silent = []
  const before = await memory()
  let after = before
  for (let i = 1; i <= count && silent.length < 2; i++) {
    // In turn: the same model again, another model picked first, and a turn that leaves a file (its chat keeps its program).
    const kind = ['same model', 'other model', 'writes a file'][i % 3]
    await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
    await composer.waitFor()
    if (i === 1 || kind === 'other model') await pick(i % 2 ? 'FakeLab: One' : 'FakeLab: Two')
    const words = kind === 'writes a file' ? `live edit note-${i}.txt` : `Say hello please, number ${i}`
    const posted = () => fake.log.some((l) => l.method === 'POST' && l.body?.includes(words))
    const t0 = Date.now()
    await composer.fill(words)
    await composer.press('Enter')
    const answered = await until(async () => posted() && page.getByText(kind === 'writes a file' ? 'Edited.' : 'Hello from the fake model.').first().isVisible(), WAIT_MS)
    if (answered) took.push(Date.now() - t0)
    else {
      silent.push(i)
      console.log(`chat ${i} (${kind}): no answer after ${WAIT_MS / 1000} s, its message ${posted() ? 'reached' : 'NEVER reached'} the server`)
      await printTrace(app, `chat ${i}`)
      await failurePicture(app, page, `new-chat-${i}`)
    }
    after = await memory()
    if (after.all > LIMIT_MB) throw new Error(`Tinihero takes ${after.all} MB after ${i} chats: ${JSON.stringify(after)}`)
  }
  took.sort((a, b) => a - b)
  check(`${count} new chats one after another, each message sent at once: every one is answered`, !silent.length, silent.length ? `silent: ${silent.join(', ')}` : `middle ${took[took.length >> 1]} ms, slowest ${took.at(-1)} ms`)
  // How long the AI program itself took to get ready: Helm once gave up on a healthy one after 15 s.
  const starts = await app.evaluate(() => globalThis.__chatTrace.map((l) => /ensureProcess -> ok true .*\((\d+) ms\)/.exec(l)?.[1]).filter(Boolean).map(Number))
  console.log(`its program was ready after (ms): ${starts.join(', ')}`)
  console.log(`memory in MB: ${JSON.stringify(before)} before, ${JSON.stringify(after)} after`)
  if (process.argv.includes('--trace')) await printTrace(app, 'all', 4000)
} catch (e) {
  failed++
  console.log('FAIL  stopped early:', e?.message ?? e)
  await printTrace(app, 'stopped early')
  await failurePicture(app, app.windows()[0], 'new-chats')
} finally {
  if (failed) console.log('app output:', output.join('').slice(-3000))
  await app.close().catch(() => undefined)
  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    // already gone
  }
  fake.close()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
