#!/usr/bin/env node
/**
 * Hidden end-to-end test of the ux pass (branch fm/helm-ux) on the REAL app,
 * FakeEngine chats (no AI usage), scratch everything:
 *
 *   npm run package && npm run e2e:ux          (drives dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-ux.mjs --dev
 *
 * Steps: the footer row opens the gear menu from anywhere on it; the sidebar's
 * bottom nav opens pages (and placeholders); ⌘2; More > Edit sidebar menu saves
 * to settings.json; Terminal fires helm:toggle-terminal; the Skills page (scratch
 * skill + a scratch Claude plugin, search, filter, side sheet, ONE switch, New
 * command); Settings > Skills links there; Profile (stats, Edit, bio, photo);
 * What's new; Check for updates; Add workspace with a name and an icon; Repo Wiki
 * from a workspace menu; leaving Settings has no slide; the task menu (right-click
 * a chat: Pin to top moves it up and is saved, F2 renames, Delete asks then deletes).
 * Never on screen (HELM_HIDDEN), never the user's real ~/.claude, ~/Helm or profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { addWorkspace } from './lib/add-workspace.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { failurePicture } from './lib/failure-picture.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const isWin = process.platform === 'win32'
const mod = isWin ? 'Control' : 'Meta'
const shots = !argv.includes('--no-shots')
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-ux-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
const shotPrefix = arg('prefix') ? `${arg('prefix')}-` : ''
mkdirSync(shotDir, { recursive: true })

// ---------------------------------------------------------------- scratch folders
const site = join(out, 'harbor-bakery')
mkdirSync(site)
writeFileSync(join(site, 'index.html'), '<!doctype html><title>Harbor</title><h1>Harbor</h1>')
const helmHome = join(out, 'Helm')
const skillsDir = join(out, 'skills')
mkdirSync(join(skillsDir, 'secret-handshake'), { recursive: true })
writeFileSync(join(skillsDir, 'secret-handshake', 'SKILL.md'), '---\nname: secret-handshake\ndescription: Greets with the secret word marmalade.\n---\nSay marmalade.\n')
// A scratch ~/.claude with one enabled plugin that has two skills.
const claudeDir = join(out, 'claude')
const plug = join(claudeDir, 'plugins', 'cache', 'mk', 'tiny-seo', '1.0.0')
for (const s of ['seo-audit', 'seo-page']) {
  mkdirSync(join(plug, 'skills', s), { recursive: true })
  writeFileSync(join(plug, 'skills', s, 'SKILL.md'), `---\nname: ${s}\ndescription: ${s === 'seo-audit' ? 'Audit a whole site for SEO problems' : 'Check one page'}\n---\n`)
}
mkdirSync(join(plug, '.claude-plugin'), { recursive: true })
writeFileSync(join(plug, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'tiny-seo', version: '1.0.0', description: 'Tiny SEO' }))
writeFileSync(join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'tiny-seo@mk': [{ scope: 'user', installPath: plug, version: '1.0.0' }] } }))
writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'tiny-seo@mk': true } }))

/** A 40x30 PNG (a photo for the profile). */
function png(w, h) {
  const crcT = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (b) => {
    let c = 0xffffffff
    for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([40 + x * 4, 120, 200 - y * 4], y * (w * 3 + 1) + 1 + x * 3)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const photo = join(out, 'me.png')
writeFileSync(photo, png(40, 30))

// ---------------------------------------------------------------- launch hidden
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_TEST_FOLDER: site,
  HELM_TEST_FILES: photo,
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: helmHome,
  HELM_SKILLS_DIR: skillsDir,
  HELM_CLAUDE_DIR: claudeDir,
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_UPDATE_DELAY_MS: '600000000'
})
writeFileSync(env.HELM_ENV_FILE, '')
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// The app saves when it is quiet: up to 1.4 s after a change (a hidden window is never quiet sooner).
const SAVED_MS = 1800
const settings = () => JSON.parse(readFileSync(join(out, 'userData', 'settings.json'), 'utf8'))
const toast = async () => (await page.locator('[data-toast="shown"]').textContent().catch(() => '')) ?? ''
async function shot(name) {
  if (!shots) return
  await sleep(450)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${shotPrefix}ux-real-${name}.png`), Buffer.from(b64, 'base64'))
}
const menu = () => page.locator('[role="menu"][aria-label="Settings and more"]')

try {
  await page.getByLabel('Message').waitFor()

  // ------------------------------------------------------------ footer
  const footer = page.locator('[data-sidebar-footer]')
  const box = await footer.boundingBox()
  await page.mouse.click(box.x + 40, box.y + box.height / 2) // on the name, not the gear
  await menu().waitFor()
  const items = (await menu().locator('[role^="menuitem"]').allTextContents()).map((t) => t.replace(/[⌘,]|Ctrl/g, '').trim())
  record('footer', 'clicking the name opens the gear menu', true)
  record(
    'footer',
    'menu items: Profile, Settings, Appearance, Extensions, Keyboard shortcuts, What’s new, Check for updates, About Tinihero',
    JSON.stringify(items) === JSON.stringify(['Profile', 'Settings', 'Appearance', 'Extensions', 'Keyboard shortcuts', "What's new", 'Check for updates', 'About Tinihero']),
    items.join(' | ')
  )
  await shot('footer-menu')
  await page.keyboard.press('Escape')
  await menu().waitFor({ state: 'detached' })

  // ------------------------------------------------------------ bottom nav
  const nav = await page.locator('[data-sidebar-nav] [data-nav-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-nav-item')))
  record('nav', 'bottom nav: automations, sites, together, knowledge, skills, more', JSON.stringify(nav) === JSON.stringify(['automations', 'sites', 'together', 'knowledge', 'skills', 'more']), nav.join(','))
  await page.locator('[data-nav-item="automations"]').click()
  await page.locator('[data-feature-page="automations"]').waitFor()
  record('nav', 'Automations opens its page (or the placeholder) in the main area', true, (await page.locator('[data-feature-page="automations"] h1').textContent()) ?? '')
  record('nav', 'the open page is highlighted', (await page.locator('[data-nav-item="automations"]').getAttribute('aria-current')) === 'page')
  await page.keyboard.press(`${mod}+2`)
  await page.locator('[data-feature-page="sites"]').waitFor()
  record('nav', '⌘2 opens Sites', true)

  // More > Edit sidebar menu
  await page.locator('[data-nav-item="more"]').click()
  const moreItems = await page.locator('[role="menu"][aria-label="More"] [role^="menuitem"]').allTextContents()
  record('more', 'More menu: Terminal, Repo Wiki, Memory, Archived, Edit sidebar menu', [/Terminal/, /Repo Wiki/, /Memory/, /Archived/, /Edit sidebar menu/].every((r, i) => r.test(moreItems[i] ?? '')), moreItems.join(' | '))
  await shot('more-menu')
  await page.evaluate(() => {
    window.__term = 0
    window.addEventListener('helm:toggle-terminal', () => window.__term++)
  })
  await page.locator('[role="menu"][aria-label="More"] [role^="menuitem"]', { hasText: 'Terminal' }).click()
  record('more', 'Terminal fires helm:toggle-terminal', (await page.evaluate(() => window.__term)) === 1)
  await page.locator('[data-nav-item="more"]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'Edit sidebar menu' }).click()
  await page.locator('[data-edit-sidebar]').waitFor()
  await shot('edit-sidebar')
  await page.getByRole('switch', { name: 'Show Terminal in the sidebar' }).click()
  await page.getByRole('switch', { name: 'Show Sites in the sidebar' }).click()
  await page.locator('[data-edit-item="skills"]').focus()
  await page.keyboard.press('Alt+ArrowUp')
  await sleep(700)
  const sb = settings().sidebar
  record('more', 'Edit sidebar menu saves to settings.json', !sb.hidden.includes('terminal') && sb.hidden.includes('sites') && sb.order.indexOf('skills') < sb.order.indexOf('knowledge'), JSON.stringify(sb))
  await page.keyboard.press('Escape')
  await page.locator('[data-edit-sidebar]').waitFor({ state: 'detached' })
  const nav2 = await page.locator('[data-sidebar-nav] [data-nav-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-nav-item')))
  record('more', 'the sidebar follows: Terminal shown, Sites moved to More, Skills above Knowledge', JSON.stringify(nav2) === JSON.stringify(['automations', 'together', 'skills', 'knowledge', 'terminal', 'more']), nav2.join(','))

  // ------------------------------------------------------------ Skills page
  await page.locator('[data-nav-item="skills"]').click()
  await page.locator('[data-skills-page]').waitFor()
  record('skills', 'the sidebar item is called Extensions; it opens on the Skills market', ((await page.locator('[data-nav-item="skills"]').textContent()) ?? '').includes('Extensions') && (await page.locator('[data-skills-page]').getAttribute('data-view')) === 'browse')
  await page.locator('[data-extensions-installed]').click()
  await page.locator('[data-skill-card="secret-handshake"]').waitFor()
  const groups = await page.locator('[data-skill-group]').evaluateAll((els) => els.map((e) => e.getAttribute('data-skill-group')))
  record('skills', 'groups: Tinihero skills, Your skills, the plugin, Your commands, Built in', JSON.stringify(groups) === JSON.stringify(['helm', 'mine', 'plugin:tiny-seo', 'commands', 'builtin']), groups.join(','))
  const rows = await page.locator('[data-skill-card]').count()
  const builtins = await page.locator('[data-skill-group="builtin"] [data-skill-card]').count()
  record('skills', 'Installed: every skill and command row has its own switch, built-in commands none', (await page.locator('[data-skills-page] [data-skill-card] [role="switch"]').count()) === rows - builtins, `${rows} rows, ${builtins} built in`)
  await page.getByLabel('Search skills').fill('audit')
  const hits = await page.locator('[data-skill-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-skill-card')))
  record('skills', 'search finds the plugin skill', JSON.stringify(hits) === JSON.stringify(['tiny-seo:seo-audit']), hits.join(','))
  await page.getByLabel('Search skills').fill('')
  await page.locator('[data-filter="plugins"]').click()
  const pluginCards = await page.locator('[data-skill-card]').count()
  record('skills', 'Plugins filter shows only the plugin’s 2 skills', pluginCards === 2, String(pluginCards))
  await page.locator('[data-filter="all"]').click()
  await page.locator('[data-skill-card="secret-handshake"]').click()
  await page.locator('[data-skill-sheet="secret-handshake"]').waitFor()
  await shot('skills-sheet')
  const sheetSwitch = page.locator('[data-skill-sheet="secret-handshake"]').getByRole('switch', { name: 'Enable /secret-handshake' })
  await sheetSwitch.click()
  await sleep(600)
  record('skills', 'the sheet’s switch turns the skill off (settings.json)', settings().commands.disabledSkills.includes('secret-handshake'))
  record('skills', 'its row shows off', (await page.locator('[data-skill-card="secret-handshake"]').getAttribute('data-enabled')) === 'false')
  await sheetSwitch.click()
  await page.keyboard.press('Escape')
  await page.locator('[data-skill-sheet]').waitFor({ state: 'detached' })
  await page.locator('[data-new-command]').click()
  await page.getByLabel('Command name').fill('Check Phone')
  await page.getByRole('button', { name: 'Create' }).click()
  await page.locator('[data-skill-card="check-phone"]').waitFor()
  const cmdFile = join(helmHome, 'commands', 'check-phone.md')
  const opened = await app.evaluate(() => globalThis.__helmTest.testSink.opened)
  record('skills', 'New command made ~/Helm/commands/check-phone.md and opened it (test sink)', existsSync(cmdFile) && opened.includes(cmdFile), opened.join(','))
  await shot('skills')

  // ------------------------------------------------------------ Searching Settings for skills opens the page; leaving Settings has no slide
  await page.keyboard.press(`${mod}+,`)
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByLabel('Search settings').fill('skills')
  await page.locator('[data-settings-results] button').first().click()
  await page.locator('[data-skills-page]').waitFor()
  record('settings', 'Searching Settings for skills opens the Skills page', true)
  await page.keyboard.press(`${mod}+,`)
  await page.locator('[data-settings-nav]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
  const anim = await page.evaluate(() => {
    const aside = document.querySelector('aside')
    return { cls: aside?.className ?? '', running: document.getAnimations().filter((a) => aside?.contains(a.effect?.target ?? null)).length }
  })
  record('settings', 'leaving Settings: no slide on the sidebar', !/nav-in/.test(anim.cls) && anim.running === 0, JSON.stringify(anim))

  // ------------------------------------------------------------ Profile
  await page.locator('[data-sidebar-footer]').click()
  await menu().locator('[role="menuitem"]', { hasText: 'Profile' }).click()
  await page.locator('[data-settings-page="Profile"]').waitFor()
  const stats = await page.locator('[data-stat]').evaluateAll((els) => els.map((e) => e.getAttribute('data-stat')))
  record('profile', 'stat cards', ['Tasks', 'Active days', 'Current streak', 'Longest streak', 'Files changed', 'Most-used model'].every((s) => stats.includes(s)), stats.join(','))
  const cells = await page.locator('[data-heatmap] [data-day]').count()
  // As many recent weeks as fit the card (53 on a wide window), never a sideways scroll.
  const fits = await page.locator('[data-heatmap]').evaluate((el) => el.scrollWidth <= (el.parentElement?.parentElement?.clientWidth ?? 0) + 1)
  record('profile', 'heatmap: up to a year of days, fits the card', cells >= 7 * 40 && cells <= 371 && fits, `${cells} days`)
  await page.locator('[data-heatmap] [data-day]').last().hover()
  const tipDate = (await page.locator('[data-heatmap-tip] time').textContent()) ?? ''
  record('profile', 'hover tooltip shows the weekday and date', /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}$/.test(tipDate), tipDate)
  await page.locator('[data-profile-edit]').click()
  await page.getByLabel('Your bio').fill('Builds websites for local shops')
  await page.getByLabel('Your bio').press('Enter')
  await page.locator('[data-avatar-edit]').click()
  await page.locator('[data-avatar-picker]').waitFor()
  // The character picker's own options (bot bodies and flat colours).
  await page.getByRole('radio', { name: 'Sky', exact: true }).click()
  await page.getByRole('radio', { name: 'Drop', exact: true }).click()
  await page.locator('[data-avatar-save]').click()
  await sleep(500)
  record('profile', 'bio + character saved', settings().profile.bio === 'Builds websites for local shops' && settings().profile.avatarColor === 'sky' && settings().profile.avatarBody === 'egg')
  await page.locator('[data-profile-photo]').click()
  await page.locator('img[data-avatar="photo"]').first().waitFor()
  await sleep(500)
  record('profile', 'Upload photo: a square JPEG data URL saved in settings', /^data:image\/jpeg;base64,/.test(settings().profile.photo))
  await page.keyboard.press('Escape')
  record('profile', 'the footer avatar shows the photo', (await page.locator('[data-sidebar-footer] img[data-avatar="photo"]').count()) === 1)

  // ------------------------------------------------------------ What's new + Check for updates
  await page.locator('[data-sidebar-footer]').click()
  await menu().locator('[role="menuitem"]', { hasText: "What's new" }).click()
  await page.locator('[data-changelog] > li').first().waitFor()
  record('whats-new', "What's new lists the changelog", (await page.locator('[data-changelog] > li').count()) >= 4)
  await page.locator('[data-sidebar-footer]').click()
  await menu().locator('[role="menuitem"]', { hasText: 'Check for updates' }).click()
  let t = ''
  for (let i = 0; i < 40 && !/latest|does not update|could not|ready|Downloading/.test(t); i++) {
    await sleep(250)
    t = await toast()
  }
  record('updates', 'Check for updates answers in a toast', /latest|does not update|could not|ready|Downloading/.test(t), t)

  // ------------------------------------------------------------ Add workspace: folder, name, icon + Repo Wiki
  await addWorkspace(page, async (form) => {
    await form.getByLabel('Workspace name').fill('Harbor Bakery')
    await form.getByRole('button', { name: 'Emoji 🛒' }).click()
    await shot('add-workspace')
  })
  await sleep(SAVED_MS)
  const proj = await page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1')).projects.find((p) => p.path.endsWith('harbor-bakery')))
  record('workspace', 'Add workspace saves the name and the icon', proj?.name === 'Harbor Bakery' && proj?.icon?.kind === 'emoji' && proj.icon.emoji === '🛒', JSON.stringify({ name: proj?.name, icon: proj?.icon }))
  await page.locator('[data-workspace="Harbor Bakery"]').hover()
  await page.getByRole('button', { name: 'New task in Harbor Bakery' }).click()
  await sleep(SAVED_MS)
  const active = await page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1')).activeProjectId)
  record('new-task-plus', 'the workspace row + starts a new task in that workspace', active === proj?.id, String(active))
  await page.locator('[data-workspace="Harbor Bakery"]').click({ button: 'right' })
  await page.locator('[role^="menuitem"]', { hasText: 'Repo Wiki' }).click()
  await page.locator('[data-feature-page="wiki"]').waitFor()
  record('workspace', 'Repo Wiki from the workspace menu opens the wiki page for it', (await page.locator('[data-workspace-chooser]').count()) === 0)

  // ------------------------------------------------------------ task menu (right-click a chat)
  const saved = () => page.evaluate(() => Object.values(JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1')).chats))
  // The Terminal panel an earlier step opened takes focus on its next frame. Hidden windows paint rarely,
  // so that could land after the typing below starts and the words went to the shell. Close it first.
  if (await page.locator('.xterm').count()) {
    await page.evaluate(() => window.dispatchEvent(new Event('helm:toggle-terminal')))
    await page.locator('.xterm').first().waitFor({ state: 'hidden' })
  }
  // The fake brain names every task itself, so the two tasks are told apart by their ids, not their titles.
  const taskIds = []
  for (const text of ['first task', 'second task']) {
    const before = (await saved()).map((c) => c.id)
    await page.locator('aside nav button', { hasText: 'New Task' }).click()
    await page.getByLabel('Message').fill(text)
    await page.getByLabel('Message').press('Enter')
    const made = await page.waitForFunction((seen) => Object.values(JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{"chats":{}}').chats).find((c) => !seen.includes(c.id) && !c.running && (c.timeline?.length ?? 0) > 1)?.id, before, { timeout: 20_000 })
    taskIds.push(await made.jsonValue())
  }
  const rowIds = () => page.locator('[data-chat-row]').evaluateAll((els) => els.map((e) => e.getAttribute('data-chat-row')))
  const firstId = taskIds[0]
  const firstRow = page.locator(`[data-chat-row="${firstId}"]`)
  await firstRow.click({ button: 'right' })
  const chatMenu = page.locator(`[data-chat-menu="${firstId}"]`)
  await chatMenu.waitFor()
  const chatItems = await chatMenu.locator('[role^="menuitem"]').allTextContents()
  record('chat-menu', 'right-click: Open to the side, Rename, Search past chats, Pin to top, Mark as unread, Show in …, Archive, Delete…', [/^Open to the side/, /^Rename/, /^Search past chats/, /Pin to top/, /Mark as (un)?read/, /Show in (Finder|Explorer)/, /^Archive/, /^Delete…/].every((r, i) => r.test(chatItems[i] ?? '')), chatItems.join(' | '))
  await chatMenu.locator('[role^="menuitem"]', { hasText: 'Pin to top' }).click()
  await sleep(600)
  const order = await rowIds()
  record('chat-menu', 'Pin to top: the older task moves above the newer one, with a pin glyph', order.indexOf(taskIds[0]) < order.indexOf(taskIds[1]) && (await firstRow.locator('[data-pinned]').count()) === 1, order.join(','))
  record('chat-menu', 'the pin is saved', (await saved()).find((c) => c.id === firstId)?.pinned === true)
  await firstRow.locator('button').first().focus()
  await page.keyboard.press('F2')
  await page.keyboard.type('Bakery menu')
  await page.keyboard.press('Enter')
  await sleep(SAVED_MS) // main saves a moment after the change
  record('chat-menu', 'F2 renames in place (Enter saves)', (await saved()).find((c) => c.id === firstId)?.title === 'Bakery menu')
  await firstRow.locator('button').first().focus()
  await page.keyboard.press('Delete')
  await chatMenu.locator('[role^="menuitem"]', { hasText: 'Cancel' }).waitFor()
  const ask = await chatMenu.locator('[role^="menuitem"]').allTextContents()
  record('chat-menu', 'Delete key asks first (inline confirm + Cancel)', ask.some((t) => /^Delete (this task|task and its files)/.test(t)), ask.join(' | '))
  await chatMenu.locator('[role^="menuitem"]', { hasText: /^Delete (this task|task, keep files)/ }).click()
  await firstRow.waitFor({ state: 'detached' })
  await sleep(SAVED_MS)
  record('chat-menu', 'deleted: the row and the saved task are gone', !(await saved()).some((c) => c.id === firstId))
} catch (err) {
  record('crash', String(err?.message ?? err).split('\n').slice(0, 4).join(' '), false)
  await failurePicture(app, page, 'menus-and-pages')
  await shot('failure').catch(() => undefined)
} finally {
  await app.close().catch(() => undefined)
}

writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2))
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed. Results: ${join(out, 'results.json')}`)
process.exit(failed.length ? 1 : 0)
