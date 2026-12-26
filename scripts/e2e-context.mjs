#!/usr/bin/env node
/**
 * Hidden end-to-end test of the clickable context meter,
 * on the FREE path: Pi against a local fake OpenAI-compatible server
 * (scripts/lib/fake-openai.mjs). No key, no cost, no Claude usage.
 *
 *   npm run package && node scripts/e2e-context.mjs
 *   npm run build && node scripts/e2e-context.mjs --dev    (out/ with the dev Electron)
 *   --shots=<dir>   (default test-output/screenshots, files e2e-context-*.png)
 *
 * Never on screen, never a sound: HELM_HIDDEN=1, scratch profile / ~/Helm / chats / .env.
 *
 *   1  new task: the popover opens from the meter, Compress is off ("Start a task first.")
 *   2  a Pi chat on the fake server: the meter shows the real reported usage, the fixed
 *      part is measured from the first report, rows add up to the reported total
 *   3  Compress context runs Pi's /compact: a "Conversation compressed" divider, the meter drops right after
 *   4  a no-folder chat reopened after a restart compresses too (its folder comes back for it)
 *   5  typing /compact does the same as the button
 *   6  auto-compact (always on at 50k, here at 30k; off for 1-5): a Pi chat that ends a turn over
 *      it compacts by itself, one quiet "Compacted earlier messages" divider, no error, and it carries on
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
mkdirSync(shotDir, { recursive: true })
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-context-'))
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const fake = await startFakeOpenAI({ model: 'fake-coder' })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_MODEL: 'haiku',
  HELM_UPDATE_DELAY_MS: '600000'
})

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 240)}` : ''}`)
}
let step = 'start'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let app
let page
async function boot() {
  app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
  page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
}
await boot()

async function shot(name) {
  await sleep(500)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `${arg('prefix') ? `${arg('prefix')}-` : ''}e2e-context-${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
const composer = () => page.getByLabel('Message')
const meter = () => page.locator('[data-context-meter]')
const popover = () => page.locator('[data-context-popover][data-state="open"]')
// Chats are saved by main now (helm.state); localStorage only before that.
const stateChats = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}').chats ?? {})
async function events(id) {
  return page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
}
async function waitFor(fn, ms = 120_000, what = 'condition') {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(250)
  }
}
async function openPopover() {
  await meter().click()
  await popover().waitFor()
}
async function closePopover() {
  await page.keyboard.press('Escape')
  await page.locator('[data-context-popover]').waitFor({ state: 'detached' })
}
/** Main hands this to the window at its next load (HELM_AUTO_COMPACT_TOKENS, hidden runs only). */
const autoCompactAt = (tokens) => app.evaluate((_e, n) => void (process.env.HELM_AUTO_COMPACT_TOKENS = n), String(tokens))
const rowsOf = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-context-popover] [data-row]')].map((r) => ({ key: r.getAttribute('data-row'), value: r.querySelector('[data-row-value]')?.textContent ?? '' }))
  )

try {
  // Skip the first-run screen, listen to engine events. Auto-compact off for steps 1-5 (they press the button).
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  const autoDefault = await page.evaluate(() => window.helm.settings.get().then((s) => s.general?.autoCompactTokens))
  record('auto-compact is on by default, at 50k tokens', autoDefault === 50_000, String(autoDefault))
  await autoCompactAt(0)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await composer().waitFor()

  // ------------------------------------------------------------ 1: new task
  await openPopover()
  const note1 = await page.locator('[data-compress-note]').textContent()
  record('new task: the popover opens from the meter; Compress is off with a reason', (await page.locator('[data-compress]').isDisabled()) && /Start a task first/.test(note1 ?? ''), note1)
  await shot('new-task')
  await closePopover()

  step = 'settings: add the fake server'
  // ------------------------------------------------------------ the fake server as "Other (OpenAI-compatible)"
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

  // ------------------------------------------------------------ 2: a Pi chat
  step = 'new task + pick fake-coder'
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  // The model list refreshes a moment after Save: reopen the brain menu until it is there.
  const fakeItem = page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click()
    if (await fakeItem.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(500)
    return false
  }, 30_000, 'fake-coder in the brain menu')
  await fakeItem.click()
  const before = Object.keys(await stateChats())
  // Three long messages (~11k tokens each), Pi's real default: /compact keeps the newest
  // ~20k tokens word for word (whole turns), so it summarises the first one.
  const long = (n) => `List ${n}, please remember it: ${Array.from({ length: 1800 }, (_, i) => `item ${i + 1} is a ${['red', 'green', 'blue', 'gold'][i % 4]} boat`).join(', ')}.`
  step = 'three long turns'
  let id = ''
  for (let t = 1; t <= 3; t++) {
    await composer().fill(long(t))
    await composer().press('Enter')
    if (t === 1) id = await waitFor(async () => Object.keys(await stateChats()).find((k) => !before.includes(k)), 20_000, 'new chat')
    await waitFor(async () => (await events(id)).filter((e) => e.type === 'turn-done').length >= t, 120_000, `turn ${t}`)
  }
  await sleep(500)

  const chat = (await stateChats())[id]
  const usage = chat?.usage
  const lastUsage = (await events(id)).filter((e) => e.type === 'usage').at(-1)
  const req = fake.log.filter((l) => l.sizes)
  console.log(`fake server request sizes (tokens ~ chars/4): first ${JSON.stringify(req[0]?.sizes)}, last ${JSON.stringify(req.at(-1)?.sizes)}`)
  record('the meter holds the usage Pi reported', !!usage && lastUsage && usage.usedTokens === lastUsage.usedTokens, JSON.stringify(usage))
  record('the fixed part was measured from the first report', usage?.fixed > 0 && usage.fixedBrain === 'deepseek', `fixed=${usage?.fixed}`)

  await openPopover()
  const rows = await rowsOf()
  console.log('rows:', JSON.stringify(rows))
  const sum = await page.evaluate(() => [...document.querySelectorAll('[data-context-popover] [data-slice]')].length)
  record('rows: Instructions, Tools, Skills (0 loaded), Messages', rows.map((r) => r.key).join(',') === 'instructions,tools,skills,messages' && /0 loaded, load on use/.test(rows[2]?.value ?? ''), JSON.stringify(rows))
  record('the bar has a slice per filled row', sum >= 3, `${sum} slices`)
  const header = await popover().textContent()
  const label = (await meter().textContent())?.trim()
  record('the popover percent matches the meter', !!label && header?.includes(label), `${label}`)
  record('Compress is on', !(await page.locator('[data-compress]').isDisabled()), await page.locator('[data-compress-note]').textContent())
  await shot('chat')

  // ------------------------------------------------------------ 3: Compress
  step = 'compress'
  const usedBefore = usage.usedTokens
  await page.locator('[data-compress]').click()
  const compacted = await waitFor(async () => (await events(id)).find((e) => e.type === 'compacted'), 120_000, 'compacted').catch((e) => String(e))
  record('Compress context runs /compact on Pi', typeof compacted === 'object', JSON.stringify(compacted))
  if (typeof compacted !== 'object') {
    const tail = (await events(id)).slice(-8).map((e) => ({ type: e.type, message: e.message, status: e.status }))
    console.log('last events:', JSON.stringify(tail), 'fake requests:', fake.log.length)
  }
  await waitFor(async () => !(await stateChats())[id]?.running, 30_000, 'not running')
  const marker = await page.getByText(/^Conversation compressed/).count()
  record('a "Conversation compressed" line shows in the chat', marker > 0)
  await sleep(200)
  const labelAfter = (await meter().textContent())?.trim()
  record('the meter drops right after, before the next message', parseFloat(labelAfter) < parseFloat(label), `${label} -> ${labelAfter}`)
  // The next turn's report is the new, smaller size.
  await closePopover().catch(() => undefined)
  await composer().fill('what opens at nine?')
  await composer().press('Enter')
  await waitFor(async () => (await events(id)).filter((e) => e.type === 'turn-done').length >= 5, 120_000, 'turn after compress')
  await sleep(500)
  const after = (await stateChats())[id]?.usage
  record('the meter drops after compressing', after && after.usedTokens < usedBefore, `${usedBefore} -> ${after?.usedTokens}`)
  await openPopover()
  await shot('after-compress')
  await closePopover()

  // ------------------------------------------------------------ 4: a no-folder chat opened again after Helm restarted
  step = 'reopen after a restart'
  for (let t = 6; t <= 8; t++) {
    await composer().fill(long(t))
    await composer().press('Enter')
    await waitFor(async () => (await events(id)).filter((e) => e.type === 'turn-done').length >= t, 120_000, `turn ${t}`)
  }
  await sleep(500)
  const reopenedDir = (await stateChats())[id]?.dir
  await waitFor(() => !existsSync(reopenedDir), 8000, 'the empty folder removed').catch(() => undefined)
  record('the talk-only chat has no folder any more', !existsSync(reopenedDir), reopenedDir)
  await sleep(1500) // the state is written to disk a moment after each change
  await app.close()
  await boot()
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await page.locator(`[data-chat-row="${id}"]`).first().click()
  await sleep(500)
  await openPopover()
  record('Compress is on again after the restart', !(await page.locator('[data-compress]').isDisabled()), await page.locator('[data-compress-note]').textContent())
  await page.locator('[data-compress]').click()
  const again = await waitFor(async () => (await events(id)).find((e) => e.type === 'compacted' || e.type === 'error'), 120_000, 'compress after restart').catch((e) => String(e))
  record('Compress works on the reopened chat', again?.type === 'compacted', JSON.stringify(again))
  await waitFor(async () => !(await stateChats())[id]?.running, 30_000, 'not running')

  // ------------------------------------------------------------ 5: typing /compact
  step = 'typed /compact'
  const doneNow = (await events(id)).filter((e) => e.type === 'turn-done').length
  for (let t = 1; t <= 3; t++) {
    await composer().fill(long(20 + t))
    await composer().press('Enter')
    await waitFor(async () => (await events(id)).filter((e) => e.type === 'turn-done').length >= doneNow + t, 120_000, `turn +${t}`)
  }
  const countCompacted = async () => (await events(id)).filter((e) => e.type === 'compacted').length
  const compactedNow = await countCompacted()
  await composer().fill('/compact')
  await composer().press('Enter')
  const typed = await waitFor(async () => (await countCompacted()) > compactedNow, 120_000, 'typed /compact').catch((e) => String(e))
  record('typing /compact works on Pi too', typed === true, String(typed))
  await waitFor(async () => !(await stateChats())[id]?.running, 60_000, 'not running')
} catch (err) {
  record('no crash', false, `at "${step}": ${err?.stack ?? String(err)}`)
  console.log('      on screen:', await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(-700)).catch(() => '(no page)'))
}

// Its own block: steps 1-5 failing must not hide it.
try {
  // ------------------------------------------------------------ 6: auto-compact
  step = 'auto-compact'
  const fakeItem = page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first()
  const long = (n) => `List ${n}, please remember it: ${Array.from({ length: 1800 }, (_, i) => `item ${i + 1} is a ${['red', 'green', 'blue', 'gold'][i % 4]} boat`).join(', ')}.`
  await autoCompactAt(30_000)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await composer().waitFor()
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click()
    if (await fakeItem.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(500)
    return false
  }, 30_000, 'fake-coder in the brain menu (auto)')
  await fakeItem.click()
  const beforeAuto = Object.keys(await stateChats())
  let autoId = ''
  const compactedIn = async () => (await events(autoId)).filter((e) => e.type === 'compacted').length
  for (let t = 1; t <= 4 && !(autoId && (await compactedIn())); t++) {
    await composer().fill(long(40 + t))
    await composer().press('Enter')
    if (t === 1) autoId = await waitFor(async () => Object.keys(await stateChats()).find((k) => !beforeAuto.includes(k)), 20_000, 'auto chat')
    await waitFor(async () => (await events(autoId)).filter((e) => e.type === 'turn-done').length >= t, 120_000, `auto turn ${t}`)
    // A compaction starts right after a turn: let it begin, then wait for the chat to be idle.
    await sleep(1500)
    await waitFor(async () => !(await stateChats())[autoId]?.running, 120_000, `idle after turn ${t}`)
  }
  const autoDone = await waitFor(async () => (await compactedIn()) > 0 && !(await stateChats())[autoId]?.running, 120_000, 'the auto-compact').catch((e) => String(e))
  const usedBeforeAuto = (await events(autoId)).filter((e) => e.type === 'usage').map((e) => e.usedTokens).reduce((a, b) => Math.max(a, b), 0)
  record('a Pi turn that ends over 30k compacts by itself (no click)', autoDone === true, `peak ${usedBeforeAuto} tokens; ${String(autoDone)}`)
  const autoText = await page.evaluate(() => document.body.innerText)
  record('one quiet divider: "Compacted earlier messages"', /Compacted earlier messages/.test(autoText), autoText.split('\n').filter((l) => /ompact/i.test(l)).join(' | '))
  const autoErrors = (await events(autoId)).filter((e) => e.type === 'error')
  record('no error, no dialog', !autoErrors.length && (await page.locator('[role="dialog"], [role="alertdialog"]').count()) === 0, JSON.stringify(autoErrors))
  await shot('auto-compact')
  const turnsBefore = (await events(autoId)).filter((e) => e.type === 'turn-done').length
  await composer().fill('what opens at nine?')
  await composer().press('Enter')
  await waitFor(async () => (await events(autoId)).filter((e) => e.type === 'turn-done').length > turnsBefore && !(await stateChats())[autoId]?.running, 120_000, 'after auto')
  record('the Pi chat carries on afterwards', !(await events(autoId)).some((e) => e.type === 'error'))
} catch (err) {
  record('no crash', false, `at "${step}": ${err?.stack ?? String(err)}`)
  console.log('      on screen:', await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(-700)).catch(() => '(no page)'))
} finally {
  await app.close().catch(() => undefined)
  fake.close()
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
