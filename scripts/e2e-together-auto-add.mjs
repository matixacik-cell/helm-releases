#!/usr/bin/env node
/**
 * "A share code gets you added on GitHub" end to end, hidden, free, on two real Helms: fake realtime
 * (scripts/lib/fake-realtime.mjs) + a fake private GitHub (fake-github.mjs + fake-gh.mjs). Never github.com, never a real account.
 *
 *   npm run package && node scripts/e2e-together-auto-add.mjs        (--dev after npm run build; --no-shots; --keep)
 *
 *   g  a friend with gh: a private project joins from a code, added with push, invite accepted, no click on the owner's side
 *   n  a friend without gh: asked for a name once, the invite page is what would open, the join carries on by itself once accepted
 *   b  a badly formed name never reaches gh
 *   x  a code over 24 hours old: a new person refused, someone already on it gets back, someone still invited gets back
 *   c  New code: 24 fresh hours, the old code stops adding, the old short code still answers
 *   f  every failure is one plain sentence
 *   s  stop sharing: nobody new, nobody removed
 */
import './lib/forget-dist-on-exit.mjs'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeGithub } from './lib/fake-github.mjs'
import { startFakeRealtime } from './lib/fake-realtime.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const keep = argv.includes('--keep')
const exe = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (exe && !existsSync(exe)) (console.error(`No app at ${exe}.`), process.exit(2))
const shotDir = join(root, 'test-output', 'screenshots', 'together')
mkdirSync(shotDir, { recursive: true })

const out = mkdtempSync(join(tmpdir(), 'helm-e2e-auto-add-'))
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 30_000, what = 'condition') {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(120)
  }
}
const results = []
const record = (step, name, pass, detail = '') => {
  results.push(pass)
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 240)}` : ''}`)
}

// ------------------------------------------------------------- the fake GitHub, and the owner's repo on it
const stateFile = join(out, 'github-state.json')
const state = () => JSON.parse(readFileSync(stateFile, 'utf8'))
const writeState = (patch) => writeFileSync(stateFile, JSON.stringify({ ...state(), ...patch }, null, 1))
writeFileSync(stateFile, JSON.stringify({ owner: 'morgan', collaborators: ['morgan'], invitations: [], log: [], ownerMode: 'ok', noSuchUsers: ['ghost'] }, null, 1))
const ghDir = join(out, 'gh-world')
mkdirSync(ghDir)
const repos = join(ghDir, 'repos')
const bare = join(repos, 'morgan', 'site.git')
mkdirSync(bare, { recursive: true })
git(bare, 'init', '-q', '--bare', '-b', 'main')
git(bare, 'config', 'http.receivepack', 'true')
const repo = join(out, 'morgan', 'site')
mkdirSync(repo, { recursive: true })
git(repo, 'init', '-q', '-b', 'main')
git(repo, 'config', 'user.name', 'Morgan')
git(repo, 'config', 'user.email', 'morgan@example.com')
writeFileSync(join(repo, 'index.html'), '<h1>Hi</h1>\n')
git(repo, 'add', '-A')
git(repo, 'commit', '-q', '-m', 'first')
git(repo, 'push', '-q', bare, 'main')
const github = await startFakeGithub({ root: repos, stateFile })
git(repo, 'remote', 'add', 'origin', 'https://github.com/morgan/site')

const fakeGh = join(out, 'gh')
copyFileSync(join(root, 'scripts', 'lib', 'fake-gh.mjs'), fakeGh)
chmodSync(fakeGh, 0o755)

// git rewrites `remote get-url` through insteadOf; a real checkout's origin reads https://github.com/..., so report the raw one.
const gitBinDir = join(out, 'bin')
mkdirSync(gitBinDir)
const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
writeFileSync(join(gitBinDir, 'git'), `#!/bin/sh\nif [ "$1" = remote ] && [ "$2" = get-url ]; then exec "${realGit}" config --get "remote.$3.url"; fi\nexec "${realGit}" "$@"\n`)
chmodSync(join(gitBinDir, 'git'), 0o755)

const realtime = await startFakeRealtime({ key: 'anon-test' })
const empty = join(out, 'empty.env')
writeFileSync(empty, '')

async function launch(who, name, user, opts = {}) {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(HELM_|DEEPSEEK_GATE|ANTHROPIC_|OPENAI_API|ELECTRON_RUN)/.test(k)) delete env[k]
  Object.assign(env, {
    HELM_HIDDEN: '1',
    HELM_SCALE: '2',
    HELM_FAKE_ENGINE: '1',
    HELM_USER_DATA: join(out, `${who}-data`),
    HELM_ENV_FILE: empty,
    HELM_CHATS_DIR: join(out, `${who}-chats`),
    HELM_WORKTREES_DIR: join(out, `${who}-worktrees`),
    HELM_HOME: join(out, `${who}-home`),
    HELM_KNOWLEDGE_DIR: join(out, `${who}-kb`),
    HELM_SKILLS_DIR: join(out, `${who}-skills`),
    HELM_CLAUDE_DIR: join(out, `${who}-claude`),
    HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000',
    PATH: `${gitBinDir}:${process.env.PATH}`,
    HELM_GH_PATH: fakeGh,
    FAKE_GH_STATE: stateFile,
    HELM_TOGETHER_URL: realtime.url,
    HELM_TOGETHER_KEY: 'anon-test'
  })
  // The no-real-files rule: a fresh temp HOME, checked. A relaunch goes back to that same scratch home.
  const scratchHome = join(out, `${who}-scratch`)
  mkdirSync(scratchHome, { recursive: true })
  guardRun(env, { scratch: scratchHome, cwd: root })
  if (opts.home) env.HOME = opts.home
  else becomeOnGithub(env.HOME, user, { gh: true })
  const home = env.HOME
  const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: out, timeout: 90_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(40_000)
  await page.waitForFunction(() => !!window.helm?.together)
  await page.evaluate(async (n) => {
    await window.helm.onboarding.finish({ name: n, about: '' })
  }, name)
  await page.reload()
  await page.waitForFunction(() => !!window.helm?.together)
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w?.setContentSize(1440, 900)
  })
  return { app, page, home }
}

/** Who this person is on GitHub (a scratch HOME): their git identity, and gh signed in or not installed. */
function becomeOnGithub(home, user, { gh }) {
  writeFileSync(join(home, '.gitconfig'), `[url "http://127.0.0.1:${github.port}/as/${user}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = ${user}\n\temail = ${user}@example.com\n`)
  const f = join(home, '.ghuser')
  if (gh) writeFileSync(f, user)
  else rmSync(f, { force: true })
}
const joinApi = (p, code, githubUser) => p.evaluate(({ code, githubUser }) => window.helm.together.join({ code, ...(githubUser ? { githubUser } : {}) }).then((r) => ({ ok: r.workspace, code: r.code }), (e) => ({ err: e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })), { code, githubUser })
const projectsDir = join(out, 'b-home', 'Projects')
async function forget(B) {
  const list = await B.page.evaluate(() => window.helm.together.list())
  for (const p of list) await B.page.evaluate((w) => window.helm.together.leave({ workspace: w }), p.workspace)
  rmSync(projectsDir, { recursive: true, force: true })
}
const putsFor = (u) => state().log.filter((e) => e.who === 'morgan' && e.args.includes('PUT') && e.args.some((a) => a.endsWith(`/${u}`)))
const isOn = (u) => state().collaborators.includes(u)

async function setTheme(H, theme) {
  await H.page.evaluate(async (t) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: t } })
  }, theme)
  await sleep(350)
}
async function shot(H, name) {
  if (!shots) return
  for (const theme of ['dark', 'light']) {
    await setTheme(H, theme)
    const b64 = await H.app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shotDir, `auto-add-${name}-${theme}-1440x900.png`), Buffer.from(b64, 'base64'))
  }
  await setTheme(H, 'dark')
}
const openTogether = async (H) => {
  await H.page.locator('[data-nav-item="together"]').click()
  await H.page.locator('[data-page="together"]').waitFor()
}

let A = null
let B = null
let failed = false
try {
  // Fresh scratch homes for both Helms, each with its own GitHub identity.
  ;[A, B] = await Promise.all([launch('a', 'Morgan', 'morgan'), launch('b', 'Parker', 'parker')])
  const aHome = A.home
  const bHome = B.home

  const share = await A.page.evaluate((w) => window.helm.together.share({ workspace: w }), repo)
  await waitFor(() => git(bare, 'rev-parse', 'refs/heads/main'), 20_000, 'the branch on the fake GitHub')
  await openTogether(A)
  await A.page.locator('[data-shared-project="site"] [data-new-code]').waitFor()
  record('g', 'the owner’s card has New code and says how long the code adds people', /adds new people for 24/.test(await A.page.locator('[data-shared-project="site"] [data-code-window]').textContent()))

  // ------------------------------------------------------------ g: a friend with gh
  const gh1 = await joinApi(B.page, share.code)
  const put = putsFor('parker')
  record('g', 'a private project joins from the short code, no click on the owner’s side', !!gh1.ok && existsSync(join(projectsDir, 'site', 'index.html')), gh1.err ?? gh1.ok)
  record('g', 'the owner’s gh added them with push, once', put.length === 1 && put[0].args.includes('permission=push'), JSON.stringify(put[0]?.args))
  record('g', 'the friend’s gh accepted the invite', isOn('parker') && state().log.some((e) => e.who === 'parker' && e.args.includes('PATCH')))
  const note = await waitFor(() => A.page.locator('[data-together-note]').first().textContent().then((t) => t, () => ''), 8000, 'the quiet line')
  record('g', 'the owner sees one quiet line', /parker was added to site on GitHub/.test(note), note)

  // ------------------------------------------------------------ n: a friend without gh
  await forget(B)
  becomeOnGithub(bHome, 'sam', { gh: false })
  await openTogether(B)
  await B.page.locator('[data-join-open]').click()
  await B.page.locator('[data-join-sheet] textarea').fill(share.link)
  await B.page.locator('[data-join-confirm]').click()
  await B.page.locator('[data-join-github-name] input').waitFor({ timeout: 30_000 })
  record('n', 'no gh and no credential manager: asks for the name, with a signup link', (await B.page.locator('[data-join-error]').first().textContent()).includes('GitHub username') && (await B.page.locator('[data-join-signup]').count()) === 1)
  await B.page.locator('[data-join-github-name] input').fill('sam')
  await B.page.locator('[data-join-confirm]').click()
  await B.page.locator('[data-join-step*="Accept"]').waitFor({ timeout: 30_000 })
  const external = await B.app.evaluate(() => globalThis.__helmTest.testSink.external)
  record('n', 'the invite page is what would open', external.includes('https://github.com/morgan/site/invitations'), external.join(' '))
  record('n', 'the plain waiting line shows', /Click Accept on the GitHub page/.test(await B.page.locator('[data-join-busy]').textContent()))
  await shot(B, 'waiting')
  // The friend accepts on GitHub: nothing else is pressed.
  writeState({ collaborators: [...state().collaborators, 'sam'], invitations: state().invitations.filter((i) => i.invitee.login !== 'sam') })
  await B.page.locator('[data-join-sheet]').waitFor({ state: 'detached', timeout: 30_000 })
  record('n', 'the join carried on by itself once accepted', existsSync(join(projectsDir, 'site', 'index.html')))

  // ------------------------------------------------------------ b: a bad name
  await forget(B)
  becomeOnGithub(bHome, 'rosa', { gh: false })
  const bad = await joinApi(B.page, share.link, 'bad name; rm -rf /')
  record('b', 'a badly formed name: a plain line, and it never reaches gh', /does not look like a GitHub username/.test(bad.err ?? '') && !state().log.some((e) => e.args.some((a) => /rm -rf|bad name/.test(a))), bad.err)

  // ------------------------------------------------------------ x: older than 24 hours
  await A.app.close()
  A = null
  const file = join(out, 'a-data', 'together.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  saved.projects[0].codeAt = Date.now() - 25 * 3600_000
  writeFileSync(file, JSON.stringify(saved))
  A = await launch('a', 'Morgan', 'morgan', { home: aHome })
  await openTogether(A)
  await A.page.locator('[data-shared-project="site"] [data-code-window="expired"]').waitFor()
  record('x', 'the owner’s card says the code stopped adding people', true)
  await shot(A, 'new-code-expired')

  await forget(B)
  becomeOnGithub(bHome, 'dee', { gh: false })
  const dee = await joinApi(B.page, share.code, 'dee')
  record('x', 'a code over 24 hours old refuses a new person', dee.err === 'This code stopped adding new people. Ask Morgan for a new one.' && putsFor('dee').length === 0, dee.err)

  await forget(B)
  becomeOnGithub(bHome, 'parker', { gh: true })
  const parkerBack = await joinApi(B.page, share.code)
  record('x', 'someone already on the repo comes back with it', !!parkerBack.ok && putsFor('parker').length === 1, parkerBack.err ?? parkerBack.ok)

  await forget(B)
  becomeOnGithub(bHome, 'kim', { gh: true })
  writeState({ invitations: [...state().invitations, { id: 901, invitee: { login: 'kim' }, repository: { full_name: 'morgan/site' } }] })
  const kimBack = await joinApi(B.page, share.code)
  record('x', 'someone still invited comes back, and is not added a second time', !!kimBack.ok && putsFor('kim').length === 0 && isOn('kim'), kimBack.err ?? kimBack.ok)

  // ------------------------------------------------------------ c: New code
  await forget(B)
  const before = await A.page.locator('[data-shared-project="site"] [data-share-code]').getAttribute('data-share-code')
  await A.page.locator('[data-shared-project="site"] [data-new-code]').click()
  await waitFor(() => A.page.locator('[data-shared-project="site"] [data-share-code]').getAttribute('data-share-code').then((c) => c !== before), 10_000, 'a new code')
  await A.page.locator('[data-shared-project="site"] [data-code-window="fresh"]').waitFor()
  record('c', 'New code: a different code and 24 fresh hours', true)
  await sleep(600)
  await shot(A, 'new-code')
  const newShort = await A.page.evaluate(() => window.helm.together.list().then((l) => l[0].short))
  const newLink = await A.page.evaluate(() => window.helm.together.list().then((l) => l[0].code))
  becomeOnGithub(bHome, 'ned', { gh: false })
  const oldCodeNew = await joinApi(B.page, share.code, 'ned')
  record('c', 'the old short code still answers, and does not add anyone new', oldCodeNew.err === 'This code stopped adding new people. Ask Morgan for a new one.' && putsFor('ned').length === 0, oldCodeNew.err)
  await forget(B)
  becomeOnGithub(bHome, 'dee', { gh: true })
  const deeNew = await joinApi(B.page, newShort)
  record('c', 'the new code adds the person the old one refused', !!deeNew.ok && putsFor('dee').length === 1 && isOn('dee'), deeNew.err ?? deeNew.ok)

  // ------------------------------------------------------------ f: every failure, one plain sentence
  for (const [mode, sentence] of [
    ['no-gh', /command-line tool/],
    ['signed-out', /command-line tool/],
    ['no-right', /cannot add people to this GitHub project/],
    ['refused', /GitHub did not add you just now/],
    ['network', /GitHub did not add you just now/]
  ]) {
    await forget(B)
    writeState({ ownerMode: mode })
    const user = `person-${mode}`
    becomeOnGithub(bHome, user, { gh: false })
    const r = await joinApi(B.page, newLink, user)
    record('f', `${mode}: one plain sentence`, sentence.test(r.err ?? '') && !/HTTP|dial tcp|Validation/.test(r.err ?? ''), r.err)
  }
  writeState({ ownerMode: 'ok' })

  // ------------------------------------------------------------ s: stop sharing, then the owner closed
  await forget(B)
  await A.page.evaluate((w) => window.helm.together.leave({ workspace: w }), repo)
  becomeOnGithub(bHome, 'zed', { gh: false })
  const stopped = await joinApi(B.page, newLink, 'zed')
  record('s', 'stop sharing: nobody new gets in', /needs to be open to add you/.test(stopped.err ?? '') && putsFor('zed').length === 0, stopped.err)
  record('s', 'nobody is removed from GitHub', !state().log.some((e) => e.args.includes('DELETE')) && isOn('parker') && isOn('sam'))

  const sh2 = await A.page.evaluate((w) => window.helm.together.share({ workspace: w }), repo)
  await sleep(800)
  await A.app.close()
  A = null
  await forget(B)
  becomeOnGithub(bHome, 'zoe', { gh: false })
  const closed = await joinApi(B.page, sh2.link, 'zoe')
  record('f', 'the owner’s Tinihero closed', /Helm needs to be open to add you/.test(closed.err ?? ''), closed.err)
} catch (err) {
  failed = true
  console.error(`FAILED: ${err instanceof Error ? err.stack : String(err)}`)
} finally {
  await B?.app.close().catch(() => undefined)
  await A?.app.close().catch(() => undefined)
  await realtime.close?.()
  await github.close()
  if (!keep) rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
const pass = results.filter(Boolean).length
console.log(`\n${pass}/${results.length} passed`)
process.exit(failed || pass !== results.length ? 1 : 0)
