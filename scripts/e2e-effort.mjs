#!/usr/bin/env node
/**
 * The effort a person sets is the effort the app shows, sends and tells the model: hidden, free, caged (bundled Pi, one
 * stand-in server on 127.0.0.1 for every maker, made-up keys and chats).
 * For the user's own server (one that answers as DeepSeek, one the app knows nothing about, one that refuses a level),
 * a maker's API key and a monthly plan: type /effort high and press Enter, read the toast and the bar, open the menu,
 * send a message, and compare with the level that arrived at the server.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-effort.mjs   (--shots=<dir>, --theme=light,
 *   --only=own,key,plan,unknown,refuse,bar, --observe = no checks)
 */
import { _electron, memoryOf } from './lib/hidden-app.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const shots = arg('shots')
const theme = arg('theme') ?? 'dark'
const only = arg('only')?.split(',')
const part = (name) => !only || only.includes(name)
const observe = process.argv.includes('--observe')
if (shots) mkdirSync(shots, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-effort-'))
const KEYS = { kimiPlan: `sk-kimi-ZZTEST-${process.pid}-1111`, kimiApi: `sk-ZZTEST-kimi-${process.pid}-4444`, own: `ZZTEST-own-${process.pid}-7777` }
const REAL = { 'studio-main': 'DeepSeek-V4.1-Flash', bleeding_edge: 'DeepSeek-V4.1-Flash' }

/** Every request to a model: { model, level, told }. `told` = what the app wrote to the model about its effort. */
const asked = []
let refuse = false
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const key = String(req.headers['x-api-key'] ?? req.headers.authorization ?? '').replace('Bearer ', '')
  const path = new URL(req.url, 'http://x').pathname
  const json = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
  if (path.endsWith('/models')) {
    const ids = { [KEYS.kimiPlan]: path.startsWith('/coding') && ['k3.1-pro', 'k3.2-flash'], [KEYS.kimiApi]: path === '/v1/models' && ['kimi-k3.1-pro', 'kimi-k3.2-flash'], [KEYS.own]: ['studio-main'] }[key]
    return ids ? json(200, { data: ids.map((id) => ({ id })) }) : json(401, { error: { message: 'Invalid Authentication' } })
  }
  if (!Object.values(KEYS).includes(key)) return json(401, { error: { message: 'Invalid Authentication' } })
  const sent = JSON.parse(body)
  const words = sent.messages.map((m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((c) => c.text ?? '').join('\n')))
  asked.push({ model: sent.model, level: sent.reasoning_effort, told: words.join('\n').split('\n').filter((l) => /\beffort\b/i.test(l) && /Tinihero|This chat/.test(l)), oldName: words.slice(0, 1).join('\n').split('\n').filter((l) => /\bHelm\b/.test(l)) })
  if (refuse && sent.reasoning_effort !== undefined) return json(400, { error: { message: 'Unrecognized request argument supplied: reasoning_effort' } })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: REAL[sent.model] ?? sent.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
  send({ role: 'assistant', content: 'The opening hours are on the contact page now.' })
  send({}, 'stop')
  res.end('data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const env = { ...process.env }
for (const k of Object.keys(env)) if (/_API_KEY$|_AUTH_TOKEN$|^DEEPSEEK_GATE|^ELECTRON_/.test(k)) delete env[k]
writeFileSync(join(scratch, 'helm.env'), '')
Object.assign(env, {
  HELM_HIDDEN: '1', HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_PATH: join(root, 'scripts/lib/fake-claude.mjs'),
  HELM_UPDATE_DELAY_MS: '600000',
  HELM_API_KEY_MODELS_FIXTURE: base
})
let failed = 0
const hide = (s) => Object.values(KEYS).reduce((t, k) => t.replaceAll(k, '<key>'), String(s))
const check = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : observe ? 'SEEN' : 'FAIL'}  ${name}${detail ? `  -- ${hide(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, what, ms = 20_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(80)) {
    const v = await fn()
    if (v) return v
  }
  throw new Error(`timed out: ${what}`)
}

const app = await _electron.launch({ args: [root], env, cwd: root, timeout: 120_000 })
const page = await app.firstWindow()
const shot = async (name) => {
  if (!shots) return
  await sleep(250)
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    if (w.isVisible()) throw new Error('the test window must stay hidden')
    return (await w.webContents.capturePage()).toPNG().toString('base64')
  })
  writeFileSync(join(shots, `${name}-${theme}.png`), Buffer.from(png, 'base64'))
}
const reload = async () => {
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
}
const ownServer = async (model, label) => {
  await page.evaluate(async ({ url, model, label, key }) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, brains: { ...s.brains, custom: { baseUrl: url, model, label } } })
    await window.helm.brains.setKey('custom', key)
  }, { url: `${base}/v1`, model, label, key: KEYS.own })
  await reload()
}
const menu = page.locator('[data-menu][data-state="open"]')
const chip = page.locator('[data-composer-model]').first()
const box = page.getByLabel('Message')
const openMenu = async () => {
  if (!(await menu.count())) await chip.click({ force: true })
  await page.locator('[data-model-list]').waitFor()
}
const closeMenu = () => until(async () => {
  if (!(await menu.count())) return true
  await page.keyboard.press('Escape')
  await sleep(250)
}, 'the menu to close')
const newTask = async () => {
  await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
  await box.waitFor()
}
const pick = async (id) => {
  await openMenu()
  const row = page.locator(`[data-picker-row="deepseek:${id}"] [data-menu-item]`)
  await page.locator(`[data-picker-tab="${id.startsWith('helm-custom/') ? 'custom' : 'default'}"]`).click({ force: true })
  await row.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  await row.click({ force: true })
  await closeMenu()
}
const say = async (text) => {
  const n = asked.length
  await box.fill(text)
  await box.press('Enter')
  await until(() => asked.length > n, 'the request')
  await page.waitForFunction(() => !document.querySelector('[data-chat-thinking]') && !document.querySelector('[aria-label="Stop"]'))
  return asked.slice(n)
}
const bar = async () => (await chip.innerText()).replace(/\s+/g, ' ').trim()

/** One connection, the way a person does it. `want` = the level that must arrive. */
async function connection(name, id, want = 'high') {
  await newTask()
  await pick(id)
  await say('Put the opening hours on the contact page')
  await shot(`${name}-1-bar-start`)
  const start = await bar()
  await box.fill('/effort high')
  await page.getByRole('option').first().waitFor({ timeout: 800 }).catch(() => undefined)
  await shot(`${name}-2-slash`)
  await box.press('Enter')
  const toast = await page.locator('[data-toast], [role="status"]').filter({ hasText: /effort/i }).first().innerText({ timeout: 2500 }).catch(() => '')
  await shot(`${name}-3-toast`)
  check(`${name}: the toast confirms High`, /^Effort: High/.test(toast.trim()), toast)
  const after = await bar()
  check(`${name}: the bar shows High`, /High/.test(after), `${start} -> ${after}`)
  check(`${name}: the bar never reads "API key Off"`, !/(?:API key|Subscription) (?:Effort )?(?:Off|Low|High)\b/.test(`${start} | ${after}`), `${start} | ${after}`)
  await openMenu()
  await page.locator('[data-picker-row] [data-menu-item][aria-checked="true"], [data-menu-item][aria-current]').first().hover({ force: true, timeout: 800 }).catch(() => undefined)
  await sleep(400)
  const checkedStep = await page.locator('[data-effort][aria-checked="true"]').first().innerText({ timeout: 2500 }).catch(() => '')
  await shot(`${name}-4-menu`)
  check(`${name}: the effort menu marks High`, checkedStep === 'High', checkedStep)
  await closeMenu()
  const requests = await say('Which effort are you on?')
  check(`${name}: ${want} arrives at the server`, requests.at(-1).level === want, JSON.stringify(requests.map((r) => r.level ?? 'none')))
  check(`${name}: the model is told High`, /level is High\./.test(requests.at(-1).told.at(-1) ?? ''), requests.at(-1).told.join(' / '))
  check(`${name}: the app is not called Helm`, requests.at(-1).oldName.length === 0, requests.at(-1).oldName.join(' / '))
  await shot(`${name}-5-answer`)
}

/** A server that turns the field down: said once in plain words, answered anyway, and the model hears it. */
async function refusal() {
  refuse = true
  await newTask()
  await pick('helm-custom/studio-main')
  await box.fill('/effort high')
  await box.press('Enter')
  const [first, again] = await say('Put the opening hours on the contact page')
  const note = await page.getByText('does not accept an effort level').first().innerText({ timeout: 3000 }).catch(() => '')
  check('refusal: asked with the level, then once without, and answered', first.level === 'high' && again && again.level === undefined && (await page.getByText('The opening hours are on the contact page now.').count()) > 0, JSON.stringify([first.level, again?.level]))
  check('refusal: one plain line says so', !!note, note)
  await shot('own-refuses-1')
  const next = await say('Which effort are you on?')
  check('refusal: the model hears that no level is sent', next.length === 1 && next[0].level === undefined && next[0].told.some((l) => /not accept|without/.test(l)), next[0].told.join(' / '))
  await shot('own-refuses-2')
}

/** Payment word and effort both fit beside a cut-off model name: every look, wide and narrow. */
async function barRoom() {
  await newTask()
  await pick('helm-custom/bleeding_edge')
  await say('Put the opening hours on the contact page')
  for (const look of ['codex', 'helm-outline', 'standard']) {
    await page.evaluate(async (look) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, look } })
    }, look)
    await reload()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
    await page.getByText('Put the opening hours on').first().click({ force: true })
    await page.waitForFunction(() => !!document.querySelector('[data-runs-on]'), null, { timeout: 8000 })
    for (const width of [1280, 960, 720]) {
      await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 820), width)
      await sleep(400)
      const m = await page.evaluate(() => {
        const chip = document.querySelector('[data-composer-model]')
        const row = chip?.closest('[data-composer-row]') ?? chip?.parentElement?.parentElement
        if (!chip || !row) return null
        const box = (e) => e.getBoundingClientRect()
        const effort = [...chip.children].find((e) => /Effort/.test(e.textContent))
        return {
          name: Math.round(box(chip.querySelector('[data-model-label]')).width), paid: Math.round(box(chip.querySelector('[data-runs-on]')).width),
          effort: Math.round(effort ? box(effort).width : 0), chip: Math.round(box(chip).width), row: row.clientWidth,
          fits: [...chip.children].every((e) => !box(e).width || box(e).right <= box(chip).right + 1) && box(chip).right <= box(row).right + 1 && row.scrollWidth <= row.clientWidth + 1
        }
      })
      check(`bar ${look} ${width}: everything fits, the name keeps room`, !!m && m.fits && (m.name >= 40 || m.row <= 360) && m.paid > 0, JSON.stringify(m))
      await shot(`bar-${look}-${width}`)
    }
  }
}

try {
  page.setDefaultTimeout(10_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.evaluate(async (theme) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', look: 'codex', theme, desktopMode: 'code' } })
  }, theme)
  await ownServer('bleeding_edge', 'Our studio server (bleeding_edge)')
  for (const [p, k] of [...(part('plan') ? [['moonshotai', KEYS.kimiPlan]] : []), ...(part('key') ? [['moonshotai', KEYS.kimiApi]] : [])]) {
    const r = await page.evaluate(([p, k]) => window.helm.brains.connectApiKey(p, k), [p, k])
    if (!r.ok) throw new Error(`connect ${p}: ${r.detail}`)
  }
  await reload()
  if (part('own')) await connection('own-deepseek', 'helm-custom/bleeding_edge')
  if (part('key')) await connection('maker-key', 'moonshotai/kimi-k3.1-pro')
  if (part('plan')) await connection('plan', 'moonshotai-plan/k3.1-pro')
  if (part('unknown') || part('refuse')) await ownServer('studio-main', 'Our studio server')
  if (part('unknown')) await connection('own-unknown', 'helm-custom/studio-main')
  if (part('refuse')) await refusal()
  // Last: it leaves another look and a narrow window behind.
  if (part('bar')) {
    refuse = false
    await ownServer('bleeding_edge', 'Our studio server (bleeding_edge)')
    await barRoom()
  }
} catch (e) {
  failed++
  console.log('FAIL ', hide(e?.stack ?? e))
  await shot('failed').catch(() => undefined)
} finally {
  console.log(`peak memory ${memoryOf(app)?.peak} MB`)
  await app.close().catch(() => undefined)
  server.close()
  server.closeAllConnections()
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failed ? `${failed} ${observe ? 'wrong' : 'failed'}` : 'all passed')
process.exit(failed && !observe ? 1 : 0)
