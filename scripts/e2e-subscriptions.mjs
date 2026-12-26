#!/usr/bin/env node
/**
 * Subscriptions on the real app, hidden, free: FakeCodex (scripts/lib/fake-codex.mjs) stands in
 * for OpenAI's Codex program through HELM_CODEX_PATH. No real account, no network, no money.
 *   1. Settings > Subscriptions: the ChatGPT card, its Add account action and API settings;
 *   2. Connect runs the program's own sign-in (its OpenAI link goes to the browser sink), then
 *      a connected account row;
 *   3. the model menu lists the plan's models under OpenAI, marked as the ChatGPT plan;
 *   4. a turn on it streams: steps (a command, a created file), the plan checklist, the answer;
 *   5. a plan-limit error shows as one plain line;
 *   6. Removing an account signs it out; the card offers Add account again.
 *   7. a second hidden Helm with a scratch ChatGPT.app (FakeCodex as its bundled Codex, already
 *      signed in): Connected at once, "Using Codex from the ChatGPT app", nothing downloaded,
 *      no sign-in run. The real ChatGPT.app is never used (HELM_CHATGPT_APPS names the scratch one).
 * Google AI runs on FakeAgy (Google's Antigravity CLI, `agy acp`; scripts/lib/fake-agy.mjs):
 * its "Log in with Google" link reaches the card, Connected as the account + plan, the live
 * Gemini 4 models, a turn on the picked model (its "Model" config option, accept-edits under
 * Bypass permissions), Google's quota words as one plain line, Disconnect = Antigravity's own logout.
 * GitHub Copilot runs on FakeCopilot.
 * Shots (light + dark) of the cards, not connected and connected: test-output/screenshots/subscriptions/
 * (or --shots=<dir>).
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-subscriptions.mjs   (--dev: out/, --no-shots, --shots=<dir>)
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dev = process.argv.includes('--dev')
const shots = !process.argv.includes('--no-shots')
const exe = dev ? undefined : join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm')
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-subs-'))
const shotDir = process.argv.find((a) => a.startsWith('--shots='))?.slice('--shots='.length) || join(root, 'test-output/screenshots/subscriptions')
if (shots) mkdirSync(shotDir, { recursive: true })
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const codexLog = join(scratch, 'codex-calls.jsonl')
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL', 'HELM_FAKE_ENGINE']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_UPDATE_DELAY_MS: '600000',
  HELM_CODEX_PATH: join(root, 'scripts/lib/fake-codex.mjs'),
  CODEX_HOME: join(scratch, 'codex-home'),
  HELM_FAKE_CODEX_LOG: codexLog,
  HELM_FAKE_CODEX_LOGIN_MS: '400',
  HELM_GEMINI_PATH: join(root, 'scripts/lib/fake-agy.mjs'),
  HELM_COPILOT_PATH: join(root, 'scripts/lib/fake-copilot.mjs'),
  HELM_FAKE_ACP_LOG: join(scratch, 'acp-calls.jsonl'),
  HELM_FAKE_ACP_LOGIN_MS: '400',
  // Never the user's real ChatGPT app (step 7 names a scratch one).
  HELM_CHATGPT_APPS: ''
})
for (const k of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_ADC_AUTH', 'GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_GITHUB_TOKEN']) delete env[k]
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(150)
  }
}
/** Scroll an element to the middle of its scroller (no waiting for it to settle). */
const reveal = async (loc) => {
  await loc.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await sleep(200)
}
const codexCalls = () =>
  existsSync(codexLog)
    ? readFileSync(codexLog, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
const appPid = app.process().pid
const out = []
app.process().stdout?.on('data', (d) => out.push(String(d)))
app.process().stderr?.on('data', (d) => out.push(String(d)))
let theme = 'dark'
async function shot(name) {
  if (!shots) return
  await sleep(400)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}${theme === 'dark' ? '' : '--light'}.png`), Buffer.from(b64, 'base64'))
}
async function openSubscriptions(page) {
  const settings = page.locator('[data-open-settings]').first()
  if (await settings.count()) {
    await settings.click()
  } else {
    await page.getByRole('button', { name: /^Settings and more/ }).click({ force: true })
    await page.getByRole('menuitem', { name: /^Settings/ }).click({ force: true })
  }
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
}

try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(60_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)

  const card = () => page.locator('[data-subscription-provider="openai"]')
  const row = () => card().locator('[data-subscription-account]').first()
  const google = () => page.locator('[data-subscription-provider="google"]')
  const github = () => page.locator('[data-subscription-provider="github"]')
  const remove = async (target) => {
    await target.locator('[data-account-actions] button[aria-haspopup="menu"]').click()
    await page.getByRole('menuitem', { name: 'Remove account', exact: true }).click()
    await target.waitFor({ state: 'detached' })
  }

  // 1. The cards and the separate API controls.
  await openSubscriptions(page)
  await card().getByText('Not connected', { exact: true }).waitFor()
  check('ChatGPT has a single Add account action', (await card().getByRole('button', { name: 'Add account' }).count()) === 1)
  await card().locator('summary').click()
  check('ChatGPT API key lives in Settings', await card().getByLabel('OpenAI API key').isVisible())
  await card().locator('summary').click()
  await reveal(card())
  await shot('settings-subscription')
  await google().getByText('Not connected', { exact: true }).waitFor()
  check('Google AI has a single Add account action', (await google().getByRole('button', { name: 'Add account' }).count()) === 1)
  await reveal(google())
  await shot('settings-subscription-google-off')

  // 2. A signed-out picker offers subscription sign-in. Add a private account from Settings.
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
  await page.evaluate(() => {
    window.__prog = []
    window.helm.brains.onProgress((p) => window.__prog.push(p))
    window.helm.subscriptionAccounts.onProgress((p) => window.__prog.push(p))
  })
  await page.keyboard.press(process.platform === 'win32' ? 'Control+n' : 'Meta+n')
  await page.getByLabel('Message').waitFor()
  await page.locator('[aria-label^="Brain:"]').click({ force: true })
  await page.locator('[data-provider="openai"]').click({ force: true })
  const subBtn = page.locator('[data-model-list] [data-connect="subscription"]')
  const subText = await subBtn.innerText()
  check('the signed-out ChatGPT picker offers subscription sign-in', !/Coming soon/.test(subText) && !(await subBtn.isDisabled()), subText.replace(/\n/g, ' | '))
  await page.keyboard.press('Escape')
  await openSubscriptions(page)
  await card().getByRole('button', { name: 'Add account' }).click()
  await row().getByText('amy@example.com').waitFor({ timeout: 30_000 })
  check('the account row shows the ChatGPT plan and email', /ChatGPT Plus/.test(await row().innerText()), await row().innerText())
  const prog = await page.evaluate(() => window.__prog)
  check("the program's own OpenAI sign-in link reached the screen (in case the browser did not open)", prog.some((p) => p.url?.startsWith('https://auth.openai.com/oauth/authorize?')), JSON.stringify(prog).slice(0, 300))
  const external = await app.evaluate(() => [...globalThis.__helmTest.testSink.external])
  check('Tinihero itself opened nothing (the program opens its page; no second tab)', external.length === 0, JSON.stringify(external))
  // Google AI and Copilot use their own sign-ins.
  await google().getByRole('button', { name: 'Add account' }).click()
  const googleRow = google().locator('[data-subscription-account]').first()
  await googleRow.getByText('Google AI Pro · Trial').waitFor({ timeout: 30_000 })
  const p2 = await page.evaluate(() => window.__prog)
  check("Antigravity's Google sign-in link reached the screen", p2.some((p) => (p.id === 'gemini' || p.provider === 'gemini') && p.url?.startsWith('https://accounts.google.com/')))
  const a0 = readFileSync(join(scratch, 'acp-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  check('Google AI signs in with ACP authenticate oauth-personal', a0.some((c) => c.vendor === 'gemini' && c.method === 'authenticate' && c.params?.methodId === 'oauth-personal'))
  await github().locator('summary').click()
  await github().getByRole('button', { name: 'Connect subscription' }).click()
  await github().locator('[data-setting="sub-copilot"]').getByText(/Connected as amy-codes/).waitFor({ timeout: 30_000 })
  check("Tinihero ran the program's own `codex login` (never a token of its own)", codexCalls().some((c) => c.cmd === 'login'))
  await reveal(card())
  await shot('settings-subscription-connected')
  await reveal(google())
  await shot('settings-subscription-google-github')
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  // 3. The model menu.
  await page.keyboard.press(process.platform === 'win32' ? 'Control+n' : 'Meta+n')
  const composer = () => page.getByLabel('Message')
  await composer().waitFor()
  const sol = page.locator('[role^="menuitem"]', { hasText: 'GPT-6.2 Sol' }).first()
  await page.locator('[aria-label^="Brain:"]').click({ force: true })
  const names = await page.locator('[data-provider-tabs] [role="tab"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-provider')))
  check('the picker keeps its five logos and adds GitHub Copilot once connected', names.join(',') === 'anthropic,openai,google,openrouter,custom,github', names.join(','))
  const tabText = async (id) => {
    await page.locator(`[data-provider="${id}"]`).click({ force: true })
    await sleep(150)
    return page.locator('[data-model-list]').innerText()
  }
  const gTxt = await tabText('google')
  check('the Gemini logo lists the plan models (Antigravity\'s live Model picker, no "Auto")', /Gemini 4 Carbon/.test(gTxt) && /Gemini 4 Hydrogen/.test(gTxt) && /Gemini 4 Neon/.test(gTxt) && !/Let Antigravity/.test(gTxt), gTxt.replace(/\n/g, ' | ').slice(0, 300))
  if (shots) {
    await page.locator('[data-provider="google"]').click({ force: true })
    await shot('model-picker-google-connected')
  }
  const ghTxt = await tabText('github')
  check('the GitHub Copilot logo lists the Copilot plan models', /Claude Sonnet 5\.5/.test(ghTxt) && /GPT-6\.2 Astra/.test(ghTxt), ghTxt.replace(/\n/g, ' | ').slice(0, 300))
  const oTxt = await tabText('openai')
  check('the ChatGPT logo lists the plan models in Codex\'s order (its default GPT-6.2 Sol first), tagged Subscription', oTxt.indexOf('GPT-6.2 Sol') >= 0 && oTxt.indexOf('GPT-6.2 Sol') < oTxt.indexOf('GPT-6.2 Astra') && /Subscription/.test(oTxt), oTxt.replace(/\n/g, ' | ').slice(0, 300))
  await sol.click({ force: true })
  await waitFor(async () => /GPT-6\.2 Sol/.test(await page.locator('[aria-label^="Brain:"]').innerText().catch(() => '')), 10_000, 'the chip to name GPT-6.2 Sol')

  // 4. A turn with steps.
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await composer().fill('Please use a tool to look around')
  await composer().press('Enter')
  await page.getByText('Done: the folder has a README, and I wrote notes.md.').first().waitFor({ timeout: 60_000 })
  const ev = await page.evaluate(() => window.__ev)
  const titles = ev.filter((e) => e.type === 'tool-start').map((e) => e.title)
  check('the turn streamed text deltas', ev.filter((e) => e.type === 'text-delta').length > 3)
  check('the steps reached the timeline (a command and a created file)', titles.length === 2 && titles[1] === 'Created notes.md', JSON.stringify(titles))
  check('the plan checklist arrived', ev.some((e) => e.type === 'todos' && e.items.length === 2))
  check('the turn ended complete', ev.some((e) => e.type === 'turn-done' && e.reason === 'complete'))
  const start = codexCalls().find((c) => c.method === 'thread/start')
  check('the chat runs Codex with the picked model and Bypass permissions', start?.params?.model === 'gpt-6.2-sol' && start?.params?.approvalPolicy === 'never', JSON.stringify(start?.params ?? {}).slice(0, 300))
  await page.getByText('Ran 2 tools').first().click({ force: true })
  await page.getByText('Created notes.md').first().waitFor({ timeout: 10_000 }).catch(() => undefined)
  check('the steps fold into "Ran 2 tools" and open to show the created file', (await page.getByText('Created notes.md').count()) > 0)
  await shot('chat-subscription-turn')

  // 5. An error is one plain line.
  await composer().fill('Now hit the limit')
  await composer().press('Enter')
  await page.getByText('All eligible ChatGPT plans are out. The provider hasn’t given a reset time yet.').first().waitFor({ timeout: 30_000 })
  const errs = (await page.evaluate(() => window.__ev)).filter((e) => e.type === 'error')
  check('a plan-limit error shows as one plain line (once)', errs.length === 1, JSON.stringify(errs))

  // 5b. A turn on Google AI (Antigravity over ACP): steps and the answer.
  await page.keyboard.press(process.platform === 'win32' ? 'Control+n' : 'Meta+n')
  await composer().waitFor()
  const gem = page.locator('[role^="menuitem"]', { hasText: 'Gemini 4 Carbon' }).first()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click({ force: true })
    await page.locator('[data-provider="google"]').click({ force: true }).catch(() => undefined)
    if (await gem.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(500)
    return false
  }, 30_000, 'Gemini in the menu')
  await gem.click({ force: true })
  await page.evaluate(() => (window.__ev = []))
  await composer().fill('Please use a tool here')
  await composer().press('Enter')
  await page.getByText('Done: the folder has a README, and I wrote notes.md with Gemini.').first().waitFor({ timeout: 60_000 })
  const gev = await page.evaluate(() => window.__ev)
  const gtitles = gev.filter((e) => e.type === 'tool-start').map((e) => e.title)
  check('a Gemini turn streams steps (a command, an edited file) and the answer', gtitles.length === 2 && gtitles[1] === 'Edited notes.md' && gev.some((e) => e.type === 'turn-done' && e.reason === 'complete'), JSON.stringify(gtitles))
  const acpCalls = readFileSync(join(scratch, 'acp-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  check('Google AI runs in Antigravity\'s accept-edits mode under Bypass permissions, on the picked model (its "Model" config option)', acpCalls.some((c) => c.vendor === 'gemini' && c.method === 'session/set_config_option' && c.params.configId === 'mode' && c.params.value === 'accept-edits') && acpCalls.some((c) => c.vendor === 'gemini' && c.method === 'session/set_config_option' && c.params.configId === 'model' && c.params.value === 'gemini-4-carbon'))
  await composer().fill('Now hit the limit')
  await composer().press('Enter')
  const gLimit = "All eligible Google AI plans are out. The provider hasn’t given a reset time yet."
  await page.getByText(gLimit).first().waitFor({ timeout: 30_000 })
  check("Google's quota words on a turn are one plain line", (await page.getByText(gLimit).count()) >= 1)
  await shot('chat-google-ai-turn')

  // 6. Light theme shots, then Disconnect.
  if (shots) {
    theme = 'light'
    await page.evaluate(async () => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: 'light' } })
    })
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
  }
  await openSubscriptions(page)
  await row().waitFor()
  await reveal(card())
  await shot('settings-subscription-connected')
  await remove(row())
  await card().getByText('Not connected', { exact: true }).waitFor()
  check("Removing the account runs the program's own sign-out", codexCalls().some((c) => c.cmd === 'logout'))
  await reveal(card())
  await shot('settings-subscription')
  await reveal(google())
  await shot('settings-subscription-google-github')
  await remove(google().locator('[data-subscription-account]').first())
  await google().getByText('Not connected', { exact: true }).waitFor()
  const a1 = readFileSync(join(scratch, 'acp-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  check("Google AI Disconnect = Antigravity's own sign-out (ACP logout), no extra steps to tell", a1.some((c) => c.vendor === 'gemini' && c.method === 'logout'))
  await reveal(google())
  await shot('settings-subscription-google-off')
  if (shots) {
    await page.keyboard.press('Escape')
    await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
    await page.keyboard.press(process.platform === 'win32' ? 'Control+n' : 'Meta+n')
    await composer().waitFor()
    await page.locator('[aria-label^="Brain:"]').click({ force: true })
    await page.locator('[data-provider="google"]').click({ force: true })
    await page.locator('[data-model-list] [data-connect-box]').waitFor({ timeout: 10_000 })
    await shot('model-picker-google-off')
    await page.keyboard.press('Escape')
  }
} catch (e) {
  failed++
  console.log('FAIL  stopped early:', e?.message ?? e)
  if (process.env.E2E_DEBUG) {
    const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64')).catch(() => '')
    if (b64) writeFileSync(join(root, 'test-output/screenshots/subscriptions/_debug-fail.png'), Buffer.from(b64, 'base64'))
    console.log('cards:', await app.windows()[0]?.evaluate(() => [...document.querySelectorAll('[data-provider-card]')].map((x) => x.getAttribute('data-provider-card')).join(',')).catch((x) => String(x)))
  }
  console.log('codex calls:', JSON.stringify(codexCalls().map((c) => c.method ?? c.cmd)).slice(0, 600))
  console.log('app output:', out.join('').slice(-2000))
} finally {
  await app.close().catch(() => undefined)
  try {
    process.kill(appPid, 0)
    process.kill(appPid, 'SIGKILL')
  } catch {
    // already gone
  }
}

// 7. The Codex inside the ChatGPT app: a scratch ChatGPT.app, already signed in (~/.codex is shared).
{
  const appDir = join(scratch, 'Apps', 'ChatGPT.app')
  const cli = join(appDir, 'Contents', 'Resources', 'codex-cli')
  mkdirSync(join(cli, 'bin'), { recursive: true })
  mkdirSync(join(cli, 'codex-path'), { recursive: true })
  writeFileSync(join(cli, 'codex-package.json'), JSON.stringify({ layoutVersion: 1, version: '0.169.0-alpha.11.1', target: 'aarch64-apple-darwin', entrypoint: 'bin/codex', pathDir: 'codex-path' }))
  // Like the real one: a shell entrypoint (here it runs FakeCodex on this script's Node).
  writeFileSync(join(cli, 'bin', 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${join(root, 'scripts/lib/fake-codex.mjs')}" "$@"\n`)
  chmodSync(join(cli, 'bin', 'codex'), 0o755)
  const codexHome2 = join(scratch, 'codex-home-2')
  mkdirSync(codexHome2, { recursive: true })
  writeFileSync(join(codexHome2, 'fake-auth.json'), JSON.stringify({ email: 'amy@example.com', plan: 'plus' }))
  const userData2 = join(scratch, 'userData-2')
  const log2 = join(scratch, 'codex-calls-2.jsonl')
  const env2 = { ...env, HELM_USER_DATA: userData2, CODEX_HOME: codexHome2, HELM_FAKE_CODEX_LOG: log2, HELM_CHATGPT_APPS: appDir, HELM_SUBS_REGISTRY: 'http://127.0.0.1:9' }
  delete env2.HELM_CODEX_PATH
  const app2 = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env: env2, cwd: root, timeout: 240_000 })
  const pid2 = app2.process().pid
  try {
    const page = await app2.firstWindow()
    page.setDefaultTimeout(60_000)
    await page.waitForFunction(() => !!window.helm)
    await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await openSubscriptions(page)
    const chatgpt = page.locator('[data-subscription-provider="openai"]')
    await chatgpt.getByText('amy@example.com').waitFor({ timeout: 30_000 })
    check('ChatGPT app installed + signed in: the account is visible right away', await chatgpt.getByText('amy@example.com').isVisible())
    await chatgpt.locator('summary').click()
    await chatgpt.getByText('Using Codex from the ChatGPT app', { exact: false }).waitFor()
    const calls = existsSync(log2) ? readFileSync(log2, 'utf8') : ''
    check("Tinihero ran the ChatGPT app's Codex (app-server), never its sign-in", /account\/read/.test(calls) && !/"cmd":"login"/.test(calls))
    check('nothing was downloaded (no Tinihero copy of Codex)', !existsSync(join(userData2, 'clis', 'codex')))
    await reveal(page.locator('[data-subscription-provider="openai"]'))
    theme = 'dark'
    if (shots) {
      await sleep(400)
      const b64 = await app2.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
      writeFileSync(join(shotDir, 'settings-subscription-chatgpt-app.png'), Buffer.from(b64, 'base64'))
    }
  } catch (e) {
    failed++
    console.log('FAIL  step 7 stopped early:', e?.message ?? e)
  } finally {
    await app2.close().catch(() => undefined)
    try {
      process.kill(pid2, 0)
      process.kill(pid2, 'SIGKILL')
    } catch {
      // already gone
    }
  }
}
rmSync(scratch, { recursive: true, force: true })
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
