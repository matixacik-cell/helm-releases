#!/usr/bin/env node
/**
 * Hidden end-to-end test of the Repo Wiki, through the free API-key path:
 * Pi + "Other (OpenAI-compatible)" against the local fake OpenAI server
 * (scripts/lib/fake-openai.mjs). No real key, no cost, no Claude usage.
 *
 *   npm run build && node scripts/e2e-wiki.mjs --dev      (out/)
 *   npm run package && node scripts/e2e-wiki.mjs          (dist/mac-arm64/Helm.app)
 *   --only=g,v,s,c,u,x,p,k   --shots=<dir>   --keep (leave the scratch folder)
 *
 *   g  Generate: the overview shows the brain + estimate, live progress, every page written
 *      by Pi through the fake model, markdown under <HELM_HOME>/Wiki/<id>/pages, no secret sent
 *   v  the tree and a page: plain part + "For builders", a table, a cited file that reveals in Finder
 *   s  search finds pages by title and by text
 *   c  "Ask about this page": a new task in the workspace with the page attached; the answer cites it
 *   u  Update now after a commit: only the pages citing the changed file (+ Recent changes)
 *   x  Auto Export: <project>/.helm/wiki, nothing else in the project
 *   p  Regenerate this page
 *   k  Citation: the wiki becomes a knowledge base attached to the workspace; a new task there
 *      runs knowledge_search (helm-knowledge), finds a wiki page and shows it as a citation chip
 *
 * Never on screen, never a sound (HELM_HIDDEN=1). Scratch profile, scratch ~/Helm, scratch repo.
 * Pi is Helm's bundled copy (on Helm Helper: no Dock icon); `--homebrew-pi` uses /opt/homebrew/bin/pi.
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
const isWin = process.platform === 'win32'
const executablePath = dev ? undefined : arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error(`No app at ${executablePath}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}
mkdirSync(shotDir, { recursive: true })

// ------------------------------------------------------------- scratch world
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'helm-e2e-wiki-')))
const helmHome = join(scratch, 'Tinihero-Home')
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const SECRET = 'sk_live_wiki_e2e_never_send_this'
const repo = join(scratch, 'harbor-bakery')
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' }
const git = (...a) => execFileSync('git', a, { cwd: repo, env: gitEnv, encoding: 'utf8' })
const put = (files) => {
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true })
    writeFileSync(join(repo, p), body)
  }
}
mkdirSync(repo)
git('init', '-q', '-b', 'main')
put({
  'README.md': '# Harbor Lights Bakery\nThe website of a small bakery by the harbor.\n',
  'package.json': '{"name":"harbor-bakery","scripts":{"dev":"vite","build":"vite build"}}\n',
  '.gitignore': 'node_modules\ndist\n',
  '.env': `STRIPE_SECRET_KEY=${SECRET}\n`,
  'src/main.ts': "import { renderMenu } from './menu'\nrenderMenu(document.body)\n",
  'src/menu.ts': "export const MENU = ['sourdough', 'croissant']\nexport function renderMenu(el: HTMLElement) { el.textContent = MENU.join(', ') }\n",
  'src/orders/api.ts': 'export async function placeOrder(item: string) { return fetch(`/api/orders?item=${item}`) }\n',
  'src/orders/types.ts': 'export interface Order { item: string; qty: number }\n',
  'server/index.ts': "import { createServer } from 'node:http'\ncreateServer((req, res) => res.end('ok')).listen(3000)\n",
  'server/routes.ts': "export const routes = ['/api/orders']\n",
  'node_modules/vite/index.js': 'module.exports = {}\n'
})
git('add', '-A')
git('commit', '-q', '-m', 'first version of the bakery site')

const fake = await startFakeOpenAI({ model: 'fake-coder', keepBodies: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: helmHome,
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_TEST_FOLDER: repo,
  HELM_CLAUDE_MODEL: 'haiku',
  HELM_UPDATE_DELAY_MS: '600000'
})
// This test must never spend Claude usage: Claude is a stub that cannot start.
const noClaude = join(scratch, isWin ? 'no-claude.cmd' : 'no-claude')
writeFileSync(noClaude, isWin ? '@exit /b 1\r\n' : '#!/bin/sh\nexit 1\n', { mode: 0o755 })
env.HELM_CLAUDE_PATH = noClaude
// The bundled Pi (on Helm Helper, no Dock icon). `--homebrew-pi` uses /opt/homebrew/bin/pi instead.
if (argv.includes('--homebrew-pi') && existsSync('/opt/homebrew/bin/pi')) env.HELM_PI_PATH = '/opt/homebrew/bin/pi'

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 240)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
await page.reload()
await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => {
  window.__ev = []
  window.helm.chat.onEvent((e) => window.__ev.push(e))
})
const composer = () => page.getByLabel('Message')
await composer().waitFor()
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
const chatIds = () => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}').chats ?? {}))
const wikiState = () => page.evaluate((d) => window.helm.wiki.get(d), repo)
const pagesDir = () => {
  const base = join(helmHome, 'Wiki')
  const id = existsSync(base) ? readdirSync(base)[0] : undefined
  return id ? join(base, id, 'pages') : ''
}
async function until(fn, ms = 180_000, step = 400) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(step)
  }
}
async function shot(name) {
  await sleep(700)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `wiki-e2e-${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
/** The real way in: the workspace's menu > Repo Wiki (helm-ux's sidebar + feature registry). */
async function openWiki() {
  await page.locator('[data-workspace="harbor-bakery"]').first().click({ button: 'right' })
  await page.locator('[role^="menuitem"]', { hasText: 'Repo Wiki' }).first().click()
  await page.locator('[data-feature-page="wiki"]').waitFor()
}
const selectRow = async (id) => {
  await page.locator(`[data-wiki-row="${id}"]`).click()
  await page.locator(id === 'overview-root' ? '[data-wiki-overview]' : `[data-wiki-page="${id}"]`).waitFor()
}

try {
  // ---- setup: the fake server as "Other (OpenAI-compatible)", the workspace, the brain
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
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
  await page.keyboard.press(isWin ? 'Control+o' : 'Meta+o')
  await page.locator('[data-workspace="harbor-bakery"]').first().waitFor()
  let picked = false
  for (let i = 0; i < 5 && !picked; i++) {
    await page.locator('[aria-label^="Brain:"]').click()
    await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click()
    await sleep(400)
    picked = /fake-coder/.test((await page.locator('[aria-label^="Brain:"]').getAttribute('aria-label')) ?? '')
  }
  if (!picked) throw new Error(`could not pick the fake-coder brain: ${await page.locator('[aria-label^="Brain:"]').getAttribute('aria-label')}`)

  // ---- (g) generate
  if (want('g') || want('v') || want('s') || want('c') || want('u') || want('x') || want('p') || want('k')) {
    await openWiki()
    await page.locator('[data-wiki-overview]').waitFor()
    const empty = (await page.locator('[data-wiki-tree]').textContent()) ?? ''
    record('g', 'the empty wiki says it has not been generated', /Repo Wiki has not been generated/.test(empty) && /Not generated/.test(empty))
    const brainValue = await page.locator('[data-select="Wiki brain"]').getAttribute('data-value')
    const card = (await page.locator('[data-wiki-card="main"]').textContent()) ?? ''
    await until(async () => /pages from \d+ files/.test((await page.locator('[data-wiki-card="main"]').textContent()) ?? ''), 15_000)
    const est = (await page.locator('[data-wiki-card="main"]').textContent()) ?? ''
    record('g', 'the overview shows the brain (DeepSeek path) and a size estimate', brainValue === 'deepseek' && /fake-coder/.test(card) && /\d+ pages from \d+ files · about \d+k tokens/.test(est), est.match(/\d+ pages from[^~]*~\d+ min/)?.[0] ?? card.slice(0, 200))
    await shot('empty')
    if (brainValue !== 'deepseek') throw new Error(`the wiki would be written by ${brainValue}, not the fake model: stopping`)
    await page.locator('[data-wiki-generate]').click()
    const sawProgress = await until(async () => (await page.locator('[data-wiki-progress]').count()) > 0, 20_000, 100)
    if (sawProgress) await shot('generating')
    record('g', 'live progress with a Stop button while it writes', !!sawProgress)
    const done = await until(async () => {
      const s = await wikiState()
      return !s.run && s.wiki && s.wiki.pages.length > 0 ? s : null
    }, 240_000)
    const pages = done?.wiki?.pages ?? []
    record('g', 'every planned page is written', pages.length >= 6 && pages.every((p) => p.status === 'done'), pages.map((p) => `${p.id}:${p.status}${p.error ? `(${p.error})` : ''}`).join(' '))
    const dirP = pagesDir()
    const files = dirP && existsSync(dirP) ? readdirSync(dirP) : []
    const overviewMd = files.includes('overview.md') ? readFileSync(join(dirP, 'overview.md'), 'utf8') : ''
    record('g', 'pages are markdown files under <HELM_HOME>/Wiki/<id>/pages', files.length === pages.length && /wiki-fake-page/.test(overviewMd), `${files.length} files`)
    const wikiReqs = fake.log.filter((l) => l.body?.includes('HELM REPO WIKI PAGE'))
    record('g', 'the pages were written by Pi through the fake model (free path)', wikiReqs.length >= pages.length, `${wikiReqs.length} requests`)
    record('g', 'no secret from .env and no node_modules file reached the model', !fake.log.some((l) => l.body?.includes(SECRET) || l.body?.includes('node_modules/vite')))
    await page.locator('[data-wiki-status="generated"]').waitFor({ timeout: 10_000 }).catch(() => undefined)
    record('g', 'the tree says Generated', (await page.locator('[data-wiki-status="generated"]').count()) === 1)
    await shot('overview')
  }

  // ---- (v) the tree and one page
  if (want('v')) {
    const rows = await page.locator('[data-wiki-row]').count()
    record('v', 'the tree lists the overview and every page', rows >= 7, `${rows} rows`)
    await selectRow('overview')
    const art = page.locator('[data-wiki-page="overview"]')
    await art.locator('table').waitFor({ timeout: 10_000 }).catch(() => undefined)
    const text = (await art.textContent()) ?? ''
    record('v', 'a page shows its plain part, For builders and a table', /in plain words/.test(text) && /For builders/.test(text) && (await art.locator('table').count()) === 1)
    const cite = art.locator('[data-wiki-cite]').first()
    const citePath = await cite.getAttribute('data-wiki-cite').catch(() => null)
    await cite.click()
    const revealed = await until(() => app.evaluate(() => globalThis.__helmTest.testSink.revealed.slice()).then((r) => (r.length ? r : null)), 5000)
    record('v', 'a cited file opens in Finder / Explorer (recorded in hidden mode)', !!citePath && !!revealed && revealed.some((p) => p.endsWith(citePath.replace(/\//g, isWin ? '\\' : '/'))), `${citePath} -> ${revealed?.at(-1)}`)
    await shot('page')
  }

  // ---- (s) search
  if (want('s')) {
    const search = page.getByLabel('Search Wiki pages')
    await search.fill('glossary')
    const byTitle = await until(async () => /Glossary/.test((await page.locator('[data-wiki-results]').textContent().catch(() => '')) ?? ''), 5000, 150)
    await search.fill('wiki-fake-page')
    const byText = await until(async () => (await page.locator('[data-wiki-results] [data-wiki-row]').count()) >= 3, 5000, 150)
    record('s', 'search finds pages by title and by text', !!byTitle && !!byText)
    await shot('search')
    await search.fill('')
  }

  // ---- (c) ask about this page -> a chat that cites it
  if (want('c')) {
    await selectRow('overview')
    const before = await chatIds()
    await page.locator('[data-wiki-ask]').click()
    await composer().waitFor()
    const typed = (await until(async () => (await composer().inputValue()) || null, 5000, 100)) ?? ''
    await until(async () => /overview\.md/.test((await page.locator('main').textContent()) ?? ''), 5000, 100)
    const tiles = (await page.locator('main').textContent()) ?? ''
    record('c', 'Ask about this page opens a new task with the page attached', /Repo Wiki page “Overview”/.test(typed) && /overview\.md/.test(tiles), typed)
    await composer().press('End')
    await composer().pressSequentially('what is this project?')
    await composer().press('Enter')
    const id = await until(async () => (await chatIds()).find((c) => !before.includes(c)) ?? null, 15_000, 200)
    const turn = id ? await until(async () => (await events(id)).find((e) => e.type === 'turn-done'), 120_000) : null
    const answer = id ? (await events(id)).filter((e) => e.type === 'message-done').map((e) => e.text).join('\n') : ''
    const chatDir = id
      ? await page.evaluate((cid) => {
          const st = JSON.parse(localStorage.getItem('helm.state.v1'))
          const c = st.chats[cid]
          return c.dir ?? st.projects.find((p) => p.id === c.projectId)?.path ?? null
        }, id)
      : null
    record('c', 'the chat runs in the workspace and answers from the wiki page', !!turn && /From the Repo Wiki: Overview/.test(answer) && chatDir === repo, `${answer.slice(0, 100)} | dir=${chatDir}`)
    await shot('ask')
  }

  // ---- (u) Update now after a commit
  if (want('u')) {
    await openWiki()
    await page.locator('[data-wiki-overview]').waitFor()
    const st = await wikiState()
    const citing = st.wiki.pages.filter((p) => p.cites.includes('src/menu.ts')).map((p) => p.title)
    const all = st.wiki.pages.length
    put({ 'src/menu.ts': "export const MENU = ['sourdough', 'croissant', 'rye']\nexport function renderMenu(el: HTMLElement) { el.textContent = MENU.join(', ') }\n" })
    git('commit', '-qam', 'add rye bread')
    const before = fake.log.length
    const r = await page.evaluate((d) => window.helm.wiki.update(d), repo)
    const titles = fake.log.slice(before).filter((l) => l.body?.includes('HELM REPO WIKI PAGE')).map((l) => /Page: (.+?)\n/.exec(l.body)?.[1])
    const expected = [...new Set([...citing, 'Recent changes'])].sort()
    record('u', 'only the pages citing the changed file are rewritten (+ Recent changes)', JSON.stringify([...r.updated].sort()) === JSON.stringify(expected) && r.updated.length < all, `updated=${JSON.stringify(r.updated)} expected=${JSON.stringify(expected)} of ${all}; asked ${titles.length}`)
    const note = await until(async () => (await page.locator('[data-wiki-note]').textContent().catch(() => '')) || null, 5000, 200)
    record('u', 'a quiet "Updated N pages" note', /^Updated \d+ pages?\./.test(note ?? ''), note ?? '')
  }

  // ---- (x) Auto Export
  if (want('x')) {
    const before = readdirSync(repo).sort()
    await page.getByRole('switch', { name: 'Auto Export' }).click()
    const out = join(repo, '.helm', 'wiki')
    const ok = await until(() => existsSync(join(out, 'index.md')), 10_000, 200)
    const after = readdirSync(repo).sort()
    const st = await wikiState()
    record('x', 'Auto Export writes <project>/.helm/wiki (and nothing else)', !!ok && JSON.stringify(after) === JSON.stringify([...before, '.helm'].sort()) && readdirSync(out).length === st.wiki.pages.filter((p) => p.status === 'done').length + 1, readdirSync(out).join(','))
    const exported = readFileSync(join(out, 'overview.md'), 'utf8')
    record('x', 'exported links point back at the project files', /\]\(\.\.\/\.\.\/[^)]+\)/.test(exported))
    await page.getByRole('switch', { name: 'Auto Export' }).click()
  }

  // ---- (p) Regenerate this page
  if (want('p')) {
    await selectRow('glossary')
    const t0 = (await wikiState()).wiki.pages.find((p) => p.id === 'glossary').updatedAt
    await page.locator('[data-wiki-regenerate-page]').click()
    const st = await until(async () => {
      const s = await wikiState()
      const g = s.wiki.pages.find((p) => p.id === 'glossary')
      return !s.run && g.status === 'done' && g.updatedAt > t0 ? s : null
    }, 90_000)
    record('p', 'Regenerate this page rewrites just that page', !!st && /Page rewritten/.test(st.lastNote ?? ''), st?.lastNote ?? '')
  }

  // ---- (k) Citation -> a real knowledge base -> knowledge_search in a chat
  if (want('k')) {
    const st = await wikiState()
    const baseId = `wiki-${st.wiki.id}`
    const bases = await page.evaluate(() => window.helm.knowledge.list())
    const base = bases.find((b) => b.id === baseId)
    const donePages = st.wiki.pages.filter((p) => p.status === 'done').length
    record('k', 'with Citation on the wiki is a knowledge base attached to the workspace', !!base && base.sources.length === donePages && base.workspaces.includes(repo) && st.indexed === true, base ? `${base.name}: ${base.sources.length} sources, workspaces=${JSON.stringify(base.workspaces)}, indexed=${st.indexed}` : JSON.stringify(bases.map((b) => b.id)))
    // A new task in the workspace: its brain gets the knowledge tools because the base is attached there.
    const before = await chatIds()
    await page.locator('[data-workspace="harbor-bakery"]').first().hover()
    await page.getByRole('button', { name: 'New task in harbor-bakery' }).click()
    await composer().waitFor()
    for (let i = 0; i < 5 && !/fake-coder/.test((await page.locator('[aria-label^="Brain:"]').getAttribute('aria-label')) ?? ''); i++) {
      await page.locator('[aria-label^="Brain:"]').click()
      await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click()
      await sleep(400)
    }
    await composer().fill('search knowledge explains Overview in plain words')
    await composer().press('Enter')
    const id = await until(async () => (await chatIds()).find((c) => !before.includes(c)) ?? null, 15_000, 200)
    const turn = id ? await until(async () => (await events(id)).find((e) => e.type === 'turn-done'), 120_000) : null
    const evs = id ? await events(id) : []
    const answer = evs.filter((e) => e.type === 'message-done').map((e) => e.text).join('\n')
    const tool = evs.find((e) => e.type === 'tool-start')
    record('k', 'the chat ran knowledge_search and found the wiki page', !!turn && /helm-knowledge search/.test(tool?.detail ?? '') && /Repo Wiki: harbor-bakery\/files\/overview\.md/.test(answer) && /wiki-fake-page/.test(answer), `${tool?.detail ?? tool?.title} | ${answer.slice(0, 160)}`)
    const cited = evs.find((e) => e.type === 'knowledge-sources')
    record('k', 'the answer cites the wiki page (knowledge-sources event + Sources chip)', !!cited?.sources.some((x) => x.title === 'Overview' && x.baseId === baseId) && (await page.locator('[data-citation="Overview"]').waitFor({ timeout: 10_000 }).then(() => true, () => false)), JSON.stringify(cited?.sources?.map((x) => `${x.baseId}:${x.title}`)))
    await shot('cite')
    // Citation off: the base goes away again.
    await openWiki()
    await page.getByRole('switch', { name: 'Citation' }).first().click()
    const gone = await until(async () => !(await page.evaluate(() => window.helm.knowledge.list())).some((b) => b.id === baseId), 10_000, 200)
    record('k', 'turning Citation off removes the knowledge base', !!gone)
  }
} catch (err) {
  record('!', 'unexpected error', false, err instanceof Error ? err.stack : String(err))
  await shot('error').catch(() => undefined)
} finally {
  const passed = results.filter((r) => r.pass).length
  console.log(`\n${passed}/${results.length} passed`)
  await app.close().catch(() => undefined)
  fake.close()
  await sleep(500)
  if (!keep) rmSync(scratch, { recursive: true, force: true })
  else console.log(`scratch kept: ${scratch}`)
  process.exitCode = passed === results.length && results.length > 0 ? 0 : 1
}
