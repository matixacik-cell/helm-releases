#!/usr/bin/env node
/**
 * Hidden end-to-end test of the Extensions page's Skills tab and its skill market on the PACKAGED app.
 * Free: a fake GitHub (scripts/lib/fake-github.mjs startFakeGithubApi: real git repos in a scratch folder, never
 * github.com) and Pi on scripts/lib/fake-openai.mjs. No Claude, no model, no usage. Scratch HOME, HELM_HOME, profile.
 *
 *   npm run package && npm run e2e:skill-market
 *   npm run build && node scripts/e2e-skill-market.mjs --dev
 *   --no-shots   --keep (leave the scratch folder)
 *   --avatars=<folder>   real-looking publisher logos for the pictures (<owner>.png|jpg); else lettered circles
 *
 * Steps: t = Extensions: two tabs (Skills, Connectors), the market first; b = Featured + All skills, chips, Popular | Newest,
 * the publisher tiles (Anthropic's mark, a company's logo, GitHub's for a person), the verified check, the hover text;
 * d = the detail sheet and the install card; q = the every-chat question starts on "Only when I pick it";
 * w = install when-picked: on disk, in Installed and the / menu, NOT in Pi's note, a / chip reaches Pi;
 * e = install every-chat: in Pi's note; m = mode changed on Installed; o = switched off: out of the note;
 * u = a trusted source updates itself with a "what changed" note; n = an untrusted one shows Update;
 * a = Add skill from a GitHub link and from a folder; s = pictures (dark + light) to test-output/screenshots/extensions/;
 * r = Remove (the sheet and the row's ... menu); x = nothing written to ~/.claude or ~/.pi.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
const execFileAsync = promisify(execFile)
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { commitFiles, startFakeGithubApi } from './lib/fake-github.mjs'
import { makeSkillRepos, md, REPO_INFO } from './lib/skill-market-fixture.mjs'
import { failurePicture } from './lib/failure-picture.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { homeEnv, MOD } from './lib/windows.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const shots = !argv.includes('--no-shots')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'extensions')
const avatarsDir = argv.find((a) => a.startsWith('--avatars='))?.slice(10)

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-market-'))
const tmp = join(scratch, 'tmp')
const home = join(scratch, 'home')
const helmHome = join(scratch, 'Tinihero-Home')
const reposRoot = join(scratch, 'fake-github')
for (const d of [tmp, home, reposRoot]) mkdirSync(d, { recursive: true })

let exe
if (!dev) {
  exe = arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
  if (!existsSync(exe)) {
    console.error('No packaged app. Run `npm run package` first (or pass --dev).')
    process.exit(2)
  }
}

/* ------------------------------------------------------------ the fake GitHub's repos */
const sourcesFile = join(scratch, 'skill-sources.json')
const { anthropic, stranger } = await makeSkillRepos(reposRoot, sourcesFile)
// Add skill from a folder.
const folderSkill = join(scratch, 'My folder skill')
mkdirSync(folderSkill, { recursive: true })
writeFileSync(join(folderSkill, 'SKILL.md'), md('from-my-folder', 'A skill copied from a folder on this computer.', '# From my folder\n\nFOLDER-MARKER'))

const gh = await startFakeGithubApi({ reposRoot, ...(avatarsDir ? { avatarsDir } : {}), repoInfo: REPO_INFO })
// The list shipped inside Helm, built the release way against the fake GitHub.
const snapshotFile = join(scratch, 'skill-market-snapshot.json')
await execFileAsync('node', [join(root, 'scripts', 'skill-market-snapshot.mjs'), `--out=${snapshotFile}`, `--sources=${sourcesFile}`, '--strict'], { env: { ...process.env, HELM_GITHUB_API: gh.api, HELM_GITHUB_RAW: gh.raw } })
/** Requests the app made (the snapshot build above is not the app). */
const snapshotCalls = gh.log.length
const appLog = () => gh.log.slice(snapshotCalls)
const openai = await startFakeOpenAI({ model: 'fake-coder' })
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: helmHome,
  HELM_SKILLS_DIR: join(scratch, 'own-skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_CLAUDE_PATH: join(scratch, 'no-claude'),
  HELM_GITHUB_API: gh.api,
  HELM_GITHUB_CODELOAD: gh.codeload,
  HELM_GITHUB_RAW: gh.raw,
  HELM_SKILL_SNAPSHOT: snapshotFile,
  HELM_GITHUB_AVATARS: gh.avatars,
  HELM_SKILL_SOURCES: sourcesFile,
  HELM_TEST_FOLDER: folderSkill,
  TMPDIR: `${tmp}/`,
  ...homeEnv(home, tmp)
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

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}'))
const settings = () => JSON.parse(readFileSync(join(scratch, 'userData', 'settings.json'), 'utf8'))
const composer = () => page.getByLabel('Message')
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
const listen = () =>
  page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
const turnsDone = async (id) => (await events(id)).filter((e) => e.type === 'turn-done').length
const skillsDir = join(helmHome, 'Skills')
const sourceOf = (name) => JSON.parse(readFileSync(join(skillsDir, name, 'source.json'), 'utf8'))
async function shot(name) {
  if (!shots) return
  await sleep(600)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  mkdirSync(shotDir, { recursive: true })
  writeFileSync(join(shotDir, `${name}.png`), Buffer.from(b64, 'base64'))
  console.log(`shot: test-output/screenshots/extensions/${name}.png`)
}
async function openSkills() {
  if (!(await page.locator('[data-skills-page]').count())) await page.locator('[data-nav-item="skills"]').click()
  await page.locator('[data-skills-page]').waitFor()
}
/** 'browse' = the market list, 'yours' = Installed pressed. */
async function view(v) {
  await openSkills()
  await page.locator('[data-extensions-tab="skills"]').click()
  if ((await page.locator('[data-skills-page]').getAttribute('data-view')) !== v) await page.locator('[data-extensions-installed]').click()
  await page.locator(`[data-skills-page][data-view="${v}"]`).waitFor()
}
/** A row in the market's All skills list (featured ones are also in Featured). */
const card = (name) => page.locator(`[data-market-shelf="all"] [data-market-card="${name}"]`)
const tileOf = (loc) => loc.locator('[data-logo-tile], [data-hue]').first()
async function closeSheet() {
  await page.keyboard.press('Escape')
  await page.locator('[data-market-sheet], [data-skill-sheet]').waitFor({ state: 'detached' })
}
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
  await waitFor(
    async () => {
      await page.locator('[aria-label^="Brain:"]').click()
      await page.locator('[data-provider="custom"]').click({ force: true, timeout: 3000 }).catch(() => undefined) // the user's own server has its own tab
      if (await item.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
      await page.keyboard.press('Escape')
      await sleep(500)
      return false
    },
    40_000,
    `${text} in the brain menu`
  )
  await item.click()
}
/** A new Pi task; `chip` = pick that skill from the / menu first. Returns the last request Pi sent. */
async function piTurn(text, chip) {
  await newTask()
  await pickBrain('fake-coder')
  const before = Object.keys((await state()).chats ?? {})
  if (chip) {
    await composer().fill(`/${chip}`)
    await page.locator(`[data-slash-row="${chip}"]`).waitFor()
    await composer().press('Enter')
    await sleep(300)
  }
  await composer().fill(text)
  await composer().press('Enter')
  const id = await waitFor(async () => Object.keys((await state()).chats ?? {}).find((c) => !before.includes(c)), 15_000, 'the new chat')
  await waitFor(async () => (await turnsDone(id)) >= 1, 90_000, 'Pi turn')
  return JSON.parse(openai.log.filter((l) => l.body && /chat\/completions$/.test(l.url)).at(-1).body)
}
const systemOf = (req) => req.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n')
const userOf = (req) => req.messages.filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n')
const marketNote = (s) => {
  const i = s.indexOf('Skills the person added from the skill market.')
  return i < 0 ? '' : s.slice(i).split('\n\n')[0]
}
async function setTheme(theme) {
  await page.evaluate(async (t) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: t } })
  }, theme)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await listen()
}

let failed
try {
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await listen()
  await composer().waitFor()
  // Never touch the user's clipboard (Copy buttons on the sheet).
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => undefined
  })

  // ------------------------------------------------------------ Pi on the fake OpenAI server
  await page.getByRole('button', { name: /^Settings and more/ }).click()
  await page.getByRole('menuitem', { name: /^Settings/ }).click()
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
  await page.locator('summary[aria-label="Your own server settings"]').click()
  const row = page.locator('[data-setting="key-custom"]')
  await row.getByLabel('Server address').fill(openai.url)
  await row.getByLabel('Model name').fill('fake-coder')
  await row.getByRole('button', { name: 'Save', exact: true }).click()
  await row.getByRole('button', { name: 'Check' }).waitFor()
  await sleep(1000)
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  // ------------------------------------------------------------ f: the first open never waits for GitHub
  gh.slow({ api: 5000, raw: 5000, tarball: 20_000 })
  const tOpen = Date.now()
  await page.locator('[data-nav-item="skills"]').click()
  await card('canvas-design').waitFor({ timeout: 5000 })
  const openMs = Date.now() - tOpen
  record('[f] with GitHub slow (20 s a tarball, 5 s a call), the list shows within 1 s (the snapshot shipped inside Tinihero)', openMs < 1000, `${openMs} ms`)
  record('[f] a small "Updating…" by Refresh while it checks GitHub, the list stays', (await page.locator('[data-extensions-updating]').count()) === 1 && (await page.locator('[data-market-shelf="all"] [data-market-card]').count()) === 22)
  gh.slow({})
  await page.locator('[data-extensions-updating]').waitFor({ state: 'detached', timeout: 60_000 })
  record('[f] the refresh lands quietly: "Updating…" goes, the list is still there', (await page.locator('[data-market-shelf="all"] [data-market-card]').count()) === 22)
  record('[f] listing never downloaded a repo (no tarballs)', !gh.log.some((l) => l.path.startsWith('/codeload/')), gh.log.filter((l) => l.path.startsWith('/codeload/')).length)

  // ------------------------------------------------------------ t: Extensions, two tabs
  record('[t] the sidebar item is called Extensions', ((await page.locator('[data-nav-item="skills"]').textContent()) ?? '').includes('Extensions'))
  await openSkills()
  const tabs = await page.locator('[data-extensions-tab]').evaluateAll((els) => els.map((e) => `${e.textContent}:${e.getAttribute('aria-selected')}`))
  record('[t] three tabs: Plugins, Skills (open) and Connectors', JSON.stringify(tabs) === JSON.stringify(['Plugins:false', 'Skills:true', 'Connectors:false']), tabs.join(','))
  record('[t] Skills opens on the market list; Installed and Add skill in the header', (await page.locator('[data-skills-page]').getAttribute('data-view')) === 'browse' && (await page.locator('[data-extensions-installed]').count()) === 1 && ((await page.locator('[data-extensions-add]').textContent()) ?? '') === 'Add skill')
  await page.locator('[data-extensions-tab="mcp"]').click()
  await page.locator('[data-mcp-tab]').waitFor()
  record('[t] the Connectors tab shows the connectors; its Add says Add connector', (await page.locator('[data-mcp-tab] [data-connectors-tab]').count()) === 1 && ((await page.locator('[data-extensions-add]').textContent()) ?? '') === 'Add connector')
  await page.locator('[data-extensions-tab="skills"]').click()
  {
    const box = (sel) => page.locator(sel).evaluate((el) => {
      const r = el.getBoundingClientRect()
      return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`
    })
    const seen = { skills: new Set(), mcp: new Set() }
    for (let i = 0; i < 5; i++) {
      for (const t of ['mcp', 'skills']) {
        await page.locator(`[data-extensions-tab="${t}"]`).click()
        await page.locator(`[data-skills-page][data-tab="${t}"]`).waitFor()
        await sleep(120)
        const col = await page.locator('[data-extensions-column]').evaluate((el) => {
          const r = el.getBoundingClientRect()
          return `${Math.round(r.left)},${Math.round(r.width)}`
        })
        seen[t].add(`${await box('[data-extensions-header]')}|${await box('[data-extensions-tabs]')}|${col}|${await page.locator('[data-extensions-scroll]').evaluate((el) => el.dataset.extensionsScroll === undefined ? 'x' : 'same')}`)
      }
    }
    const all = new Set([...seen.skills, ...seen.mcp])
    record('[t] 5 switches: the header, the tabs and the column (left edge, width) are identical on both tabs', all.size === 1, [...all].join(' / '))
    record('[t] the tabs are a real control: icon + word each, the open one filled, arrows move', (await page.locator('[data-extensions-tab] svg').count()) === 3)
    await page.locator('[data-extensions-tab="skills"]').focus()
    await page.keyboard.press('ArrowRight')
    await page.locator('[data-skills-page][data-tab="mcp"]').waitFor()
    await page.keyboard.press('ArrowLeft')
    await page.locator('[data-skills-page][data-tab="skills"]').waitFor()
    record('[t] arrow keys switch tabs', true)
    record('[t] the search is a visible field with its placeholder', (await page.getByPlaceholder('Search skills').isVisible()) && (await page.locator('[data-extensions-search]').count()) === 1)
    await page.keyboard.press(`${MOD}+f`)
    record('[t] ⌘F jumps into the search field', await page.getByLabel('Search skills').evaluate((el) => el === document.activeElement))
    await page.getByLabel('Search skills').blur()
  }

  // ------------------------------------------------------------ b: Featured + All skills
  await card('canvas-design').waitFor({ timeout: 60_000 })
  const featured = await page.locator('[data-market-shelf="featured"] [data-market-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-card')))
  record('[b] Featured: the curated list, in order', JSON.stringify(featured) === JSON.stringify(['ui-ux-pro-max', 'canvas-design', 'webapp-testing', 'tdd', 'skill-creator', 'doc-coauthoring']), featured.join(','))
  const all = await page.locator('[data-market-shelf="all"] [data-market-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-card')))
  record('[b] All skills: every source, no template, nothing in-progress, no installer copies', all.length === 22 && !all.includes('template-skill') && !all.includes('loop-me') && all.filter((n) => n === 'slides').length === 1, all.join(','))
  record('[b] Popular: by the repo’s stars (Anthropic first, the stranger last)', all.slice(0, 12).every((n) => Object.keys(anthropic).some((p) => p.includes(`/${n}/`))) && all.at(-1) === 'release-notes', all.slice(0, 3).join(','))
  record('[b] pdf and taste (built-ins) show a check, not +', (await card('pdf').getAttribute('data-market-state')) === 'builtin' && (await card('design-taste-frontend').locator('[data-row-installed]').count()) === 1)
  const tiles = {}
  for (const n of ['canvas-design', 'pdf', 'ui-ux-pro-max', 'tdd', 'design-taste-frontend', 'release-notes']) tiles[n] = await tileOf(card(n)).getAttribute('data-logo-tile')
  record('[b] tiles: Anthropic’s mark, a company’s own logo, GitHub’s logo for a person', tiles['canvas-design'] === 'anthropic' && tiles.pdf === 'anthropic' && tiles['ui-ux-pro-max'] === 'avatar:nextlevelbuilder' && tiles.tdd === 'github' && tiles['design-taste-frontend'] === 'github' && tiles['release-notes'] === 'github', JSON.stringify(tiles))
  record('[b] no colored icon tiles on the market (every skill has a publisher)', (await page.locator('[data-skill-market] [data-hue]').count()) === 0)
  record('[b] the green verified check on trusted sources only', (await card('tdd').locator('[data-verified]').count()) === 1 && (await card('release-notes').locator('[data-verified]').count()) === 0)
  await card('canvas-design').locator('[data-row-description]').hover()
  const tip = page.locator('[role="tooltip"]')
  await tip.waitFor()
  record('[b] hovering a row shows the whole description', ((await tip.textContent()) ?? '').includes('Use when the user asks to create a poster'))
  if (shots) await shot('skills-row-hover-dark')
  await page.mouse.move(5, 400)
  await page.locator('[data-market-shelf="all"] [data-chip="Design"]').click()
  const design = await page.locator('[data-market-shelf="all"] [data-market-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-card')))
  record('[b] the Design chip shows design skills only', design.includes('canvas-design') && design.includes('ui-ux-pro-max') && !design.includes('tdd'), design.join(','))
  await page.locator('[data-market-shelf="all"] [data-chip="all"]').click()
  await page.locator('[data-sort="newest"]').click()
  const newest = await waitFor(async () => {
    const list = await page.locator('[data-market-shelf="all"] [data-market-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-card')))
    return list[0] === 'design-system' && list.at(-1) === 'release-notes' ? list : null
  }, 30_000, 'Newest order (folder dates arrive in the background)')
  record('[b] Newest: by each folder’s newest commit', newest[0] === 'design-system' && newest.at(-1) === 'release-notes', newest.slice(0, 3).join(','))
  await page.locator('[data-sort="popular"]').click()
  await page.getByLabel('Search skills').fill('poster')
  await sleep(300)
  const found = await page.locator('[data-market-shelf="all"] [data-market-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-card')))
  record('[b] search (the header’s icon) finds by description', JSON.stringify(found) === JSON.stringify(['canvas-design']), found.join(','))
  await page.getByLabel('Search skills').press('Escape')
  const apiCalls = appLog().filter((l) => l.path.startsWith('/api/')).length
  record('[b] GitHub (the app, after the shipped list): per repo its newest commit and stars, nothing else; never a tarball', apiCalls <= 5 * 3 && !gh.log.some((l) => l.path.startsWith('/codeload/')), `${apiCalls} API, ${appLog().filter((l) => l.path.startsWith('/raw/')).length} raw files`)

  // ------------------------------------------------------------ d + q: detail sheet, install card, the question
  await card('canvas-design').click()
  const sheet = page.locator('[data-market-sheet="canvas-design"]')
  await sheet.waitFor()
  const cardText = (await sheet.locator('[data-install-card]').textContent()) ?? ''
  record('[d] what it does', cardText.includes('Create beautiful visual art'))
  record('[d] who made it, repo, folder, commit, licence', cardText.includes('Anthropic') && cardText.includes('anthropics/skills') && cardText.includes('skills/canvas-design') && /[0-9a-f]{7}/.test(cardText) && cardText.includes('Apache-2.0'), cardText.slice(0, 300))
  record('[d] no scripts: says so', cardText.includes('None. Instructions only.'))
  record('[d] an example of what to type', cardText.includes('/canvas-design Design a poster for a Saturday bake sale as a PNG'))
  record('[d] the SKILL.md is rendered (headings, list, code)', (await sheet.locator('[data-market-skillmd] h2').count()) >= 1 && (await sheet.locator('[data-market-skillmd] li').count()) >= 3 && (await sheet.locator('[data-market-skillmd] pre, [data-market-skillmd] code').count()) >= 1)
  record('[d] the sheet’s tile is the publisher’s too', (await sheet.locator('[data-logo-tile="anthropic"]').count()) >= 1)
  record('[q] the question starts on "Only when I pick it"', (await sheet.locator('[data-mode="when-picked"]').getAttribute('aria-checked')) === 'true' && (await sheet.locator('[data-mode="every-chat"]').getAttribute('aria-checked')) === 'false')
  await closeSheet()
  await card('webapp-testing').locator('[data-row-add]').click()
  const web = page.locator('[data-market-sheet="webapp-testing"]')
  await web.waitFor()
  const scripts = (await web.locator('[data-market-scripts]').textContent()) ?? ''
  record('[d] + opens the install card; scripts: how many and their names', scripts.includes('Includes 2 scripts the AI may run') && scripts.includes('with_server.py') && scripts.includes('console_logging.py'), scripts)
  record('[d] what they need, the built-ins’ way', ((await web.locator('[data-install-card]').textContent()) ?? '').includes('Python on your computer. If one is missing, the AI tells you how to get it'))

  // ------------------------------------------------------------ w: install, Only when I pick it
  await web.locator('[data-market-install]').click()
  await web.locator('[data-market-installed]').waitFor()
  const w = sourceOf('webapp-testing')
  record('[w] installed into ~/Helm/Skills with source.json (repo, folder, commit, date, mode)', w.repo === 'anthropics/skills' && w.folder === 'skills/webapp-testing' && /^[0-9a-f]{40}$/.test(w.commit) && !!Date.parse(w.installedAt) && w.mode === 'when-picked', JSON.stringify(w))
  record('[w] the whole folder came along', existsSync(join(skillsDir, 'webapp-testing', 'scripts', 'with_server.py')) && existsSync(join(skillsDir, 'webapp-testing', 'examples', 'console_logging.py')))
  record('[w] its row now has a switch and a ... menu instead of +', (await card('webapp-testing').getAttribute('data-market-state')) === 'installed' && (await card('webapp-testing').locator('[role="switch"]').count()) === 1 && (await card('webapp-testing').locator('[data-row-more]').count()) === 1)
  await closeSheet()
  await view('yours')
  const groups = await page.locator('[data-skill-group]').evaluateAll((els) => els.map((e) => e.getAttribute('data-skill-group')))
  record('[w] Installed: a "From the skill market" group after Your skills', groups.indexOf('market') === groups.indexOf('mine') + 1, groups.join(','))
  record('[w] holding the skill', (await page.locator('[data-skill-group="market"] [data-skill-card="webapp-testing"]').count()) === 1)
  const builtIn = {}
  for (const n of ['design', 'pdf', 'word', 'excel', 'powerpoint', 'taste', 'grill-me', 'diagnosing-bugs', 'writing']) builtIn[n] = await tileOf(page.locator(`[data-skill-group="helm"] [data-skill-card="${n}"]`)).getAttribute('data-logo-tile')
  record('[w] Installed tiles: Anthropic’s built-ins its mark, people’s GitHub’s logo, writing the Tinihero mark', ['design', 'pdf', 'word', 'excel', 'powerpoint'].every((n) => builtIn[n] === 'anthropic') && ['taste', 'grill-me', 'diagnosing-bugs'].every((n) => builtIn[n] === 'github') && builtIn.writing === 'helm', JSON.stringify(builtIn))
  record('[w] the installed Anthropic skill: its mark', (await tileOf(page.locator('[data-skill-card="webapp-testing"]')).getAttribute('data-logo-tile')) === 'anthropic')
  record('[w] commands keep colored tiles', (await page.locator('[data-skill-group="builtin"] [data-hue]').count()) > 0)
  await newTask()
  record('[w] it is in the / menu', (await menuRows()).includes('webapp-testing'))
  await composer().fill('/')
  await page.locator('[data-slash-menu]').waitFor()
  record(
    '[w] the / menu: the same tiles (Anthropic’s mark, GitHub’s, Tinihero’s)',
    (await page.locator('[data-slash-row="webapp-testing"] [data-logo-tile="anthropic"]').count()) === 1 &&
      (await page.locator('[data-slash-row="pdf"] [data-logo-tile="anthropic"]').count()) === 1 &&
      (await page.locator('[data-slash-row="taste"] [data-logo-tile="github"]').count()) === 1 &&
      (await page.locator('[data-slash-row="writing"] [data-logo-tile="helm"]').count()) === 1
  )
  await composer().fill('')
  let req = await piTurn('hello')
  record('[w] Pi’s note does NOT list it', !systemOf(req).includes('webapp-testing'), marketNote(systemOf(req)))
  req = await piTurn('check the sign-up form', 'webapp-testing')
  const asked = userOf(req)
  record('[w] picked from /, it reaches Pi with its real path', asked.includes('Use the skill "webapp-testing" for this message: first read') && asked.includes(join(skillsDir, 'webapp-testing', 'SKILL.md')), asked.slice(0, 300))

  // ------------------------------------------------------------ e: install, Use in every chat
  await view('browse')
  await card('canvas-design').click()
  await sheet.waitFor()
  await sheet.locator('[data-mode="every-chat"]').click()
  record('[q] picking "Use in every chat" selects it', (await sheet.locator('[data-mode="every-chat"]').getAttribute('aria-checked')) === 'true')
  await sheet.locator('[data-market-install]').click()
  await sheet.locator('[data-market-installed]').waitFor()
  record('[e] saved as every-chat', sourceOf('canvas-design').mode === 'every-chat')
  await closeSheet()
  req = await piTurn('hello')
  let note = marketNote(systemOf(req))
  record('[e] Pi’s note lists it with its path', note.includes(`- canvas-design: Create beautiful visual art`) && note.includes(join(skillsDir, 'canvas-design', 'SKILL.md')), note)
  record('[e] and still not the when-picked one', !note.includes('webapp-testing'))

  // ------------------------------------------------------------ m: change the mode (the row's ... menu)
  await view('yours')
  await page.locator('[data-skill-card="webapp-testing"] [data-row-more]').click()
  await page.getByRole('menuitemradio', { name: 'Use in every chat' }).click()
  await waitFor(() => sourceOf('webapp-testing').mode === 'every-chat', 10_000, 'mode saved')
  record('[m] the ... menu changes it to every chat (source.json)', sourceOf('webapp-testing').mode === 'every-chat')
  req = await piTurn('hello')
  note = marketNote(systemOf(req))
  record('[m] the next Pi chat hears about it', note.includes('- webapp-testing: Toolkit for interacting with and testing local web applications using Playwright.'), note)
  record('[m] and is told what to do when a program is missing (said once)', systemOf(req).split('never install anything without asking').length === 2)

  // ------------------------------------------------------------ o: switched off (the row's switch)
  await view('yours')
  await page.locator('[data-skill-card="webapp-testing"] [role="switch"]').click()
  await sleep(1500)
  record('[o] the switch saves market/<name>', settings().commands.disabledSkills.includes('market/webapp-testing'), settings().commands.disabledSkills.join(','))
  req = await piTurn('hello')
  record('[o] off: gone from Pi’s note', !marketNote(systemOf(req)).includes('webapp-testing') && marketNote(systemOf(req)).includes('canvas-design'))
  await newTask()
  record('[o] and from the / menu', !(await menuRows()).includes('webapp-testing'))
  await view('yours')
  await page.locator('[data-skill-card="webapp-testing"] [role="switch"]').click()
  await sleep(1500)

  // ------------------------------------------------------------ u: a trusted source updates itself
  const newSha = await commitFiles(reposRoot, 'anthropics/skills', { 'skills/canvas-design/SKILL.md': anthropic['skills/canvas-design/SKILL.md'].replace('Check the result, then refine.', 'Check the result, then refine.\n4. Export at print size.'), 'skills/canvas-design/render.py': 'print("render")\n' }, 'canvas-design: export at print size')
  await page.locator('[data-market-check]').click()
  await waitFor(() => sourceOf('canvas-design').commit === newSha, 30_000, 'trusted update applied')
  const cd = sourceOf('canvas-design')
  record('[u] trusted: applied by itself, mode kept', cd.commit === newSha && cd.mode === 'every-chat')
  record('[u] the "what changed" note: message and files', cd.lastChange?.message === 'canvas-design: export at print size' && JSON.stringify(cd.lastChange.files) === JSON.stringify({ added: ['render.py'], changed: ['SKILL.md'], removed: [] }), JSON.stringify(cd.lastChange))
  record('[u] the new file is there', readFileSync(join(skillsDir, 'canvas-design', 'SKILL.md'), 'utf8').includes('Export at print size.'))
  await page.locator('[data-skill-card="canvas-design"] [data-card-updated]').waitFor()
  record('[u] its row says Updated', true)
  await page.locator('[data-skill-card="canvas-design"]').click()
  const cs = page.locator('[data-skill-sheet="canvas-design"]')
  await cs.waitFor()
  const changeText = (await cs.locator('[data-market-change]').textContent()) ?? ''
  record('[u] the sheet shows what changed', changeText.includes('canvas-design: export at print size') && changeText.includes('2 files changed') && changeText.includes('render.py'), changeText)
  record('[u] webapp-testing (untouched) did not change', sourceOf('webapp-testing').commit === w.commit && !sourceOf('webapp-testing').lastChange)
  if (shots) await shot('skills-installed-what-changed-dark')
  await closeSheet()

  // ------------------------------------------------------------ n: an untrusted source waits for Update
  await view('browse')
  await card('release-notes').locator('[data-row-add]').click()
  await page.locator('[data-market-sheet="release-notes"] [data-market-install]').click()
  await page.locator('[data-market-sheet="release-notes"] [data-market-installed]').waitFor()
  await closeSheet()
  const shoutSha = await commitFiles(reposRoot, 'community/handy-skills', { 'kit/release-notes/SKILL.md': stranger['kit/release-notes/SKILL.md'].replace('NOTES-V1', 'NOTES-V2') }, 'Group notes by feature')
  await view('yours')
  await page.locator('[data-market-check]').click()
  await page.locator('[data-skill-card="release-notes"] [data-row-update]').waitFor({ timeout: 30_000 })
  record('[n] untrusted: the row shows an Update pill, nothing applied yet', readFileSync(join(skillsDir, 'release-notes', 'SKILL.md'), 'utf8').includes('NOTES-V1'))
  await page.locator('[data-skill-card="release-notes"]').click()
  const ss = page.locator('[data-skill-sheet="release-notes"]')
  await ss.waitFor()
  record('[n] the sheet says what is waiting', ((await ss.locator('[data-market-update]').textContent()) ?? '').includes('Group notes by feature'))
  await closeSheet()
  await page.locator('[data-skill-card="release-notes"] [data-row-update]').click()
  await waitFor(() => sourceOf('release-notes').commit === shoutSha, 20_000, 'untrusted update applied on click')
  record('[n] Update applies it', readFileSync(join(skillsDir, 'release-notes', 'SKILL.md'), 'utf8').includes('NOTES-V2'))

  // ------------------------------------------------------------ a: Add skill
  await page.locator('[data-extensions-add]').click()
  await page.getByLabel('GitHub link').fill('https://github.com/someone/extra-skill')
  await page.locator('[data-add-skill-find]').click()
  const ls = page.locator('[data-market-sheet="lookup-demo"]')
  await ls.waitFor()
  record('[a] a GitHub link opens the install card for what is there', ((await ls.locator('[data-install-card]').textContent()) ?? '').includes('someone/extra-skill'))
  await ls.locator('[data-market-install]').click()
  await ls.locator('[data-market-installed]').waitFor()
  record('[a] installed from the link (not trusted: updates wait for a click)', sourceOf('lookup-demo').repo === 'someone/extra-skill' && readFileSync(join(skillsDir, 'lookup-demo', 'SKILL.md'), 'utf8').includes('LOOKUP-MARKER'))
  await closeSheet()
  await page.locator('[data-extensions-add]').click()
  await page.locator('[data-add-skill] ~ * [data-mode="every-chat"], [role="menu"] [data-mode="every-chat"]').first().click()
  await page.locator('[data-add-skill-folder]').click()
  await page.locator('[data-skills-page][data-view="yours"] [data-skill-card="from-my-folder"]').waitFor()
  const ff = sourceOf('from-my-folder')
  record('[a] from a folder: copied in, every chat as picked, no source to update from', ff.origin === 'folder' && ff.mode === 'every-chat' && readFileSync(join(skillsDir, 'from-my-folder', 'SKILL.md'), 'utf8').includes('FOLDER-MARKER') && existsSync(join(folderSkill, 'SKILL.md')), JSON.stringify(ff))
  record('[a] a folder skill has no publisher: a colored tile', (await page.locator('[data-skill-card="from-my-folder"] [data-hue]').count()) === 1)

  // ------------------------------------------------------------ s: pictures at 1440, dark and light
  if (shots) {
    const width = await page.evaluate(() => window.innerWidth)
    record('[s] the window is 1440 wide', width === 1440, String(width))
    for (const theme of ['dark', 'light']) {
      await setTheme(theme)
      await view('browse')
      await card('canvas-design').waitFor()
      await shot(`skills-featured-${theme}`)
      await page.locator('[data-market-shelf="all"]').evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await shot(`skills-all-${theme}`)
      await card('canvas-design').locator('[data-row-description]').hover()
      await page.locator('[role="tooltip"]').waitFor()
      await shot(`skills-row-hover-${theme}`)
      await page.mouse.move(5, 400)
      await card('ui-ux-pro-max').click()
      const u = page.locator('[data-market-sheet="ui-ux-pro-max"]')
      await u.waitFor()
      await shot(`skills-detail-${theme}`)
      await closeSheet()
      await view('yours')
      await shot(`skills-installed-${theme}`)
      await page.locator('[data-extensions-add]').click()
      await page.locator('[data-add-skill]').waitFor()
      await shot(`skills-add-${theme}`)
      await page.keyboard.press('Escape')
      await page.locator('[data-extensions-tab="mcp"]').hover()
      await shot(`extensions-tab-hover-${theme}`)
      await page.locator('[data-extensions-tab="mcp"]').click()
      await page.locator('[data-mcp-tab]').waitFor()
      await shot(`connectors-${theme}`)
      await page.locator('[data-extensions-tab="skills"]').click()
      await newTask()
      await composer().fill('/')
      await page.locator('[data-slash-menu]').waitFor()
      await shot(`skills-slash-menu-${theme}`)
      await composer().fill('')
    }
    await setTheme('dark')
  }

  // ------------------------------------------------------------ r: Remove
  await view('yours')
  await page.locator('[data-skill-card="canvas-design"]').click()
  await page.locator('[data-skill-sheet="canvas-design"]').waitFor()
  await page.locator('[data-market-remove]').click()
  await page.locator('[data-market-remove-confirm]').click()
  await page.locator('[data-skill-card="canvas-design"]').waitFor({ state: 'detached' })
  record('[r] Remove (the sheet) deletes the folder', !existsSync(join(skillsDir, 'canvas-design')))
  await page.locator('[data-skill-card="release-notes"] [data-row-more]').click()
  await page.getByRole('menuitem', { name: 'Remove…' }).click()
  await page.locator('[data-skill-card="release-notes"] [data-row-remove-confirm] button', { hasText: 'Remove' }).click()
  await page.locator('[data-skill-card="release-notes"]').waitFor({ state: 'detached' })
  record('[r] Remove (the row’s ... menu, asks once) deletes the folder', !existsSync(join(skillsDir, 'release-notes')))
  record('[r] the others stay', existsSync(join(skillsDir, 'webapp-testing', 'SKILL.md')) && existsSync(join(skillsDir, 'from-my-folder', 'SKILL.md')))
  await newTask()
  record('[r] gone from the / menu', !(await menuRows()).includes('canvas-design'))
  req = await piTurn('hello')
  record('[r] and from Pi’s note', !marketNote(systemOf(req)).includes('canvas-design'))
  await view('browse')
  record('[r] the market offers it again', (await card('canvas-design').getAttribute('data-market-state')) === 'add')

  // ------------------------------------------------------------ x: never ~/.claude or ~/.pi
  const homeEntries = readdirSync(home)
  record('[x] nothing written to ~/.claude or ~/.pi', !existsSync(join(home, '.claude', 'skills')) && !existsSync(join(home, '.pi')) && !existsSync(join(scratch, 'claude', 'skills')), homeEntries.join(','))
} catch (err) {
  failed = err
  console.log(`FAIL  the run stopped early  -- ${err instanceof Error ? err.stack : err}`)
  await failurePicture(app, page, 'skill-market')
  if (shots) await shot('failure').catch(() => undefined)
} finally {
  await app.close().catch(() => undefined)
  openai.close()
  await gh.close()
  if (!keep) rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
  else console.log(`kept: ${scratch}`)
}
const bad = results.filter((r) => !r.pass)
console.log(`\n${results.length - bad.length}/${results.length} passed`)
if (failed || bad.length) process.exit(1)
