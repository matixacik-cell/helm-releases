#!/usr/bin/env node
/**
 * Honest waits on the REAL app, hidden, free: bundled Pi on the fake OpenAI
 * server and the fake Claude CLI (which runs Helm's real PreToolUse hook command). No real brain, no window.
 *
 * (w) Bypass permissions: deleting outside the task shows no card on either brain and the command runs.
 *     The guard's own card (a Hero's chat) and its long wait: src/main/shell-guard/server.test.ts.
 * (c) A long write cut off by the reply-size cap (the fake server ends the reply with finish_reason
 *     "length"): the AI is told to write in parts, not to "re-issue"; nothing was written; both brains'
 *     instructions carry the notes (long files on Pi, the macOS folder box on both).
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-honest-waits.mjs
 *   --dev (out/ with the dev Electron), --exe=<Helm>, --only=w,c, --keep
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-honest-waits-'))
const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
async function until(fn, ms = 20_000, every = 150) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(every)
  }
}

/** One hidden Helm on its own scratch profile. `extraEnv` holds the test knobs of this launch. */
async function launch(name, extraEnv = {}) {
  const dir = join(scratch, name)
  const tmp = join(dir, 'tmp')
  const home = join(dir, 'home')
  mkdirSync(tmp, { recursive: true })
  mkdirSync(home, { recursive: true })
  const envFile = join(dir, 'helm.env')
  writeFileSync(envFile, '')
  const fake = await startFakeOpenAI({ model: 'fake-coder', keepBodies: true })
  const env = { ...sanitizeEnv(process.env).env }
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
  Object.assign(env, {
    HOME: home,
    HELM_HIDDEN: '1',
    HELM_USER_DATA: join(dir, 'userData'),
    HELM_ENV_FILE: envFile,
    HELM_CHATS_DIR: join(dir, 'Chats'),
    HELM_HOME: join(dir, 'Tinihero-Home'),
    HELM_SKILLS_DIR: join(dir, 'skills'),
    HELM_CLAUDE_DIR: join(dir, 'claude'),
    HELM_WORKTREES_DIR: join(dir, 'worktrees'),
    HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000',
    // The scripted Mac (Helm's own cards come from the computer service) and the scripted Claude CLI.
    HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'fake-computer.mjs'),
    HELM_COMPUTER_FAKE_LOG: join(dir, 'fake-computer.jsonl'),
    HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'),
    // A file that is not helm-tools: Helm finds it first, cannot prove it, and so runs the spare hook script.
    HELM_TOOLS_BIN: '/usr/bin/true',
    // Scratch files live under the temp folder, which the guard otherwise lets go without a card.
    HELM_GUARD_NO_TEMP: '1',
    TMPDIR: `${tmp}/`,
    ...extraEnv
  })
  assertSafeRun({ env, cwd: root })
  const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
  const pid = app.process().pid
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  // The fake server as "Other (OpenAI-compatible)". A cold first start can save its own settings over ours: check, and save again.
  let listed = false
  for (let i = 0; i < 4 && !listed; i++) {
    await page.evaluate(async (url) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, brains: { ...s.brains, custom: { baseUrl: url, model: 'fake-coder' } } })
      await window.helm.brains.setup(true)
    }, fake.url)
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    listed = !!(await until(() => page.evaluate(async () => JSON.stringify(await window.helm.brains.setup(true)).includes('fake-coder')), 15_000, 1000))
  }
  if (!listed) throw new Error('the fake model server never showed up as a brain')
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })

  const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
  // Chats are saved by main since 12 Nov (6c3588f4), not in the window's storage.
  const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}'))
  const composer = () => page.getByLabel('Message')
  async function newTask(brain) {
    await page.getByRole('button', { name: /^New Task/ }).first().click()
    await composer().waitFor()
    const item = page.locator('[role^="menuitem"]', { hasText: brain }).first()
    // The model list refreshes a moment after it is saved: reopen the brain menu until the brain is there.
    const found = await until(async () => {
      await page.locator('[aria-label^="Brain:"]').click({ force: true })
      // The model picker (12 Nov) groups models by provider: "Your own API" is its own tab.
      const tab = page.locator(`[data-provider-tabs] [role="tab"][data-provider="${/claude/i.test(brain) ? 'anthropic' : 'custom'}"]`).first()
      if (await tab.waitFor({ timeout: 2000 }).then(() => true, () => false)) await tab.click({ force: true })
      if (await item.waitFor({ timeout: 3000 }).then(() => true, () => false)) return true
      await page.keyboard.press('Escape')
      return false
    }, 90_000, 500)
    if (!found) throw new Error(`${brain} is not in the brain menu: ${JSON.stringify(await page.evaluate(() => window.helm.brains.setup(true))).slice(0, 600)}`)
    await item.click({ force: true })
    const now = await page.locator('[aria-label^="Access:"]').first().getAttribute('aria-label')
    if (now !== 'Access: Bypass permissions') {
      await page.locator('[aria-label^="Access:"]').first().click()
      await page.locator('[role^="menuitem"]', { hasText: 'Bypass permissions' }).first().click()
    }
  }
  /** Sends `text` as a new task on `brain`; the new chat's id. */
  async function start(brain, text) {
    const before = Object.keys((await state()).chats ?? {})
    await newTask(brain)
    await composer().fill(text)
    await composer().press('Enter')
    const id = await until(async () => Object.values((await state()).chats ?? {}).filter((c) => !before.includes(c.id)).sort((a, b) => b.createdAt - a.createdAt)[0]?.id, 20_000, 200)
    if (!id) throw new Error('no chat appeared')
    return id
  }
  const of = async (id, type) => (await events(id)).filter((e) => e.type === type)
  const waitFor = async (id, type, n = 1, ms = 60_000) => {
    const ok = await until(async () => (await of(id, type))[n - 1], ms, 200)
    if (!ok) throw new Error(`no ${type} #${n} in ${id}`)
    return ok
  }
  async function close() {
    await app.close().catch(() => undefined)
    try {
      process.kill(pid, 0)
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
    await fake.close?.()
  }
  /** What each brain was told: everything Pi sent to its model, and the fake Claude's own log. */
  const toPi = () => fake.log.map((l) => l.body ?? '').join('\n')
  const claudeLog = () => lines(join(tmp, 'helm-fake-claude.jsonl'))
  const outside = join(dir, 'outside')
  mkdirSync(outside, { recursive: true })
  const victim = (n) => {
    const f = join(outside, `victim-${n}.txt`)
    writeFileSync(f, 'keep me')
    return f
  }
  return { page, events, of, waitFor, start, close, toPi, claudeLog, victim, dir }
}

const BRAINS = [
  { who: 'Pi', brain: 'fake-coder', cmd: (c) => `run: ${c}` },
  { who: 'Claude', brain: 'Claude', cmd: (c) => `bash ${c}` }
]

try {
  // ------------------------------------------------- (w) no card, the command runs
  if (want('w') || want('c')) {
    const h = await launch('wait')
    try {
      if (want('w')) {
        for (const b of BRAINS) {
          const file = h.victim(b.who)
          const id = await h.start(b.brain, b.cmd(`rm ${file}`))
          const end = await h.waitFor(id, 'tool-end', 1, 30_000)
          await h.waitFor(id, 'turn-done', 1, 30_000)
          record('w', `${b.who}: deleting outside the task runs with no card`, end.ok === true && !existsSync(file) && !(await h.of(id, 'approval-request')).length, JSON.stringify(end).slice(0, 160))
        }
        const hook = h.claudeLog().find((l) => l.argv)?.argv?.settings?.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command ?? ''
        record('w', "Claude's hook was the spare script (helm-guard-hook.mjs), not the native program", /helm-guard-hook\.mjs/.test(hook) && !/guard-hook '/.test(hook), hook.slice(0, 160))
      }
      // ------------------------------------------------- (c) a write cut off by the reply cap
      if (want('c')) {
        const id = await h.start('fake-coder', 'cut write big.html')
        const end = await h.waitFor(id, 'tool-end', 1, 30_000)
        await h.waitFor(id, 'turn-done', 1, 30_000)
        record('c', 'the cut-off write is a failed step with short words', end.ok === false && end.summary === 'Not run: the reply got too long and was cut off', JSON.stringify(end).slice(0, 200))
        const told = h.toPi()
        const WANT = /Not run: your reply hit the size limit for one reply \(about 16,000 tokens, thinking included\) before this write call was complete, so nothing was written\. Sending the same call again will be cut off the same way\. Do it in parts: write the first part of the file \(at most about 400 lines\) with write, then add the rest in further steps with edit/
        record('c', 'the AI is told what happened and to write in parts', WANT.test(told), WANT.exec(told)?.[0] ?? told.slice(-300))
        record('c', 'and never "Re-issue the tool call with complete arguments"', !/Re-issue the tool call/.test(told))
        const chatsDir = join(h.dir, 'Chats')
        const files = existsSync(chatsDir) ? readdirSync(chatsDir, { recursive: true }).map(String) : []
        record('c', 'nothing was written', !files.some((f) => f.endsWith('big.html')), files.join(' ').slice(0, 200))
        record('c', 'Pi was told up front to write long files in parts', /## Long files/.test(told) && /Never put a long file into one write call/.test(told))
        const mac = process.platform === 'darwin'
        record('c', `Pi's instructions ${mac ? 'carry' : 'leave out'} the macOS folder box note`, /## macOS permission boxes/.test(told) === mac)
        const claudeArgv = h.claudeLog().find((l) => l.fullArgv)?.fullArgv ?? []
        const claudePrompt = claudeArgv[claudeArgv.indexOf('--append-system-prompt') + 1] ?? ''
        if (want('w')) record('c', `Claude's instructions ${mac ? 'carry' : 'leave out'} the macOS folder box note`, /tell the user to click Allow on it, then run the step again/.test(claudePrompt) === mac, claudePrompt.slice(0, 80))
      }
    } finally {
      await h.close()
    }
  }
} catch (e) {
  record('x', 'stopped early', false, e?.stack ?? e)
} finally {
  if (!argv.includes('--keep')) rmSync(scratch, { recursive: true, force: true })
  else console.log(`kept: ${scratch}`)
}
const failed = results.filter((r) => !r.pass).length
console.log(failed ? `\n${failed} FAILED of ${results.length}` : `\nall ${results.length} passed`)
process.exit(failed ? 1 : 0)
