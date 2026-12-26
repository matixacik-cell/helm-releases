#!/usr/bin/env node
/**
 * Hidden proof: on the user's own server the
 * model "bleeding_edge" is really DeepSeek-V4.1-Flash (every reply's `model` says so). Helm tells the
 * AI what it runs on, shows the real model under each reply and on the model button (its DeepSeek
 * mark, the tooltip "Our server (bleeding_edge) · DeepSeek-V4.1-Flash"), and remembers it for new chats.
 * The fake model only repeats what Helm told it (scripts/lib/fake-openai.mjs "what llm are you").
 * `--up-front`: the server's GET /v1/models names the real model (vLLM's `root`), so even the
 * first answer knows. `--observe`: no checks, only shots (the "before" on main). Free, no key.
 * Run (after `npm run build`): node scripts/safe-run.mjs node scripts/e2e-served-model.mjs [--shots=<dir>] [--theme=dark|light]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (key) => process.argv.find((a) => a.startsWith(`--${key}=`))?.split('=').slice(1).join('=')
const shots = arg('shots')
const theme = arg('theme') ?? 'dark'
const upFront = process.argv.includes('--up-front')
const observe = process.argv.includes('--observe')
const tag = `${upFront ? 'upfront-' : ''}${theme}`
const REAL = 'DeepSeek-V4.1-Flash'
const LABEL = 'Our server (bleeding_edge)'
const fake = await startFakeOpenAI({ model: 'bleeding_edge', aliases: { bleeding_edge: REAL }, listRoots: upFront })
const scratch = mkdtempSync(join(tmpdir(), 'helm-served-model-'))
const userData = join(scratch, 'user-data')
const envFile = join(scratch, 'empty.env')
writeFileSync(envFile, '')
if (shots) mkdirSync(shots, { recursive: true })
const env = { ...process.env }
for (const key of ['HELM_FAKE_ENGINE', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL', 'HELM_CUSTOM_API_KEY']) delete env[key]
Object.assign(env, {
  HOME: join(scratch, 'home'), TMPDIR: scratch, HELM_USER_DATA: userData, HELM_ENV_FILE: envFile, HELM_HIDDEN: '1',
  HELM_HOME: join(scratch, 'helm-home'), HELM_WORKTREES_DIR: join(scratch, 'worktrees'), HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'), HELM_CHATS_DIR: join(scratch, 'chats'), HELM_AUTOMATIONS_OS: 'off',
  HELM_CHATGPT_APPS: '', HELM_UPDATE_DELAY_MS: '600000'
})
mkdirSync(env.HOME, { recursive: true })
assertSafeRun({ env, cwd: root })

const app = await _electron.launch({ args: [root], env, cwd: root, timeout: 60_000 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Morgan', about: '' }))
  await page.evaluate(async ({ theme, url, label }) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({
      ...s,
      appearance: { ...s.appearance, layout: 'codex', desktopMode: 'code', theme },
      brains: { ...s.brains, custom: { baseUrl: url, model: 'bleeding_edge', label } }
    })
  }, { theme, url: fake.url, label: LABEL })
  await page.reload()
  await page.locator(`html[data-theme="${theme}"]`).waitFor()
  const shot = async (name) => {
    if (!shots) return
    await sleep(400)
    const data = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shots, `served-${name}-${tag}.png`), Buffer.from(data, 'base64'))
  }
  const button = () => page.locator('[aria-label^="Brain:"]').first()
  const answers = () => page.locator('[data-chat-scroller] [data-answer-text]')
  const ask = async (words, n) => {
    const input = page.getByLabel('Message')
    await input.fill(words)
    await input.press('Enter')
    await page.waitForFunction((n) => document.querySelectorAll('[data-chat-scroller] [data-answer-text]').length >= n && !document.querySelector('[data-chat-thinking]'), n)
    await sleep(800)
    return (await answers().nth(n - 1).innerText()).trim()
  }
  const newTaskOnServer = async () => {
    await page.keyboard.press('Meta+n')
    await page.getByLabel('Message').waitFor()
    // The menu lists the server a moment after the settings change: open it until it is there.
    for (let i = 0; i < 20; i++) {
      await button().click()
      const tab = page.locator('[data-provider="custom"]')
      if (await tab.count()) await tab.click({ force: true })
      const item = page.locator('[role^="menuitem"]').filter({ hasText: LABEL }).first()
      if (await item.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
        await item.click({ force: true })
        return
      }
      await page.keyboard.press('Escape')
      await sleep(500)
    }
    throw new Error('the own server never showed in the model menu')
  }

  // 1. A new chat on the user's server; the user asks what it is.
  await newTaskOnServer()
  const first = await ask('hi what llm r u', 1)
  console.log(`first answer: ${first}`)
  await shot('first-answer')
  const served = await page.locator('[data-reply-actions] [data-served-by]').first().getAttribute('data-served-by').catch(() => null)
  console.log(`under the reply: ${served}; model button: ${await button().getAttribute('data-served-by')}, mark ${await button().locator('[data-brand]').getAttribute('data-brand').catch(() => 'server glyph')}`)
  if (!observe) {
    assert.doesNotMatch(first, /\bhid(e|es|den|ing)\b/i, 'nothing about the model is hidden')
    assert.match(first, /This chat runs on Our server, model bleeding_edge\./)
    if (upFront) assert.match(first, new RegExp(`reports this model as ${REAL}`), 'the server list named it before any reply')
    assert.equal(served, REAL, 'the reply shows the model that answered')
    assert.equal(await page.locator('[data-reply-actions] [data-served-by] [data-brand]').first().getAttribute('data-brand'), 'deepseek')
    assert.equal(await button().getAttribute('data-served-by'), REAL)
    assert.equal(await button().locator('[data-brand]').getAttribute('data-brand'), 'deepseek', 'the model button shows DeepSeek, not a server glyph')
  }

  // 2. Asked again in the same chat: the AI now knows the name the server reported.
  const second = await ask('what llm are you', 2)
  console.log(`second answer: ${second}`)
  // Its note (a restarted brain) or Helm's one-time line before the message: either way it names the real model.
  if (!observe) assert.match(second, new RegExp(`reports (this model|the model bleeding_edge) as ${REAL}`))
  await button().hover()
  const tip = await page.locator('[role="tooltip"]').filter({ hasText: 'bleeding_edge' }).first().innerText({ timeout: 4000 }).catch(() => '')
  console.log(`model button tooltip: ${tip}`)
  await shot('tooltip')
  if (!observe) assert.equal(tip.trim(), `${LABEL} · ${REAL}`)
  await page.mouse.move(5, 5)

  // 3. A new chat: Helm remembered, so the first answer already knows.
  await newTaskOnServer()
  const fresh = await ask('what llm are you', 1)
  console.log(`new chat answer: ${fresh}`)
  await shot('new-chat')
  if (!observe) {
    assert.match(fresh, new RegExp(`reports this model as ${REAL}`))
    const remembered = JSON.parse(readFileSync(join(userData, 'served-models.json'), 'utf8'))
    assert.deepEqual(remembered, { 'helm-custom/bleeding_edge': REAL })
    console.log('PASS: Tinihero tells the AI its model, shows the model that answered (DeepSeek mark, tooltip) and remembers it')
  }
} finally {
  await app.close().catch(() => undefined)
  fake.close()
  if (existsSync(scratch)) rmSync(scratch, { recursive: true, force: true })
}
