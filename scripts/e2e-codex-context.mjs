#!/usr/bin/env node
// After npm run build: node scripts/safe-run.mjs node scripts/e2e-codex-context.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'

assertSafeRun({ env: process.env })
const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'helm-codex-context-'))
const profile = join(scratch, 'profile')
const codexHome = join(scratch, 'codex-home')
const log = join(scratch, 'codex.jsonl')
mkdirSync(profile)
mkdirSync(codexHome)
writeFileSync(join(codexHome, 'fake-auth.json'), JSON.stringify({ email: 'tester@example.com', plan: 'plus' }))
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  general: { defaultBrain: 'cli' },
  models: { cli: { model: 'chatgpt/gpt-6.2-sol', effort: 'high' } },
  appearance: { layout: 'codex' }
}))
writeFileSync(join(scratch, 'empty.env'), '')
const env = {
  ...process.env,
  HELM_HIDDEN: '1',
  HELM_USER_DATA: profile,
  HELM_ENV_FILE: join(scratch, 'empty.env'),
  HELM_HOME: join(scratch, 'Helm'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CODEX_PATH: join(root, 'scripts/lib/fake-codex.mjs'),
  HELM_FAKE_CODEX_CONTEXT: '1',
  HELM_FAKE_CODEX_LOG: log,
  CODEX_HOME: codexHome,
  HELM_CHATGPT_APPS: '',
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000'
}
for (const key of ['HELM_FAKE_ENGINE', 'HELM_SHOTS', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[key]

let app
try {
  app = await _electron.launch({ args: [root], cwd: root, env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  await page.getByLabel(/^Brain: GPT-6\.2 Sol/).waitFor()
  await page.evaluate(() => {
    window.codexContextEvents = []
    window.helm.chat.onEvent((event) => {
      if (event.type === 'usage' || event.type === 'turn-done') window.codexContextEvents.push(event)
    })
  })

  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  const turns = [...Array(10).fill('yo'), 'give me a long reply', 'yo']
  const samples = []
  for (const [index, prompt] of turns.entries()) {
    await composer.fill(prompt)
    await composer.press('Enter')
    await page.waitForFunction((count) => window.codexContextEvents.filter((e) => e.type === 'turn-done').length === count, index + 1)
    const usage = await page.evaluate(() => window.codexContextEvents.findLast((event) => event.type === 'usage'))
    const { last, total, modelContextWindow } = calls().filter((entry) => entry.contextUsage).at(-1).contextUsage
    const displayed = await page.locator('[data-context-meter]').evaluate((el) => ({
      label: el.querySelector('[data-meter-label]').textContent.trim(),
      percent: Number.parseFloat(el.querySelector('span[style]').style.width)
    }))
    const sample = {
      turn: index + 1, prompt,
      input: last.inputTokens, cached: last.cachedInputTokens, output: last.outputTokens,
      reasoning: last.reasoningOutputTokens, cumulative: total.totalTokens,
      used: usage.usedTokens, window: usage.limitTokens, ...displayed
    }
    console.log(JSON.stringify(sample))
    assert.equal(sample.window, modelContextWindow)
    samples.push(sample)
  }

  // Helm sends only the new message and reuses the thread throughout.
  const requests = calls()
  const starts = requests.filter((entry) => entry.method === 'turn/start')
  const opens = requests.filter((entry) => entry.method === 'thread/start' || entry.method === 'thread/resume')
  console.log(JSON.stringify({ threadStarts: opens.filter((entry) => entry.method === 'thread/start').length,
    resumes: opens.filter((entry) => entry.method === 'thread/resume').length,
    turnInputBytes: starts.map((entry) => Buffer.byteLength(JSON.stringify(entry.params.input))) }))
  assert.equal(requests.filter((entry) => entry.method === 'thread/start').length, 1)
  assert.equal(new Set(starts.map((entry) => entry.params.threadId)).size, 1)
  assert.equal(new Set(opens.map((entry) => entry.params.developerInstructions)).size, 1)
  assert.deepEqual(starts.map((entry) => entry.params.input), turns.map((text) => [{ type: 'text', text, text_elements: [] }]))
  const short = samples.slice(0, 10)
  assert(Math.max(...short.map((s) => s.percent)) - Math.min(...short.map((s) => s.percent)) < 1, 'Ten tiny turns should move the meter by less than one percentage point')
  for (const sample of [...short, samples[11]]) {
    assert(Math.abs(sample.percent - 100 * sample.input / sample.window) < 0.5, 'The meter should match the latest prompt')
  }
  assert(samples[10].percent - samples[9].percent > 1, 'A long visible reply should increase the meter')
  assert(samples[11].percent - samples[9].percent > 1, 'A retained long reply should increase the next prompt by over a percentage point')
  console.log('PASS: context uses the live window, short prompts stay steady, and a long answer carries forward on the same thread.')
} finally {
  await app?.close()
  rmSync(scratch, { recursive: true, force: true })
}
