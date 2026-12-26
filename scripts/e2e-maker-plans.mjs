#!/usr/bin/env node
/**
 * Monthly plans of Kimi, MiniMax and Qwen on the real app: hidden, free, caged (bundled Pi, one stand-in for all the
 * makers on 127.0.0.1, made-up keys).
 *   1. the connect step takes a plan key, asks nothing else, picks the clicked model and says "Subscription";
 *   2. an API key joins it, more makers' plans join, and the chat stays on the plan;
 *   3. the plan runs out: the maker's words, and one click moves the chat to the API key;
 *   4. GLM's line and a mainland GLM key found by itself; a Dot and an automation refuse a plan; Settings; light mode;
 *   5. Log in with Kimi (FakeKimi, its own program): the link, the menu, a turn, the limit, a wrong plan model never
 *      falls back to a key, log out;
 *   6. no key on screen, in an event, a log or a file, and every request was sent in the app's own name.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-maker-plans.mjs --dev   (--shots=<dir>, --keep)
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron, memoryOf } from './lib/hidden-app.mjs'
import { createServer } from 'node:http'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const exe = process.argv.includes('--dev') ? undefined : (arg('exe') ?? join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm'))
const shots = arg('shots')
if (shots) mkdirSync(shots, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-plans-'))
const KEYS = {
  kimiPlan: `sk-kimi-ZZTEST-${process.pid}-1111`, kimiApi: `sk-ZZTEST-kimi-${process.pid}-4444`,
  minimaxPlan: `sk-cp-ZZTEST-${process.pid}-2222`, qwenPlan: `sk-sp-ZZTEST-${process.pid}-3333`,
  glmMainland: `sk-ZZTEST-glm-${process.pid}-5555`
}
const LIMIT = "You've reached your 5-hour usage limit. Your quota resets at 18:00."

// Every maker behind one door: the app keeps the real path, and the key says which service was meant.
const log = []
const maker = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const key = String(req.headers['x-api-key'] ?? req.headers.authorization ?? '').replace('Bearer ', '')
  const path = new URL(req.url, 'http://x').pathname
  const who = Object.entries(KEYS).find(([, k]) => k === key)?.[0]
  log.push({ method: req.method, host: req.headers['x-asked-host'], path, who, agent: req.headers['user-agent'], body })
  const json = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
  if (path.endsWith('/remains_percent')) return json(200, { base_resp: { status_code: who === 'minimaxPlan' ? 0 : 1016 } })
  if (who === 'glmMainland') return req.headers['x-asked-host'] === 'open.bigmodel.cn' ? json(404, {}) : json(401, {})
  if (path.endsWith('/models')) {
    const lists = {
      '/coding/v1/models': ['kimiPlan', ['k3.1-pro', 'k3.1-pro-highspeed', 'k3.2-flash', 'kimi-for-coding']],
      '/v1/models': ['kimiApi', ['kimi-k3.1-pro', 'kimi-k3.2-flash']],
      '/anthropic/v1/models': ['minimaxPlan', ['MiniMax-M4', 'MiniMax-M3.1-Flash']],
      '/compatible-mode/v1/models': ['qwenPlan', ['qwen4-max', 'qwen3.8-max', 'qwen3.8-flash']]
    }
    const [owner, ids] = lists[path] ?? []
    return owner && owner === who ? json(200, { data: ids.map((id) => ({ id })) }) : json(401, { error: { message: 'Invalid Authentication' } })
  }
  if (!who) return json(401, { error: { message: 'Invalid Authentication' } })
  if (who === 'kimiPlan' && /week in review/.test(body)) return json(429, { error: { message: `${LIMIT} (${key})`, type: 'rate_limit_reached_error' } })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: JSON.parse(body).model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
  send({ role: 'assistant', content: who === 'kimiPlan' ? 'Ready when you are. What should we start with?' : 'Monday and Tuesday went to the shop page, the rest of the week to the booking form.' })
  send({}, 'stop')
  res.end('data: [DONE]\n\n')
})
await new Promise((r) => maker.listen(0, '127.0.0.1', r))

const env = { ...process.env }
for (const k of Object.keys(env)) if (/_API_KEY$|_AUTH_TOKEN$|^DEEPSEEK_GATE|^ELECTRON_/.test(k)) delete env[k]
writeFileSync(join(scratch, 'helm.env'), '')
const userData = join(scratch, 'userData')
Object.assign(env, {
  HELM_HIDDEN: '1', HELM_SCALE: '2',
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_PATH: join(root, 'scripts/lib/fake-claude.mjs'),
  HELM_KIMI_PATH: join(root, 'scripts/lib/fake-kimi.mjs'),
  KIMI_CODE_HOME: join(scratch, 'kimi-home'),
  HELM_FAKE_ACP_LOG: join(scratch, 'kimi-calls.jsonl'),
  HELM_FAKE_ACP_LOGIN_MS: '1500',
  HELM_UPDATE_DELAY_MS: '600000',
  HELM_API_KEY_MODELS_FIXTURE: `http://127.0.0.1:${maker.address().port}`
})
let failed = 0
const hide = (s) => Object.values(KEYS).reduce((t, k) => t.replaceAll(k, '<key>'), String(s))
const check = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${hide(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, what, ms = 20_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(80)) {
    const v = await fn()
    if (v) return v
  }
  throw new Error(`timed out: ${what}`)
}
const filesUnder = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((n) => {
  const p = join(dir, n.name)
  return n.isDirectory() ? filesUnder(p) : n.isFile() && lstatSync(p).size < 20_000_000 ? [p] : []
})

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 120_000 })
console.log(`test app pid ${app.process().pid}`)
const printed = []
app.process().stdout?.on('data', (d) => printed.push(String(d)))
app.process().stderr?.on('data', (d) => printed.push(String(d)))
const page = await app.firstWindow()
const shot = async (name) => {
  if (!shots) return
  await sleep(500)
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    if (w.isVisible()) throw new Error('the test window must stay hidden')
    return (await w.webContents.capturePage()).toPNG().toString('base64')
  })
  writeFileSync(join(shots, `${name}.png`), Buffer.from(png, 'base64'))
}
const look = (over) => page.evaluate(async (over) => {
  const s = await window.helm.settings.get()
  await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', look: 'codex', ...over } })
}, over)
const menu = page.locator('[data-menu][data-state="open"]')
const chip = page.locator('[data-composer-model]').first()
const openMenu = async () => {
  if (!(await menu.count())) await chip.click({ force: true })
  await page.locator('[data-model-list]').waitFor()
}
const closeMenu = async () => {
  // Inside a step, Escape goes one step back first.
  await until(async () => {
    if (!(await menu.count())) return true
    await page.keyboard.press('Escape')
    await sleep(250)
  }, 'the menu to close')
}
const rowOf = (id) => page.locator(`[data-picker-row="deepseek:${id}"] [data-menu-item]`)
const connect = (provider, key) => page.evaluate(([p, k]) => window.helm.brains.connectApiKey(p, k), [provider, key])
const newTask = async () => {
  await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
  await page.getByLabel('Message').waitFor()
}
const say = async (text) => {
  await page.getByLabel('Message').fill(text)
  await page.getByLabel('Message').press('Enter')
}
const settingsPage = async () => {
  await page.getByRole('button', { name: /^Back to app/ }).click({ force: true })
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
}
try {
  page.setDefaultTimeout(10_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await look({ theme: 'dark', desktopMode: 'code' })
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => { window.__ev = []; window.helm.chat.onEvent((e) => window.__ev.push(e)) })

  // 1. The connect step
  await newTask()
  await openMenu()
  await page.locator('[data-picker-row="cli:kimi/kimi-code/k3.1-pro"] [data-menu-item]').click({ force: true })
  const field = page.locator('[data-connect-field]')
  await field.waitFor()
  check('one field for the plan key and the API key', (await field.count()) === 1 && (await field.getAttribute('type')) === 'password', await field.getAttribute('placeholder'))
  const step = page.locator('[data-connect-model]')
  check('nothing to choose about where the account is', (await step.locator('[role="radio"]').count()) === 0 && !/mainland|region|international/i.test(await step.innerText()))
  check('the Kimi login comes before any key', /^[^]*Log in with Kimi[^]*Get your plan key[^]*Get an API key/.test(await step.innerText()), await step.innerText())
  await shot('plan-connect-kimi')
  await field.fill('sk-kimi-ZZTEST-wrong')
  await field.press('Enter')
  const bad = await page.locator('.ws-connect-note[role="alert"]').innerText()
  check('a wrong key is one plain line about the maker', bad === 'Kimi turned that key down. Check it and paste it again.', bad)
  const tried = log.splice(0).map((l) => l.host)
  check('Kimi\'s own four addresses were asked, abroad first', tried.join() === 'api.kimi.ai,api.moonshot.ai,api.kimi.com,api.moonshot.cn', tried.join(', '))
  await field.fill(KEYS.kimiPlan)
  await field.press('Enter')
  await until(async () => /Kimi K3\.1 Pro/.test(await chip.innerText()), 'the clicked model on the plan')
  check('the chat says it runs on the subscription', /Subscription/.test(await chip.innerText()), await chip.innerText())
  await openMenu()
  const tags = () => page.locator('[data-picker-provider="Kimi"] .ws-model-badge').allInnerTexts()
  check('Kimi\'s plan models are tagged Subscription', (await tags()).length === 4 && (await tags()).every((t) => t === 'Subscription'), (await tags()).join(', '))
  await shot('plan-connected')
  await closeMenu()

  // 2. Several at once
  for (const [p, k, want] of [['moonshotai', KEYS.kimiApi, 'moonshotai'], ['minimax', KEYS.minimaxPlan, 'minimax-plan'], ['qwen', KEYS.qwenPlan, 'qwen-plan']]) {
    const r = await connect(p, k)
    check(`${p}: the maker says which kind of key it is`, r.ok && r.connection.provider === want, JSON.stringify(r).slice(0, 120))
  }
  await openMenu()
  // Six rows: four show, the key's two wait behind "Show all 6".
  await page.locator('[data-show-all="Kimi"] [data-menu-item]').click({ force: true })
  await until(async () => (await tags()).includes('API key'), 'the API key models')
  check('one maker with both, the plan first', (await tags()).join() === [...Array(4).fill('Subscription'), 'API key', 'API key'].join(), (await tags()).join(', '))
  check('the chat stayed on the plan', /Subscription/.test(await chip.innerText()))
  await page.locator('[data-picker-provider="Kimi"]').evaluate((e) => e.scrollIntoView({ block: 'end' }))
  await shot('plan-and-key')
  await closeMenu()

  // 3. A turn, then the limit
  await say('Good morning')
  await page.getByText('Ready when you are.').first().waitFor({ timeout: 60_000 })
  await say('Write my week in review')
  const error = page.locator('[data-error]')
  await error.waitFor({ timeout: 60_000 })
  const words = await error.innerText()
  check('the limit in plain words with the maker\'s own message', words.includes('You have reached the limit of your Kimi plan.') && words.includes(LIMIT), words)
  check('nothing moved to the API key by itself', /Subscription/.test(await chip.innerText()) && !log.some((l) => l.method === 'POST' && l.who === 'kimiApi'))
  await shot('plan-limit')
  await page.locator('[data-use-api-key]').click({ force: true })
  await page.getByText('Monday and Tuesday').first().waitFor({ timeout: 60_000 })
  check('one click: the same message on the API key', /API key/.test(await chip.innerText()) && log.filter((l) => l.method === 'POST' && l.who === 'kimiApi').some((l) => /week in review/.test(l.body)), await chip.innerText())
  await shot('extra-after-api-key')

  // 4. GLM, a Dot, an automation, Settings, light
  await newTask()
  await openMenu()
  await rowOf('zai/glm-5.4').click({ force: true })
  await page.locator('[data-connect-no-plan="zai"]').waitFor()
  await shot('plan-glm')
  await closeMenu()
  const glm = await connect('zai', KEYS.glmMainland)
  const glmHosts = log.filter((l) => l.who === 'glmMainland').map((l) => l.host)
  check('a mainland GLM key: a no abroad, then accepted at home and saved with it', glm.ok && glm.connection.region === 'cn' && glmHosts.join() === 'api.z.ai,open.bigmodel.cn', glmHosts.join(', '))

  await openMenu()
  await rowOf('qwen-plan/qwen4-max').click({ force: true })
  await until(async () => /Qwen4 Max/.test(await chip.innerText()), 'Qwen on its plan')
  await page.getByRole('button', { name: /^Automations/ }).first().click({ force: true })
  await page.locator('[data-new-automation]').first().click({ force: true })
  await page.locator('[data-save-automation]').waitFor({ timeout: 3_000 }).catch(() => undefined)
  if (await page.locator('[data-save-automation]').count()) {
    await page.locator('button[aria-label^="Model:"]').first().click({ force: true })
    await menu.locator('[role^="menuitem"]', { hasText: 'Kimi K3.1 Pro' }).first().click({ force: true })
    const why = await page.locator('p[role="alert"]').first().innerText()
    check('an automation refuses a plan', why.startsWith('Your Kimi plan is for chats only.'), why)
    await shot('extra-plan-automation-editor')
    await page.keyboard.press('Escape')
  } else check('the automation editor opened', false)

  // The model for new chats is a plan: a new Dot may not start on it.
  await page.evaluate(async () => {
    const s = await window.helm.settings.get()
    const model = 'moonshotai-plan/k3.1-pro'
    await window.helm.settings.save({ ...s, general: { ...s.general, defaultBrain: 'deepseek' }, models: { ...s.models, deepseek: { ...s.models.deepseek, model, keyModel: model } } })
  })
  await look({ theme: 'dark', desktopMode: 'dots' })
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.locator('[data-dots-desktop]').waitFor()
  if (!(await page.locator('[data-dots-sheet]').waitFor({ timeout: 1500 }).then(() => true, () => false))) await page.locator('[data-dots-new]').first().click({ force: true })
  const sheet = page.locator('[data-dots-sheet]')
  await sheet.waitFor()
  await sheet.locator('[data-dots-name]').fill('Scout')
  check('New Dot: a plan is refused before anything runs', /Kimi plan is for chats only/.test(await sheet.innerText()) && (await sheet.locator('[data-dots-use-key]').count()) === 1, await sheet.innerText())
  await shot('extra-new-dot')
  await sheet.locator('[data-dot-model-pick]').click({ force: true })
  await rowOf('moonshotai-plan/k3.1-pro').click({ force: true })
  const notice = page.locator('[data-plan-chats-only]')
  await notice.waitFor()
  check('a Dot refuses a plan and offers the maker\'s API key', /Your Kimi plan is for chats only/.test(await notice.innerText()) && /Use Kimi K3\.1 Pro with your API key/.test(await notice.innerText()), await notice.innerText())
  await shot('plan-automation')
  await notice.locator('.ws-connect-button').click({ force: true })
  await until(async () => /API key/.test(await sheet.locator('[data-dot-model-pick]').innerText()), 'the Dot on the API key')
  check('one click puts the Dot on the API key', true, await sheet.locator('[data-dot-model-pick]').innerText())
  await page.keyboard.press('Escape')
  const forced = await page.evaluate(() => window.helm.dots.create({ name: 'ZZ', look: { color: 'sky', shape: 'circle', body: 'circle' }, brain: 'deepseek', model: 'moonshotai-plan/k3.1-pro', keyModel: 'moonshotai-plan/k3.1-pro' }).then(() => 'made', (e) => String(e)))
  check('main refuses it too, whoever asks', /for chats only/.test(forced), forced)

  await look({ theme: 'dark', desktopMode: 'code' })
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await newTask()
  await openMenu()
  await page.locator('.ws-picker-foot [data-menu-item]', { hasText: 'Manage models' }).click({ force: true })
  await page.locator('[data-connected-key="moonshotai-plan"]').waitFor()
  await page.locator('[data-subscription-provider="moonshotai"]').evaluate((e) => e.scrollIntoView({ block: 'start' }))
  check('Settings shows the plan and the API key apart', /Subscription[^]*••••1111[^]*API key[^]*••••4444/.test(await page.locator('[data-subscription-provider="moonshotai"]').innerText()), await page.locator('[data-subscription-provider="moonshotai"]').innerText())
  await shot('plan-settings')
  await page.locator('[data-subscription-provider="minimax"]').getByRole('button', { name: 'Replace MiniMax plan' }).click({ force: true })
  await page.locator('[data-plan-key-page]').first().waitFor()
  await shot('extra-settings-form')
  const removed = await page.evaluate(() => window.helm.brains.removeApiKey('minimax-plan').then(() => window.helm.brains.setup()))
  check('removing one plan leaves the others', !removed.keys.includes('minimax-plan') && ['moonshotai', 'moonshotai-plan', 'qwen-plan'].every((k) => removed.keys.includes(k)), removed.keys.join(', '))
  await settingsPage()

  await look({ theme: 'light', desktopMode: 'code' })
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await newTask()
  await openMenu()
  await shot('extra-light-menu')
  await rowOf('minimax/MiniMax-M4').click({ force: true })
  await field.waitFor()
  await shot('plan-light')

  // 5. Log in with Kimi, on Kimi's own program
  const calls = () => readFileSync(join(scratch, 'kimi-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  await closeMenu()
  await openMenu()
  await page.locator('.ws-picker-foot [data-menu-item]', { hasText: 'Manage models' }).click({ force: true })
  const kimi = page.locator('[data-subscription-provider="moonshotai"]')
  await kimi.getByRole('button', { name: 'Log in with Kimi' }).click({ force: true })
  await kimi.getByText('FAKE-7788').waitFor()
  await kimi.evaluate((e) => e.scrollIntoView({ block: 'start' }))
  await shot('kimi-login-waiting')
  await until(async () => /Connected/.test(await kimi.locator('[data-setting="sub-kimi"]').innerText()), 'Kimi logged in')
  check('the app ran `kimi login` and nothing else to sign in', calls().filter((c) => c.cmd).map((c) => c.args.join(' ')).join() === 'login')
  await shot('kimi-logged-in')
  await settingsPage()
  await newTask()
  await openMenu()
  await page.locator('[data-show-all="Kimi"] [data-menu-item]').click({ force: true })
  await page.locator('[data-picker-row="cli:kimi/kimi-code/k3.1-pro"] [data-menu-item]').click({ force: true })
  await until(async () => /^K3\.1 Pro/.test((await chip.innerText()).trim()), 'the chat on the Kimi login')
  await say('good evening')
  await page.getByText('Hello from Kimi. You said: good evening').first().waitFor({ timeout: 60_000 })
  const set = calls().filter((c) => c.method === 'session/set_config_option').map((c) => `${c.params.configId}=${c.params.value}`)
  check('the turn ran on the membership model, in the program\'s own no-questions mode', set.includes('model=kimi-code/k3.1-pro') && set.includes('mode=yolo'), set.join(', '))
  await shot('kimi-turn')
  await say('hit the limit')
  await page.getByText('Your Kimi plan hit its usage limit for now.').first().waitFor({ timeout: 60_000 })
  check('the limit offers the API key', (await page.locator('[data-use-api-key]').count()) === 1)
  await shot('kimi-limit')
  const out = await page.evaluate(() => window.helm.brains.disconnect('kimi'))
  check('logging out is the program\'s own', out.connected === false && calls().some((c) => c.method === 'logout'), JSON.stringify(out))

  // 6. Secrets and names
  const seen = [await page.content(), JSON.stringify(await page.evaluate(() => window.__ev ?? [])), printed.join(''), ...filesUnder(scratch).map((f) => readFileSync(f, 'latin1'))].join('\n')
  check('no key on screen, in an event, a log or a file', Object.values(KEYS).every((k) => !seen.includes(k)))
  const agents = [...new Set(log.filter((l) => l.who?.endsWith('Plan') && !l.path.endsWith('/v1/models') || l.path.startsWith('/coding')).map((l) => l.agent))]
  check('a plan is always asked in the app\'s own name', agents.length === 1 && /^Tinihero\/\d/.test(agents[0]), agents.join(', '))
  if (shots) writeFileSync(join(shots, 'requests.json'), JSON.stringify(log.map(({ body, ...l }) => ({ ...l, ...(body ? { model: JSON.parse(body).model } : {}) })), null, 1))
} catch (e) {
  failed++
  console.log('FAIL ', hide(e?.stack ?? e))
  await shot('failed').catch(() => undefined)
} finally {
  console.log(`peak memory ${memoryOf(app)?.peak} MB`)
  await app.close().catch(() => undefined)
  maker.close()
  maker.closeAllConnections()
  if (process.argv.includes('--keep')) console.log('kept', scratch)
  else rmSync(scratch, { recursive: true, force: true })
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
