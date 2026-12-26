#!/usr/bin/env node
/**
 * Hidden end-to-end check of Find in chat and Archive
 * on the REAL app, FakeEngine (no AI usage), scratch profile, seeded chats:
 *
 *   npm run package && node scripts/e2e-find-archive.mjs     (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-find-archive.mjs --dev [--theme=light] [--no-shots]
 *
 * Find: ⌘F opens the bar; a 2,000-message chat is searched whole (time measured);
 * Shift+Enter walks up into a folded tool row and into parts not drawn yet, only
 * the turns around a far match are drawn; Enter wraps; Esc closes; Jump to latest
 * comes back. Archive: the menu's Archive, the undo toast, Restore from the page,
 * search there, needs-you excluded, survives a relaunch, delete forever asks.
 * Never on screen (HELM_HIDDEN), never the user's real profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const theme = arg('theme') ?? 'dark'
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-find-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'find-archive')
mkdirSync(shotDir, { recursive: true })
const SIZES = [[1440, 900], [2560, 1440]]

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000'
})
writeFileSync(env.HELM_ENV_FILE, '')
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

/* ------------------------------------------------------------ the seeded chats */
const NOW = Date.now()
const filler = (i) => `## Step ${i}\n\nI went through the **booking page** and checked how the form behaves on a small phone. The button text was fine, the spacing needed a touch more room, and the footer links still pointed at the old address.\n\n\`\`\`ts\nconst slot${i} = await loadSlots({ day: ${i % 28} })\n\`\`\`\n\nThat is done, tell me if you want the same fix on the contact page.`
const timeline = []
for (let turn = 0; turn < 1000; turn++) {
  timeline.push({ kind: 'user', id: `u${turn}`, text: `Please look at part ${turn} of the booking flow`, at: NOW - (1000 - turn) * 60_000 })
  timeline.push({ kind: 'text', id: `r${turn}`, text: filler(turn), done: true })
}
const put = (i, item) => (timeline[i] = item)
put(7, { kind: 'text', id: 'r_old', text: 'The **zebra crossing** picture was on the very first page, and the Zebra logo next to it.', done: true })
put(901, { kind: 'text', id: 'r_code', text: 'Here is the call:\n\n```js\nconst zebraCount = 4\n```\n\nThat one works.', done: true })
put(1401, {
  kind: 'tools',
  id: 't_zebra',
  steps: [
    { id: 's1', kind: 'read', title: 'Read the header', status: 'ok' },
    { id: 's2', kind: 'search', title: 'Searched for zebra in the images', status: 'ok' }
  ],
  startedAt: NOW - 400_000,
  endedAt: NOW - 399_000
})
put(1991, { kind: 'text', id: 'r_new', text: 'The latest zebra picture is in place.', done: true })
const EXPECTED = 5 // old:2, code:1, step:1, latest:1

const chat = (id, title, extra = {}) => ({
  id,
  projectId: null,
  dir: `/tmp/helm-e2e-find/${id}`,
  title,
  brain: 'claude',
  access: 'full',
  timeline: [{ kind: 'user', id: `u_${id}`, text: `${title}, please`, at: NOW }, { kind: 'text', id: `t_${id}`, text: 'Done. The lighthouse photo is on the page now.', done: true }],
  running: false,
  needsYou: false,
  createdAt: NOW,
  updatedAt: NOW,
  ...extra
})
const seed = JSON.stringify({
  projects: [],
  chats: {
    c_long: chat('c_long', 'Booking flow review', { timeline, updatedAt: NOW + 5 }),
    c_tidy: chat('c_tidy', 'Fix the contact form email', { pinned: true, updatedAt: NOW + 4 }),
    c_news: chat('c_news', 'Write the yoga studio FAQ', { needsYou: true, updatedAt: NOW + 3 }),
    c_gone: chat('c_gone', 'Plan the bakery landing page', { updatedAt: NOW + 2 })
  },
  draft: { brain: 'claude', access: 'full' },
  activeProjectId: null,
  helpers: {}
})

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
async function shot(name) {
  if (!shots) return
  for (const [w, h] of SIZES) {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
    await sleep(450)
    const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shotDir, `${name}-${w}${theme === 'dark' ? '' : `--${theme}`}.png`), Buffer.from(b64, 'base64'))
  }
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), SIZES[0])
  await sleep(200)
}

const MOD = process.platform === 'win32' ? 'Control' : 'Meta'
const row = (title) => page.locator('aside button, aside [role="button"], nav button, [data-chat-row]').filter({ hasText: title })
const sidebarHas = async (title) => (await page.locator(`[title="${title}"]`).count()) > 0
const findBar = () => page.locator('[data-find-bar]')
const input = () => page.locator('[data-find-input]')
const count = async () => (await page.locator('[data-find-count]').textContent())?.trim() ?? ''
const drawn = () => page.locator('[data-item]').count()
const paints = () =>
  page.evaluate(() => {
    const now = CSS.highlights.get('helm-find-now')
    const all = CSS.highlights.get('helm-find')
    const r = now ? [...now][0] : null
    const box = document.querySelector('[data-chat-scroller]').getBoundingClientRect()
    const b = r?.getBoundingClientRect()
    return { all: all?.size ?? 0, now: now?.size ?? 0, text: r?.toString() ?? '', inView: !!b && b.top >= box.top && b.bottom <= box.bottom, item: r?.startContainer.parentElement?.closest('[data-item]')?.dataset.item ?? null }
  })
const until = async (fn, ms = 4000) => {
  const start = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - start > ms) return v
    await sleep(40)
  }
}
const open = async (title) => {
  await page.locator(`[title="${title}"]`).first().click()
  await sleep(400)
}

try {
  await page.locator('textarea[aria-label="Message"]').waitFor()
  await page.evaluate(async (theme) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme }, profile: { ...s.profile, onboarded: true } })
  }, theme)
  await page.evaluate((s) => localStorage.setItem('helm.state.v1', s), seed)
  await page.reload()
  await page.locator('textarea[aria-label="Message"]').waitFor()
  await sleep(600)

  // ------------------------------------------------------------ find
  await open('Booking flow review')
  await page.locator('[data-chat-scroller]').waitFor()
  const before = await drawn()
  record('find', 'a 2,000-message chat draws only its latest part', before > 0 && before < 200, `${before} items drawn`)

  await page.keyboard.press(`${MOD}+f`)
  await findBar().waitFor({ timeout: 2000 })
  await sleep(80)
  record('find', '⌘F opens the bar, focus in the box', await input().evaluate((el) => document.activeElement === el))

  const t0 = Date.now()
  await input().fill('zebra')
  await page.waitForFunction(() => /\bof\b/.test(document.querySelector('[data-find-count]')?.textContent ?? ''))
  const searchMs = Date.now() - t0
  const c1 = await count()
  record('find', 'it searches the WHOLE chat, not just what is drawn', c1.endsWith(`of ${EXPECTED}`), `"${c1}", ${searchMs} ms from typing to the count (70 ms of it is the typing pause)`)
  record('find', 'typing to a count is fast on 2,000 messages', searchMs < 400, `${searchMs} ms`)
  await sleep(150)
  let p = await paints()
  record('find', 'it starts at the place you are reading', c1 === `${EXPECTED} of ${EXPECTED}` && p.now === 1 && p.text.toLowerCase() === 'zebra' && p.inView, JSON.stringify(p))
  const tint = await page.evaluate(() => ({ all: getComputedStyle(document.documentElement).getPropertyValue('--color-find').trim(), now: getComputedStyle(document.documentElement).getPropertyValue('--color-find-now').trim() }))
  record('find', 'highlights come from theme tokens', !!tint.all && !!tint.now, JSON.stringify(tint))
  await shot('find-bar')

  await page.keyboard.press('Shift+Enter')
  const stepShown = await until(async () => (await paints()).item === '1401' && (await paints()).inView, 6000)
  await sleep(450)
  p = await paints()
  record('find', 'Shift+Enter goes up: a match in a folded tool row opens the row', !!stepShown && p.text.toLowerCase() === 'zebra' && p.inView, `${await count()} ${JSON.stringify(p)}`)
  record('find', 'the row really unfolded', (await page.locator('[data-item="1401"] [data-step-id="s2"]').count()) === 1)
  const sliceSize = await drawn()
  record('find', 'a far match draws only the turns around it', sliceSize > 0 && sliceSize < 200, `${sliceSize} items drawn`)
  await shot('find-step')

  await page.keyboard.press('Shift+Enter')
  await until(async () => (await paints()).item === '901')
  await sleep(120)
  p = await paints()
  record('find', 'a match inside a code block', p.item === '901' && p.text.toLowerCase() === 'zebra' && p.inView, `${await count()} ${JSON.stringify(p)}`)

  const hop = Date.now()
  await page.keyboard.press('Shift+Enter')
  await until(async () => (await paints()).item === '7')
  const hopMs = Date.now() - hop
  await sleep(120)
  p = await paints()
  record('find', 'jumping to an old match loads that part and scrolls to it', p.item === '7' && p.inView && (await count()).startsWith('2 of'), `${await count()}, ${hopMs} ms, ${JSON.stringify(p)}`)
  record('find', 'the jump is quick', hopMs < 1000, `${hopMs} ms`)
  await shot('find-old')

  await page.keyboard.press('Shift+Enter')
  await sleep(150)
  const first = await count()
  await page.keyboard.press('Shift+Enter')
  await until(async () => (await paints()).item === '1991')
  await sleep(120)
  p = await paints()
  record('find', 'going past the first wraps to the last', first.startsWith('1 of') && (await count()).startsWith(`${EXPECTED} of`) && p.item === '1991', `${first} then ${await count()}`)
  await page.keyboard.press('Enter')
  await until(async () => (await paints()).item === '7')
  record('find', 'Enter past the last wraps to the first', (await count()).startsWith('1 of'), await count())

  await input().fill('nothing-here-xyz')
  await until(async () => (await count()) === 'No results')
  record('find', 'no match says so and paints nothing', (await count()) === 'No results' && (await paints()).all === 0)

  await input().fill('zebra')
  await until(async () => /of/.test(await count()))
  await sleep(120)
  await page.keyboard.press('Escape')
  await sleep(150)
  p = await paints()
  record('find', 'Esc closes it and clears the highlights', (await findBar().count()) === 0 && p.all === 0)

  await page.getByRole('button', { name: 'Jump to latest' }).click()
  const back = await until(async () => (await page.locator('[data-item="1999"]').count()) === 1)
  await sleep(250)
  const gap = await page.locator('[data-chat-scroller]').evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
  record('find', 'Jump to latest comes back to the end', !!back && gap < 60, `${gap}px from the bottom, item 1999 drawn: ${!!back}`)

  // ------------------------------------------------------------ archive
  await page.locator('[title="Fix the contact form email"]').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive' }).waitFor()
  const labels = await page.getByRole('menuitem').allTextContents()
  const iArch = labels.findIndex((l) => l.includes('Archive'))
  const iDel = labels.findIndex((l) => l.includes('Delete'))
  record('archive', 'the task menu has Archive above Delete…', iArch >= 0 && iDel === iArch + 1, labels.join(' | '))
  await shot('archive-menu')
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await sleep(250)
  record('archive', 'it leaves the sidebar', !(await sidebarHas('Fix the contact form email')))
  const toastText = await page.locator('[data-toast="shown"]').textContent()
  record('archive', 'the toast says Archived with Undo', /Archived/.test(toastText ?? '') && (await page.locator('[data-toast-action]').count()) === 1, toastText ?? '')
  await shot('archive-toast')
  await page.locator('[data-toast-action]').click()
  await sleep(250)
  record('undo', 'Undo puts it back in the sidebar', await sidebarHas('Fix the contact form email'))
  await sleep(100)

  await open('Fix the contact form email')
  await page.locator('[data-chat-id="c_tidy"] button[aria-label], [data-chat-id="c_tidy"]').first().waitFor()
  await page.locator('[title="Fix the contact form email"]').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await sleep(200)
  record('undo', 'archiving the open task leaves it', (await page.locator('[data-chat-id="c_tidy"]').count()) === 0)
  await page.locator('[data-toast-action]').click()
  await sleep(300)
  record('undo', 'Undo on the open task opens it again', (await page.locator('[data-chat-id="c_tidy"]').count()) === 1)

  // Archive three: one pinned, one waiting in Needs you, one to delete for good.
  const archive = async (title) => {
    await page.locator(`[title="${title}"]`).first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Archive' }).click()
    await sleep(250)
  }
  await archive('Fix the contact form email')
  await archive('Write the yoga studio FAQ')
  await archive('Plan the bakery landing page')
  const inbox = (await page.locator('button', { hasText: 'Needs you' }).first().textContent())?.trim()
  record('archive', 'an archived task is not in Needs you', inbox === 'Needs you', JSON.stringify(inbox))

  await page.locator('[data-nav-item="more"]').click()
  await page.getByRole('menuitem', { name: 'Archived' }).waitFor()
  record('page', 'More has Archived', true)
  await page.getByRole('menuitem', { name: 'Archived' }).click()
  await page.locator('[data-archive-list]').waitFor()
  await sleep(300)
  record('page', 'the page lists the archived tasks', (await page.locator('[data-archived-chat]').count()) === 3)
  await shot('archive-page')

  await page.locator('[data-archive-search]').fill('bakery')
  await sleep(100)
  record('page', 'search by name', (await page.locator('[data-archived-chat]').count()) === 1)
  await page.locator('[data-archive-search]').fill('lighthouse')
  await sleep(100)
  record('page', 'search inside the conversations', (await page.locator('[data-archived-chat]').count()) === 3)
  await page.locator('[data-archive-search]').fill('')
  await sleep(100)

  // Survives a relaunch.
  await sleep(600)
  await page.reload()
  await page.locator('[data-nav-item="more"]').waitFor()
  await sleep(600)
  record('persist', 'still archived after a relaunch', !(await sidebarHas('Plan the bakery landing page')))
  await page.locator('[data-nav-item="more"]').click()
  await page.getByRole('menuitem', { name: 'Archived' }).click()
  await page.locator('[data-archive-list]').waitFor()
  await sleep(200)

  // Restore: exactly as it was.
  await page.locator('[data-archived-chat="c_tidy"] [data-restore]').click()
  await sleep(250)
  record('restore', 'Restore takes it off the page', (await page.locator('[data-archived-chat="c_tidy"]').count()) === 0)
  record('restore', 'it is back in the sidebar', await sidebarHas('Fix the contact form email'))
  await page.locator('[data-archived-chat="c_news"] [data-restore]').click()
  await sleep(SAVED_MS)
  const saved = await page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? '{}').chats)
  record('restore', 'pin, unread and messages come back as they were', saved.c_tidy.pinned === true && saved.c_news.needsYou === true && saved.c_tidy.timeline.length === 2 && saved.c_tidy.archivedAt === undefined, JSON.stringify({ pinned: saved.c_tidy.pinned, unread: saved.c_news.needsYou }))

  // Delete forever asks.
  await page.locator('[data-archived-chat="c_gone"] [data-delete-forever]').click()
  await page.locator('[data-archived-chat="c_gone"] [data-delete-confirm]').waitFor({ timeout: 3000 })
  record('delete', 'Delete forever asks first', (await page.locator('[data-archived-chat="c_gone"]').count()) === 1)
  await shot('archive-delete')
  await page.locator('[data-archived-chat="c_gone"] [data-delete-cancel]').click()
  await sleep(120)
  record('delete', 'Cancel keeps it', (await page.locator('[data-archived-chat="c_gone"] [data-delete-forever]').count()) === 1)
  await page.locator('[data-archived-chat="c_gone"] [data-delete-forever]').click()
  await page.locator('[data-archived-chat="c_gone"] [data-delete-confirm]').click()
  await sleep(SAVED_MS)
  const after = await page.evaluate(() => Object.keys(JSON.parse(window.helm.state.loadSync() ?? '{}').chats ?? {}))
  record('delete', 'confirming deletes it for good', (await page.locator('[data-archived-chat="c_gone"]').count()) === 0 && !after.includes('c_gone'), after.join(','))
  await page.locator('[data-feature-empty]').waitFor({ timeout: 3000 })
  record('delete', 'an empty Archive says how to use it', true)
  await shot('archive-empty')
} catch (err) {
  record('crash', String(err?.stack ?? err).split('\n').slice(0, 4).join(' | '), false)
} finally {
  await app.close().catch(() => undefined)
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed${shots ? `, shots in ${shotDir}` : ''}`)
process.exit(failed.length ? 1 : 0)
