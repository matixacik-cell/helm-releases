#!/usr/bin/env node
/**
 * The welcome of a new install on the real app: hidden, muted, free. Stand-ins sign in (Codex, Claude Code, Kimi) and
 * a small Ollama answers on this computer; everything lives in a scratch HOME.
 *   p  the pages: name, dark and light, what is found by itself, the x, a login, an own server, a found key, the first Hero, the look around
 *   c  "Set up with Tinihero" with nothing connected: a failed login, the first AI takes over, a pasted key, closed in
 *      the middle, a login the maker refuses later, the Hero last and skipped
 *   a  the same chat with an AI connected from the start
 *   k  keys and models on this computer: a pasted key, a found key by one click, and an Ollama model answers
 *   t  dark and light change at once: every painted frame is one or the other, on page 1 and in Settings
 *   e  someone who already uses the app sees none of it
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-welcome.mjs --dev
 *     --only=p,c,a,k,t,e  --theme=light  --size=1440x900  --shots=<dir>
 *     --record=<file.mp4>  only the film: 60 frames a second, needs ffmpeg
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const has = (name) => process.argv.includes(`--${name}`)
const arg = (name, or) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? or
const exe = has('dev') ? undefined : arg('exe', join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm'))
const theme = arg('theme', 'dark'), record = arg('record'), shots = arg('shots'), only = arg('only', 'p,c,a,k,t,e').split(',')
const [width, height] = arg('size', '1440x900').split('x').map(Number)
if (shots) mkdirSync(shots, { recursive: true })
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail && !pass ? `  -- ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const FOUND_KEY = 'sk-zz-test-found-key-000011112222'

/** Every maker's server at once, for the keys. */
const maker = await startFakeOpenAI({ keepBodies: true, models: [{ id: 'deepseek-flash' }, { id: 'fakelab/tiny-coder:free', name: 'FakeLab: Tiny Coder (free)', pricing: { prompt: '0', completion: '0' }, context_length: 65536, created: 10 }] })
/** Ollama's list, without Ollama; its chats go to the same stand-in. */
const ollama = createServer((req, res) => {
  if (req.url.startsWith('/v1/')) return void res.writeHead(307, { location: new URL(req.url, maker.url).href }).end()
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(req.url === '/api/tags' ? { models: [{ name: 'llama4:8b' }] } : { capabilities: ['completion', 'tools'] }))
})
await new Promise((r) => ollama.listen(0, '127.0.0.1', r))

/** A computer: what is signed in on it, and the app on it (started again with `open`). */
async function computer(id, { signedIn = [], runsOllama = false, key = false, onboarded = false, loginMs = 900, makers = false } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), `helm-e2e-welcome-${id}-`))
  const at = (...p) => join(scratch, ...p)
  for (const d of ['userData', 'home/.claude', 'tmp', 'codex-home', 'kimi-home']) mkdirSync(at(d), { recursive: true })
  writeFileSync(at('helm.env'), '')
  writeFileSync(at('tmp/fake-claude-login'), 'browser')
  writeFileSync(at('userData/settings.json'), JSON.stringify({ profile: { name: onboarded ? 'Amy' : '', onboarded }, appearance: { theme } }))
  if (signedIn.includes('chatgpt')) writeFileSync(at('codex-home/fake-auth.json'), JSON.stringify({ email: 'amy@example.com', plan: 'plus' }))
  if (signedIn.includes('claude')) writeFileSync(at('home/.claude/fake-login.json'), '{}')
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/_API_KEY$|_AUTH_TOKEN$|^DEEPSEEK_GATE|^ELECTRON_/.test(k)) delete env[k]
  Object.assign(env, {
    HOME: at('home'), TMPDIR: at('tmp'), HELM_HIDDEN: '1', HELM_SCALE: arg('scale', record ? '1' : '2'), HELM_FORCE_ONBOARDING: '1',
    HELM_USER_DATA: at('userData'), HELM_ENV_FILE: at('helm.env'), HELM_CHATS_DIR: at('Chats'), HELM_HOME: at('Tinihero-Home'),
    HELM_SKILLS_DIR: at('skills'), HELM_WORKTREES_DIR: at('worktrees'), HELM_CHATGPT_APPS: '',
    HELM_CLAUDE_PATH: join(root, 'scripts/lib/fake-claude.mjs'), HELM_GEMINI_PATH: at('no-agy'), HELM_COPILOT_PATH: at('no-copilot'),
    HELM_CODEX_PATH: join(root, 'scripts/lib/fake-codex.mjs'), CODEX_HOME: at('codex-home'), HELM_FAKE_CODEX_LOGIN_MS: String(loginMs),
    HELM_KIMI_PATH: join(root, 'scripts/lib/fake-kimi.mjs'), KIMI_CODE_HOME: at('kimi-home'), HELM_FAKE_ACP_LOGIN: 'fail', HELM_FAKE_ACP_LOGIN_MS: '500',
    ...(runsOllama ? { HELM_OLLAMA_URL: `http://127.0.0.1:${ollama.address().port}` } : {}), ...(key ? { DEEPSEEK_API_KEY: FOUND_KEY } : {}),
    ...(makers ? { HELM_API_KEY_MODELS_FIXTURE: new URL(maker.url).origin, HELM_OPENROUTER_URL: maker.url } : {}),
    HELM_TEST_LAYOUT: 'codex', HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000'
  })
  const pc = {
    at, app: null, page: null,
    async open() {
      pc.app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000, frameRate: record || id === 't' ? 60 : 30 })
      pc.page = await pc.app.firstWindow()
      pc.page.setDefaultTimeout(12_000)
      await pc.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
      await pc.page.waitForFunction(() => !!window.helm)
      // A person sits in front of it.
      await (await pc.page.context().newCDPSession(pc.page)).send('Emulation.setFocusEmulationEnabled', { enabled: true })
      return pc.page
    },
    close: () => pc.app.close().catch(() => undefined),
    heroes: () => { try { return JSON.parse(readFileSync(at('userData/dots.json'), 'utf8')).dots } catch { return [] } },
    holds: (text) => readdirSync(at('userData'), { recursive: true }).map((f) => at('userData', String(f))).filter((f) => statSync(f, { throwIfNoEntry: false })?.isFile() && readFileSync(f).includes(text)),
    shot: async (name) => {
      if (!shots) return
      await sleep(350)
      const png = await pc.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(shots, `${name}-${theme}-${width}.png`), Buffer.from(png, 'base64'))
    },
    async end() {
      await pc.close()
      rmSync(scratch, { recursive: true, force: true })
    }
  }
  return pc
}
const fits = (page) => page.evaluate(() => { const b = document.querySelector('[data-welcome-body]'); return !!b && b.scrollHeight <= b.clientHeight + 1 })
const source = (page, id) => page.locator(`[data-source="${id}"]`)
const connected = (page, id) => source(page, id).locator('[data-source-connected]').waitFor()
const none = async (page) => (await page.locator('[data-first-run], [data-show-around]').count()) === 0
async function lookAround(page, pc, name) {
  const seen = []
  for (;;) {
    await page.waitForSelector('[data-show-around]')
    await sleep(700)
    const id = await page.getAttribute('[data-show-around]', 'data-show-around')
    seen.push(id)
    check(`[${name}] the look around at "${id}" is inside the window`, await page.evaluate(() => { const r = document.querySelector('[data-show-around-words]').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight }))
    await pc.shot(`${name}-around-${id}`)
    const last = (await page.innerText('[data-show-around-next]')) === 'Done'
    await page.locator('[data-show-around-next]').click()
    if (last) break
    await page.waitForFunction((was) => document.querySelector('[data-show-around]')?.dataset.showAround !== was, id)
  }
  await page.waitForSelector('[data-show-around]', { state: 'detached' })
  return seen.join()
}
/** Every file in the folders that belong to the person and to the AI programs, with its content. */
const theirs = (pc) => Object.fromEntries(['home', 'codex-home', 'kimi-home'].flatMap((d) => readdirSync(pc.at(d), { recursive: true }).map((f) => join(d, String(f))))
  // The system's own folders; `projects` is where the Claude program itself writes down its chats.
  .filter((f) => !/^home\/(Library|\.cache|\.local|\.claude\/projects)(\/|$)/.test(f) && statSync(pc.at(f)).isFile()).map((f) => [f, readFileSync(pc.at(f)).toString('base64')]))
async function run(id, options, steps) {
  if (!only.includes(id) || record) return
  const pc = await computer(id, options)
  try {
    const before = theirs(pc)
    await steps(await pc.open(), pc)
    // Only a login the person started may add its own file.
    const after = theirs(pc)
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((f) => before[f] !== after[f] && !(options.logsIn ?? []).includes(f))
    check(`[${id}] no login and no file of the person was touched`, changed.length === 0, changed.join())
  } catch (e) {
    check(`[${id}] ran to the end`, false, e instanceof Error ? e.message : e)
    await pc.shot(`${id}-stuck`).catch(() => undefined)
  } finally { await pc.end() }
}

await run('p', { signedIn: ['claude'], logsIn: ['codex-home/fake-auth.json'], runsOllama: true, key: true }, async (page, pc) => {
  await page.waitForSelector('[data-onboarding="start"]')
  const field = page.locator('[data-welcome-name]')
  await page.locator('[data-welcome-pencil]').click()
  check('[p] the pencil starts typing', await field.evaluate((e) => e === document.activeElement))
  await field.fill('Morgan')
  await page.locator('[data-welcome-theme="light"]').click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  await page.locator(`[data-welcome-theme="${theme}"]`).click()
  await page.waitForFunction((t) => (document.documentElement.dataset.theme === 'light') === (t === 'light'), theme)
  check('[p] page 1 fits, and shows no Hero', await fits(page) && !/hero(?!\b.*tinihero)/i.test((await page.innerText('[data-welcome-body]')).replace(/tinihero/gi, '')))
  await sleep(400)
  await pc.shot('p1-start')
  await field.focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-onboarding="connect"]')
  await connected(page, 'claude')
  await connected(page, 'ollama')
  await source(page, 'chatgpt').getByRole('button', { name: 'Log in' }).waitFor()
  check('[p] what is on this computer connects by itself', true)
  check('[p] a found key is only offered', /Key found/.test(await source(page, 'key:deepseek').innerText()) && !(await page.innerText('body')).includes(FOUND_KEY.slice(0, 14)))
  check('[p] page 2 fits', await fits(page))
  await pc.shot('p2-connect')
  await source(page, 'chatgpt').getByRole('button', { name: 'Log in' }).click()
  await source(page, 'chatgpt').locator('[data-login-page]').waitFor()
  await pc.shot('p2-login')
  await connected(page, 'chatgpt')
  for (const id of ['claude', 'chatgpt', 'ollama']) {
    await source(page, id).getByRole('button', { name: /^Stop using/ }).click()
    await source(page, id).locator('[data-source-connected]').waitFor({ state: 'detached' })
  }
  check('[p] the x signs nobody out', existsSync(pc.at('codex-home/fake-auth.json')) && existsSync(pc.at('home/.claude/fake-login.json')))
  await sleep(1600)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await sleep(2500)
  check('[p] the next look does not bring them back by itself', await page.locator('[data-source-connected]').count() === 0, await page.innerText('[data-welcome-body]'))
  await page.locator('[data-welcome-more]').click()
  await page.locator('[data-welcome-more-list]').waitFor()
  await source(page, 'any').waitFor()
  await source(page, 'server').waitFor()
  await pc.shot('p2-more')
  const own = source(page, 'server')
  await own.getByRole('button', { name: 'Add' }).click()
  await own.getByLabel('Server address').fill('http://127.0.0.1:9/v1')
  await own.getByLabel('Model name').fill('fake-coder')
  await own.getByRole('button', { name: 'Connect' }).click()
  await own.getByRole('alert').waitFor()
  check('[p] a server that does not answer is not kept', JSON.parse(readFileSync(pc.at('userData/settings.json'), 'utf8')).brains?.custom == null)
  await own.getByLabel('Server address').fill(maker.url)
  await own.getByLabel('Model name').fill('deepseek-flash')
  await own.getByRole('button', { name: 'Connect' }).click()
  await connected(page, 'server')
  await own.getByRole('button', { name: /^Stop using/ }).click()
  await own.getByRole('button', { name: 'Add' }).waitFor()
  await source(page, 'ollama').getByRole('button', { name: 'Use it' }).click()
  await connected(page, 'ollama')
  await page.locator('[data-welcome-back]').click()
  await source(page, 'chatgpt').getByRole('button', { name: 'Use it' }).click()
  await connected(page, 'chatgpt')
  await page.reload()
  await page.waitForSelector('[data-onboarding="connect"]')
  check('[p] a reload stays on this page', true)
  await connected(page, 'chatgpt')
  await page.locator('[data-welcome-next]').click()
  await page.waitForSelector('[data-onboarding="hero"]')
  await page.locator('[data-hero-name]').fill('Pip')
  await sleep(300)
  check('[p] page 3 fits', await fits(page))
  await pc.shot('p3-hero')
  await page.locator('[data-welcome-place="own"]').click()
  await page.locator('[data-hero-computer="start"]').waitFor()
  const ways = await page.locator('[data-hero-computer-way]').count()
  check('[p] its own computer: two cards, or the form at once, never a choice of one', ways === (await page.evaluate(async () => (await window.helm.heroComputer.state()).canRent) ? 2 : 0) && await fits(page), ways)
  if (ways) {
    await pc.shot('p3-choice')
    await page.locator('[data-hero-computer-way="own"]').click()
  }
  await page.locator('[data-hero-computer-address]').waitFor()
  await sleep(500)
  check('[p] the form fits', await fits(page))
  await pc.shot('p3-own')
  await page.locator('[data-hero-computer-here]').click()
  await page.locator('[data-welcome-place="own"]').click()
  await page.locator('[data-welcome-back]').click()
  check('[p] nothing was made before the end', pc.heroes().length === 0)
  await page.locator('[data-welcome-next]').dblclick()
  check('[p] the look around: the message box, then the model', await lookAround(page, pc, 'p4') === 'task,model')
  const made = pc.heroes()
  check('[p] one Hero, with its name, colour and model', made.length === 1 && made[0].name === 'Pip' && made[0].look.color === 'orange' && /^(chatgpt|ollama)\//.test(made[0].model), JSON.stringify(made))
  const onNewChat = async () => await page.locator('[data-dot-chat], [data-dot-composer]').count() === 0 && await page.locator('[data-composer]').count() === 1
  check('[p] the app opens on a new chat, not on Heroes', await onNewChat())
  check('[p] the found key was never used and never saved', pc.holds(FOUND_KEY).length === 0, pc.holds(FOUND_KEY).join())
  await page.reload()
  await sleep(1200)
  check('[p] the welcome never comes back', await none(page) && pc.heroes().length === 1)
  // Closed on the Heroes page: the next start is on a chat again.
  await page.evaluate(async () => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', desktopMode: 'dots' } })
  })
  await pc.close()
  page = await pc.open()
  await page.locator('[data-composer]').first().waitFor()
  check('[p] the next start is on a chat too', await onNewChat())
})

await run('c', { logsIn: ['home/.claude/fake-login.json', 'codex-home/fake-auth.json'] }, async (page, pc) => {
  await page.waitForSelector('[data-onboarding="start"]')
  await page.locator('[data-welcome-name]').fill('Morgan')
  await page.locator('[data-welcome-next]').click()
  await source(page, 'claude').getByRole('button', { name: 'Log in' }).waitFor()
  check('[c] with nothing connected the button says "Set up later"', await page.innerText('[data-welcome-next]') === 'Set up later')
  await page.locator('[data-setup-chat-open]').click()
  await page.locator('[data-setup-answer="kimi"]').waitFor()
  await sleep(500)
  check('[c] it says that no AI is there, and there is no message box', (await page.innerText('body')).includes('No AI is connected yet, so these are ready-made questions.') && await page.locator('[data-composer]').count() === 0)
  await pc.shot('c1-nothing')
  await page.locator('[data-setup-by-hand] button').click()
  await page.waitForSelector('[data-onboarding="connect"]')
  await page.locator('[data-setup-chat-open]').click()
  await page.locator('[data-setup-answer="kimi"]').click()
  await source(page, 'kimi').getByRole('button', { name: 'Log in' }).click()
  await source(page, 'kimi').getByRole('button', { name: 'Try again' }).waitFor()
  check('[c] a failed login says so in plain words', /did not finish/.test(await source(page, 'kimi').innerText()), await source(page, 'kimi').innerText())
  await pc.shot('c2-failed')
  await page.locator('[data-setup-answer="else"]').click()
  await page.locator('[data-setup-answer="claude"]').click()
  await pc.shot('c3-claude')

  await pc.close()
  page = await pc.open()
  await source(page, 'claude').getByRole('button', { name: 'Log in' }).click()
  check('[c] closed in the middle: the chat goes on where it was', (await page.innerText('body')).includes('Which one do you use?'))
  await page.locator('[data-setup-answer="done"]').waitFor()
  await page.locator('[data-composer]').first().waitFor()
  check('[c] the first AI takes over', (await page.innerText('body')).includes('Claude is connected. It answers from here.'))
  const box = page.locator('[data-composer] textarea').first()
  await box.fill('My key is sk-zz-test-pasted-000011112222333344445555')
  await page.keyboard.press('Enter')
  await page.locator('[data-key-field]').waitFor()
  await sleep(500)
  check('[c] a pasted key is not sent and not kept', await box.inputValue() === '' && pc.holds('zz-test-pasted').length === 0, pc.holds('zz-test-pasted').join())
  await pc.shot('c4-key')
  await box.fill('I pay for ChatGPT too. I want to make websites.')
  await page.keyboard.press('Enter')
  await source(page, 'chatgpt').getByRole('button', { name: 'Log in' }).waitFor()
  const log = existsSync(pc.at('tmp/helm-fake-claude.jsonl')) ? readFileSync(pc.at('tmp/helm-fake-claude.jsonl'), 'utf8') : ''
  check('[c] the AI answers, and what they named has its button', true)
  await pc.shot('c5-named')
  await source(page, 'chatgpt').getByRole('button', { name: 'Log in' }).click()
  await page.getByText('ChatGPT is connected.').waitFor()
  check('[c] the chat’s own knowledge never shows', !(await page.innerText('body')).includes('[Set-up chat]') && !log.includes('zz-test-pasted'))

  // The maker cancels the login; the program still says it is logged in.
  writeFileSync(pc.at('tmp/fake-claude-refused'), '')
  await box.fill('And now?')
  await page.keyboard.press('Enter')
  await page.getByText('Claude needs you to log in again.').first().waitFor()
  await pc.shot('c6-refused')
  await page.locator('[data-login-again]').click()
  await page.getByText('Hello from the fake Claude.').nth(1).waitFor()
  await page.locator('[data-setup-answer="done"]').waitFor()
  check('[c] a refused login: one button logs in again and the message goes out', !existsSync(pc.at('tmp/fake-claude-refused')))

  await page.locator('[data-setup-answer="done"]').click()
  await page.waitForSelector('[data-onboarding="hero"]')
  await pc.shot('c7-hero')
  await page.locator('[data-welcome-skip]').click()
  check('[c] the look around: the message box, then the model', await lookAround(page, pc, 'c8') === 'task,model')
  check('[c] "Not now" makes no Hero', pc.heroes().length === 0)
  await page.reload()
  await sleep(1200)
  check('[c] it never comes back', await none(page))
})

await run('a', { signedIn: ['chatgpt'], key: true }, async (page, pc) => {
  await page.waitForSelector('[data-onboarding="start"]')
  await page.locator('[data-welcome-name]').fill('Morgan')
  await page.locator('[data-welcome-next]').click()
  await connected(page, 'chatgpt')
  await page.locator('[data-setup-chat-open]').click()
  await page.locator('[data-composer]').first().waitFor()
  await sleep(500)
  const text = await page.innerText('body')
  check('[a] it knows what was found', text.includes('Hi Morgan. ChatGPT is connected.') && text.includes('I also found a DeepSeek key.'), text.slice(0, 600))
  check('[a] the key is only offered', /Key found/.test(await source(page, 'key:deepseek').innerText()))
  await pc.shot('a1-connected')
  await page.locator('[data-composer] textarea').first().fill('Hello')
  await page.keyboard.press('Enter')
  await page.locator('[data-setup-answer="done"]').waitFor({ state: 'detached' })
  await page.locator('[data-setup-answer="done"]').waitFor()
  await pc.shot('a2-answer')
})

await run('k', { runsOllama: true, key: true, makers: true }, async (page, pc) => {
  await page.waitForSelector('[data-onboarding="start"]')
  await page.locator('[data-welcome-name]').fill('Morgan')
  await page.locator('[data-welcome-next]').click()
  await connected(page, 'ollama')
  await page.locator('[data-setup-chat-open]').click()
  const box = page.locator('[data-composer] textarea').first()
  await page.waitForSelector('[data-first-run]', { state: 'detached' })
  await box.fill('Hello there')
  await page.keyboard.press('Enter')
  await page.getByText('Hello from the fake model.').first().waitFor()
  const sent = maker.log.filter((r) => /chat\/completions/.test(r.url)).map((r) => JSON.parse(r.body))
  check('[k] an Ollama model answers in the set-up chat, and knows what it is for', sent.length > 0 && sent[0].model === 'llama4:8b' && JSON.stringify(sent[0].messages).includes('[Set-up chat]'), JSON.stringify(sent.map((b) => b.model)))
  await source(page, 'key:deepseek').getByRole('button', { name: 'Use it' }).click()
  await page.getByText('DeepSeek is connected.').waitFor()
  check('[k] one click uses the found key', maker.log.some((r) => /models/.test(r.url) && r.auth === `Bearer ${FOUND_KEY}`))
  await pc.shot('k1-found-key')
  await page.evaluate(() => { const d = JSON.parse(localStorage.getItem('tinihero.setup')); localStorage.setItem('tinihero.setup', JSON.stringify({ ...d, step: 'connect' })) })
  await page.reload()
  await page.waitForSelector('[data-onboarding="connect"]')
  await connected(page, 'key:deepseek')
  await page.locator('[data-welcome-more]').click()
  const row = source(page, 'key:openrouter')
  await row.getByRole('button', { name: 'Add key' }).click()
  await row.locator('input').fill('sk-or-v1-zz-test-typed-0000')
  await pc.shot('k2-key-field')
  await page.keyboard.press('Enter')
  await connected(page, 'key:openrouter')
  check('[k] a typed key connects and is in no file in the clear', pc.holds('zz-test-typed').length === 0, pc.holds('zz-test-typed').join())
  await pc.shot('k3-all')
  await source(page, 'key:openrouter').getByRole('button', { name: /^Stop using/ }).click()
  await row.getByRole('button', { name: 'Add key' }).waitFor()
  check('[k] the x takes away a key', true)
})

/**
 * Every painted frame while the look changes, read at 60 x 40 points of the whole window: each one must be the dark
 * page or the light page, never something in between. `change` makes the changes; the window ends in the look `last`.
 */
async function atOnce(page, pc, name, last, change) {
  const look = (to) => page.waitForFunction((t) => document.documentElement.dataset.theme === t, to)
  await sleep(500)
  await pc.app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents
    const s = globalThis.__looks = { frames: [] }
    s.read = (image) => {
      const { width, height } = image.getSize(), bits = image.toBitmap(), out = []
      for (let y = 0; y < 40; y++) for (let x = 0; x < 60; x++) {
        const i = (Math.floor(((y + 0.5) * height) / 40) * width + Math.floor(((x + 0.5) * width) / 60)) * 4
        out.push(Math.round(0.114 * bits[i] + 0.587 * bits[i + 1] + 0.299 * bits[i + 2]))
      }
      return out
    }
    s.on = (_e, _r, image) => s.frames.push(s.read(image))
    return wc.capturePage().then((image) => { s.before = s.read(image); wc.on('paint', s.on) })
  })
  await change()
  await look(last)
  await sleep(700)
  const { before, after, frames } = await pc.app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents, s = globalThis.__looks
    wc.off('paint', s.on)
    return { before: s.before, after: s.read(await wc.capturePage()), frames: s.frames }
  })
  const off = (f, page) => f.filter((v, i) => Math.abs(v - page[i]) > 6).length
  // A single point may be a button under the pointer.
  const between = frames.map((f) => Math.min(off(f, before), off(f, after))).filter((n) => n > 12)
  check(`[t] ${name}: no frame between dark and light`, frames.length > 0 && between.length === 0, `${between.length} of ${frames.length} frames, points off: ${between.join(' ')}`)
}

/** On the welcome's first page, by click. */
await run('t', {}, async (page, pc) => {
  await page.waitForSelector('[data-onboarding="start"]')
  const pick = (to) => page.locator(`[data-welcome-theme="${to}"]`).click()
  const [one, two] = theme === 'light' ? ['dark', 'light'] : ['light', 'dark']
  await atOnce(page, pc, `welcome, to ${one}`, one, () => pick(one))
  await atOnce(page, pc, `welcome, to ${two}`, two, () => pick(two))
  await atOnce(page, pc, 'welcome, 11 fast clicks', one, async () => { for (let i = 0; i < 11; i++) { await pick(i % 2 ? two : one); await sleep(40) } })
  check('[t] the picked one has the frame', await page.locator('[data-welcome-theme][aria-checked="true"]').getAttribute('data-welcome-theme') === one)
})

/** In the app's settings; the system changes the look, so that no menu is in the picture. */
await run('t', { onboarded: true, signedIn: ['chatgpt'] }, async (page, pc) => {
  await page.locator('[data-composer]').first().waitFor()
  await page.keyboard.press('Meta+,')
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  await page.getByRole('button', { name: /^Theme mode/ }).click()
  await page.getByRole('menuitemradio', { name: /^System/ }).click()
  const system = (to) => page.emulateMedia({ colorScheme: to })
  await system('dark')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await atOnce(page, pc, 'settings, to light', 'light', () => system('light'))
  await atOnce(page, pc, 'settings, to dark', 'dark', () => system('dark'))
  await pc.shot('t-settings')
})

await run('e', { signedIn: ['chatgpt'], onboarded: true }, async (page) => {
  await page.locator('[data-composer]').first().waitFor()
  await sleep(800)
  check('[e] someone who already uses it sees no welcome', await none(page) && await page.evaluate(() => localStorage.getItem('tinihero.setup')) === null)
})

if (record) await film()

/** The film: the pages, one login in the chat, Not now. */
async function film() {
  const pc = await computer('film', { loginMs: 1800 })
  try {
    let page = await pc.open()
    await page.waitForSelector('[data-onboarding="start"]')
    await startRecording(pc.app)
    await page.reload()
    await page.waitForSelector('[data-onboarding="start"]')
    const click = async (sel, after = 1100) => { await page.locator(sel).first().click(); await sleep(after) }
    await sleep(1400)
    await click('[data-welcome-pencil]', 300)
    await page.keyboard.press('Meta+A')
    for (const c of 'Morgan') { await page.keyboard.type(c); await sleep(95) }
    await sleep(700)
    await click('[data-welcome-theme="light"]', 1200)
    await click('[data-welcome-theme="dark"]', 1200)
    await click('[data-welcome-next]', 2600)
    await click('[data-setup-chat-open]', 2300)
    await click('[data-setup-answer="chatgpt"]', 1300)
    await click('[data-source="chatgpt"] [data-source-connect]', 200)
    await page.locator('[data-setup-answer="done"]').waitFor()
    await sleep(2600)
    await click('[data-setup-answer="done"]', 1900)
    await click('[data-welcome-skip]', 200)
    await page.waitForSelector('[data-show-around="task"]')
    await sleep(1900)
    await click('[data-show-around-next]', 1900)
    await click('[data-show-around-next]', 1500)
    const r = await stopRecording(pc.app)
    console.log('recorded', JSON.stringify(r))
  } catch (e) {
    check('the film ran to the end', false, e instanceof Error ? e.message : e)
  } finally { await pc.end() }
}
/** Every painted frame, with its real time, straight into ffmpeg (no pictures on disk). */
function startRecording(app) {
  return app.evaluate(({ BrowserWindow }, [file, w, h]) => {
    const { spawn } = process.getBuiltinModule('node:child_process')
    const wc = BrowserWindow.getAllWindows()[0].webContents
    const s = globalThis.__rec = { frames: 0, times: [], last: null, ff: spawn('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${w}x${h}`, '-r', '60', '-i', '-', '-an', '-c:v', 'h264_videotoolbox', '-b:v', '40M', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file], { stdio: ['pipe', 'ignore', 'inherit'] }) }
    wc.on('paint', (_e, _r, image) => {
      const size = image.getSize()
      if (size.width !== w || size.height !== h) return
      const bits = image.toBitmap()
      // It starts with the app's first frame after the reload (the empty page in between is white).
      if (!s.reloaded) { s.reloaded = bits[0] > 200; return }
      if (!s.last && bits[0] > 200) return
      if (!s.last) s.start = performance.now()
      s.last = bits
      s.times.push(performance.now())
    })
    // One picture every 1/60 s of real time: the newest one, again when nothing changed.
    s.start = performance.now()
    const pump = () => {
      if (s.stopped) return
      const due = Math.floor((performance.now() - s.start) * 0.06)
      while (s.last && s.frames <= due) { s.ff.stdin.write(s.last); s.frames++ }
      s.timer = setTimeout(pump, 4)
    }
    pump()
  }, [record, width, height])
}
function stopRecording(app) {
  return app.evaluate(async () => {
    const s = globalThis.__rec
    s.stopped = true
    s.ff.stdin.end()
    await new Promise((r) => s.ff.once('close', r))
    const gaps = s.times.slice(1).map((t, i) => t - s.times[i])
    // Movement = frames that follow each other for at least 200 ms; its speed in frames a second.
    const moves = []
    let from = 0
    gaps.concat(Infinity).forEach((g, i) => {
      if (g <= 40) return
      const ms = s.times[i] - s.times[from]
      if (ms >= 200) moves.push(`${((s.times[from] - s.start) / 1000).toFixed(1)}s:${Math.round((i - from) / ms * 1000)}fps(${Math.round(Math.max(...gaps.slice(from, i)))}ms)`)
      from = i + 1
    })
    return { seconds: s.frames / 60, painted: s.times.length, moves: moves.join(' ') }
  })
}
ollama.close()
await maker.close?.()
console.log(failed ? `${failed} failed` : 'All good')
process.exit(failed ? 1 : 0)
