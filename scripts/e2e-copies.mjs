#!/usr/bin/env node
/**
 * Hidden end-to-end test of Own copy on the REAL app, on the FREE path:
 * bundled Pi against the fake OpenAI server, a scratch git project, scratch everything.
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-copies.mjs
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-copies.mjs --dev
 *   --theme=light  --no-shots  --keep
 *
 *   l  a Local chat edits a.txt in the project
 *   c  an Own-copy chat edits the same a.txt in its copy: no collision; the brain ran in the copy
 *   s  the chip locks, the header shows the branch, the terminal and a second dev server use the copy
 *   b  a second copy edits b.txt: preview, Bring back, clean; the Local chat's edit is still there
 *   f  a real conflict on a.txt: explained, "Let Helm fix it" (scripted brain), then a clean Bring back
 *   a  auto-clean at 16: the oldest brought-back copy goes; the copy with unbrought work stays
 *   p  Settings > Copies lists them; Remove asks first when work was not brought back
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const noShots = argv.includes('--no-shots')
const keep = argv.includes('--keep')
const theme = arg('theme') === 'light' ? 'light' : 'dark'
const shotDir = join(root, 'test-output', 'screenshots', 'copies')
mkdirSync(shotDir, { recursive: true })
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'helm-e2e-copies-')))
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const worktrees = join(scratch, 'worktrees')
const fake = await startFakeOpenAI({ model: 'fake-coder' })

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: 't@example.com' }
const sh = (cwd, ...args) => execFileSync(process.platform === 'win32' ? 'git' : '/usr/bin/git', args, { cwd, env: gitEnv, encoding: 'utf8' })
const project = join(scratch, 'bakery')
mkdirSync(project)
sh(project, 'init', '-q', '-b', 'main')
writeFileSync(join(project, 'a.txt'), 'one\ntwo\nthree\n')
writeFileSync(join(project, 'b.txt'), 'bee\n')
writeFileSync(join(project, 'index.html'), '<!doctype html><title>Bakery</title><h1>Bakery</h1>\n')
sh(project, 'add', '-A')
sh(project, 'commit', '-q', '-m', 'init')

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
  HELM_WORKTREES_DIR: worktrees,
  HELM_UPDATE_DELAY_MS: '600000'
})

assertSafeRun({ env, cwd: root })

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
let step = 'start'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

async function shot(name) {
  if (noShots) return
  await sleep(450)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `e2e-${name}-${theme}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
const composer = () => page.getByLabel('Message')
const chats = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? '{}').chats ?? {})
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
async function waitFor(fn, ms = 60_000, what = 'condition') {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(200)
  }
}
// Git for Windows writes CRLF line ends by default.
const read = (...p) => readFileSync(join(...p), 'utf8').replaceAll('\r\n', '\n')
const newTask = async () => {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  await page.locator('[data-copy-chip]').waitFor()
}
/** Send and wait for this message's turn to end. Returns the chat id. */
async function say(text, known) {
  const before = Object.keys(await chats())
  const done = known ? (await events(known)).filter((e) => e.type === 'turn-done').length : 0
  await composer().fill(text)
  await composer().press('Enter')
  const id = known ?? (await waitFor(async () => Object.keys(await chats()).find((k) => !before.includes(k)), 30_000, 'new chat'))
  await waitFor(async () => (await events(id)).filter((e) => e.type === 'turn-done').length > done, 90_000, `turn of ${text.slice(0, 30)}`)
  await waitFor(async () => !(await chats())[id]?.running, 15_000, 'not running')
  return id
}
const run = (cmds) => `FAKE COMMANDS: ${JSON.stringify(cmds)}`
const lastOutputs = async (id) => (await page.locator(`[data-chat-id="${id}"]`).textContent()) ?? ''
/** A folder as the AI's shell prints it. Git Bash writes C:\t\x as /c/t/x or /tmp/x, so only the part inside the temp folder counts there. */
const inShell = (dir) => (process.platform === 'win32' ? relative(dirname(scratch), dir).replaceAll('\\', '/') : dir)
const copyOf = async (id) => (await chats())[id]?.copy
const openChat = (id) => page.locator(`[data-chat-row="${id}"]`).first().click()
const card = () => page.locator('[data-copy-card]')

let failedSetup = false
try {
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.evaluate(
    ({ path, theme }) => {
      const s = JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}')
      s.projects = [{ id: 'p_bakery', name: 'bakery', path, color: '#5ba4f7' }]
      s.activeProjectId = 'p_bakery'
      s.chats = s.chats ?? {}
      localStorage.setItem('helm.state.v1', JSON.stringify(s))
      return window.helm.settings.get().then((x) => window.helm.settings.save({ ...x, appearance: { ...x.appearance, theme } }))
    },
    { path: project, theme }
  )
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await composer().waitFor()

  step = 'settings: the fake model'
  await page.getByRole('button', { name: /^Settings and more/ }).click()
  await page.getByRole('menuitem', { name: /^Settings/ }).click()
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
  await page.locator('summary[aria-label="Your own server settings"]').click()
  const row = page.locator('[data-setting="key-custom"]')
  await row.getByLabel('Server address').fill(fake.url)
  await row.getByLabel('Model name').fill('fake-coder')
  await row.getByRole('button', { name: 'Save', exact: true }).click()
  await row.getByRole('button', { name: 'Check' }).waitFor()
  await sleep(800)
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  const fakeItem = page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click()
    await page.locator('[role="tab"][data-provider="custom"]').click({ timeout: 2_000 }).catch(() => undefined)
    if (await fakeItem.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(400)
    return false
  }, 30_000, 'fake-coder in the menu')
  await fakeItem.click()

  // ------------------------------------------------------------ l: Local
  step = 'l: local chat'
  await page.locator('[data-copy-chip="local"]').waitFor()
  await shot('new-local')
  const local = await say(run(["printf 'from the local chat\\n' > a.txt; pwd"]))
  record('l: a Local chat works in the project folder', read(project, 'a.txt') === 'from the local chat\n' && (await lastOutputs(local)).includes(inShell(project)))
  record('l: a Local chat has no copy and no header branch', !(await copyOf(local)) && (await page.locator('[data-branch-chip]').count()) === 0)
  record('l: the chip is locked once started', (await page.locator('[data-copy-chip="local"][data-locked]').count()) === 1)

  // ------------------------------------------------------------ c: Own copy, same file
  step = 'c: own copy chat'
  await newTask()
  await page.locator('[data-copy-chip]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'Own copy' }).first().click()
  await page.locator('[data-copy-chip="own"]').waitFor()
  await shot('new-own-copy')
  const owner = await say(run(["printf 'from the copy\\n' > a.txt; pwd"]))
  const c1 = await copyOf(owner)
  record('c: the chat got a copy on a helm/chat branch under HELM_WORKTREES_DIR', !!c1 && c1.branch.startsWith('helm/chat/') && c1.cwd.startsWith(worktrees), JSON.stringify(c1))
  record('c: the brain ran inside the copy', c1 && (await lastOutputs(owner)).includes(inShell(c1.cwd)))
  record('c: same file, no collision: the project keeps the Local edit', read(project, 'a.txt') === 'from the local chat\n')
  record('c: the copy has its own edit', c1 && read(c1.cwd, 'a.txt') === 'from the copy\n')
  record('c: the user\'s branches: main is still checked out', sh(project, 'symbolic-ref', '--short', 'HEAD').trim() === 'main')
  const changes = (await events(owner)).filter((e) => e.type === 'changes')
  record('c: save points work in the copy', changes.length === 1 && changes[0].saved === true && changes[0].files[0]?.path === 'a.txt', JSON.stringify(changes[0]?.files))

  // ------------------------------------------------------------ s: the rest of the chat follows the copy
  step = 's: chat chrome'
  record('s: the chip is locked on Own copy', (await page.locator('[data-copy-chip="own"][data-locked]').count()) === 1)
  record('s: the header shows the branch', (await page.locator('[data-branch-chip]').textContent())?.includes(c1.branch))
  await card().waitFor()
  await shot('own-copy-chat')
  await page.getByRole('button', { name: /^Show terminal/ }).click()
  const inCopy = await waitFor(() => page.locator(`[title=${JSON.stringify(c1.cwd)}]`).count(), 20_000, 'terminal tab in the copy').then(Boolean, () => false)
  record('s: the terminal opens in the copy', inCopy)
  await page.getByRole('button', { name: /^Hide terminal/ }).first().click({ timeout: 5_000 }).catch(() => page.keyboard.press('ControlOrMeta+j'))
  const [a, b] = await page.evaluate(async ({ one, two }) => {
    const sites = window.helm.sites
    await sites.list({ dirs: [one, two] })
    return [await sites.start({ dir: one }), await sites.start({ dir: two })]
  }, { one: project, two: c1.cwd })
  record('s: a dev server in the copy runs next to the project, on another port', !!a.port && !!b.port && a.port !== b.port, `${a.port} vs ${b.port}`)
  await page.evaluate(async ({ one, two }) => {
    await window.helm.sites.stop(one)
    await window.helm.sites.stop(two)
  }, { one: project, two: c1.cwd })

  // ------------------------------------------------------------ b: bring back, clean
  step = 'b: second copy'
  await newTask()
  await page.locator('[data-copy-chip]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'Own copy' }).first().click()
  const second = await say(run(["printf 'bee from the copy\\n' > b.txt; printf 'new\\n' > new.txt"]))
  const c2 = await copyOf(second)
  record('b: nothing reaches the project before Bring back', read(project, 'b.txt') === 'bee\n' && !existsSync(join(project, 'new.txt')))
  await card().waitFor()
  await page.locator('[data-copy-bring]').click()
  await page.locator('[data-copy-preview]').waitFor()
  const previewText = await page.locator('[data-copy-preview]').textContent()
  record('b: the preview lists the files', previewText?.includes('b.txt') && previewText.includes('new.txt'), previewText)
  await shot('bring-back-preview')
  const headBefore = sh(project, 'rev-parse', 'HEAD').trim()
  await page.locator('[data-copy-confirm]').click()
  await page.locator('[data-copy-state="done"]').waitFor()
  record('b: Bring back merged into main', read(project, 'b.txt') === 'bee from the copy\n' && read(project, 'new.txt') === 'new\n')
  record('b: a merge commit on the user\'s current branch', sh(project, 'symbolic-ref', '--short', 'HEAD').trim() === 'main' && sh(project, 'log', '-1', '--format=%P').trim().split(' ').length === 2)
  record('b: the Local chat’s unsaved edit is untouched', read(project, 'a.txt') === 'from the local chat\n')
  record('b: a backup ref was kept', sh(project, 'for-each-ref', '--format=%(objectname)', 'refs/helm/copies/').includes(headBefore))
  await shot('brought-back')

  // ------------------------------------------------------------ f: a conflict, then Let Helm fix it
  step = 'f: conflict'
  sh(project, 'add', 'a.txt')
  sh(project, 'commit', '-q', '-m', 'the Local chat’s edit, committed')
  await openChat(owner)
  await page.locator(`[data-chat-id="${owner}"]`).waitFor()
  await card().waitFor()
  await page.locator('[data-copy-bring]').click()
  await page.locator('[data-copy-problem="conflict"]').waitFor()
  const explained = await page.locator('[data-copy-problem="conflict"]').textContent()
  record('f: the conflict is explained in plain words', /changed the same lines/.test(explained ?? '') && explained.includes('a.txt') && /both versions are safe/.test(explained), explained)
  record('f: nothing was written', read(project, 'a.txt') === 'from the local chat\n' && read(c1.cwd, 'a.txt') === 'from the copy\n')
  await shot('conflict')
  const turns = (await events(owner)).filter((e) => e.type === 'turn-done').length
  await page.locator('[data-copy-fix]').click()
  await waitFor(async () => (await events(owner)).filter((e) => e.type === 'turn-done').length > turns, 60_000, 'fix turn')
  await waitFor(async () => !(await chats())[owner]?.running, 15_000, 'not running')
  await page.locator('[data-copy-state="waiting"]').waitFor()
  record('f: the user\'s project was never touched by the fix', read(project, 'a.txt') === 'from the local chat\n')
  record('f: the card says it is fixed', (await card().textContent())?.includes('Conflict fixed'), await card().textContent())
  await shot('conflict-fixed')
  await page.locator('[data-copy-bring]').click()
  await page.locator('[data-copy-confirm]').click()
  await page.locator('[data-copy-state="done"]').waitFor()
  record('f: Bring back after the fix is clean', read(project, 'a.txt') === 'fixed by helm\n' && !read(project, 'a.txt').includes('<<<<'), read(project, 'a.txt'))

  // ------------------------------------------------------------ a: auto-clean at 16
  step = 'a: auto-clean'
  const made = await page.evaluate(async ({ dir }) => {
    const out = []
    for (let i = 0; i < 13; i++) out.push(await window.helm.copies.create({ chatId: `filler${i}`, dir, title: `Filler ${i}` }))
    return out
  }, { dir: project })
  writeFileSync(join(made[0].cwd, 'unbrought.txt'), 'work not brought back\n')
  let list = await page.evaluate(() => window.helm.copies.list())
  record('a: 15 copies before the limit', list.length === 15, list.length)
  const oldestDone = list.filter((c) => c.status === 'brought-back').sort((x, y) => (x.broughtBackAt ?? 0) - (y.broughtBackAt ?? 0))[0]
  await page.evaluate(({ dir }) => window.helm.copies.create({ chatId: 'filler-last', dir, title: 'One too many' }), { dir: project })
  list = await page.evaluate(() => window.helm.copies.list())
  record('a: at 16 one went, back to 15', list.length === 15, list.length)
  record('a: the oldest brought-back copy went', !!oldestDone && !list.some((c) => c.id === oldestDone.id) && !existsSync(oldestDone.cwd))
  record('a: the copy with work not brought back stayed', list.some((c) => c.id === made[0].id && c.status === 'not-yet') && existsSync(join(made[0].cwd, 'unbrought.txt')))

  // ------------------------------------------------------------ p: Settings > Copies
  step = 'p: settings'
  await page.getByRole('button', { name: /^Settings and more/ }).click()
  await page.getByRole('menuitem', { name: /^Settings/ }).click()
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Copies', exact: true }).click()
  await page.locator('[data-settings-page="Copies"] [data-copy-status]').first().waitFor()
  const rows = await page.locator('[data-settings-page="Copies"] [data-copy-status]').count()
  record('p: Settings > Copies lists every copy', rows === 15, rows)
  await sleep(600)
  await shot('settings')
  await page.locator(`[data-copy-remove="${made[0].id}"]`).click()
  await page.locator('[data-copy-remove-yes]').waitFor()
  record('p: Remove asks first when work was not brought back', existsSync(made[0].cwd))
  await shot('settings-confirm')
  await page.locator('[data-copy-remove-yes]').click()
  await waitFor(() => page.evaluate((id) => window.helm.copies.list().then((l) => !l.some((c) => c.id === id)), made[0].id), 10_000, 'copy removed')
  record('p: after the user says so the copy goes, with a backup ref of its files', !existsSync(made[0].cwd) && sh(project, 'for-each-ref', '--format=%(refname)', `refs/helm/copies/${made[0].id}/`).includes('files-'))
  const brs = sh(project, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean)
  record('p: only helm/chat branches come and go; the user\'s main is there', brs.includes('main') && brs.every((x) => x === 'main' || x.startsWith('helm/chat/')), brs.length)
} catch (err) {
  failedSetup = true
  record('no crash', false, `at "${step}": ${err?.stack ?? String(err)}`)
} finally {
  await app.close().catch(() => undefined)
  fake.close()
  if (!keep) rmSync(scratch, { recursive: true, force: true })
  else console.log(`kept: ${scratch}`)
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed${failedSetup ? ' (stopped early)' : ''}`)
process.exit(failed.length ? 1 : 0)
