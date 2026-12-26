#!/usr/bin/env node
/** Hidden Electron proof for the Subscriptions page, rail, and account rotation. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const shots = process.argv.find((arg) => arg.startsWith('--shots='))?.slice(8)
if (!shots) throw new Error('Pass --shots=<proof directory>.')
const scratch = mkdtempSync(join(tmpdir(), 'helm-subscriptions-'))
const userData = join(scratch, 'user-data')
const home = join(scratch, 'home')
const fake = join(root, 'scripts/lib/fake-subscription-rotation.mjs')
const now = Math.floor(Date.now() / 1000)
const entries = [
  ['claude', 'claude-1', 'sara@example.test', 'max', 36, 44],
  ['claude', 'claude-2', 'mika@example.test', 'pro', 81, 31],
  ['chatgpt', 'codex-1', 'sara@example.test', 'pro', 22, 38],
  ['chatgpt', 'codex-2', 'mika@example.test', 'plus', 96, 17],
  ['chatgpt', 'codex-3', 'erin@example.test', 'plus', 11, 100],
  ['chatgpt', 'codex-4', 'devon@example.test', 'pro', 45, 28],
  ['chatgpt', 'codex-5', 'jules@example.test', 'plus', 53, 56]
]
const accounts = entries.map(([provider, id, email, plan, five, weekly]) => {
  const folder = join(userData, 'subscription-homes', provider, id)
  const reset = now + (id === 'codex-2' ? 25 * 60 : 81 * 60)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (id !== 'codex-5') writeFileSync(join(folder, 'fake-auth.json'), JSON.stringify({
    email, plan, fiveHour: five, weekly, resetAt: reset, limit: id === 'codex-1' || id === 'claude-1'
  }))
  return {
    id, provider, email, plan, enabled: id !== 'codex-4', connected: id !== 'codex-5',
    fiveHour: { used: five, resetsAt: reset * 1000 },
    weekly: { used: weekly, resetsAt: (reset + 326_400) * 1000 },
    ...(id === 'claude-1' ? { modelWeeks: [{ model: 'Fable', used: 23, resetsAt: (reset + 326_400) * 1000 }] } : {})
  }
})
writeFileSync(join(userData, 'subscription-accounts.json'), JSON.stringify({ autoSwitch: true, accounts, excludedLegacy: ['claude', 'chatgpt', 'gemini'] }))
mkdirSync(home)
mkdirSync(shots, { recursive: true })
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
let page
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 1120))
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Sara', about: '' }))

  const saveShot = async (name) => {
    const data = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'))
  }
  const goToSubscriptions = async () => {
    await page.keyboard.press('Meta+Shift+Comma')
    await page.locator('[data-settings-page="Subscriptions"]').waitFor()
  }
  const prepareTheme = async (theme) => {
    await page.evaluate(async (theme) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', desktopMode: 'code', theme } })
    }, theme)
    await page.reload()
    await page.locator(`html[data-theme="${theme}"]`).waitFor()
    await page.locator('[data-rail-usage]').waitFor()
    await page.evaluate(() => {
      window.rotationEvents = []
      window.helm.chat.onEvent((e) => window.rotationEvents.push(e))
    })
  }
  const send = async (words) => {
    const input = page.getByLabel('Message')
    await input.fill(words)
    await input.press('Enter')
  }
  const pick = async (id, model) => {
    await page.locator('[aria-label^="Brain:"]').click({ force: true })
    await page.locator(`[data-provider="${id}"]`).click({ force: true })
    await page.locator('[role^="menuitem"]').filter({ hasText: model }).first().click({ force: true })
  }
  const newTask = async () => {
    await page.keyboard.press('Meta+n')
    await page.getByLabel('Message').waitFor()
  }
  const log = () => readFileSync(join(scratch, 'rotation.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))

  for (const theme of ['dark', 'light']) {
    await prepareTheme(theme)
    await goToSubscriptions()
    await page.locator('[data-subscription-account="codex-5"]').waitFor()
    assert.equal(await page.locator('[data-subscription-account]').count(), 7)
    assert.match(await page.locator('[data-subscription-account="codex-3"]').innerText(), /Out until/)
    await saveShot(`subscriptions-${theme}`)
    await page.keyboard.press('Escape')

    await newTask()
    await pick('openai', /GPT-6.2 Sol/)
    await send('Review the release notes')
    await page.locator('[data-rail-usage]').click()
    const board = page.locator('[data-subscription-usage]')
    const using = board.locator('[data-usage-account="codex-1"] [data-account-status]')
    await using.filter({ hasText: 'In use' }).waitFor()
    assert.equal(await board.locator('[data-usage-account]').count(), 7)
    assert.equal(await board.getByRole('button', { name: /^Add .* account$/ }).count(), 2)
    for (const [provider, first] of [['Claude', 'claude-1'], ['ChatGPT', 'codex-1']]) {
      const addName = `Add ${provider} account`
      assert.equal(await board.getByRole('button', { name: addName, exact: true }).count(), 1)
      assert.equal(await board.locator(`[data-usage-account="${first}"]`).getByRole('button', { name: addName }).count(), 1)
    }
    const statusEdges = await board.locator('[data-account-status]').evaluateAll((statuses) =>
      statuses.map((status) => status.getBoundingClientRect().right)
    )
    assert.ok(Math.max(...statusEdges) - Math.min(...statusEdges) < 1, 'Status labels share the same right edge')
    assert.match(await board.locator('[data-usage-account="codex-2"]').innerText(), /96%/)
    assert.match(await board.locator('[data-usage-account="codex-3"]').innerText(), /Out until/)
    await board.evaluate((el) => Promise.all((el.closest('[data-menu]')?.getAnimations() ?? []).map((a) => a.finished.catch(() => undefined))))
    await saveShot(`usage-${theme}`)
    if (theme === 'dark') {
      await board.locator('[data-usage-account="codex-2"] [data-subscription-window="5h"]').hover()
      await page.locator('[role="tooltip"]').filter({ hasText: /Five-hour limit/ }).waitFor()
      await saveShot('usage-tooltip')
    }
    await board.getByRole('button', { name: 'All subscriptions' }).click()
    await page.locator('[data-settings-page="Subscriptions"]').waitFor()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.rotationEvents.some((e) => e.type === 'turn-done' && e.reason === 'complete'), undefined, { timeout: 30_000 })
    console.log(`Captured ${theme} Settings and usage`)
  }

  for (const [provider, tab, model] of [['chatgpt', 'openai', /GPT-6.2 Sol/], ['claude', 'anthropic', /Sonnet/]]) {
    await newTask()
    await pick(tab, model)
    await send('remember the blue atlas')
    await page.locator('[data-chat-scroller]').getByText(/Answered on/).first().waitFor()
    await send('rotate now')
    await page.locator('[data-subscription-switch]').filter({ hasText: 'Switched to mika@example.test' }).waitFor()
    await page.locator('[data-chat-scroller]').getByText(/Continued the blue atlas/).first().waitFor()
    assert.equal(await page.getByText('rotate now', { exact: true }).count(), 1)
    const turns = log().filter((l) => l.action === 'send' && l.provider === provider).slice(-3)
    assert.deepEqual(turns.map((t) => t.email), ['sara@example.test', 'sara@example.test', 'mika@example.test'])
    assert.equal(new Set(turns.map((t) => t.session)).size, 1)
    assert.equal(turns.filter((t) => t.text === 'rotate now').length, 1)
    assert.ok(turns.every((t) => !t.apiKey))
  }
  await saveShot('chat-account-switch')

  await goToSubscriptions()
  const card = page.locator('[data-provider-card="accounts-chatgpt"]')
  await card.getByRole('button', { name: 'Add account' }).click()
  const added = card.locator('[data-subscription-account]').filter({ hasText: /new-.*@example.test/ })
  await added.waitFor()
  assert.equal(await card.locator('[data-subscription-account]').count(), 6)
  await added.getByRole('button', { name: /^Reorder/ }).focus()
  await page.keyboard.press('ArrowUp')
  await card.locator('[data-subscription-account]').nth(4).filter({ hasText: /new-.*@example.test/ }).waitFor()
  await added.getByRole('switch').click()
  await added.filter({ hasText: 'Off' }).waitFor()
  await added.getByRole('button', { name: /^Options/ }).click()
  await page.getByRole('menuitem', { name: 'Remove account' }).click()
  await added.waitFor({ state: 'detached' })
  assert.equal(await card.locator('[data-subscription-account]').count(), 5)
  const google = page.locator('[data-provider-card="accounts-gemini"]')
  await google.getByRole('button', { name: 'Add account' }).click()
  const googleAccount = google.locator('[data-subscription-account]').filter({ hasText: /google-.*@example.test/ })
  await googleAccount.waitFor()
  await googleAccount.getByText('75% left').waitFor()
  await googleAccount.getByRole('button', { name: /^Options/ }).click()
  await page.getByRole('menuitem', { name: 'Remove account' }).click()
  await googleAccount.waitFor({ state: 'detached' })

  console.log('PASS hidden settings, usage board, switches, ordering, add/remove, and both CLI handoffs')
} catch (error) {
  const events = await page?.evaluate(() => window.rotationEvents).catch(() => undefined)
  const screen = await page?.locator('body').innerText({ timeout: 1_000 }).catch(() => '')
  if (events || screen) writeFileSync(join(shots, 'e2e-diagnostics.json'), JSON.stringify({ events, screen }, null, 2))
  throw error
} finally {
  await app.close()
  rmSync(scratch, { recursive: true, force: true })
}
