#!/usr/bin/env node
/**
 * Hidden end-to-end test of Automations on the REAL packaged app, free and offline:
 * the API-key brain (bundled Pi) answers through a local fake OpenAI-compatible
 * server (scripts/lib/fake-openai.mjs). Never on screen, never a sound, scratch
 * profile + scratch chats. Mac OS entries are written "dry" into a temp folder
 * (plutil-checked), never into ~/Library and never loaded with launchctl.
 *
 *   npm run package && node scripts/e2e-automations.mjs [--exe=<Helm executable>] [--only=a,r,h,f] [--shots=<dir>] [--theme=light]
 *
 *   a  create an automation in the page (every minute, the fake model): it is listed,
 *      its OS entry is written, a scheduled run appears, finishes and is a task in the sidebar
 *   r  "Run now": a second run, its notification is recorded (silent, never shown)
 *   tp Templates tab: every template a card with its own icon; Use template opens "Create from
 *      template" fully filled in; Create saves it with the template's schedule + icon (then removed);
 *      the empty New automation editor shows the #Goal placeholder
 *   p  propose_automation: a Pi chat on the fake model runs `helm-automation propose` (the real
 *      tool); the chat shows the proposal card (no tool row); Create automation saves it, the card
 *      says Created and still does after a reload (then removed)
 *   f  a second launch with --run-automation is forwarded to the running Helm and exits
 *   h  headless: Helm closed, the OS starts it with --run-automation: no window, the run
 *      finishes, a notification is recorded, the process quits by itself; the next normal
 *      launch shows that run as a task
 *   t  Windows only: a REAL per-user Task Scheduler task (in the test folder \HelmE2E\, never
 *      \Helm\) with WakeToRun pointing at the test copy; Windows itself starts it at its minute,
 *      the headless run finishes, then Delete removes the task and the folder is gone.
 *      The task's Helm gets the scratch profile through HELM_* values in HKCU\Environment
 *      (written without a broadcast, so Explorer and running apps never see them), removed after.
 */
import './lib/forget-dist-on-exit.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = arg('only')?.split(',') ?? ['a', 'r', 'tp', 'p', 'f', 'h', ...(process.platform === 'win32' ? ['t'] : [])]
const want = (s) => !only || only.includes(s)
const isWin = process.platform === 'win32'
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
const theme = arg('theme') ?? 'dark'
const exe = arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
mkdirSync(shotDir, { recursive: true })
if (!existsSync(exe)) {
  console.error(`No app at ${exe}`)
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-auto-'))
const userData = join(scratch, 'userData')
const agents = join(scratch, 'LaunchAgents')
const envFile = join(scratch, 'helm.env')
const notifyLog = join(scratch, 'notify.json')
writeFileSync(envFile, '')
const fake = await startFakeOpenAI({ model: 'fake-coder' })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_MODEL: 'haiku',
  HELM_UPDATE_DELAY_MS: '600000',
  // Mac: plist files into the temp folder only (no launchctl). Windows: Helm's own timer only.
  HELM_AUTOMATIONS_OS: isWin ? 'off' : 'dry',
  HELM_LAUNCH_AGENTS_DIR: agents,
  HELM_AUTOMATION_TIMEOUT_MS: '120000',
  HELM_TEST_NOTIFY_LOG: notifyLog
})

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 240)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms, every = 500) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(every)
  }
}

let app
let page
async function launch() {
  app = await _electron.launch({ executablePath: exe, args: [], env, timeout: 90_000 })
  page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
}
async function shot(name) {
  await sleep(700)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `${name}${theme === 'dark' ? '' : `--${theme}`}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
const list = () => page.evaluate(() => window.helm.automations.list())
/** Wait until no toast is showing (a toast from an earlier step must not cover a shot). */
const noToast = () => page.locator('[data-toast="shown"]').waitFor({ state: 'detached', timeout: 8000 }).catch(() => undefined)
const storeChats = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? '{}').chats ?? {})

let automationId = ''
/** The API-key brain on the fake server (what Settings > Subscriptions > Your own server does). */
async function useFakeServer() {
  await page.evaluate(async ({ url, theme }) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme }, brains: { ...s.brains, custom: { baseUrl: url, model: 'fake-coder' } } })
    await window.helm.brains.setup(true)
  }, { url: fake.url, theme })
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  // Main lists the fake server's model (else the editor's model menu has nothing to pick yet).
  const ready = await until(() => page.evaluate(async () => JSON.stringify(await window.helm.brains.setup(true)).includes('fake-coder')), 20_000, 1000)
  if (!ready) throw new Error('the custom model never showed up in brains.setup()')
}

/** Windows: run PowerShell here (the test's own session), output as text. */
const pwsh = (script) =>
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ProgressPreference = 'SilentlyContinue'; ${script}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true })
const TASK_PATH = '\\HelmE2E\\'
const taskEnvNames = []
function clearTaskEnv() {
  if (!taskEnvNames.length) return
  pwsh(taskEnvNames.map((k) => `Remove-ItemProperty -Path HKCU:\\Environment -Name '${k}' -ErrorAction SilentlyContinue`).join('; '))
  taskEnvNames.length = 0
}
function removeTestTasks() {
  pwsh(
    `Get-ScheduledTask -TaskPath '${TASK_PATH}' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false; try { $s = New-Object -ComObject Schedule.Service; $s.Connect(); $s.GetFolder('\\').DeleteFolder('HelmE2E', 0) } catch {}`
  )
}

try {
  if (only.some((s) => s !== 't')) {
    await launch()
    await useFakeServer()
  }

  // ----------------------------------------------------------- (a) create in the page, a scheduled run
  if (want('a') || want('r') || want('f') || want('h')) {
    await page.locator('[data-nav-item="automations"]').click()
    await page.locator('[data-automations-empty]').waitFor()
    record('a', 'the page opens with no automations and the templates below', (await page.locator('[data-use-template]').count()) >= 8, `${await page.locator('[data-use-template]').count()} templates`)
    await shot('automations-empty-e2e')
    await page.locator('[data-automations-empty]').getByRole('button', { name: 'New automation' }).click()
    const ed = page.locator('[data-automation-editor]')
    await ed.waitFor()
    await ed.getByLabel('Automation name').fill('Fake morning check')
    await ed.getByLabel('Agent prompt').fill('say hi')
    await ed.getByRole('button', { name: /^Model:/ }).click()
    await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await ed.locator('[data-select="Repeat"]').click()
    await page.locator('[role^="menuitem"]', { hasText: 'Every few minutes' }).click()
    await ed.locator('[data-select="Every"]').click()
    await page.locator('[role^="menuitem"]', { hasText: 'Every minute' }).click()
    const next = await ed.locator('[data-next-runs]').textContent()
    record('a', 'the editor previews the next runs', /^Next: Today \d+:\d\d/.test(next ?? ''), next)
    await shot('automations-editor-e2e')
    await ed.locator('[data-save-automation]').click()
    await ed.waitFor({ state: 'detached' })
    const row = page.locator('[data-automation="Fake morning check"]')
    await row.waitFor()
    const rowText = (await row.textContent()) ?? ''
    record('a', 'the card shows the schedule in words, no folder and the model', /Every minute/.test(rowText) && /No folder/.test(rowText) && /fake-coder/.test(rowText), rowText.slice(0, 160))
    const st = await list()
    automationId = st.automations[0]?.id ?? ''
    record('a', 'saved in main with the custom model', st.automations[0]?.model === 'helm-custom/fake-coder' && st.automations[0]?.brain === 'deepseek', JSON.stringify(st.automations[0]?.model))
    if (!isWin) {
      const plist = join(agents, `agency.codeza.helm.automation.${automationId}.plist`)
      const ok = !!(await until(() => existsSync(plist), 5000, 200))
      let lint = ''
      try {
        lint = execFileSync('/usr/bin/plutil', ['-lint', plist], { encoding: 'utf8' })
      } catch (e) {
        lint = String(e)
      }
      record('a', 'its LaunchAgent is written (temp folder, valid plist, every minute)', ok && /OK/.test(lint) && /StartInterval/.test(readFileSync(plist, 'utf8')), lint.trim())
    }
    await shot('automations-list-e2e')
    // Every minute: within ~70 s a scheduled run starts and finishes.
    const done = await until(async () => (await list()).runs.find((r) => r.trigger === 'schedule' && r.status === 'done'), 80_000, 1000)
    record('a', 'a scheduled run happened and finished', !!done, JSON.stringify((await list()).runs.map((r) => [r.trigger, r.status, r.error])))
    record('a', "the run's summary is the AI's answer", /Hello from the fake model/.test(done?.summary ?? ''), done?.summary)
    // The saved state catches up with the run's last events a moment later.
    const chats = await until(async () => {
      const c = await storeChats()
      return done && JSON.stringify(c[done.chatId]?.timeline ?? '').includes('Hello from the fake model') ? c : null
    }, 15_000)
    const chat = chats?.[done?.chatId]
    record('a', 'the run is a normal task with the prompt and the answer', !!chat && chat.automation?.runId === done.id && JSON.stringify(chat.timeline).includes('Hello from the fake model'))
    const group = await page.locator('aside section', { has: page.locator('h2', { hasText: /^Automations$/ }) }).textContent().catch(() => '')
    record('a', 'the sidebar lists it under "Automations"', /Fake morning check/.test(group ?? ''), group)
  }

  // ----------------------------------------------------------- (r) Run now
  if (want('r') && automationId) {
    // Wait out a run the schedule may have started this minute (one at a time per automation).
    await until(async () => !(await list()).runs.some((r) => ['queued', 'running'].includes(r.status)), 60_000)
    const before = (await list()).runs.length
    await page.locator('[data-run-now="Fake morning check"]').click()
    const manual = await until(async () => (await list()).runs.find((r) => r.trigger === 'manual' && r.status === 'done'), 60_000, 500)
    record('r', 'Run now starts a run that finishes', !!manual && (await list()).runs.length > before)
    const log = await app.evaluate(() => globalThis.__helmTest.notifier.log)
    record('r', 'a silent notification was recorded for it', log.some((n) => n.chatId === manual?.chatId && n.title === 'Fake morning check' && /^Done/.test(n.body)), JSON.stringify(log.slice(-2)))
    await page.getByRole('tab', { name: /Run history/ }).click()
    await page.locator('[data-run-history]').waitFor()
    record('r', 'Run history lists the runs', (await page.locator('[data-run]').count()) >= 2)
    await shot('automations-history-e2e')
    await page.locator('[data-open-run]').first().click()
    await page.getByText('Hello from the fake model').first().waitFor({ timeout: 10_000 }).catch(() => undefined)
    record('r', 'Open shows the run as a chat', (await page.getByText('Hello from the fake model').count()) > 0)
    await shot('automations-run-chat-e2e')
  }

  // ----------------------------------------------------------- (tp) templates -> prefilled editor -> Create
  if (want('tp')) {
    await page.locator('[data-nav-item="automations"]').click()
    await page.getByRole('tab', { name: /^Templates/ }).click()
    await page.locator('[data-templates]').waitFor()
    const cards = await page.locator('[data-template-card]').count()
    const icons = await page.locator('[data-template-card] [data-icon]').evaluateAll((els) => els.map((e) => e.getAttribute('data-icon')))
    record('tp', 'the Templates tab shows every template, no icon twice', cards >= 8 && new Set(icons).size === cards, `${cards} cards, icons ${icons.join(' ')}`)
    await shot('templates-tab')
    await page.locator('[data-use-template="seo-basics"]').click()
    const ed = page.locator('[data-automation-editor]')
    await ed.waitFor()
    const title = await ed.locator('[data-editor-title]').textContent()
    const name = await ed.getByLabel('Automation name').inputValue()
    const prompt = await ed.getByLabel('Agent prompt').inputValue()
    const next = await ed.locator('[data-next-runs]').textContent()
    record('tp', 'Use template opens "Create from template" fully filled in', title === 'Create from template' && name === 'Weekly SEO basics' && /## Goal[\s\S]*## Never/.test(prompt) && /^Next: /.test(next ?? ''), `${title} | ${name} | ${next}`)
    await shot('editor-prefilled')
    await ed.locator('[data-save-automation]').click()
    await ed.waitFor({ state: 'detached' })
    const made = (await list()).automations.find((x) => x.name === 'Weekly SEO basics')
    record('tp', 'Create saves it with the template schedule and icon', made?.schedule.kind === 'weekly' && made?.schedule.days?.[0] === 2 && made?.icon === 'search-check', JSON.stringify(made?.schedule))
    if (made) await page.evaluate((id) => window.helm.automations.remove(id), made.id)
    await page.getByRole('tab', { name: /^All/ }).click()
    await page.locator('[data-new-automation]').first().click()
    await ed.waitFor()
    const ph = await ed.getByLabel('Agent prompt').getAttribute('placeholder')
    const empty = await ed.getByLabel('Agent prompt').inputValue()
    record('tp', 'New automation is empty with the #Goal / #Context / #Steps placeholder', empty === '' && /^#Goal\n[\s\S]*#Context[\s\S]*#Steps\n1\. \.\.\./.test(ph ?? '') && (await ed.locator('[data-editor-title]').textContent()) === 'New automation', ph?.slice(0, 60))
    await shot('editor-empty')
    await page.keyboard.press('Escape')
    await ed.waitFor({ state: 'detached' })
  }

  // ----------------------------------------------------------- (p) the AI proposes an automation
  if (want('p')) {
    await page.getByRole('button', { name: /^New Task/ }).first().click()
    const composer = page.getByLabel('Message')
    await composer.waitFor()
    await page.locator('[aria-label^="Brain:"]').click()
    await page.locator('[role="tab"][data-provider="custom"]').click()
    await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click()
    await composer.fill('Please propose automation for my morning site check')
    await composer.press('Enter')
    const card = page.locator('[data-proposal-card]')
    const shown = await card.waitFor({ timeout: 60_000 }).then(() => true, () => false)
    const cardText = shown ? ((await card.textContent()) ?? '') : ''
    record('p', 'the chat shows the proposal card from the real tool', shown && /Fake site check/.test(cardText) && /Every weekday at 8:00/.test(cardText) && /fake-coder/.test(cardText), cardText.slice(0, 200))
    await page.getByText(/Proposed it:/).first().waitFor({ timeout: 30_000 }).catch(() => undefined)
    const labels = shown ? await card.locator('[data-preview-label]').allTextContents() : []
    const preview = shown ? ((await card.locator('[data-proposal-prompt]').textContent()) ?? '') : ''
    record('p', 'the prompt preview shows quiet labels, never # marks', labels.join(',') === 'Goal,Steps' && !preview.includes('#'), `${labels.join(',')} | ${preview.slice(0, 80)}`)
    const body = (await page.locator('body').textContent().catch(() => '')) ?? ''
    record('p', 'no tool row for it, and the AI was told it is shown', !/helm-automation propose/.test(body) && /Shown to the user as an automation card/.test(body), body.slice(-200))
    await noToast()
    await shot('proposal-card')
    if (shown) {
      await card.locator('[data-proposal-create]').click()
      await page.locator('[data-proposal-card][data-proposal-state="created"]').waitFor({ timeout: 10_000 }).catch(() => undefined)
      const made = (await list()).automations.find((x) => x.name === 'Fake site check')
      record('p', 'Create automation saves it (the chat brain, weekdays 8:00) and the card says Created', made?.brain === 'deepseek' && made?.schedule.kind === 'weekdays' && (await card.getAttribute('data-proposal-state')) === 'created', JSON.stringify(made?.schedule))
      await noToast()
      await shot('proposal-created')
      await sleep(900) // the debounced save
      const chatId = Object.entries(await storeChats()).find(([, c]) => JSON.stringify(c.timeline).includes('"kind":"automation"'))?.[0]
      await page.reload()
      await page.waitForFunction(() => !!window.helm)
      if (chatId) await page.locator(`[data-chat-row="${chatId}"] button`).first().click({ timeout: 15_000 }).catch(() => undefined)
      const after = await page.locator('[data-proposal-card][data-proposal-state="created"]').waitFor({ timeout: 15_000 }).then(() => true, () => false)
      record('p', 'the card (Created) survives a reload', !!chatId && after, chatId)
      if (made) await page.evaluate((id) => window.helm.automations.remove(id), made.id)
    }
  }

  // ----------------------------------------------------------- (f) a second launch is forwarded
  if (want('f') && automationId) {
    const t0 = Date.now()
    const code = await new Promise((res) => {
      const p = spawn(exe, ['--run-automation', automationId], { env, stdio: 'ignore' })
      const kill = setTimeout(() => p.kill('SIGKILL'), 30_000)
      p.on('exit', (c) => (clearTimeout(kill), res(c)))
    })
    const alive = await page.evaluate(() => !!window.helm).catch(() => false)
    record('f', 'a second Tinihero with --run-automation hands it to the running one and exits', code === 0 && alive && Date.now() - t0 < 30_000, `code ${code} in ${Date.now() - t0} ms`)
  }
  if (app) await app.close()
  app = null

  // ----------------------------------------------------------- (h) headless: Helm closed, the OS starts it
  if (want('h') && automationId) {
    // A new minute = a new slot the open Helm never ran.
    const ms = 60_000 - (Date.now() % 60_000) + 1500
    console.log(`waiting ${Math.round(ms / 1000)} s for the next minute...`)
    await sleep(ms)
    rmSync(notifyLog, { force: true })
    const t0 = Date.now()
    let out = ''
    const code = await new Promise((res) => {
      const p = spawn(exe, ['--run-automation', automationId], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      p.stdout.on('data', (d) => (out += d))
      p.stderr.on('data', (d) => (out += d))
      const kill = setTimeout(() => p.kill('SIGKILL'), 150_000)
      p.on('exit', (c) => (clearTimeout(kill), res(c)))
    })
    record('h', 'the headless Tinihero quits by itself when the run is done', code === 0 && Date.now() - t0 < 150_000, `code ${code} after ${Math.round((Date.now() - t0) / 1000)} s`)
    const data = JSON.parse(readFileSync(join(userData, 'automations.json'), 'utf8'))
    const run = data.runs[0]
    record('h', 'its run finished while Tinihero was closed', run?.headless === true && run?.status === 'done' && /Hello from the fake model/.test(run?.summary ?? ''), JSON.stringify(run))
    const notes = existsSync(notifyLog) ? JSON.parse(readFileSync(notifyLog, 'utf8')) : []
    record('h', 'a silent notification was recorded', notes.some((n) => n.chatId === run?.chatId && n.silent === true), JSON.stringify(notes))
    await launch()
    const chats = await until(async () => {
      const c = await storeChats()
      return JSON.stringify(c[run?.chatId]?.timeline ?? '').includes('Hello from the fake model') ? c : null
    }, 15_000)
    record('h', 'the next normal launch shows that run as a task', !!chats?.[run?.chatId] && JSON.stringify(chats[run.chatId].timeline).includes('Hello from the fake model'))
    await page.locator('[data-nav-item="automations"]').click()
    await page.getByRole('tab', { name: /Run history/ }).click()
    await page.locator('[data-run-history]').waitFor()
    record('h', 'Run history says it ran while Tinihero was closed', (await page.locator('[data-run-history]').textContent())?.includes('Tinihero was closed'))
    await shot('automations-headless-history-e2e')
    await app.close()
    app = null
  }

  // ----------------------------------------------------------- (t) Windows: a real Task Scheduler task
  if (want('t') && isWin) {
    const tData = join(scratch, 'userData-task')
    const tNotify = join(scratch, 'notify-task.json')
    const taskEnv = {
      HELM_HIDDEN: '1',
      HELM_USER_DATA: tData,
      HELM_ENV_FILE: envFile,
      HELM_CHATS_DIR: join(scratch, 'Chats-task'),
      HELM_HOME: join(scratch, 'Tinihero-Home'),
      HELM_SKILLS_DIR: join(scratch, 'skills'),
      HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
      HELM_UPDATE_DELAY_MS: '600000',
      HELM_AUTOMATIONS_OS: 'on',
      HELM_TASK_PATH: TASK_PATH,
      HELM_AUTOMATION_TIMEOUT_MS: '120000',
      HELM_TEST_NOTIFY_LOG: tNotify
    }
    removeTestTasks()
    // First the user environment (no broadcast), so even the first start of the task finds the scratch profile.
    for (const [k, v] of Object.entries(taskEnv)) {
      taskEnvNames.push(k)
      pwsh(`Set-ItemProperty -Path HKCU:\\Environment -Name '${k}' -Value '${v.replace(/'/g, "''")}' -Type String`)
    }
    const saved = { ...env }
    Object.assign(env, taskEnv)
    try {
      await launch()
      await useFakeServer()
      // A daily time ~3 minutes ahead: Windows starts it once at that minute (nothing repeats).
      const at = new Date(Date.now() + (new Date().getSeconds() > 30 ? 4 : 3) * 60_000)
      const time = `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
      const created = await page.evaluate(
        (time) =>
          window.helm.automations.save({
            name: 'Windows task check',
            prompt: 'say hi',
            workspace: null,
            brain: 'deepseek',
            model: 'helm-custom/fake-coder',
            effort: '',
            access: 'full',
            schedule: { kind: 'daily', time },
            notify: { finished: true, needsYou: true }
          }),
        time
      )
      const tid = created?.id ?? (await list()).automations.find((a) => a.name === 'Windows task check')?.id
      const q = () =>
        JSON.parse(
          pwsh(
            `$t = Get-ScheduledTask -TaskPath '${TASK_PATH}' -TaskName '${tid}' -ErrorAction SilentlyContinue; if ($t) { $i = $t | Get-ScheduledTaskInfo; [pscustomobject]@{ wake = $t.Settings.WakeToRun; when = $t.Settings.StartWhenAvailable; exe = $t.Actions[0].Execute; args = $t.Actions[0].Arguments; logon = "" + $t.Principal.LogonType; next = "" + $i.NextRunTime; last = "" + $i.LastRunTime; result = $i.LastTaskResult; user = "" + $t.Principal.UserId } | ConvertTo-Json -Compress } else { 'null' }`
          ).stdout.trim() || 'null'
        )
      const task = await until(() => q(), 20_000, 1000)
      record(
        't',
        'Tinihero registered a real per-user task with WakeToRun that starts the test copy',
        !!task && task.wake === true && task.when === true && task.exe.toLowerCase() === exe.toLowerCase() && task.args === `--run-automation ${tid}` && /Interactive/i.test(task.logon),
        JSON.stringify(task)
      )
      await app.close()
      app = null
      // Windows starts it at its minute; the headless Helm runs it and quits.
      const run = await until(
        () => {
          try {
            const d = JSON.parse(readFileSync(join(tData, 'automations.json'), 'utf8'))
            return d.runs.find((r) => r.automationId === tid && r.headless && ['done', 'failed'].includes(r.status)) ?? null
          } catch {
            return null
          }
        },
        5 * 60_000,
        2000
      )
      record('t', 'Task Scheduler started Tinihero at the minute; the headless run finished', run?.status === 'done' && /Hello from the fake model/.test(run?.summary ?? '') && run?.trigger === 'schedule', JSON.stringify(run))
      const gone = await until(() => !/--run-automation/.test(pwsh(`Get-CimInstance Win32_Process -Filter "Name='Helm.exe'" | ForEach-Object { $_.CommandLine }`).stdout), 90_000, 2000)
      const info = q()
      record('t', 'the task-started Tinihero quit by itself; Task Scheduler says it ran OK', !!gone && info?.result === 0 && !!info?.last, JSON.stringify(info))
      const notes = await until(() => (existsSync(tNotify) ? JSON.parse(readFileSync(tNotify, 'utf8')) : null), 15_000)
      record('t', 'its notification was recorded (hidden: never shown)', !!notes?.some((n) => n.chatId === run?.chatId), JSON.stringify(notes))
      clearTaskEnv()
      // Delete it in Helm: the task goes.
      await launch()
      await page.evaluate((id) => window.helm.automations.remove(id), tid)
      const removed = await until(() => q() === null, 20_000, 1000)
      record('t', 'Delete in Tinihero removes the Task Scheduler task', !!removed)
      await app.close()
      app = null
      removeTestTasks()
      const left = pwsh(`$s = New-Object -ComObject Schedule.Service; $s.Connect(); try { $null = $s.GetFolder('${TASK_PATH.replace(/\\$/, '')}'); 'folder still there' } catch { 'no folder' }; @(Get-ScheduledTask -TaskPath '${TASK_PATH}' -ErrorAction SilentlyContinue).Count`).stdout.trim()
      record('t', 'no test task or folder left in Task Scheduler', /no folder\s+0$/.test(left), left.replace(/\s+/g, ' '))
    } finally {
      clearTaskEnv()
      removeTestTasks()
      Object.keys(taskEnv).forEach((k) => delete env[k])
      Object.assign(env, saved)
    }
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  record('!', 'test crashed', false, err instanceof Error ? err.stack : String(err))
} finally {
  if (app) await app.close().catch(() => undefined)
  if (isWin) {
    clearTaskEnv()
    removeTestTasks()
  }
  fake.close()
  if (!isWin && existsSync(agents)) console.log(`agents written (temp, never loaded): ${readdirSync(agents).join(', ')}`)
  rmSync(scratch, { recursive: true, force: true })
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
