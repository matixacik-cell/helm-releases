#!/usr/bin/env node
/**
 * Does the packed Windows Helm work? Runs on GitHub's Windows machine (.github/workflows/windows-check.yml), hidden,
 * on the fake engine and local stand-ins: no AI call, no key. One line per check: PASS or FAIL, its name, seconds.
 * Exit 1 when any check fails.
 *
 *   node scripts/ci/windows-check.mjs --exe=dist/win-unpacked/Helm.exe --out=<folder for pictures and logs>
 *   --dev   the plain build in out/ instead of a packed app (own checks only)   --size=1024x720   another window size
 *   --only=start,home,...  names from CHECKS or SCRIPTS below   --lanes=2  test scripts running side by side
 *   --installer=<Tinihero-Setup-x.exe> --feed=<folder with a newer Tinihero-Setup-y.exe + latest.yml>   the update check (Windows)
 *
 * TEMP must be outside the home folder (scripts/lib/safe-run.mjs). Also runs on a packed Mac app, to try the script itself.
 */
import '../lib/forget-dist-on-exit.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron } from '../lib/hidden-app.mjs'
import { startFakeOpenAI } from '../lib/fake-openai.mjs'
import { guardRun } from '../lib/safe-run.mjs'
import { restChecks } from './windows-rest-check.mjs'
import { updateCheck } from './windows-update-check.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const isWin = process.platform === 'win32'
const mod = isWin ? 'Control' : 'Meta'
const dev = process.argv.includes('--dev')
const [winW, winH] = (arg('size') ?? '1440x900').split('x').map(Number)
const exe = resolve(dev ? electronPath : arg('exe') ?? join(root, 'dist', isWin ? 'win-unpacked/Helm.exe' : 'mac-arm64/Helm.app/Contents/MacOS/Helm'))
const out = resolve(arg('out') ?? join(root, 'dist', 'windows-check'))
const only = arg('only')?.split(',')
const lanes = Number(arg('lanes') ?? 1)
const pics = join(out, 'pictures')
const logs = join(out, 'logs')
if (!existsSync(exe)) {
  console.error(`No packed app at ${exe}`)
  process.exit(2)
}
mkdirSync(pics, { recursive: true })
mkdirSync(logs, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'hwc-'))

/** Nothing answers here: a packed Helm would otherwise fetch the real update, and its card covers part of the sidebar. */
const NO_UPDATES = 'http://127.0.0.1:9'

const results = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function record(name, pass, ms, detail = '') {
  results.push({ name, pass, seconds: Math.round(ms / 100) / 10, detail: String(detail) })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${(ms / 1000).toFixed(1)}s${detail ? `  -- ${String(detail).replace(/\s+/g, ' ').slice(0, 700)}` : ''}`)
}
const must = (ok, why) => {
  if (!ok) throw new Error(why)
}
async function until(fn, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`waited ${ms / 1000} s: ${what}`)
    await sleep(100)
  }
}

/** Lines that mean Helm itself broke. Chromium's own graphics chatter on a machine with no screen is not one. */
const CRASH = /uncaught exception|unhandled ?(promise ?)?rejection|JavaScript error occurred in the main process|FATAL|Error occurred in handler for|Cannot find module|^\s*(Type|Reference|Range|Syntax)Error:/i
const crashLines = (text) => text.split('\n').filter((l) => CRASH.test(l)).map((l) => l.trim().slice(0, 300))

/** A hidden Helm on a fresh profile, drawn as people see it (the app's default look). */
async function openHelm(name, extra = {}, prepare) {
  const dir = join(scratch, name)
  mkdirSync(join(dir, 'site'), { recursive: true })
  writeFileSync(join(dir, 'site', 'index.html'), '<!doctype html>\n<title>Harbor Bakery</title>\n<h1>Harbor Bakery</h1>\n')
  writeFileSync(join(dir, 'empty.env'), '')
  const env = { ...process.env }
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'HELM_FAKE_ENGINE']) delete env[k]
  Object.assign(env, {
    HELM_HIDDEN: '1',
    HELM_SCALE: '1',
    HELM_TEST_LAYOUT: 'codex',
    HELM_USER_DATA: join(dir, 'profile'),
    HELM_ENV_FILE: join(dir, 'empty.env'),
    HELM_CHATS_DIR: join(dir, 'Chats'),
    HELM_HOME: join(dir, 'Helm'),
    HELM_SKILLS_DIR: join(dir, 'skills'),
    HELM_CLAUDE_DIR: join(dir, 'claude'),
    HELM_WORKTREES_DIR: join(dir, 'worktrees'),
    HELM_TEST_FOLDER: join(dir, 'site'),
    HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000',
    ...extra
  })
  guardRun(env, { scratch: dir, cwd: root })
  prepare?.(dir)
  let log = ''
  const app = await _electron.launch({ executablePath: exe, args: dev ? [root] : [], env, cwd: dir, timeout: 90_000 })
  const child = app.process()
  child.stdout?.on('data', (d) => (log += d))
  child.stderr?.on('data', (d) => (log += d))
  await app.evaluate(({ app: a }) => {
    globalThis.__gone = []
    a.on('render-process-gone', (_e, _w, d) => globalThis.__gone.push(`page: ${d.reason}`))
    a.on('child-process-gone', (_e, d) => globalThis.__gone.push(`${d.type}: ${d.reason}`))
  })
  const page = await app.firstWindow()
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  page.setDefaultTimeout(20_000)
  await page.waitForFunction(() => !!window.helm)
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [winW, winH])
  await page.waitForFunction((w) => innerWidth === w, winW, { timeout: 5_000 }).catch(async () => must(false, `the window is ${await page.evaluate(() => `${innerWidth} x ${innerHeight}`)}, not ${winW} wide: is this machine's screen too small?`))
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Alex', about: '' }))
  await page.reload()
  await page.getByLabel('Message').first().waitFor()
  const helm = {
    name,
    app,
    page,
    dir,
    get log() {
      return log
    },
    pageErrors,
    async theme(theme) {
      await page.evaluate(async (t) => {
        const s = await window.helm.settings.get()
        await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: t } })
      }, theme)
      if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
        await page.reload()
        await page.locator(`html[data-theme="${theme}"]`).waitFor()
        await page.getByLabel('Message').first().waitFor().catch(() => undefined)
      }
    },
    /** A real picture of the window. */
    async picture(file) {
      await sleep(500)
      for (let i = 0; ; i++) {
        try {
          const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
          must(b64.length > 20_000, 'the picture is empty')
          writeFileSync(join(pics, `${file}.png`), Buffer.from(b64, 'base64'))
          return
        } catch (err) {
          // A hidden window's first capture can fail once ("UnknownVizError").
          if (i >= 3) throw err
          await sleep(1000)
        }
      }
    },
    /** Quits like Helm's own menu does; returns the milliseconds it took. */
    async quit() {
      const gone = await app.evaluate(() => globalThis.__gone).catch(() => [])
      const t0 = Date.now()
      const ended = new Promise((r) => (child.exitCode !== null ? r(true) : child.once('exit', () => r(true))))
      await app.evaluate(({ app: a }) => setTimeout(() => a.quit(), 50)).catch(() => undefined)
      const clean = await Promise.race([ended, sleep(20_000).then(() => false)])
      if (!clean) killTree(child.pid)
      writeFileSync(join(logs, `helm-${name}.log`), log)
      return { clean, ms: Date.now() - t0, code: child.exitCode, gone }
    }
  }
  current = helm
  return helm
}
/** The Helm the running check looks at: a failed check leaves a picture of it. */
let current

function killTree(pid) {
  if (!pid) return
  if (isWin) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 20_000, windowsHide: true })
  else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // gone already
    }
  }
}

/** One named check: its error is its FAIL line, and the next check still runs. */
async function check(name, fn) {
  const t0 = Date.now()
  try {
    const detail = await fn()
    record(name, true, Date.now() - t0, detail ?? '')
    return true
  } catch (err) {
    record(name, false, Date.now() - t0, err instanceof Error ? err.message : String(err))
    let open = false
    try {
      open = current?.app.process().exitCode === null
    } catch {
      // that Helm is closed already
    }
    if (open) await current.picture(`FAILED-${name.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 50)}`).catch(() => undefined)
    return false
  }
}
const want = (k) => !only || only.includes(k)

// ------------------------------------------------------------------ Helm's own checks, on one running Helm

async function mainChecks() {
  let helm
  const started = await check('Tinihero starts and shows its main window', async () => {
    helm = await openHelm('main', { HELM_FAKE_ENGINE: '1' })
    const text = await helm.page.locator('body').innerText()
    must(text.trim().length > 60, `the window is almost empty: ${text}`)
    must(await helm.page.getByLabel('Message').first().isVisible(), 'no message box')
    return `platform ${await helm.page.locator('html').getAttribute('data-platform')}, ${await helm.app.evaluate(({ app }) => app.getVersion())}`
  })
  if (!started) return
  const { page, app } = helm
  /** Nothing you click may lie under Windows' own minimise, maximise and close buttons. */
  const underCaption = (where) =>
    page.evaluate((w) => {
      const area = { left: innerWidth - 138, bottom: 52 }
      return [...document.querySelectorAll('button, a, input, [role="tab"], [role="button"]')]
        .filter((e) => {
          const r = e.getBoundingClientRect()
          if (!r.width || !r.height || r.right <= area.left || r.top >= area.bottom || r.bottom <= 0 || r.left >= innerWidth) return false
          const hit = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(r.left, area.left) + 1), Math.max(0, (Math.max(0, r.top) + Math.min(area.bottom, r.bottom)) / 2))
          return !!hit && (e === hit || e.contains(hit))
        })
        .map((e) => `${w}: "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}"`)
    }, where)
  const covered = []

  await check('Home in dark and light', async () => {
    for (const t of ['dark', 'light']) {
      await helm.theme(t)
      covered.push(...(await underCaption('home')))
      await helm.picture(`home-${t}`)
    }
  })

  await check('A chat with steps, and the task monitor opening by itself', async () => {
    await helm.theme('dark')
    await page.keyboard.press(`${mod}+n`)
    const box = page.getByLabel('Message').first()
    await box.fill('Add a dark mode toggle to the header')
    await box.press('Enter')
    // The fake job makes a plan of three steps, so the monitor opens with no click while it runs.
    await page.locator('[data-task-monitor]').first().waitFor({ timeout: 15_000 })
    const steps = await page.locator('[data-task-monitor]').first().innerText()
    must(/Add the sun\/moon button to the header/.test(steps), `the monitor does not list the plan: ${steps}`)
    covered.push(...(await underCaption('chat with the monitor open')))
    await page.locator('[data-worked]').first().waitFor({ timeout: 40_000 })
    const worked = (await page.locator('[data-worked]').first().innerText()).split('\n')[0]
    must(/^Worked for \d+/.test(worked), `no "Worked for" line: ${worked}`)
    // On its words, where a person clicks: the row's middle is empty space.
    await page.locator('[data-worked-toggle]').first().click({ position: { x: 24, y: 8 } })
    await until(async () => /Read package\.json/.test(await page.locator('[data-chat-scroller]').first().innerText()), 8_000, 'the step names never showed')
    const names = await page.locator('[data-chat-scroller]').first().innerText()
    const missing = ['Read package.json', 'Edited Header.tsx', 'Ran the tests'].filter((n) => !names.includes(n))
    must(!missing.length, `steps without their names: ${missing.join(', ')}; on screen: ${names.slice(0, 500)}`)
    for (const t of ['dark', 'light']) {
      await helm.theme(t)
      // Another theme loads the window again, on Home: back to the chat.
      if (!(await page.locator('[data-worked]').first().isVisible())) {
        await page.locator('[data-chat-row] button').first().click()
        await page.locator('[data-worked]').first().waitFor()
        await page.locator('[data-worked-toggle]').first().click({ position: { x: 24, y: 8 } })
      }
      if (!(await page.locator('[data-task-monitor]').first().isVisible().catch(() => false))) await page.locator('[data-monitor-toggle]').first().click()
      await page.locator('[data-task-monitor]').first().waitFor()
      await helm.picture(`task-monitor-${t}`)
      await page.locator('[data-monitor-toggle]').first().click()
      await page.locator('[data-task-monitor]').first().waitFor({ state: 'hidden' })
      await sleep(400) // the header's buttons glide back when the panel closes
      covered.push(...(await underCaption('chat')))
      await helm.picture(`chat-with-steps-${t}`)
    }
    return worked
  })

  await check('Every Settings page opens', async () => {
    const seen = []
    for (const t of ['dark', 'light']) {
      await helm.theme(t)
      await page.keyboard.press(`${mod}+,`)
      const nav = page.locator('[data-settings-nav] nav button')
      await nav.first().waitFor()
      if (t === 'dark') {
        const names = (await nav.allInnerTexts()).map((s) => s.trim()).filter(Boolean)
        must(names.length >= 15, `only ${names.length} pages in the list: ${names.join(', ')}`)
        for (const name of names) {
          const errorsBefore = helm.pageErrors.length
          await nav.filter({ hasText: new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).first().click()
          await sleep(250)
          const text = await page.locator('body').innerText()
          must(helm.pageErrors.length === errorsBefore, `${name}: ${helm.pageErrors.at(-1)}`)
          must(!/Something went wrong/i.test(text), `${name}: the page shows an error`)
          must(await nav.first().isVisible(), `${name}: Settings went away`)
          covered.push(...(await underCaption(`Settings > ${name}`)))
          seen.push(name)
        }
      }
      await nav.filter({ hasText: /^\s*General\s*$/ }).first().click()
      await helm.picture(`settings-${t}`)
      await page.keyboard.press('Escape')
      await page.locator('[data-settings-nav]').first().waitFor({ state: 'hidden' }).catch(() => undefined)
    }
    return `${seen.length} pages: ${seen.join(', ')}`
  })

  if (isWin) {
    await check('Windows title bar: its own three buttons, a bar to drag, nothing hidden under the buttons', async () => {
      const bar = await page.evaluate(() => {
        const drags = [...document.querySelectorAll('.drag')].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 100 && r.height > 20 && r.top < 12)
        return { platform: document.documentElement.dataset.platform, drag: drags.length, width: Math.round(Math.max(0, ...drags.map((r) => r.width))) }
      })
      must(bar.platform === 'win32', `drawn as ${bar.platform}`)
      must(bar.drag > 0, 'no part of the top can be dragged')
      const win = await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'))
        // Throws when the window was made without Windows' own buttons.
        w.setTitleBarOverlay({ height: 52 })
        return { min: w.isMinimizable(), max: w.isMaximizable(), close: w.isClosable(), resize: w.isResizable(), menu: w.isMenuBarVisible() }
      })
      must(win.min && win.max && win.close && win.resize, `window: ${JSON.stringify(win)}`)
      must(!covered.length, `under the window buttons: ${[...new Set(covered)].join('; ')}`)
      return `drag area ${bar.width} px wide`
    })
  }

  if (isWin && !dev) {
    // Only harmless questions: nothing is recorded, clicked or downloaded.
    await check('The helper programs inside the package start: fast tools, computer use, dictation', async () => {
      const res = join(dirname(exe), 'resources')
      const ask = (file, args, cmd) => {
        const r = spawnSync(join(res, ...file), args, { input: cmd ? `${JSON.stringify({ id: 1, cmd })}\n` : '', encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', windowsHide: true })
        const said = `${r.stdout ?? ''}`.trim()
        must(cmd ? /"ok":\s*true/.test(said) : r.status === 0 && said, `${file.at(-1)} ${cmd ?? args[0]}: ${r.error?.message ?? `exit ${r.status}`} ${said.slice(0, 200)} ${`${r.stderr ?? ''}`.slice(0, 200)}`)
        return said.split('\n')[0].slice(0, 80)
      }
      const tools = ask(['native', 'tinihero-tools.exe'], ['version'])
      ask(['native', 'tinihero-tools.exe'], ['computer'], 'perms')
      ask(['native', 'tinihero-tools.exe'], ['computer'], 'apps')
      ask(['dictation', 'helm-dictation.exe'], [], 'ping')
      ask(['dictation', 'helm-smart.exe'], [], 'ping')
      return tools
    })
  }

  await check('Tinihero quits cleanly', async () => {
    const q = await helm.quit()
    must(q.clean, 'still running 20 s after Quit')
    const bad = q.gone.filter((g) => !/clean-exit|^GPU/i.test(g))
    must(!bad.length, `a part of Tinihero died: ${bad.join(', ')}`)
    return `${(q.ms / 1000).toFixed(1)} s, exit code ${q.code}${q.gone.length ? `, also: ${q.gone.join(', ')}` : ''}`
  })
  await check('Nothing in the main log reads as a crash', async () => {
    const extra = ['update.log', 'native-tools.log'].map((f) => join(helm.dir, 'profile', f)).filter(existsSync).map((f) => readFileSync(f, 'utf8'))
    const bad = [...crashLines([helm.log, ...extra].join('\n')), ...helm.pageErrors.map((e) => `page: ${e}`)]
    must(!bad.length, bad.slice(0, 5).join(' | '))
    return `${helm.log.split('\n').length} lines read`
  })
}

/** The model menu on a fake OpenRouter: Default and Custom, Add API key, the short list, the whole catalogue in the search. */
async function modelMenuChecks() {
  const paid = { pricing: { prompt: '0.000003', completion: '0.000015' }, context_length: 200_000, supported_parameters: ['tools', 'reasoning', 'max_tokens'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }
  const fake = await startFakeOpenAI({
    models: [
      ...['North', 'Harbor', 'Cedar', 'Maple', 'Granite', 'Willow', 'Summit', 'Meadow', 'Orchard', 'Canyon', 'Prairie', 'Lagoon'].map((n, i) => ({ id: `fakelab/${n.toLowerCase()}`, name: `FakeLab: ${n}`, created: 100 - i, ...paid })),
      { id: 'farlab/rare-gem', name: 'FarLab: Rare Gem', created: 1, ...paid }
    ]
  })
  let helm
  try {
    const ok = await check('Model menu: Default and Custom tabs, Add API key', async () => {
      helm = await openHelm('models', { HELM_OPENROUTER_URL: fake.url, HELM_API_KEY_MODELS_FIXTURE: new URL(fake.url).origin })
      const { page } = helm
      const open = async () => {
        await page.locator('[data-composer-model]').first().click()
        await page.locator('[data-workspace-picker]').waitFor()
      }
      await open()
      const tabs = (await page.locator('[data-picker-tab]').allInnerTexts()).map((s) => s.trim())
      must(tabs.join() === 'Default,Custom', `tabs: ${tabs.join()}`)
      await page.locator('[data-picker-tab="custom"]').click()
      await page.locator('.ws-picker-foot [data-menu-item]', { hasText: 'Add API key' }).click()
      const field = page.locator('#paste-key-input')
      await field.waitFor()
      // As a person pastes it: the paste alone connects the key.
      await field.evaluate((el) => {
        const e = new Event('paste', { bubbles: true, cancelable: true })
        Object.assign(e, { clipboardData: { getData: () => 'sk-or-v1-fakekey-windows-check' } })
        el.dispatchEvent(e)
      })
      await page.getByText('Key verified. Its models are now in the model menu').first().waitFor()
      // Escape leaves Settings only while the cursor is in no field.
      await page.evaluate(() => document.activeElement?.blur())
      await page.keyboard.press('Escape')
      await page.getByLabel('Message').first().waitFor()
    })
    if (!ok) return
    await check('Model menu: OpenRouter short list, and a search of its whole list', async () => {
      const { page } = helm
      let short = 0
      for (const t of ['dark', 'light']) {
        await helm.theme(t)
        await page.locator('[data-composer-model]').first().click()
        await page.locator('[data-picker-tab="custom"]').click()
        const group = page.locator('[data-picker-provider="OpenRouter"]')
        await group.first().waitFor()
        short = await group.locator('[data-picker-row]').count()
        must(short > 0 && short < 13, `${short} OpenRouter rows, the short list has at most 12`)
        must(!(await page.locator('[data-model-list]').innerText()).includes('Rare Gem'), 'a model outside the short list is shown')
        await helm.picture(`model-menu-custom-${t}`)
        await page.locator('[data-model-search]').fill('rare gem')
        await page.locator('[data-picker-row]', { hasText: 'Rare Gem' }).first().waitFor()
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
      }
      return `${short} in the short list`
    })
    const q = await helm.quit()
    const bad = crashLines(helm.log)
    if (!q.clean || bad.length) record('Model menu: Tinihero quits cleanly, no crash in its log', false, q.ms, bad.join(' | ') || 'still running after 20 s')
  } finally {
    await helm?.app.close().catch(() => undefined)
    fake.close()
  }
}

// ------------------------------------------------------------------ the tests Helm already has

/** [name, script, arguments, minutes]. `{shots}` = this script's own picture folder. */
const SCRIPTS = [
  ['terminal-shells', 'e2e-pty', ['--shots={shots}', '--prefix=win'], 5],
  ['terminal-quit', 'e2e-terminal-quit', [], 4],
  ['sites', 'e2e-sites', ['--no-shots'], 5],
  ['monitor', 'e2e-monitor', ['--no-claude', '--only=m,r,a,k,p,s', '--shots={shots}', '--prefix=win'], 5],
  ['friend-first-run', 'e2e-win', ['--no-claude', '--shots={shots}'], 6],
  ['openrouter', 'e2e-openrouter', ['--failure-pictures={shots}'], 9],
  ['new-chats', 'e2e-new-chats', ['--failure-pictures={shots}'], 8],
  ['menus-and-pages', 'e2e-ux', ['--no-shots', '--failure-pictures={shots}'], 5],
  ['terminal-panel', 'e2e-terminal', ['--shots={shots}'], 6],
  ['steps', 'e2e-live-activity', ['--no-shots'], 4],
  ['split-view', 'e2e-split', ['--failure-pictures={shots}'], 6],
  ['find-and-archive', 'e2e-find-archive', ['--no-shots'], 4],
  ['clear', 'e2e-clear', ['--no-shots'], 3],
  ['choose-folder', 'e2e-choose-folder', ['--shots={shots}'], 3],
  ['drop-files', 'e2e-drop-anywhere', ['--no-shots'], 3],
  ['knowledge', 'e2e-knowledge', ['--no-shots'], 4],
  ['automations', 'e2e-automations', ['--only=a,r,tp,p,f,h', '--shots={shots}'], 5],
  ['own-copy', 'e2e-copies', ['--no-shots'], 8],
  ['quit', 'e2e-quit', [], 4],
  ['dots', 'e2e-dots', ['--shots={shots}'], 6],
  ['connectors', 'e2e-connectors', ['--shots={shots}', '--failure-pictures={shots}'], 5],
  ['pi-connectors', 'e2e-pi-mcp', ['--shots={shots}', '--failure-pictures={shots}'], 4],
  ['skill-market', 'e2e-skill-market', ['--shots={shots}', '--failure-pictures={shots}'], 5],
  // Not its step l: that one times single frames, which a shared machine without a graphics card cannot show honestly.
  ['island', 'e2e-island', ['--only=s,i,w,n,g,p,o,x', '--shots={shots}', '--failure-pictures={shots}'], 4],
  ['site-pictures', 'e2e-site-pictures', [], 4],
  // Uses the machine's real Edge and keyboard: nothing in here may run beside it that takes the front.
  ['logins', 'e2e-logins', ['--shots={shots}'], 13]
]

/**
 * Checks inside those tests that are not about Windows. They still run and every line names them, but they do not fail
 * the run. Take a line out as soon as its cause is fixed.
 */
const KNOWN = {
  'split-view': { 'frames stayed smooth while typing': 'speed on a shared machine without a graphics card' }
}

function runScript([name, script, args, minutes], laneExe) {
  return new Promise((done) => {
    const t0 = Date.now()
    const shots = join(out, 'test-pictures', name)
    mkdirSync(shots, { recursive: true })
    const log = join(logs, `${name}.log`)
    writeFileSync(log, '')
    const child = spawn(process.execPath, ['scripts/safe-run.mjs', 'node', `scripts/${script}.mjs`, `--exe=${laneExe}`, ...args.map((a) => a.replace('{shots}', shots))], { cwd: root, env: { ...process.env, HELM_UPDATE_URL: NO_UPDATES }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let text = ''
    const take = (d) => {
      text += d
      appendFileSync(log, d)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    let late = false
    const timer = setTimeout(() => {
      late = true
      killTree(child.pid)
    }, minutes * 60_000)
    child.on('exit', (code) => {
      clearTimeout(timer)
      // Whatever a test left running from this lane's copy of Helm.
      if (isWin) spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${dirname(laneExe)}\\', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { timeout: 30_000, windowsHide: true })
      const starts = /^its program was ready after \(ms\): .*$/m.exec(text)?.[0]
      const passed = (text.match(/^\s*PASS\b/gm) ?? []).length
      const known = []
      const failed = []
      for (const l of text.split('\n').filter((l) => /^\s*FAIL\b/.test(l)).map((l) => l.trim())) {
        const hit = Object.entries(KNOWN[name] ?? {}).find(([k]) => l.includes(k))
        if (hit) known.push(`${hit[0]} (${hit[1]})`)
        else failed.push(l)
      }
      const crashed = !failed.length && !known.length && code !== 0 ? text.trim().split('\n').slice(-6).join(' | ') : ''
      const ok = (code === 0 || (code === 1 && known.length > 0)) && !failed.length && passed > 0 && !late
      record(`${name} (${script})`, ok, Date.now() - t0, `${passed} passed${starts ? `, ${starts}` : ''}${known.length ? `, ${known.length} known: ${known.join(' || ')}` : ''}${failed.length ? `, ${failed.length} failed: ${failed.join(' || ')}` : ''}${late ? `, stopped after ${minutes} min` : ''}${crashed ? `, exit ${code}: ${crashed}` : ''}`)
      done()
    })
  })
}

async function existingTests() {
  const queue = SCRIPTS.filter(([name]) => want(name))
  await Promise.all(
    Array.from({ length: Math.min(lanes, queue.length) }, async (_, i) => {
      // Each lane has its own copy of the app, so clearing up after one test never ends the other's Helm.
      let laneExe = exe
      if (i > 0) {
        const copy = join(scratch, `app${i}`)
        cpSync(dirname(exe), copy, { recursive: true })
        laneExe = join(copy, 'Helm.exe')
      }
      for (let next = queue.shift(); next; next = queue.shift()) await runScript(next, laneExe)
    })
  )
}

const t0 = Date.now()
if (want('main')) await mainChecks()
await restChecks({ openHelm, check, must, until, want, root, exe, dev, scratch, out, logs, sleep })
if (want('models')) await modelMenuChecks()
if (want('update') && arg('installer') && arg('feed')) {
  await updateCheck({ installer: resolve(arg('installer')), feed: resolve(arg('feed')), scratch, pics, logs, check, must, until, root, noUpdates: NO_UPDATES })
}
await existingTests()

const failed = results.filter((r) => !r.pass)
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2))
if (process.env.GITHUB_STEP_SUMMARY) {
  const cell = (s) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 400)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['| Check | Result | Seconds | Notes |', '|---|---|---|---|', ...results.map((r) => `| ${cell(r.name)} | ${r.pass ? 'PASS' : 'FAIL'} | ${r.seconds} | ${cell(r.detail)} |`), ''].join('\n'))
}
rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
console.log(`\n${results.length - failed.length} of ${results.length} checks passed in ${Math.round((Date.now() - t0) / 1000)} s`)
process.exit(failed.length ? 1 : 0)
