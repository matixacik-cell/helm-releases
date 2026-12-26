#!/usr/bin/env node
/**
 * No shell step hangs forever on Pi (src/main/engines/pi/shell-limit.ts), on the real app, hidden, free
 * (bundled Pi + the fake OpenAI server, a 2-second test limit instead of 2 minutes):
 *   1. a command that never ends is cut off: the row says so, the AI hears why, nothing is left running;
 *   2. a command that asked for a longer limit outlives the default and finishes;
 *   3. a command put in the background with & is not cut off.
 *
 *   npm run package && node scripts/e2e-shell-limit.mjs      (--dev: out/ with the dev Electron)
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dev = process.argv.includes('--dev')
const exe = dev ? undefined : join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm')
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-shell-limit-'))
const fake = await startFakeOpenAI({ model: 'fake-coder', keepBodies: true })
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_UPDATE_DELAY_MS: '600000',
  HELM_SHELL_LIMIT_S: '2'
})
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

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
const appPid = app.process().pid
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(60_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  // The steps from e2e-context: the fake server as "Other (OpenAI-compatible)", then a task on it.
  await page.getByRole('button', { name: /^Settings and more/ }).click({ force: true })
  await page.getByRole('menuitem', { name: /^Settings/ }).click({ force: true })
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click({ force: true })
  await page.locator('summary[aria-label="Your own server settings"]').click()
  const row = page.locator('[data-setting="key-custom"]')
  await row.getByLabel('Server address').fill(fake.url)
  await row.getByLabel('Model name').fill('fake-coder')
  await row.getByRole('button', { name: 'Save', exact: true }).click({ force: true })
  await row.getByRole('button', { name: 'Check' }).waitFor()
  await sleep(1000)
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  // A marker in the command, so a survivor can be found by exact text.
  const mark = `helm_limit_${process.pid}`
  const hang = `sh -c 'while :; do sleep 1; done # ${mark}' & wait`
  const longer = `sleep 4; echo finished-${mark}`
  const bgFile = join(scratch, 'background-survived')
  const background = `(sleep 5; echo alive > ${bgFile}) > /dev/null 2>&1 &`
  const message = `FAKE COMMANDS: ${JSON.stringify([hang, { command: longer, timeout: 30 }, background])}`
  // The model list refreshes a moment after Save: reopen the brain menu until it is there.
  await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
  const composer = () => page.getByLabel('Message')
  await composer().waitFor()
  const fakeItem = page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click({ force: true })
    if (await fakeItem.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(500)
    return false
  }, 30_000, 'fake-coder in the brain menu')
  await fakeItem.click({ force: true })
  await composer().fill(message)
  await composer().press('Enter')
  const t0 = Date.now()
  const ended = () => page.evaluate(() => window.__ev.filter((e) => e.type === 'tool-end'))
  await waitFor(async () => (await ended()).length >= 1, 20_000, 'the first step to end')
  const hangMs = Date.now() - t0
  const first = (await ended())[0]
  check('a command that never ends is cut off at the limit', first.ok === false && hangMs < 12_000, `${hangMs} ms`)
  check('the row says it was cut off, in plain words', /^Cut off after 2s: it stopped responding$/.test(first.summary ?? ''), first.summary)
  const stepText = await waitFor(async () => {
    // Live activity folds finished steps into one line while the turn runs: open it first.
    const roll = page.locator('[data-rollup] > button[aria-expanded="false"]').first()
    if (await roll.count()) await roll.click().catch(() => {})
    const t =await page.locator('[data-step="failed"]').first().innerText().catch(() => '')
    return /Cut off after 2s/.test(t) ? t : ''
  }, 10_000, 'the failed row')
  check('the screen shows it', /Cut off after 2s: it stopped responding/.test(stepText), stepText)
  await waitFor(async () => (await ended()).length >= 2, 30_000, 'the longer command')
  const second = (await ended())[1]
  check('a longer limit asked for survives past the default', second.ok === true, JSON.stringify(second).slice(0, 200))
  await page.getByText('DONE. OUTPUTS:').first().waitFor({ timeout: 15_000 })
  await waitFor(async () => (await ended()).length >= 3, 10_000, 'the background command')
  check('a background command returns at once', (await ended())[2].ok === true, JSON.stringify((await ended())[2]).slice(0, 200))
  check('and it keeps running past the limit', await waitFor(async () => existsSync(bgFile), 9_000, 'the background file').catch(() => false))
  const toAi = fake.log.map((l) => l.body ?? '').join('')
  check('the AI hears why it was cut off', /Cut off after 2s: it stopped responding\. The command and everything it started were stopped/.test(toAi))
  check('the AI saw the longer command finish', toAi.includes(`finished-${mark}`))
  check('the AI was told the limit in its instructions', /cut off after 2 minutes/.test(toAi))
  const leftover = execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(mark) && !l.includes('e2e-shell-limit'))
  check('nothing is left running', leftover.length === 0, leftover.join(' | '))
} catch (e) {
  failed++
  console.log('FAIL  stopped early:', e?.message ?? e)
} finally {
  await app.close().catch(() => undefined)
  try {
    process.kill(appPid, 0)
    process.kill(appPid, 'SIGKILL')
  } catch {
    // already gone
  }
  await fake.close?.()
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
