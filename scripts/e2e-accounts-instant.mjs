#!/usr/bin/env node
/**
 * Hidden proof: Settings > Subscriptions
 * shows the accounts Helm already knows at once, while a slow program is still being checked.
 * ChatGPT's program answers its account question only after 25 s (Helm gives up at 20 s).
 * Fakes only, a scratch profile and HOME. `--shots=<dir>`; `--theme=dark|light`.
 * Run: node scripts/safe-run.mjs node scripts/e2e-accounts-instant.mjs --shots=<dir>   (after `npm run build`)
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (key) => process.argv.find((a) => a.startsWith(`--${key}=`))?.split('=').slice(1).join('=')
const shots = arg('shots')
const theme = arg('theme') ?? 'dark'
// --observe: no checks, only what the page shows at 1.5 s and 24 s (before/after boards).
const observe = process.argv.includes('--observe')
const scratch = mkdtempSync(join(tmpdir(), 'helm-accounts-instant-'))
const userData = join(scratch, 'user-data')
const home = join(scratch, 'home')
const fake = join(root, 'scripts/lib/fake-subscription-rotation.mjs')
const reset = Math.floor(Date.now() / 1000) + 81 * 60
const entries = [['claude', 'claude-1', 'sara@example.test', 'max', 36, 44], ['chatgpt', 'codex-1', 'sara@example.test', 'pro', 22, 38]]
const accounts = entries.map(([provider, id, email, plan, five, weekly]) => {
  const folder = join(userData, 'subscription-homes', provider, id)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  writeFileSync(join(folder, 'fake-auth.json'), JSON.stringify({ email, plan, fiveHour: five, weekly, resetAt: reset }))
  return { id, provider, email, plan, enabled: true, connected: true, fiveHour: { used: five, resetsAt: reset * 1000 }, weekly: { used: weekly, resetsAt: (reset + 326_400) * 1000 } }
})
writeFileSync(join(userData, 'subscription-accounts.json'), JSON.stringify({ autoSwitch: true, accounts, excludedLegacy: ['claude', 'chatgpt', 'gemini'] }))
mkdirSync(home)
if (shots) mkdirSync(shots, { recursive: true })
const envFile = join(scratch, 'empty.env')
writeFileSync(envFile, '')
const env = { ...process.env }
for (const key of ['HELM_FAKE_ENGINE', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[key]
Object.assign(env, {
  HOME: home, TMPDIR: scratch, HELM_USER_DATA: userData, HELM_ENV_FILE: envFile, HELM_HIDDEN: '1',
  HELM_HOME: join(scratch, 'helm-home'), HELM_WORKTREES_DIR: join(scratch, 'worktrees'), HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'), HELM_CHATS_DIR: join(scratch, 'chats'), CODEX_HOME: join(home, '.codex'),
  HELM_CODEX_PATH: fake, HELM_CLAUDE_PATH: fake,
  HELM_GEMINI_PATH: join(root, 'scripts/lib/fake-agy.mjs'), HELM_COPILOT_PATH: join(root, 'scripts/lib/fake-copilot.mjs'),
  HELM_AUTOMATIONS_OS: 'off', HELM_CHATGPT_APPS: '', HELM_UPDATE_DELAY_MS: '600000'
})
assertSafeRun({ env, cwd: root })
const app = await _electron.launch({ args: [root], env, cwd: root, timeout: 60_000 })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Sara', about: '' }))
  await page.evaluate(async (theme) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', desktopMode: 'code', theme } })
  }, theme)
  await page.reload()
  await page.locator(`html[data-theme="${theme}"]`).waitFor()
  const shot = async (name) => {
    if (!shots) return
    const data = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'))
  }
  const status = (id) => page.locator(`[data-subscription-account="${id}"] [data-account-status]`)
  // From now on ChatGPT's program is slow (its check starts when the page opens).
  writeFileSync(join(scratch, 'fake-slow-ms'), '25000')
  await page.keyboard.press('Meta+Shift+Comma')
  await page.locator('[data-settings-page="Subscriptions"]').waitFor()
  const opened = Date.now()
  await page.waitForTimeout(1500)
  await shot(`accounts-open-1500ms-${theme}`)
  const rows = async () => (await page.locator('[data-subscription-account]').evaluateAll((els) =>
    els.map((el) => `${el.getAttribute('data-subscription-account')}: ${el.querySelector('[data-account-status]')?.textContent}`))).join(', ') || 'none'
  const checking = () => page.getByText(/^Checking( accounts)?…$/).count()
  console.log(`1.5 s after opening: ${await rows()} | "Checking…" x${await checking()}`)
  if (observe) {
    await page.waitForTimeout(22_500)
    await shot(`accounts-open-24s-${theme}`)
    console.log(`24 s after opening: ${await rows()} | "Checking…" x${await checking()}`)
  } else {
    assert.equal(await page.locator('[data-subscription-account]').count(), 2, 'the saved accounts show at once')
    // ChatGPT is still being checked, marked on its saved row; Claude's check ends without waiting for it.
    assert.equal(await status('codex-1').innerText(), 'Ready · checking…')
    await status('claude-1').filter({ hasText: /^Ready$/ }).waitFor({ timeout: 12_000 })
    assert.equal(await status('codex-1').innerText(), 'Ready · checking…')
    console.log(`Claude checked after ${((Date.now() - opened) / 1000).toFixed(1)} s while ChatGPT still checks`)
    await shot(`accounts-checking-${theme}`)
    // ChatGPT never answers in time (its check gives up at 20 s): it keeps its saved state, not "Signed out".
    await status('codex-1').filter({ hasText: /^Ready$/ }).waitFor({ timeout: 45_000 })
    console.log(`ChatGPT's check ended after ${((Date.now() - opened) / 1000).toFixed(1)} s: still Ready`)
    await shot(`accounts-settled-${theme}`)
    console.log('PASS: saved accounts at once, a slow program checked in the background, no answer kept the saved state')
  }
} finally {
  await app.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true })
}
