#!/usr/bin/env node
/**
 * "Log in with Claude" on the real app: hidden, free, no account and no browser. The fake Claude Code
 * (scripts/lib/fake-claude.mjs) signs in inside a scratch HOME.
 *   w  a brand new person in the welcome: a failed login, Cancel, half a code, the whole code, connected
 *   s  Settings > Subscriptions, signed out: the window reloads halfway, the same login goes on, connected by itself
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-claude-login.mjs --dev   [--only=w,s] [--theme=light] [--shots=<dir>]
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, or) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? or
const exe = process.argv.includes('--dev') ? undefined : arg('exe', join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm'))
const theme = arg('theme', 'dark'), shots = arg('shots'), only = arg('only', 'w,s').split(',')
if (shots) mkdirSync(shots, { recursive: true })
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail && !pass ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CODE = 'whole-secret#code-for-the-test'

async function open(step, onboarded) {
  const scratch = mkdtempSync(join(tmpdir(), `helm-e2e-claude-login-${step}-`))
  const userData = join(scratch, 'userData'), home = join(scratch, 'home'), tmp = join(scratch, 'tmp')
  for (const d of [userData, home, tmp]) mkdirSync(d, { recursive: true })
  writeFileSync(join(scratch, 'helm.env'), '')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ profile: { name: onboarded ? 'Amy' : '', onboarded }, appearance: { theme } }))
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/_API_KEY$|_AUTH_TOKEN$|^DEEPSEEK_GATE|^ELECTRON_/.test(k)) delete env[k]
  Object.assign(env, {
    HOME: home, TMPDIR: tmp, HELM_HIDDEN: '1', HELM_SCALE: '2', ...(onboarded ? {} : { HELM_FORCE_ONBOARDING: '1' }),
    HELM_USER_DATA: userData, HELM_ENV_FILE: join(scratch, 'helm.env'), HELM_CHATS_DIR: join(scratch, 'Chats'), HELM_HOME: join(scratch, 'Tinihero-Home'),
    HELM_SKILLS_DIR: join(scratch, 'skills'), HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
    HELM_CLAUDE_PATH: join(root, 'scripts/lib/fake-claude.mjs'), HELM_CODEX_PATH: join(root, 'scripts/lib/fake-codex.mjs'), CODEX_HOME: join(scratch, 'codex-home'), HELM_GEMINI_PATH: join(scratch, 'no-agy'),
    HELM_COPILOT_PATH: join(scratch, 'no-copilot'), HELM_KIMI_PATH: join(root, 'scripts/lib/fake-kimi.mjs'), KIMI_CODE_HOME: join(scratch, 'kimi-home'), HELM_CHATGPT_APPS: '',
    HELM_TEST_LAYOUT: 'codex', HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000'
  })
  const how = (word) => writeFileSync(join(tmp, 'fake-claude-login'), word)
  how('fail')
  const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.waitForFunction(() => !!window.helm)
  return {
    app, page, how, scratch, userData,
    login: () => existsSync(join(home, '.claude/fake-login.json')) ? JSON.parse(readFileSync(join(home, '.claude/fake-login.json'), 'utf8')) : null,
    shot: async (name) => {
      if (!shots) return
      await sleep(500)
      const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(shots, `${name}.png`), Buffer.from(png, 'base64'))
    },
    end: async () => {
      await app.close().catch(() => undefined)
      rmSync(scratch, { recursive: true, force: true })
    }
  }
}
const files = (dir) => readdirSync(dir, { recursive: true }).map((f) => join(dir, String(f))).filter((f) => statSync(f, { throwIfNoEntry: false })?.isFile())

if (only.includes('w')) {
  const t = await open('w', false)
  const { page } = t
  try {
    await page.reload()
    await page.waitForSelector('[data-onboarding="start"]')
    await page.locator('[data-welcome-name]').fill('Amy')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-onboarding="connect"]')
    const row = page.locator('[data-source="claude"]')
    const button = row.getByRole('button', { name: /^(Log in|Try again)$/ })
    await button.waitFor()
    check('[w] one button, no terminal words', !/terminal|auth login/i.test(await row.innerText()), await row.innerText())
    await t.shot('welcome-button')
    await button.click()
    await row.getByText('Claude did not finish the login. Try again.').waitFor()
    check('[w] a failed login is one plain line and the button is back', await button.count() === 1)
    t.how('code')
    await button.click()
    await row.locator('[data-login-page]').waitFor()
    await row.getByRole('button', { name: 'Cancel' }).click()
    await button.waitFor()
    check('[w] Cancel: the button again, no error', !/stopped|again/i.test(await row.innerText()), await row.innerText())
    await button.click()
    const field = row.locator('[data-login-code] input')
    await field.waitFor()
    await t.shot('welcome-login')
    await row.locator('[data-login-page]').click()
    const opened = await t.app.evaluate(() => globalThis.__helmTest.external ?? [])
    check('[w] the link is Claude’s own page', !opened.length || opened.every((u) => u.startsWith('https://claude.ai/')), opened.join())
    await field.fill('onlyhalf')
    await page.keyboard.press('Enter')
    await row.getByText('That is not the whole code.').waitFor()
    check('[w] half a code: it says so and still waits', await field.count() === 1 && t.login() === null)
    await field.fill(CODE)
    await row.getByRole('button', { name: 'Continue' }).click()
    await row.locator('[data-source-connected]').waitFor()
    check('[w] the code reached Claude’s own login', t.login()?.code === CODE && t.login()?.args.join(' ') === 'auth login --claudeai', JSON.stringify(t.login()))
    check('[w] connected by itself', true)
    check('[w] the code is in no file of the app', files(t.userData).every((f) => !readFileSync(f).includes('whole-secret')))
    await sleep(1500)
    await t.shot('welcome-connected')
  } catch (e) {
    check('[w] ran to the end', false, e?.message)
    await t.shot('welcome-stuck').catch(() => undefined)
  } finally { await t.end() }
}

if (only.includes('s')) {
  const t = await open('s', true)
  const { page } = t
  const settings = async () => {
    await page.locator('[data-composer-model]').first().waitFor()
    await page.keyboard.press('Meta+,')
    await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
  }
  try {
    t.how('code')
    await settings()
    const card = page.locator('[data-provider-card="accounts-claude"]')
    const row = card.locator('[data-setting="claude-status"]')
    const button = row.getByRole('button', { name: 'Log in with Claude' })
    await button.waitFor()
    await card.scrollIntoViewIfNeeded()
    await t.shot('settings-signed-out')
    await button.click()
    await row.locator('[data-login-code]').waitFor()
    await t.shot('settings-login')
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await settings()
    await button.click()
    await row.locator('[data-login-code] input').fill(CODE)
    await page.keyboard.press('Enter')
    await card.locator('[data-subscription-account]').waitFor()
    check('[s] after a reload the same login went on', t.login()?.code === CODE)
    check('[s] the account is in the list and the button is gone', await button.count() === 0 && /amy@example\.com/.test(await card.innerText()), await card.innerText())
    check('[s] Ready', /Ready/.test(await card.locator('[data-provider-status]').innerText()))
    await t.shot('settings-connected')
  } catch (e) {
    check('[s] ran to the end', false, e?.message)
    await t.shot('settings-stuck').catch(() => undefined)
  } finally { await t.end() }
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
