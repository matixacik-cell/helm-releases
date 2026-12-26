#!/usr/bin/env node
/**
 * Hidden end-to-end test of Helm's built-in skills (skills/, src/shared/starter-skills.ts) on the PACKAGED app, copied to
 * a path with spaces. Free: Pi on scripts/lib/fake-openai.mjs and the REAL Claude program (temp HOME, made-up key) on
 * scripts/lib/fake-anthropic.mjs. No login, no model, no usage.
 *
 *   npm run package && npm run e2e:starter-skills
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-starter-skills.mjs --dev
 *   --no-shots   --keep (leave the scratch folder)
 *
 * Steps: f = the files really ship; m = all ten listed (page + / menu), a personal copy hidden; s = screenshots;
 * c = Claude: list reaches it, each file read at its real path, no card on Ask for approval, a file elsewhere DOES ask;
 * p = the same on Pi; n = taste's scripts run with no Node on PATH; u = ui-ux's search.py runs with python3 from the packaged path; b = a missing program is a plain error and Python leaves the app alone; o = switched off: gone from menu and list; r = a
 * personal copy returns when Helm's is off; z = what the list costs per chat.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeAnthropic } from './lib/fake-anthropic.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const shots = !argv.includes('--no-shots')
const shotDir = join(root, 'test-output', 'screenshots', 'skills')
const SKILLS = ['taste', 'design', 'ui-ux', 'writing', 'grill-me', 'diagnosing-bugs', 'pdf', 'word', 'excel', 'powerpoint']
const MISSING_LINE = 'never install anything without asking'

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-starter-'))
const tmp = join(scratch, 'tmp')
const home = join(scratch, 'home')
mkdirSync(tmp, { recursive: true })
mkdirSync(home, { recursive: true })

// The packaged app, on a real path with spaces (a clone on APFS: no extra disk).
let exe
let packedSkills = join(root, 'skills')
if (!dev) {
  const built = join(root, 'dist', 'mac-arm64', 'Helm.app')
  if (!existsSync(join(built, 'Contents', 'MacOS', 'Helm'))) {
    console.error('No packaged app. Run `npm run package` first (or pass --dev).')
    process.exit(2)
  }
  const appDir = join(scratch, 'My Apps Folder')
  mkdirSync(appDir)
  execFileSync('cp', ['-cR', built, join(appDir, 'Helm.app')])
  exe = join(appDir, 'Helm.app', 'Contents', 'MacOS', 'Helm')
  // The app reports its real path: macOS's temp folder is behind a /var -> /private/var link.
  packedSkills = realpathSync(join(appDir, 'Helm.app', 'Contents', 'Resources', 'skills'))
}

const skillsDir = join(scratch, 'own-skills')
mkdirSync(join(skillsDir, 'taste'), { recursive: true })
writeFileSync(join(skillsDir, 'taste', 'SKILL.md'), '---\nname: design-taste-frontend\ndescription: An older copy of taste the person installed.\n---\nOld taste.\n')
mkdirSync(join(skillsDir, 'bakery-notes'), { recursive: true })
writeFileSync(join(skillsDir, 'bakery-notes', 'SKILL.md'), '---\nname: bakery-notes\ndescription: Someone’s own unrelated skill.\n---\nNotes.\n')
const outside = join(scratch, 'outside-the-skills.md')
writeFileSync(outside, 'NOT A SKILL: this file is outside the built-in folder.\n')
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')

const openai = await startFakeOpenAI({ model: 'fake-coder' })
const api = await startFakeAnthropic()
const wrapper = join(tmp, 'claude-real.sh')
writeFileSync(wrapper, `#!/bin/sh\nexport HOME='${home}' ANTHROPIC_BASE_URL='${api.url}' ANTHROPIC_API_KEY=sk-ant-local-fake CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1\nexec /opt/homebrew/bin/claude "$@" 2>>'${tmp}/claude.stderr'\n`, { mode: 0o755 })

const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: skillsDir,
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_CLAUDE_PATH: wrapper,
  HELM_CLAUDE_MODEL: 'haiku',
  TMPDIR: `${tmp}/`
})
assertSafeRun({ env, cwd: root })

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 30_000, what = 'condition') {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(100)
  }
}

function filesUnder(dir) {
  const out = []
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else out.push(relative(dir, p))
    }
  }
  walk(dir)
  return out.sort()
}
/** A plain line from the skill's body: it must come back through the AI's read tool. */
const markerOf = (name) => {
  const text = readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8')
  const body = text.slice(text.indexOf('---', 3) + 3)
  for (const l of body.split('\n')) {
    const plain = /^[A-Za-z ,.']{30,}/.exec(l.trim())
    if (plain) return plain[0]
  }
  throw new Error(`${name}: no plain line to look for`)
}
const skillFile = (name) => join(packedSkills, name, 'SKILL.md')

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}'))
const settings = () => JSON.parse(readFileSync(join(scratch, 'userData', 'settings.json'), 'utf8'))
const composer = () => page.getByLabel('Message')
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
const listen = () => page.evaluate(() => {
  window.__ev = []
  window.helm.chat.onEvent((e) => window.__ev.push(e))
})
const turnsDone = async (id) => (await events(id)).filter((e) => e.type === 'turn-done').length
async function shot(name) {
  if (!shots) return
  await sleep(500)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  mkdirSync(shotDir, { recursive: true })
  writeFileSync(join(shotDir, `${name}.png`), Buffer.from(b64, 'base64'))
  console.log(`shot: test-output/screenshots/skills/${name}.png`)
}
const openSkills = async () => {
  // Clicking the item of the page that is already open would close it.
  if (!(await page.locator('[data-skills-page]').count())) await page.locator('[data-nav-item="skills"]').click()
  await page.locator('[data-skills-page]').waitFor()
  // Extensions opens on the market; what you have is under Installed.
  if ((await page.locator('[data-skills-page]').getAttribute('data-view')) !== 'yours') await page.locator('[data-extensions-installed]').click()
  await page.locator('[data-skill-card="taste"]').waitFor()
}
const cardNames = () => page.locator('[data-skill-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-skill-card')))
async function newTask() {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
}
async function menuRows() {
  await composer().fill('/')
  await page.locator('[data-slash-menu]').waitFor()
  await sleep(500)
  const rows = await page.locator('[data-slash-row]').evaluateAll((els) => els.map((e) => e.getAttribute('data-slash-row')))
  await composer().fill('')
  return rows
}
async function pickBrain(text) {
  const item = page.locator('[role^="menuitem"]', { hasText: text }).first()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click()
    if (await item.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(500)
    return false
  }, 40_000, `${text} in the brain menu`)
  await item.click()
}
async function setAccess(label) {
  await page.locator('[aria-label^="Access:"]').first().click()
  await page.locator('[role^="menuitem"]', { hasText: label }).first().click()
}
/** New task on a brain + access; the first message starts it. Returns the chat id once the turn is over. */
async function run(brain, access, text, { waitCard = false } = {}) {
  await newTask()
  await pickBrain(brain)
  await setAccess(access)
  const before = Object.keys((await state()).chats ?? {})
  await composer().fill(text)
  await composer().press('Enter')
  const id = await waitFor(async () => Object.keys((await state()).chats ?? {}).find((c) => !before.includes(c)), 15_000, 'the new chat')
  if (!waitCard) await waitFor(async () => (await turnsDone(id)) >= 1, 90_000, `${brain} turn`)
  return id
}
const cards = async (id) => (await events(id)).filter((e) => e.type === 'approval-request')
const claudeSystems = () => api.requests.filter((r) => r.system && !r.summary).map((r) => r.system)
const piSystem = (body) => {
  const m = JSON.parse(body).messages ?? []
  return m.filter((x) => x.role === 'system' || x.role === 'developer').map((x) => (typeof x.content === 'string' ? x.content : x.content.map((p) => p.text ?? '').join(''))).join('\n')
}
const piRequests = () => openai.log.filter((l) => l.body && /chat\/completions$/.test(l.url))
const piLast = () => piRequests().at(-1)
const noteOf = (s) => {
  const i = s.indexOf("Tinihero's built-in skills.")
  if (i < 0) return ''
  return s.slice(i).split('\n\n')[0]
}

let failed
try {
  // ------------------------------------------------------------ f: the files ship
  const want = filesUnder(join(root, 'skills'))
  const have = filesUnder(packedSkills)
  record('[f] every file of skills/ is in the app, none missing or extra', want.length === have.length && want.every((f, i) => f === have[i]), `${want.length} in the repo, ${have.length} packed`)
  record('[f] all ten, their licences, the source note', ['taste/SKILL.md', 'taste/LICENSE', 'taste/scripts/gate.mjs', 'design/SKILL.md', 'design/LICENSE.txt', 'ui-ux/SKILL.md', 'ui-ux/LICENSE', 'ui-ux/scripts/search.py', 'writing/SKILL.md', 'grill-me/SKILL.md', 'grill-me/LICENSE', 'grill-me/agents/openai.yaml', 'diagnosing-bugs/SKILL.md', 'diagnosing-bugs/LICENSE', 'pdf/SKILL.md', 'pdf/LICENSE.txt', 'pdf/scripts/check_fillable_fields.py', 'word/SKILL.md', 'word/LICENSE.txt', 'word/scripts/office/validate.py', 'excel/SKILL.md', 'excel/LICENSE.txt', 'excel/scripts/recalc.py', 'powerpoint/SKILL.md', 'powerpoint/LICENSE.txt', 'powerpoint/scripts/thumbnail.py', 'SOURCES.md'].every((f) => have.includes(f)))
  record('[f] the app lives on a path with spaces', dev || skillFile('taste').includes(' '), skillFile('taste'))
  record('[f] nothing went into the asar', dev || !existsSync(join(packedSkills, '..', 'app.asar.unpacked', 'skills')))
  record('[f] the taste scripts are real files with the same bytes', readFileSync(join(packedSkills, 'taste', 'scripts', 'start.mjs')).equals(readFileSync(join(root, 'skills', 'taste', 'scripts', 'start.mjs'))))

  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await listen()
  await composer().waitFor()

  // ------------------------------------------------------------ add the fake server for Pi
  await page.getByRole('button', { name: /^Settings and more/ }).click()
  await page.getByRole('menuitem', { name: /^Settings/ }).click()
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
  await page.locator('summary[aria-label="Your own server settings"]').click()
  const row = page.locator('[data-setting="key-custom"]')
  await row.getByLabel('Server address').fill(openai.url)
  await row.getByLabel('Model name').fill('fake-coder')
  await row.getByRole('button', { name: 'Save', exact: true }).click()
  await row.getByRole('button', { name: 'Test' }).waitFor()
  await sleep(1000)
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  // ------------------------------------------------------------ m: listed, personal copy hidden
  const rows = await menuRows()
  record('[m] / menu lists all ten, /word and /grill-me included', SKILLS.every((s) => rows.includes(s)), rows.join(','))
  record('[m] / menu hides the personal copy (folder taste, name design-taste-frontend)', !rows.includes('design-taste-frontend'))
  record('[m] / menu keeps the unrelated personal skill', rows.includes('bakery-notes'))
  await openSkills()
  const groups = await page.locator('[data-skill-group]').evaluateAll((els) => els.map((e) => e.getAttribute('data-skill-group')))
  record('[m] Skills page: Tinihero skills is a group of its own, first', groups[0] === 'helm', groups.join(','))
  const helmCards = await page.locator('[data-skill-group="helm"] [data-skill-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-skill-card')))
  record('[m] the group holds all ten', JSON.stringify(helmCards) === JSON.stringify(SKILLS), helmCards.join(','))
  record('[m] the page hides the personal copy', !(await cardNames()).includes('design-taste-frontend'))

  // ------------------------------------------------------------ s: screenshots at 1440
  if (shots) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
    await sleep(400)
    const width = await page.evaluate(() => window.innerWidth)
    record('[s] the window is 1440 wide', width === 1440, String(width))
    for (const theme of ['dark', 'light']) {
      await page.evaluate(async (t) => {
        const s = await window.helm.settings.get()
        await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: t } })
      }, theme)
      await page.reload()
      await page.waitForFunction(() => !!window.helm)
      await listen()
      await openSkills()
      await sleep(500)
      await shot(`skills-page-${theme}`)
      await page.locator('[data-skill-card="taste"]').click()
      await page.locator('[data-skill-sheet="taste"]').waitFor()
      await shot(`skills-sheet-${theme}`)
      await page.keyboard.press('Escape')
      await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })
      await page.locator('[data-skill-card="grill-me"]').click()
      await page.locator('[data-skill-sheet="grill-me"]').waitFor()
      await shot(`skills-sheet-grill-me-${theme}`)
      await page.keyboard.press('Escape')
      await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })
      await page.locator('[data-skill-card="word"]').click()
      await page.locator('[data-skill-sheet="word"]').waitFor()
      await shot(`skills-sheet-word-${theme}`)
      await page.keyboard.press('Escape')
      await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })
    }
    await page.evaluate(async () => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: 'dark' } })
    })
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await listen()
  }
  await openSkills()
  await page.locator('[data-skill-card="taste"]').click()
  const sheet = (await page.locator('[data-skill-sheet="taste"]').textContent()) ?? ''
  record('[m] the sheet says the AI uses it by itself', /uses it by itself when the job fits/.test(sheet), sheet.slice(0, 120))
  record('[m] the switch wording covers the AI, not only the menu', /The AI uses it when the job fits\. Shows in the \/ menu\./.test(sheet))
  await page.keyboard.press('Escape')
  await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })
  await page.locator('[data-skill-card="grill-me"]').click()
  const grillSheet = (await page.locator('[data-skill-sheet="grill-me"]').textContent()) ?? ''
  record('[m] grill-me’s sheet says it only runs when asked, not when the job fits', /only when you ask to be questioned/.test(grillSheet) && /The AI uses it only when you ask\. Shows in the \/ menu\./.test(grillSheet) && !/when the job fits/.test(grillSheet), grillSheet.slice(0, 120))
  await page.keyboard.press('Escape')
  await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })

  // ------------------------------------------------------------ c: Claude (the real program, the fake API)
  let claudeNote = ''
  for (const access of ['Ask for approval', 'Bypass permissions']) {
    for (const name of SKILLS) {
      const id = await run('Claude', access, `read-file ${skillFile(name)}`)
      const asked = await cards(id)
      const reply = api.requests.filter((r) => r.result !== undefined).at(-1)
      const isReadOf = reply?.result?.includes(markerOf(name)) === true
      record(`[c] ${access}: Claude reads ${name} at its packaged path, with no card`, asked.length === 0 && isReadOf, isReadOf ? '' : `cards ${asked.length}, stderr: ${existsSync(join(tmp, 'claude.stderr')) ? readFileSync(join(tmp, 'claude.stderr'), 'utf8').slice(-200) : ''}; result: ${String(reply?.result).slice(0, 200)}`)
    }
    claudeNote = noteOf(claudeSystems().at(-1) ?? '')
  }
  record('[c] grill-me is on Claude’s list as ask-only', claudeNote.includes('- grill-me: only when the person asks to be questioned about a plan or to stress-test an idea.'), claudeNote)
  record('[c] Claude is told what to do when a program is missing', claudeNote.includes(MISSING_LINE), claudeNote.slice(-200))
  record('[c] Claude is told all ten, with real paths', SKILLS.every((s) => claudeNote.includes(`- ${s}:`) && claudeNote.includes(`"${skillFile(s)}"`) || dev), claudeNote)
  {
    await newTask()
    await pickBrain('Claude')
    await setAccess('Ask for approval')
    const before = Object.keys((await state()).chats ?? {})
    await composer().fill(`/plan read-file ${skillFile('design')}`)
    await composer().press('Enter')
    const id = await waitFor(async () => Object.keys((await state()).chats ?? {}).find((c) => !before.includes(c)), 15_000, 'the plan chat')
    await waitFor(async () => (await turnsDone(id)) >= 1, 60_000, 'plan turn')
    const reply = api.requests.filter((r) => r.result !== undefined).at(-1)
    record('[c] Plan mode: reading a skill brings up no card either', (await cards(id)).length === 0 && reply?.result?.includes(markerOf('design')) === true)
  }
  {
    const id = await run('Claude', 'Ask for approval', `read-file ${outside}`, { waitCard: true })
    const asked = await waitFor(async () => {
      const c = await cards(id)
      return c.length ? c : null
    }, 30_000, 'the card for a file outside')
    record('[c] counter-check: a file outside the folder DOES bring up a card', asked.length === 1, asked[0]?.title)
    await page.evaluate((req) => window.helm.chat.respond(req), { chatId: id, requestId: asked[0].requestId, allow: false })
    await waitFor(async () => (await turnsDone(id)) >= 1, 30_000, 'denied turn')
    record('[c] and refusing it means the AI did not get the file', !JSON.stringify(api.requests.at(-1)).includes('NOT A SKILL'))
  }

  // ------------------------------------------------------------ p: Pi
  let piNote = ''
  for (const access of ['Ask for approval', 'Bypass permissions']) {
    for (const name of SKILLS) {
      const id = await run('fake-coder', access, `read: ${skillFile(name)}`)
      const asked = await cards(id)
      const got = JSON.stringify(piRequests().filter((r) => JSON.parse(r.body).messages.some((m) => m.role === 'tool')).at(-1)?.body ?? '').includes(markerOf(name))
      record(`[p] ${access}: Pi reads ${name} at its packaged path, with no card`, asked.length === 0 && got, got ? '' : `cards ${asked.length}`)
    }
    piNote = noteOf(piSystem(piLast().body))
  }
  record('[p] grill-me is on Pi’s list as ask-only', piNote.includes('- grill-me: only when the person asks to be questioned about a plan or to stress-test an idea.'), piNote)
  record('[p] Pi is told what to do when a program is missing', piNote.includes(MISSING_LINE), piNote.slice(-200))
  record('[p] Pi is told all ten, with real paths', SKILLS.every((s) => piNote.includes(`- ${s}:`) && piNote.includes(`"${skillFile(s)}"`) || dev), piNote)

  // ------------------------------------------------------------ n: taste's scripts with no Node on PATH
  {
    const scrub = `PATH="$(printf %s "$PATH" | tr : '\\n' | sed -e '/homebrew/d' -e '/usr.local/d' | paste -sd: -)"`
    const script = join(packedSkills, 'taste', 'scripts', 'start.mjs')
    const line = `${scrub}; command -v node; node -p "process.versions.node + ' electron=' + process.versions.electron"; node "${script}" deal --page saas --trade bakery --history taste-history.json`
    const id = await run('fake-coder', 'Bypass permissions', `run: ${line}`)
    const out = JSON.parse(piLast().body).messages.filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n')
    const path = out.split('\n')[0] ?? ''
    record('[n] with no real Node on PATH, `node` is Tinihero’s stand-in', dev || /skills\/bin\/node$/.test(path), path)
    record('[n] it runs on Tinihero’s own Electron', /electron=\d+/.test(out), out.split('\n')[1])
    const nodeMajor = Number(/^(\d+)\./.exec(out.split('\n')[1] ?? '')?.[1])
    record('[n] and it is Node 22 or newer, as taste asks', nodeMajor >= 22, String(nodeMajor))
    record('[n] taste’s start.mjs really ran', /palette|type|deal/i.test(out.split('\n').slice(2).join('\n')) && (await events(id)).every((e) => e.type !== 'error'), out.split('\n').slice(2, 5).join(' | '))
  }

  // ------------------------------------------------------------ u: ui-ux's lookup, python3 from the app's own folder (a path with spaces)
  {
    const search = join(packedSkills, 'ui-ux', 'scripts', 'search.py')
    await run('fake-coder', 'Bypass permissions', `run: echo "pycache=$PYTHONDONTWRITEBYTECODE"; python3 "${search}" "bakery warm" --domain color -n 1 2>&1 | head -8`)
    const out = JSON.parse(piLast().body).messages.filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n')
    record('[u] ui-ux runs with Python told not to write its cache', out.includes('pycache=1'), out.slice(0, 80))
    record('[u] ui-ux search.py answers from the packaged path with spaces', dev || packedSkills.includes(' '), packedSkills)
    record('[u] it finds a palette (no network, no install)', /UI Pro Max Search Results/.test(out) && /Primary:\*\* #[0-9A-F]{6}/i.test(out), out.split('\n').slice(1, 6).join(' | '))
    const lookup = /- ui-ux: a lookup, not a main skill: .*never read all three for one task/
    record('[u] both brains hear it is a lookup, not a third design skill', lookup.test(claudeNote) && lookup.test(piNote))
  }

  // ------------------------------------------------------------ b: a missing program, in the app's own folder
  {
    const scrub = `PATH="$(printf %s "$PATH" | tr : '\\n' | sed -e '/homebrew/d' -e '/usr.local/d' | paste -sd: -)"`
    const recalc = join(packedSkills, 'excel', 'scripts', 'recalc.py')
    const hasPython = existsSync('/usr/bin/python3') && (() => {
      try {
        return /Python 3/.test(execFileSync('/usr/bin/python3', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 }))
      } catch {
        return false
      }
    })()
    await run('fake-coder', 'Bypass permissions', `run: ${scrub}; echo "pycache=$PYTHONDONTWRITEBYTECODE"; command -v soffice || echo no-soffice; node -e "require('docx')" 2>&1 | sed -n '/Cannot find module/p'; python3 "${recalc}" x.xlsx 2>&1 | tail -2; echo done`)
    const out = JSON.parse(piLast().body).messages.filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n')
    record('[b] Python is told not to write its cache', out.includes('pycache=1'), out.slice(0, 200))
    record('[b] no LibreOffice on PATH is a plain "not found"', out.includes('no-soffice'))
    record('[b] Node without the docx package: a plain "cannot find module" the AI can read', /Cannot find module 'docx'/.test(out), out.slice(0, 300))
    if (hasPython) record('[b] a Python package missing: a plain error the AI can read', /No module named/.test(out), out.slice(-300))
    record('[b] running a script left nothing behind in the app’s folder', filesUnder(packedSkills).every((f) => !f.includes('__pycache__')) && filesUnder(packedSkills).length === have.length, `${filesUnder(packedSkills).length} files`)
  }

  // ------------------------------------------------------------ o: switched off
  await openSkills()
  await page.locator('[data-skill-card="writing"]').click()
  await page.locator('[data-skill-sheet="writing"]').waitFor()
  await page.locator('[data-skill-sheet]').getByRole('switch', { name: 'Enable /writing' }).click()
  await sleep(1800)
  record('[o] the switch saves Tinihero’s own name', settings().commands.disabledSkills.includes('helm:writing'), settings().commands.disabledSkills.join(','))
  const offSheet = (await page.locator('[data-skill-sheet="writing"]').textContent()) ?? ''
  record('[o] the sheet says the AI will not use it', /The AI will not use it\. Hidden from the \/ menu\./.test(offSheet))
  await page.keyboard.press('Escape')
  await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })
  record('[o] its card still shows, marked off', (await page.locator('[data-skill-card="writing"]').getAttribute('data-enabled')) === 'false')
  await newTask()
  const rowsOff = await menuRows()
  record('[o] writing left the / menu, the others stayed', !rowsOff.includes('writing') && rowsOff.includes('taste') && rowsOff.includes('design'), rowsOff.join(','))
  await run('Claude', 'Bypass permissions', 'hello')
  const cOff = noteOf(claudeSystems().at(-1) ?? '')
  record('[o] Claude’s list no longer has writing', !!cOff && !cOff.includes('- writing:') && cOff.includes('- taste:'), cOff)
  await run('fake-coder', 'Bypass permissions', 'hello')
  const pOff = noteOf(piSystem(piLast().body))
  record('[o] Pi’s list no longer has writing', !!pOff && !pOff.includes('- writing:') && pOff.includes('- taste:'), pOff)

  // ------------------------------------------------------------ r: the personal copy comes back
  await openSkills()
  await page.locator('[data-skill-card="taste"]').click()
  await page.locator('[data-skill-sheet="taste"]').waitFor()
  await page.locator('[data-skill-sheet]').getByRole('switch', { name: 'Enable /taste' }).click()
  await sleep(1800)
  await page.keyboard.press('Escape')
  await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })
  record('[r] with Tinihero’s taste off, the personal copy is back on the page', (await cardNames()).includes('design-taste-frontend'))
  await newTask()
  const rowsBack = await menuRows()
  record('[r] and in the / menu; Tinihero’s taste is gone from it', rowsBack.includes('design-taste-frontend') && !rowsBack.includes('taste'), rowsBack.join(','))
  await openSkills()
  await page.locator('[data-skill-card="taste"]').click()
  await page.locator('[data-skill-sheet="taste"]').waitFor()
  await page.locator('[data-skill-sheet]').getByRole('switch', { name: 'Enable /taste' }).click()
  await sleep(1800)
  await page.keyboard.press('Escape')
  await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })
  record('[r] switched back on, it hides again', !(await cardNames()).includes('design-taste-frontend'))

  // ------------------------------------------------------------ z: what the list costs
  const onClaude = claudeSystems().find((s) => noteOf(s).includes('- writing:'))
  const onPi = piRequests().map((r) => piSystem(r.body)).find((s) => noteOf(s).includes('- writing:'))
  for (const name of SKILLS) {
    await openSkills()
    const card = page.locator(`[data-skill-card="${name}"]`)
    if ((await card.getAttribute('data-enabled')) === 'false') continue
    await card.click()
    await page.locator(`[data-skill-sheet="${name}"]`).waitFor()
    await page.locator('[data-skill-sheet]').getByRole('switch', { name: `Enable /${name}` }).click()
    await sleep(1800)
    await page.keyboard.press('Escape')
    await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })
  }
  await run('Claude', 'Bypass permissions', 'hello')
  const offClaude = claudeSystems().at(-1)
  await run('fake-coder', 'Bypass permissions', 'hello')
  const offPi = piSystem(piLast().body)
  record('[z] all off: no list at all', !noteOf(offClaude ?? '') && !noteOf(offPi), '')
  const note = noteOf(onClaude ?? '')
  const shipped = (dir) => note.replaceAll(packedSkills, dir)
  const size = (s) => `${s.length} chars, about ${Math.ceil(s.length / 4)} tokens`
  console.log(`\nCOST this run (long temp path): Claude ${size(note)}; Pi ${size(noteOf(onPi ?? ''))}`)
  console.log(`COST installed Mac: ${size(shipped('/Applications/Helm.app/Contents/Resources/skills'))}`)
  console.log(`COST installed Windows: ${size(shipped('C:\\Users\\Someone Name\\AppData\\Local\\Programs\\Helm\\resources\\skills'))}`)
  console.log(`COST system prompt on vs off: Claude +${(onClaude ?? '').length - (offClaude ?? '').length} chars, Pi +${(onPi ?? '').length - offPi.length} chars`)
  console.log(`SIZE skills folder: ${(want.reduce((a, f) => a + statSync(join(root, 'skills', f)).size, 0) / 1024 / 1024).toFixed(1)} MB in ${want.length} files`)
} catch (err) {
  failed = err
  console.error(`FAILED: ${err instanceof Error ? err.stack : err}`)
} finally {
  await app.close().catch(() => undefined)
  openai.close()
  api.close()
  if (!keep) rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
  else console.log(`kept: ${scratch}`)
}
const bad = results.filter((r) => !r.pass)
console.log(`\n${results.length - bad.length}/${results.length} passed`)
if (failed || bad.length) process.exit(1)
