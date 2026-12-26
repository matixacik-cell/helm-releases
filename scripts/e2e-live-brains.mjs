#!/usr/bin/env node
/**
 * A real edit reaches the chat's code card, on both brains and with no AI usage: Pi on
 * scripts/lib/fake-openai.mjs and the real Claude program on scripts/lib/fake-anthropic.mjs
 * (temp HOME, made-up key). Also: the user's own instructions.md still gets the "say what you are
 * doing" line, and the size of that line in what each brain is really sent.
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-live-brains.mjs
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'
import { startFakeAnthropic } from './lib/fake-anthropic.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const exe = join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (!existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first.')
  process.exit(2)
}
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-live-brains-'))
const home = join(scratch, 'home')
const helmHome = join(scratch, 'Tinihero-Home')
mkdirSync(home, { recursive: true })
mkdirSync(helmHome, { recursive: true })
const OWN = 'MY OWN INSTRUCTIONS: be brief.'
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const api = await startFakeAnthropic()
const fake = await startFakeOpenAI({ model: 'fake-coder' })
const wrapper = join(scratch, 'claude-real.sh')
writeFileSync(wrapper, `#!/bin/sh\nexport HOME='${home}' ANTHROPIC_BASE_URL='${api.url}' ANTHROPIC_API_KEY=sk-ant-local-fake CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1\n/opt/homebrew/bin/claude "$@" 2>>'${scratch}/claude.stderr'\n`, { mode: 0o755 })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: helmHome,
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude-dir'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_PATH: wrapper,
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000',
  TMPDIR: `${scratch}/`
})
assertSafeRun({ env, cwd: root })

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const app = await _electron.launch({ executablePath: exe, args: [], env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)
const composer = () => page.getByLabel('Message')
async function waitFor(fn, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(150)
  }
}
const pickBrain = async (label) => {
  const item = page.locator('[role^="menuitem"]', { hasText: label }).first()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click()
    if (await item.waitFor({ timeout: 3000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(500)
    return false
  }, 30_000, `${label} in the brain menu`)
  await item.click()
}
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
const chats = () => page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}').chats ?? {})

/** One turn, then the card's real lines read off the screen. */
async function runEdit(brain, ask, file) {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  await pickBrain(brain)
  const before = Object.keys(await chats())
  await composer().fill(ask)
  await composer().press('Enter')
  const id = await waitFor(async () => Object.keys(await chats()).find((k) => !before.includes(k)), 20_000, 'new chat')
  await waitFor(async () => (await events(id)).some((e) => e.type === 'turn-done'), 90_000, `${brain} turn`)
  await sleep(600)
  const evs = await events(id)
  const start = evs.find((e) => e.type === 'tool-start' && e.kind === 'edit')
  const end = evs.find((e) => e.type === 'tool-end' && e.id === start?.id)
  record(`${brain}: the edit's code arrives with the call, before the tool ran`, !!start?.code && evs.indexOf(start) < evs.indexOf(end) && start.code.adds === 2 && start.code.dels === 1, JSON.stringify(start?.code).slice(0, 160))
  const tokens = evs.filter((e) => e.type === 'usage').map((e) => e.turnOutputTokens).filter((n) => n !== undefined)
  record(`${brain}: turn tokens are what the brain reported`, tokens.length > 0 && tokens.every((n) => n > 0), tokens.join(','))
  const group = page.locator('[data-tool-group="done"]').filter({ hasText: 'Ran 2 tools' }).first()
  await group.locator('button').first().click()
  await sleep(400)
  const cards = group.locator(`[data-code-card="${file}"]`)
  const edit = cards.nth(1)
  await edit.locator('[data-code-lines]').waitFor()
  const row = (await edit.locator('button').first().textContent())?.trim() ?? ''
  const lines = await edit.locator('[data-code-lines] .min-w-max').evaluateAll((els) => els.map((e) => [...e.children].map((c) => c.textContent).join('|')))
  const written = (await cards.nth(0).locator('button').first().textContent())?.trim() ?? ''
  record(`${brain}: the write's card is all green`, /notes\.txt\s*\+2$/.test(written), written)
  record(`${brain}: the edit's row`, /^Updated notes\.txt\s*\+2\s*-1$/.test(row), row)
  record(`${brain}: real line numbers and the right red and green lines`, lines.join(' / ').includes('1|-|hello') && lines.join(' / ').includes('1|+|bye') && lines.join(' / ').includes('2|+|again'), lines.join(' / '))
  await page.evaluate(() => undefined)
}

try {
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  // After the first-run setup, which writes the default file.
  writeFileSync(join(helmHome, 'instructions.md'), `${OWN}\n`)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await composer().waitFor()
  await page.getByRole('button', { name: /^Settings and more/ }).click()
  await page.getByRole('menuitem', { name: /^Settings/ }).click()
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
  await page.locator('summary[aria-label="Your own server settings"]').click()
  const row = page.locator('[data-setting="key-custom"]')
  await row.getByLabel('Server address').fill(fake.url)
  await row.getByLabel('Model name').fill('fake-coder')
  await row.getByRole('button', { name: 'Save', exact: true }).click()
  await row.getByRole('button', { name: 'Test' }).waitFor()
  await sleep(1000)
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  await runEdit('fake-coder', 'live edit notes.txt', 'notes.txt')
  const claudeFile = join(scratch, 'claude-work', 'notes.txt')
  mkdirSync(dirname(claudeFile), { recursive: true })
  await runEdit('Claude', `live-edit ${claudeFile}`, 'notes.txt')

  const NOTE = 'Before each bunch of work'
  const piBody = JSON.parse(fake.log.find((l) => l.body)?.body ?? '{}')
  const piSystem = (piBody.messages ?? []).filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
  record('Pi: the user\'s own instructions AND the narration line reach the model', piSystem.includes(OWN) && piSystem.includes(NOTE))
  const claudeSystem = api.requests.find((r) => r.system?.includes(OWN))?.system ?? ''
  record('Claude: the user\'s own instructions AND the narration line reach the model', claudeSystem.includes(OWN) && claudeSystem.includes(NOTE))
  const measure = (s) => {
    const at = s.indexOf('## Say what you are doing')
    const end = s.indexOf('\n\n', at)
    return end - at
  }
  console.log(`context: Pi +${measure(piSystem)} chars (~${Math.ceil(measure(piSystem) / 4)} tokens), Claude +${measure(claudeSystem)} chars (~${Math.ceil(measure(claudeSystem) / 4)} tokens)`)
  console.log(`claude thinking field by default: ${JSON.stringify(api.requests.find((r) => r.system?.includes(OWN))?.thinking)}`)
} catch (err) {
  record('unexpected error', false, err instanceof Error ? err.stack : String(err))
} finally {
  await app.close().catch(() => undefined)
  api.close()
  fake.close()
}
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
