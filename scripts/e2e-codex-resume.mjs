#!/usr/bin/env node
/**
 * Hidden proof:
 * a ChatGPT chat goes on after Helm restarts. Before, every resumed ChatGPT chat said "Codex could
 * not resume this conversation on the selected account.": Codex 0.173 refuses thread/resume
 * `path`, and the fake refuses it the same way. Then the thread is deleted: the chat still goes on,
 * in a fresh thread that hears the visible conversation. Fakes only, a scratch profile and HOME.
 * Run (after `npm run build`): node scripts/safe-run.mjs node scripts/e2e-codex-resume.mjs [--shots=<dir>] [--theme=dark|light]
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (key) => process.argv.find((a) => a.startsWith(`--${key}=`))?.split('=').slice(1).join('=')
const shots = arg('shots')
const theme = arg('theme') ?? 'dark'
const scratch = mkdtempSync(join(tmpdir(), 'helm-codex-resume-'))
const userData = join(scratch, 'user-data')
const home = join(scratch, 'home')
const fake = join(root, 'scripts/lib/fake-subscription-rotation.mjs')
const reset = Math.floor(Date.now() / 1000) + 81 * 60
const folder = join(userData, 'subscription-homes', 'chatgpt', 'codex-1')
mkdirSync(folder, { recursive: true, mode: 0o700 })
writeFileSync(join(folder, 'fake-auth.json'), JSON.stringify({ email: 'sara@example.test', plan: 'team', fiveHour: 12, weekly: 30, resetAt: reset }))
writeFileSync(join(userData, 'subscription-accounts.json'), JSON.stringify({
  autoSwitch: true, excludedLegacy: ['claude', 'chatgpt', 'gemini'],
  accounts: [{ id: 'codex-1', provider: 'chatgpt', email: 'sara@example.test', plan: 'team', enabled: true, connected: true }]
}))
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
const log = () => readFileSync(join(scratch, 'rotation.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const sends = () => log().filter((l) => l.action === 'send')

let app
const launch = async (first) => {
  app = await _electron.launch({ args: [root], env, cwd: root, timeout: 60_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.waitForFunction(() => !!window.helm)
  if (first) {
    await page.evaluate(() => window.helm.onboarding.finish({ name: 'Sara', about: '' }))
    await page.evaluate(async (theme) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', desktopMode: 'code', theme } })
    }, theme)
    await page.reload()
  }
  await page.locator(`html[data-theme="${theme}"]`).waitFor()
  return page
}
const shot = async (name) => {
  if (!shots) return
  const data = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'))
}
const send = async (page, words) => {
  const input = page.getByLabel('Message')
  await input.fill(words)
  await input.press('Enter')
}
/** The chat again after a restart: its row in the sidebar. */
const openChat = async (page) => {
  const scroller = page.locator('[data-chat-scroller]')
  if (!(await scroller.getByText('remember the blue atlas').count())) await page.getByText('remember the blue atlas').first().click()
  await scroller.getByText('remember the blue atlas').first().waitFor()
}
/** The reply to the last message: an answer, or the red line of a failed turn. */
const outcome = async (page, answers) => {
  const scroller = page.locator('[data-chat-scroller]')
  await page.waitForFunction((n) => {
    const box = document.querySelector('[data-chat-scroller]')
    return !!box && ([...box.querySelectorAll('[data-answer-text]')].filter((el) => /Answered on/.test(el.textContent ?? '')).length >= n || !!box.querySelector('[data-error]'))
  }, answers)
  // Let the turn finish (the reply settles in, the Working pill goes) before a picture.
  await page.waitForFunction(() => !document.querySelector('[data-chat-thinking]'), undefined, { timeout: 10_000 }).catch(() => undefined)
  await page.waitForTimeout(1200)
  return { errors: await scroller.locator('[data-error]').allInnerTexts(), answers: await scroller.getByText(/Answered on/).count() }
}

try {
  let page = await launch(true)
  await page.keyboard.press('Meta+n')
  await page.locator('[aria-label^="Brain:"]').click({ force: true })
  await page.locator('[data-provider="openai"]').click({ force: true })
  await page.locator('[role^="menuitem"]').filter({ hasText: /GPT-6.2 Sol/ }).first().click({ force: true })
  await send(page, 'remember the blue atlas')
  await page.locator('[data-chat-scroller]').getByText(/Answered on/).first().waitFor()
  const thread = sends().at(-1).session
  await app.close()

  // 1. Helm restarted (an update): the same chat, the same ChatGPT thread.
  page = await launch(false)
  await openChat(page)
  await send(page, 'what did I ask you to remember?')
  const resumed = await outcome(page, 2)
  await shot(`codex-resumed-${theme}`)
  console.log(`after a restart: ${resumed.answers} answers, errors: ${JSON.stringify(resumed.errors)}`)
  assert.deepEqual(resumed.errors, [], 'the resumed chat answers, no red line')
  assert.equal(sends().at(-1).session, thread, 'the same Codex thread')
  assert.ok(!log().some((l) => l.action === 'thread/start' && l.session !== thread), 'no fresh thread')
  await app.close()

  // 2. The thread is gone (deleted, another computer): the chat goes on in a fresh one that hears it.
  const sessions = join(userData, 'subscription-sessions', 'chatgpt', 'sessions')
  const gone = (dir) => readdirSync(dir, { withFileTypes: true }).forEach((e) => e.isDirectory() ? gone(join(dir, e.name)) : e.name.includes(thread) && rmSync(join(dir, e.name)))
  gone(sessions)
  page = await launch(false)
  await openChat(page)
  await send(page, 'are you still there?')
  const fresh = await outcome(page, 3)
  await shot(`codex-fresh-thread-${theme}`)
  console.log(`thread deleted: ${fresh.answers} answers, errors: ${JSON.stringify(fresh.errors)}`)
  assert.deepEqual(fresh.errors, [], 'no dead chat, no red line')
  const last = sends().at(-1)
  assert.notEqual(last.session, thread, 'a fresh Codex thread')
  assert.match(last.text, /^Continue the same Tinihero chat\./)
  assert.match(last.text, /remember the blue atlas/)
  assert.ok(last.text.endsWith('are you still there?'))
  console.log('PASS: a ChatGPT chat resumes after a restart; a deleted thread goes on in a fresh one with the visible chat')
} finally {
  await app?.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true })
}
