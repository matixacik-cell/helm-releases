#!/usr/bin/env node
/**
 * A Dot on the model its owner picks, on the real app: hidden, free, caged (bundled Pi, a fake DeepSeek on 127.0.0.1,
 * a stand-in Claude program, a made-up key).
 *   1. New Dot starts on the model for new chats; the chat's own menu picks DeepSeek and says it bills the key;
 *   2. its first turn, and a turn with tools (memory, a note, its apps), go to that model; the chat default stays;
 *   3. "Its AI" in its panel shows that model; turns.log names it;
 *   4. the key is removed: its panel and its chat say so in plain words, and "Choose a model" moves it to Claude.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-dot-model.mjs --dev   (--shots=<dir>, --theme=light)
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const exe = process.argv.includes('--dev') ? undefined : (arg('exe') ?? join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm'))
const shots = arg('shots')
if (shots) mkdirSync(shots, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-dot-model-'))
const KEY = `ZZ-TEST-key-${process.pid}`
const MODEL = 'deepseek-v4.1-flash'
const fake = await startFakeOpenAI({ keepBodies: true, model: MODEL, models: [{ id: MODEL }] })
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
writeFileSync(join(scratch, 'helm.env'), '')
const userData = join(scratch, 'userData')
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_PATH: join(root, 'scripts/lib/fake-claude.mjs'),
  HELM_UPDATE_DELAY_MS: '600000',
  HELM_API_KEY_MODELS_FIXTURE: new URL(fake.url).origin
})
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, what, ms = 20_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(80)) {
    const v = await fn()
    if (v) return v
  }
  throw new Error(`timed out: ${what}`)
}
const posts = () => fake.log.filter((l) => l.method === 'POST' && l.body)

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 120_000 })
const page = await app.firstWindow()
const shot = async (name) => {
  if (!shots) return
  await sleep(350)
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    if (w.isVisible()) throw new Error('the test window must stay hidden')
    return (await w.webContents.capturePage()).toPNG().toString('base64')
  })
  writeFileSync(join(shots, `${name}.png`), Buffer.from(png, 'base64'))
}
/** The picker (whichever look): this model's row. */
const row = (text) => page.locator('[data-menu][data-state="open"] [role^="menuitem"]', { hasText: text }).first()
try {
  page.setDefaultTimeout(8_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.evaluate(async (over) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', look: 'codex', desktopMode: 'dots', ...over } })
  }, arg('theme') ? { theme: arg('theme') } : {})
  const linked = await page.evaluate((key) => window.helm.brains.connectApiKey('deepseek', key), KEY)
  check('the made-up DeepSeek key is saved against the fake server', linked.ok, JSON.stringify(linked).replaceAll(KEY, '<key>'))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  const models = () => page.evaluate(async () => JSON.stringify((await window.helm.settings.get()).models))
  const defaults = await models()

  // 1. New Dot
  await page.locator('[data-dots-desktop]').waitFor()
  if (!(await page.locator('[data-dots-sheet]').waitFor({ timeout: 1500 }).then(() => true, () => false))) await page.locator('[data-dots-new]').first().click({ force: true })
  const sheet = page.locator('[data-dots-sheet]')
  await sheet.waitFor()
  const chip = sheet.locator('[data-dot-model-pick]')
  check('New Dot starts on the model for new chats, with nothing said about a key', /Claude/.test(await chip.innerText()) && !(await sheet.locator('[data-dots-bills]').count()), await chip.innerText())
  await sheet.locator('[data-dots-name]').fill('Scout')
  await shot('1-new-dot')
  await chip.click({ force: true })
  await row('DeepSeek V4.1 Flash').waitFor()
  await shot('2-new-dot-menu')
  await page.keyboard.press('Escape')
  await until(async () => !(await page.locator('[data-menu][data-state="open"]').count()), 'the menu to close')
  check('Escape closes the menu and keeps the sheet', await sheet.isVisible())
  await chip.click({ force: true })
  await row('DeepSeek V4.1 Flash').click({ force: true })
  await until(async () => /DeepSeek/.test(await chip.innerText()), 'the picked model on the sheet')
  check('the sheet says this Dot bills the key', (await sheet.locator('[data-dots-bills]').innerText()) === 'This Hero’s work bills your API key.')
  await shot('3-new-dot-picked')
  await sheet.locator('[data-dots-create]').click({ force: true })

  // 2. Its turns
  await until(() => posts().length > 0, 'its first turn at the fake DeepSeek')
  const dot = await until(() => page.evaluate(async () => (await window.helm.dots.list()).dots[0]), 'the Dot')
  check('main keeps its own model and the yes for the key', dot.brain === 'deepseek' && dot.model === `deepseek/${MODEL}` && dot.keyModel === dot.model, JSON.stringify([dot.brain, dot.model, dot.keyModel]))
  const box = page.locator('[data-dot-composer] textarea, [data-dot-composer] [contenteditable="true"]').first()
  await until(async () => !(await page.evaluate(() => document.querySelector('[data-dot-working]'))), 'the first turn to end').catch(() => undefined)
  await sleep(800)
  const steps = [
    { tool: 'dot_memory', args: { action: 'write', section: 'facts', key: 'ZZ dentist', text: 'The dentist is Dr. Lee.' } },
    { tool: 'dot_note', args: { file: 'notes/plan.md', text: '# ZZ-TEST plan' } },
    { tool: 'dot_apps', args: {} }
  ]
  await box.fill(`FAKE TOOLS: ${JSON.stringify(steps)}`)
  await box.press('Enter')
  const last = await until(() => posts().find((p) => /Saved notes\/plan\.md/.test(p.body)), 'the tools to answer the model')
  check('its tools worked on DeepSeek: memory and a note', readFileSync(join(dot.dir, 'notes/plan.md'), 'utf8').includes('ZZ-TEST plan') && /"content":"?[^]*Saved/.test(last.body))
  check('every request went to the picked model', posts().every((p) => JSON.parse(p.body).model === MODEL), posts().length + ' requests')
  check('the model for new chats did not change', (await models()) === defaults)

  // 3. What the app shows
  if (!(await page.locator('[data-dot-ai]').count())) {
    await page.locator('[data-dots-title-pill]').click({ force: true })
    await row('Activity and memory').click({ force: true })
  }
  const ai = page.locator('[data-dot-ai]').first()
  await ai.waitFor()
  check('"Its AI" shows the model it runs on', /DeepSeek V4\.1 Flash/.test(await ai.innerText()) && !(await ai.locator('[data-dot-model-problem]').count()), await ai.innerText())
  await ai.locator('[data-dot-model-pick]').scrollIntoViewIfNeeded()
  await shot('4-its-ai')
  await until(() => { try { return readFileSync(join(userData, 'turns.log'), 'utf8').includes(MODEL) } catch { return false } }, 'the model in turns.log')
  check('turns.log names that model', true)

  // 4. The key goes away
  await page.evaluate(() => window.helm.brains.removeApiKey('deepseek'))
  const problem = ai.locator('[data-dot-model-problem]')
  await problem.waitFor()
  check('its panel says it cannot run on that model any more', /not available any more\. Choose another model/.test(await problem.innerText()), await problem.innerText())
  check('its button no longer says it bills a key', !/API key/.test(await ai.locator('[data-dot-model-pick]').innerText()))
  await sleep(500)
  await box.fill('ZZ-TEST are you there?')
  await box.press('Enter')
  const fix = page.locator('[data-dot-model-fix]')
  await fix.waitFor()
  check('its chat says why, with a way to another model', /model|key/i.test(await page.locator('[data-error]').last().innerText()), await page.locator('[data-error]').last().innerText())
  await shot('5-key-gone')
  await fix.click({ force: true })
  await row(/Claude Haiku/).click({ force: true })
  const moved = await until(() => page.evaluate(async () => { const d = (await window.helm.dots.list()).dots[0]; return d.brain === 'claude' ? d : null }), 'the Dot on Claude')
  check('the pick moved the Dot to Claude and dropped the yes for the key', moved.model === 'haiku' && !moved.keyModel, JSON.stringify([moved.model, moved.keyModel ?? null]))
  await until(async () => !(await problem.count()), 'the problem line to go')
  check('the model for new chats still did not change', (await models()) === defaults)
  await shot('6-on-claude')
  const text = readFileSync(join(userData, 'turns.log'), 'utf8') + (await page.content())
  check('the key is on no screen and in no turn log', !text.includes(KEY))
} catch (e) {
  failed++
  console.log('FAIL  stopped early:', e?.message ?? e)
  await shot('stopped-early').catch(() => undefined)
} finally {
  await app.close().catch(() => undefined)
  await fake.close()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
}
console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
