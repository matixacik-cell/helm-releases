#!/usr/bin/env node
/**
 * Steady text: while a reply is written, words already on screen never move, hide, fade or change
 * shape, not even when the reply ends. The REAL app, hidden, with recorded streams (scripts/lib/recorded-reply.mjs)
 * played by the fake Claude and Codex programs: no model, no usage. Every painted frame is read in the page, word by
 * word, and every change to a word already drawn is counted.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-steady-text.mjs
 *     --only=claude,codex,classic,dots   which runs (default: all)
 *     --seed=<n>        other cuts and pauses in the stream (default 7)
 *     --app=<folder>    another built copy of Helm (its out/), to measure "before"
 *     --out=<folder>    report.json; with --frames also the painted frames (JPEG) and their times
 *     --frames          record the paint frames too, at 1x (a separate, slower run: do not read timings from it)
 *     --label=<words>   printed on the page, for a side-by-side clip
 *     --observe         never fail, only report
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, memoryOf } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'
import { startWatching, stopWatching } from './lib/steady-watch.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const has = (name) => process.argv.includes(`--${name}`)
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const appRoot = resolve(arg('app') ?? root)
const outDir = arg('out')
const only = arg('only')?.split(',')
const RUNS = {
  claude: { brain: 'claude' },
  codex: { brain: 'cli', model: 'chatgpt/gpt-6.2-sol' },
  classic: { brain: 'claude', look: { layout: 'classic' } },
  dots: { brain: 'claude', dot: true }
}
const names = Object.keys(RUNS).filter((name) => !only || only.includes(name))
if (outDir) mkdirSync(outDir, { recursive: true })

async function record(name) {
  const { brain, model, look, dot } = RUNS[name]
  const scratch = mkdtempSync(join(tmpdir(), 'helm-steady-'))
  const profile = join(scratch, 'user-data')
  const tmp = join(scratch, 'tmp')
  const codexHome = join(profile, 'subscription-homes', 'chatgpt', 'codex-1')
  mkdirSync(codexHome, { recursive: true, mode: 0o700 })
  mkdirSync(tmp)
  const work = join(scratch, 'Chats', 'zz')
  mkdirSync(work, { recursive: true })
  execFileSync('git', ['init', '-q', work], { timeout: 10_000, killSignal: 'SIGKILL' })
  writeFileSync(join(scratch, 'empty.env'), '')
  writeFileSync(join(tmp, 'fake-recorded-reply'), `full ${arg('seed') ?? 7}`)
  writeFileSync(join(codexHome, 'fake-auth.json'), JSON.stringify({ email: 'zz@example.test', plan: 'plus' }))
  writeFileSync(join(profile, 'subscription-accounts.json'), JSON.stringify({
    autoSwitch: false, excludedLegacy: ['chatgpt', 'gemini'],
    accounts: [{ id: 'codex-1', provider: 'chatgpt', email: 'zz@example.test', plan: 'plus', enabled: true, connected: true }]
  }))
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({
    appearance: { sidebarWidth: 252, palette: 'mint', colorway: 'codex', layout: 'codex', look: 'codex', theme: 'dark', compact: false, textSize: 'default', ...look },
    profile: { onboarded: true, name: 'ZZ-TEST' }
  }))
  const env = { ...process.env }
  for (const key of ['HELM_FAKE_ENGINE', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_HOME', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[key]
  Object.assign(env, {
    TMPDIR: `${tmp}/`, HELM_USER_DATA: profile, HELM_HIDDEN: '1', HELM_SCALE: '1', HELM_ENV_FILE: join(scratch, 'empty.env'),
    HELM_HOME: join(scratch, 'Helm'), HELM_CHATS_DIR: join(scratch, 'Chats'), HELM_CLAUDE_DIR: join(scratch, 'Claude'),
    HELM_SKILLS_DIR: join(scratch, 'Skills'), HELM_WORKTREES_DIR: join(scratch, 'Worktrees'),
    HELM_CLAUDE_PATH: join(root, 'scripts/lib/fake-claude.mjs'), HELM_CODEX_PATH: join(root, 'scripts/lib/fake-codex.mjs'),
    HELM_GEMINI_PATH: join(root, 'scripts/lib/fake-agy.mjs'), HELM_COPILOT_PATH: join(root, 'scripts/lib/fake-copilot.mjs'),
    HELM_CHATGPT_APPS: '', HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000',
    HELM_GITHUB_API: 'http://127.0.0.1:9', HELM_GITHUB_RAW: 'http://127.0.0.1:9'
  })
  guardRun(env, { scratch, cwd: root })
  let app
  try {
    app = await _electron.launch({ args: [appRoot], env, cwd: appRoot, timeout: 60_000 })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12_000)
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win.isVisible()) throw new Error('the test window must stay hidden')
      win.setContentSize(962, 835)
      win.webContents.setFrameRate(5)
    })
    await page.waitForFunction(() => !!window.helm)
    await page.getByLabel('Message').first().waitFor()
    const made = dot && await page.evaluate(async () => {
      const made = await window.helm.dots.create({ name: 'ZZ-TEST', brain: 'claude', model: 'haiku', look: { color: 'blue', shape: 'circle' } })
      await window.helm.dots.update({ id: made.id, setupDone: true, pinned: true })
      const settings = await window.helm.settings.get()
      await window.helm.settings.save({ ...settings, appearance: { ...settings.appearance, desktopMode: 'dots' } })
      return { id: made.id, dir: made.dir }
    })
    const id = made ? `dot_${made.id}` : 'zz'
    const now = Date.now()
    await page.evaluate(({ id, brain, model, now, dir }) => {
      const chat = {
        id, title: 'ZZ-TEST steady text', createdAt: now, updatedAt: now, projectId: null, dir, brain, access: 'full', running: false, needsYou: false,
        ...(model ? { model } : {}),
        timeline: [{ kind: 'user', id: 'u0', text: 'ZZ-TEST hello', at: now - 60_000 }, { kind: 'text', id: 'a0', done: true, text: 'Hi. Which page should I look at?' }]
      }
      if (id.startsWith('dot_')) return window.helm.state.save({ chats: { [id]: JSON.stringify(chat) } })
      localStorage.setItem('helm.state.v1', JSON.stringify({ projects: [], chats: { [id]: chat }, activeProjectId: null, selectedChatId: id, draft: { brain, access: 'full' } }))
    }, { id, brain, model, now, dir: made ? made.dir : work })
    await page.reload()
    const box = page.locator(made ? '[data-dot-composer] textarea' : 'textarea[aria-label="Message"]').first()
    if (made) {
      const mode = page.locator('[data-mode-switch="code"]')
      if (await mode.isVisible()) await mode.click()
      await page.locator(`[data-dots-pinned-dot="${made.id}"]`).click()
    } else if (!(await page.locator(`[data-chat-id="${id}"]`).count())) await page.locator(`[data-chat-row="${id}"] button`).first().click()
    await page.locator(`[data-chat-id="${id}"] [data-answer-text]`).first().waitFor()
    if (arg('label')) {
      await page.evaluate((words) => {
        const tag = document.createElement('div')
        tag.textContent = words
        tag.style.cssText = 'position:fixed;right:14px;top:50px;z-index:99999;padding:5px 12px;border-radius:8px;background:#f2f2f2;color:#111;font:600 15px/20px Inter,sans-serif;pointer-events:none'
        document.body.append(tag)
      }, arg('label'))
    }
    await box.fill('ZZ-TEST What is wrong with the visit page on a phone?')
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(700)
    if (has('frames')) {
      const dir = join(outDir, `${name}-frames`)
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      await app.evaluate(({ BrowserWindow }, dir) => {
        const { writeFileSync } = process.getBuiltinModule('node:fs')
        globalThis.__zzFrames = []
        globalThis.__zzPaint = (_event, _dirty, image) => {
          const n = globalThis.__zzFrames.push(Date.now()) - 1
          // Straight to disk: no picture waits in memory.
          writeFileSync(`${dir}/${String(n).padStart(5, '0')}.jpg`, image.toJPEG(90))
        }
        BrowserWindow.getAllWindows()[0].webContents.on('paint', globalThis.__zzPaint)
      }, dir)
    }
    // 60 frames a second only while the reply is written. The page is read in the page, so no picture of it is made.
    await app.evaluate(({ BrowserWindow }, pictures) => {
      const { webContents } = BrowserWindow.getAllWindows()[0]
      webContents.setFrameRate(60)
      if (!pictures) webContents.stopPainting()
    }, has('frames'))
    await page.evaluate(startWatching)
    await box.press('Enter')
    await page.waitForFunction(() => window.__steady.ended && performance.now() - window.__steady.ended > 1500, undefined, { timeout: 120_000 })
    if (has('frames')) {
      const times = await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.off('paint', globalThis.__zzPaint)
        return globalThis.__zzFrames
      })
      const epoch = await page.evaluate(() => performance.timeOrigin + window.__steady.sentAt)
      writeFileSync(join(outDir, `${name}-frames.json`), JSON.stringify(times.map((t) => Math.round(t - epoch))))
    }
    const report = await page.evaluate(stopWatching)
    await app.evaluate(({ BrowserWindow }) => {
      const { webContents } = BrowserWindow.getAllWindows()[0]
      webContents.setFrameRate(5)
      if (!webContents.isPainting()) webContents.startPainting()
    })
    if (outDir) {
      const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(outDir, `${name}-end.png`), Buffer.from(png, 'base64'))
    }
    return { ...report, peakMb: memoryOf(app).peak }
  } catch (error) {
    // What the hidden window showed, so a failed run can be understood.
    const png = await app?.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')).catch(() => undefined)
    if (png && outDir) writeFileSync(join(outDir, `${name}-failed.png`), Buffer.from(png, 'base64'))
    throw error
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(scratch, { recursive: true, force: true })
  }
}

let failed = false
const all = {}
for (const name of names) {
  const r = (all[name] = await record(name))
  const counts = Object.entries(r.kinds).map(([kind, n]) => `${kind} ${n}`).join(', ')
  console.log(`${r.badFrames ? 'BAD ' : 'GOOD'} ${name}: ${r.badFrames} bad frames of ${r.frames} (${counts || 'nothing drawn ever changed'})`)
  console.log(`     first word ${r.firstWordMs} ms after its letters arrived; a word waits ${r.waitMedianMs} ms (middle), ${r.wait95Ms} ms (95 of 100), ${r.waitMaxMs} ms at most; ${r.words} words, ${r.fps} frames a second; at most ${r.peakMb} MB`)
  for (const [cause, n] of Object.entries(r.causes)) console.log(`       ${String(n).padStart(4)}  ${cause}`)
  if (r.badFrames || r.words < 250) failed = true
}
if (outDir) writeFileSync(join(outDir, 'report.json'), JSON.stringify(all, null, 1))
if (failed && !has('observe')) process.exit(1)
