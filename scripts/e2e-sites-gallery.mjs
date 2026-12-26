#!/usr/bin/env node
/**
 * Hidden end-to-end check of the "New site" gallery and the
 * automation fill-in sentence on the REAL app, FakeEngine (no AI usage),
 * scratch profile / chats / ~/Helm:
 *
 *   npm run package && node scripts/e2e-sites-gallery.mjs     (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-sites-gallery.mjs --dev [--theme=light] [--no-shots]
 *
 * Steps: Sites > New site opens a new task with the Sites chip + the gallery;
 * hovering a card shows Preview; Preview opens the sheet; a card fills the
 * composer after the chip and folds the gallery; Send puts the chip (not the
 * hidden line) on the user's bubble; Automations > Create with Helm shows the sentence
 * with Send off; picking weekday + a template turns Send on; Send -> the
 * proposal card -> Create automation -> it is in the Automations list. Also: the
 * first frame after New site / Create with Helm is already final (no glitch), the
 * talk-it-through choices, and the New automation sheet fits 1280x720 and 1512x900.
 * Never on screen (HELM_HIDDEN), never the user's real profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { fortyChats } from './lib/forty-chats.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const theme = arg('theme') ?? 'dark'
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-gallery-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'sites-gallery')
mkdirSync(shotDir, { recursive: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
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
const app = await _electron.launch({ frameRate: 60, ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function shot(name) {
  if (!shots) return
  await sleep(450)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `e2e-${name}${theme === 'dark' ? '' : `--${theme}`}.png`), Buffer.from(b64, 'base64'))
}
const box = () => page.locator('textarea[aria-label="Message"]')
const send = () => page.locator('button[aria-label="Send"]')

/**
 * New site must open without a flicker. Log the DOM on every animation
 * frame from the click: the first frame that left the page must already be the final view
 * (chip + gallery with decoded covers, or the sentence), within 100 ms, and no later frame
 * may move anything.
 */
async function firstFrameCheck(step, click, want) {
  await page.evaluate(() => {
    const log = []
    window.__frameLog = log
    const rect = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]
    }
    const t0 = performance.now()
    const tick = () => {
      const imgs = [...document.querySelectorAll('[data-site-gallery] img')]
      log.push({
        ms: performance.now() - t0,
        onPage: !!document.querySelector('[data-feature-page]'),
        chip: !!document.querySelector('[data-composer] [data-intent-chip]'),
        sentence: !!document.querySelector('[data-automation-sentence]'),
        gallery: rect('[data-site-gallery]'),
        covers: imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0),
        layout: JSON.stringify([rect('[data-composer]'), rect('h1'), rect('[data-site-gallery]')])
      })
      if (log.length < 40) requestAnimationFrame(tick)
    }
    document.addEventListener('click', () => requestAnimationFrame(tick), { once: true, capture: true })
  })
  await click()
  await sleep(900)
  const log = await page.evaluate(() => window.__frameLog)
  const left = log.filter((f) => !f.onPage)
  const first = left[0]
  const ok = !!first && first.chip && (want === 'sites' ? !!first.gallery && first.covers : first.sentence)
  record(step, `first frame after the click is already the final view (${want === 'sites' ? 'chip + gallery + covers' : 'chip + sentence'})`, ok, first ? `+${Math.round(first.ms)} ms` : 'no frame')
  record(step, 'it arrives within 100 ms of the click', !!first && first.ms < 100, first ? `+${Math.round(first.ms)} ms` : '')
  const moved = left.filter((f) => f.layout !== first?.layout)
  record(step, 'no later frame moves anything (no jump, no fade drift)', !!first && moved.length === 0, `${left.length} frames, ${moved.length} different`)
}

try {
  await box().waitFor()
  if (theme !== 'dark') {
    await page.evaluate(async (theme) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme } })
    }, theme)
    await page.reload()
    await box().waitFor()
  }

  // ------------------------------------------------------------ New site
  await page.locator('[data-nav-item="sites"]').click()
  await page.locator('[data-page="sites"]').waitFor()
  await page.locator('[data-page="sites"] button', { hasText: 'New site' }).first().waitFor()
  await sleep(600)
  await shot('sites-page')
  await firstFrameCheck('frame', () => page.locator('[data-page="sites"] button', { hasText: 'New site' }).first().click(), 'sites')
  await page.locator('[data-site-gallery]').waitFor()
  record('site', 'New site opens a new task with the Sites chip in the composer', (await page.locator('[data-composer] [data-intent-chip="sites"]').count()) === 1)
  const tabs = await page.locator('[data-gallery-tab]').allTextContents()
  record('site', 'gallery tabs: Landing pages, Local business, Portfolios, Dashboards, Internal tools, Games', tabs.join('|') === 'Landing pages|Local business|Portfolios|Dashboards|Internal tools|Games', tabs.join('|'))
  const cards = await page.locator('[data-site-template]').count()
  record('site', 'the first tab shows its template cards', cards >= 2, `${cards} cards`)
  await page.waitForFunction(() => [...document.querySelectorAll('[data-site-gallery] img')].every((i) => i.complete && i.naturalWidth > 0))
  record('site', 'every cover image loads', true)
  record('site', 'nothing is sent yet: no chat was made', (await page.locator('[data-chat-text]').count()) === 0)

  // Hover = Preview pill; Preview = sheet with the whole page.
  const first = page.locator('[data-site-template]').first()
  const id = await first.getAttribute('data-site-template')
  await first.hover()
  await sleep(250)
  const pill = page.locator(`[data-template-preview="${id}"]`)
  record('site', 'hovering a card shows its Preview pill', Number(await pill.evaluate((e) => getComputedStyle(e).opacity)) > 0.9)
  await shot('gallery-hover')
  await pill.click()
  await page.locator(`[data-template-sheet="${id}"]`).waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('[data-template-sheet] img')].every((i) => i.complete && i.naturalWidth > 0))
  record('site', 'Preview opens the cover sheet with Use this template', (await page.locator('[data-use-template]').count()) === 1)
  await shot('preview')
  await page.keyboard.press('Escape')
  await page.locator('[data-template-sheet]').waitFor({ state: 'detached' })
  record('site', 'Escape closes the preview, the gallery stays', (await page.locator('[data-site-gallery]').count()) === 1)

  // Arrow keys move along the tabs.
  await page.locator('[data-gallery-tab][aria-selected="true"]').focus()
  await page.keyboard.press('ArrowRight')
  await sleep(150)
  record('site', '→ on the tabs moves to Local business', (await page.locator('[data-gallery-tab][aria-selected="true"]').textContent()) === 'Local business')

  // Pick a template: the brief fills the composer after the chip, the gallery folds.
  await page.locator('[data-gallery-tab="dashboard"]').click()
  await page.locator('[data-site-template="ledger"]').click()
  await page.locator('[data-site-gallery]').waitFor({ state: 'detached' })
  const brief = await box().inputValue()
  record('site', 'picking Ledger fills the composer with its brief', brief.startsWith('Build Ledger, a sales dashboard'), brief.slice(0, 60))
  record('site', 'the chip stays, the gallery folds, Send is on', (await page.locator('[data-composer] [data-intent-chip="sites"]').count()) === 1 && (await send().isEnabled()))
  await shot('picked')

  // Backspace at the very start takes the chip away (and comes back with New site).
  // Let the composer's own focus (cursor to the end, one frame later) settle first.
  await sleep(250)
  await box().evaluate((el) => (el.focus(), el.setSelectionRange(0, 0)))
  await page.keyboard.press('Backspace')
  record('site', 'Backspace at the start removes the chip, the text stays', (await page.locator('[data-composer] [data-intent-chip]').count()) === 0 && (await box().inputValue()) === brief)

  // Send with the chip: the user's bubble shows the chip + the user's text, never the hidden line.
  await page.locator('[data-nav-item="sites"]').click()
  await page.locator('[data-page="sites"] button', { hasText: 'New site' }).first().click()
  await page.locator('[data-site-gallery]').waitFor()
  await page.locator('[data-gallery-tab="game"]').click()
  await page.locator('[data-site-template="pairs"]').click()
  await send().click()
  await page.locator('[data-chat-text]').first().waitFor()
  const bubble = (await page.locator('[data-chat-text]').first().textContent()) ?? ''
  record('site', 'sent: the bubble has the Sites chip and the brief', (await page.locator('[data-chat-text] [data-intent-chip="sites"]').count()) === 1 && bubble.includes('Build Pairs'))
  record('site', 'the hidden line never shows', !bubble.includes('(Tinihero:'))
  await shot('sent')

  // ------------------------------------------------------------ Create with Helm
  await page.locator('[data-nav-item="automations"]').click()
  await page.locator('[data-create-with-helm]').first().waitFor()
  record('auto', 'Create with Tinihero is the primary button in the header, the form is the second choice', ((await page.locator('[data-create-with-helm]').first().getAttribute('class')) ?? '').includes('bg-action'))
  record('auto', 'empty page: two choices, Talk it through with Tinihero first', ((await page.locator('[data-automations-empty] [data-create-choices] [data-choice]').evaluateAll((els) => els.map((e) => e.getAttribute('data-choice')))) ?? []).join(',') === 'talk,form')
  await shot('automations-choices')

  // The form has a way back to talking it through, carrying over what the user typed.
  await page.locator('[data-automations-empty] [data-choice="form"]').click()
  await page.locator('[data-automation-editor]').waitFor()
  await page.getByLabel('Automation name').fill('Check my client sites every morning')
  for (const [w, h] of [[1280, 720], [1512, 900]]) {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
    await sleep(400)
    const fit = await page.evaluate(() => {
      const dlg = document.querySelector('[data-automation-editor]').getBoundingClientRect()
      const foot = document.querySelector('[data-editor-footer]').getBoundingClientRect()
      const body = document.querySelector('[data-editor-body]')
      return { top: dlg.top, bottom: dlg.bottom, footBottom: foot.bottom, vh: window.innerHeight, scrolls: body.scrollHeight > body.clientHeight }
    })
    record('sheet', `${w}x${h}: the sheet fits, Cancel / Create stay visible, the fields scroll`, fit.top >= 0 && fit.bottom <= fit.vh && fit.footBottom <= fit.vh, JSON.stringify(fit))
    if (w === 1280) await shot('sheet-1280x720')
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await sleep(300)
  await page.locator('[data-talk-instead]').click()
  await page.locator('[data-automation-sentence]').waitFor()
  record('sheet', 'Rather talk it through? closes the sheet and opens the sentence with the user\'s words as the work', (await page.locator('[data-automation-editor]').count()) === 0 && (await page.locator('[data-describe-work]').inputValue()) === 'Check my client sites every morning')

  await page.locator('[data-nav-item="automations"]').click()
  await page.locator('[data-create-with-helm]').first().waitFor()
  await sleep(600)
  await firstFrameCheck('frame', () => page.locator('[data-create-with-helm]').first().click(), 'automation')
  await page.locator('[data-automation-sentence]').waitFor()
  record('auto', 'Create with Tinihero opens the sentence with the Automation chip', (await page.locator('[data-automation-sentence] [data-intent-chip="automation"]').count()) === 1)
  record('auto', 'Send is off while blanks are empty, with a quiet hint', !(await send().isEnabled()) && (await page.locator('[data-sentence-hint]').count()) === 1, (await page.locator('[data-sentence-hint]').textContent()) ?? '')
  await page.locator('[data-blank="interval"]').click()
  const intervals = await page.locator('[role="menu"][aria-label="How often"] [role^="menuitem"]').allTextContents()
  record('auto', 'interval menu: hour, day, weekday, week, month', intervals.join('|') === 'hour|day|weekday|week|month', intervals.join('|'))
  await shot('interval-menu')
  await page.locator('[role="menu"][aria-label="How often"] [role^="menuitem"]', { hasText: /^weekday$/ }).click()
  await page.locator('[data-blank="time"]').waitFor()
  record('auto', 'picking weekday fills the blank and adds the time chip (9:00)', ((await page.locator('[data-blank="interval"]').textContent()) ?? '').includes('weekday') && ((await page.locator('[data-blank="time"]').textContent()) ?? '').includes('9:00'))
  record('auto', 'Send still off: the work is empty', !(await send().isEnabled()))
  await page.locator('[data-blank="work"]').click()
  const workMenu = page.locator('[role="menu"][aria-label="What it does"]')
  await workMenu.waitFor()
  const work = await workMenu.locator('[role^="menuitem"]').allTextContents()
  record('auto', 'work menu: Templates, then Describe the work', (await workMenu.textContent())?.includes('Templates') && /Describe the work/.test(work.at(-1) ?? ''), `${work.length} rows`)
  const workIcons = await workMenu.locator('[role^="menuitem"]').evaluateAll((els) => els.map((e) => e.querySelector('svg')?.getAttribute('class') ?? ''))
  record('auto', 'work menu: all 8 templates + Describe the work, no icon twice', work.length === 9 && new Set(workIcons).size === workIcons.length, `${work.length} rows, ${new Set(workIcons).size} icons`)
  await shot('work-menu')
  const pick = (await workMenu.locator('[role^="menuitem"]').first().locator('span span').first().textContent()) ?? ''
  await workMenu.locator('[role^="menuitem"]').first().click()
  await sleep(200)
  record('auto', 'picking a template fills the blank', ((await page.locator('[data-blank="work"]').textContent()) ?? '').includes(pick.trim()), pick)
  record('auto', 'every blank filled: Send is on', await send().isEnabled())
  await shot('ready')

  // Send: the brain proposes it (FakeEngine answers "an automation that runs" with a proposal card).
  await send().click()
  const card = page.locator('[data-proposal-card]')
  await card.waitFor({ timeout: 20_000 })
  const sentText = (await page.locator('[data-chat-text]').last().textContent()) ?? ''
  record('auto', 'sent: the bubble has the Automation chip and the sentence, never the hidden line', (await page.locator('[data-chat-text] [data-intent-chip="automation"]').count()) === 1 && sentText.includes('every weekday at 9:00') && !sentText.includes('(Tinihero:'), sentText.slice(0, 80))
  const cardText = (await card.textContent()) ?? ''
  record('auto', 'the proposal card appears (name + schedule)', /Morning site check/.test(cardText) && /weekday/i.test(cardText), cardText.slice(0, 120))
  await shot('proposal')
  await card.locator('[data-proposal-create]').click()
  await page.locator('[data-proposal-card][data-proposal-state="created"]').waitFor({ timeout: 10_000 })
  record('auto', 'Create automation: the card says Created', true)
  await page.locator('[data-nav-item="automations"]').click()
  await page.locator('[data-automation="Morning site check"]').waitFor({ timeout: 10_000 })
  record('auto', 'it is in the Automations list', true)
  await shot('created-list')
  record('auto', 'with automations: Create with Tinihero stays primary, New automation is the second button', (await page.locator('[data-new-automation]').count()) >= 1)
  await page.locator('[role="tab"]', { hasText: 'Templates' }).click()
  await page.locator('[data-templates]').waitFor()
  await page.locator('[data-toast="shown"]').waitFor({ state: 'detached', timeout: 8000 }).catch(() => undefined)
  record('auto', 'Templates tab starts with the two choices, Talk it through first', ((await page.locator('[data-create-choices] [data-choice]').evaluateAll((els) => els.map((e) => e.getAttribute('data-choice')))) ?? []).join(',') === 'talk,form')
  await shot('templates-tab')

  // ------------------------------------------------------------ sidebar: Show more (40 chats)
  await page.evaluate((st) => localStorage.setItem('helm.state.v1', JSON.stringify(st)), fortyChats())
  await page.reload()
  await box().waitFor()
  await sleep(500)
  const recentIds = async () => (await page.locator('[data-chat-row^="c_more_"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-chat-row')))).filter((id) => Number(id.slice(7)) < 32)
  const wsIds = async () => (await page.locator('[data-chat-row^="c_more_"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-chat-row')))).filter((id) => Number(id.slice(7)) >= 32)
  record('more', 'a workspace shows 5, with its own Show more (3)', (await wsIds()).length === 5 && /\(3\)/.test((await page.locator('[data-show-more="ws:p_e2e_ws"]').textContent()) ?? ''))
  // Recent tasks fills the sidebar down to the bottom nav; Show more is its last row.
  const fillState = () =>
    page.evaluate(() => {
      const sc = document.querySelector('[data-sidebar-scroll]')
      const more = document.querySelector('[data-show-more="recent"]')
      const block = document.querySelector('[data-fill-list="recent"]')
      const rows = [...block.querySelectorAll('[data-chat-row], [data-show-more], [data-show-less]')]
      const last = rows.at(-1)
      const s = sc.getBoundingClientRect()
      const m = more?.getBoundingClientRect()
      const rowH = block.querySelector('[data-chat-row]').getBoundingClientRect().height
      return {
        scrolls: sc.scrollHeight > sc.clientHeight + 1,
        scrollTop: sc.scrollTop,
        moreIsLast: !!more && last === more,
        moreVisible: !!m && m.top >= s.top && m.bottom <= s.bottom,
        gapBelowMore: m ? Math.round(s.bottom - m.bottom) : null,
        rowH: Math.round(rowH),
        count: more?.textContent ?? ''
      }
    })
  for (const [w, h] of [[1512, 900], [1280, 720]]) {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
    await sleep(500)
    if (h < 800) {
      // A short window with an open 8-task workspace only fits the 3-row minimum (then it may scroll):
      // fold the workspace, which must make Recent tasks re-measure and fill the freed space.
      const tiny = await fillState()
      record('more', `${w}x${h} with the workspace open: at least 3 chat rows (scrolling allowed)`, (await recentIds()).length >= 3, JSON.stringify(tiny))
      await page.locator('[data-workspace="client-sites"] button').first().click()
      await sleep(400)
    }
    const f = await fillState()
    const r = await recentIds()
    record('more', `${w}x${h}: Show more is visible and the last row, right above the bottom nav`, f.moreIsLast && f.moreVisible && f.gapBelowMore !== null && f.gapBelowMore < f.rowH + 14, JSON.stringify(f))
    record('more', `${w}x${h}: nothing cut off, the sidebar does not scroll while folded`, !f.scrolls)
    record('more', `${w}x${h}: the pinned and the unread chat keep their place in view`, r[0] === 'c_more_20' && r.includes('c_more_28'), `${r.length} rows`)
    await shot(`sidebar-fill-${w}x${h}`)
  }
  const before = (await recentIds()).length
  await page.locator('[data-show-more="recent"]').focus()
  await page.keyboard.press('Enter')
  await sleep(400)
  record('more', 'Enter on Show more reveals 15 more (keyboard reachable), the last row is Show less', (await recentIds()).length === before + 15 && (await page.locator('[data-show-less="recent"]').count()) === 1, `${before} -> ${(await recentIds()).length}`)
  await page.locator('[data-show-less="recent"]').scrollIntoViewIfNeeded()
  await shot('sidebar-fill-open-1280x720')
  await page.locator('[data-show-less="recent"]').press(' ')
  await sleep(400)
  const back = await fillState()
  record('more', 'Space on Show less snaps back to the fill view, scrolled to the top', (await recentIds()).length === before && back.scrollTop === 0 && back.moreIsLast && !back.scrolls, JSON.stringify(back))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))

  // ------------------------------------------------------------ Settings > Instructions, grouped + Create with Helm
  const instrFile = join(env.HELM_HOME, 'instructions.md')
  await page.keyboard.press(`${process.platform === 'win32' ? 'Control' : 'Meta'}+,`)
  await page.getByRole('button', { name: 'Instructions' }).click()
  await page.locator('[data-instructions-groups]').waitFor()
  await page.waitForFunction(() => !!document.querySelector('textarea[aria-label="About you"]')?.value)
  const groups = await page.locator('[data-instructions-group] h2').allTextContents()
  record('instr', 'the page shows the file as cards: About you, How Tinihero talks, How Tinihero works, Safety, Anything else', groups.join('|') === 'About you|How Tinihero talks|How Tinihero works|Safety|Anything else', groups.join('|'))
  record('instr', 'plain text boxes (not monospace), a token count, Edit as one file', (await page.locator('textarea[aria-label="About you"]').evaluate((e) => !/mono/i.test(getComputedStyle(e).fontFamily))) && (await page.locator('[data-token-count]').count()) === 1 && (await page.locator('[data-instructions-mode="file"]').count()) === 1)
  const beforeFile = readFileSync(instrFile, 'utf8')
  await shot('instructions-groups')
  await page.locator('textarea[aria-label="About you"]').fill('- I run a bakery in Austin.\n- My site is on Squarespace.')
  await page.locator('[data-instructions-save-page]').click()
  await sleep(500)
  const afterFile = readFileSync(instrFile, 'utf8')
  const dropAbout = (t) => t.replace(/\nAbout [^\n]*\n[\s\S]*?\n\n/, '\n')
  record('instr', 'edit a card + Save: the file gets the new About text under its heading', /\nAbout [^\n]*\n- I run a bakery in Austin\.\n- My site is on Squarespace\.\n/.test(afterFile))
  record('instr', 'every other section of the file stays word for word', dropAbout(afterFile) === dropAbout(beforeFile))

  await page.locator('[data-instructions-with-helm]').click()
  await page.locator('[data-composer] [data-intent-chip="instructions"]').waitFor()
  record('instr', 'Create with Tinihero: a new task with the Instructions chip and the short starter', (await box().inputValue()) === 'Help me set up my instructions')
  await send().click()
  const icard = page.locator('[data-instructions-card]')
  await icard.waitFor({ timeout: 20_000 })
  const ibubble = (await page.locator('[data-chat-text]').last().textContent()) ?? ''
  record('instr', 'the bubble shows the chip and the starter, never the hidden line', (await page.locator('[data-chat-text] [data-intent-chip="instructions"]').count()) === 1 && !ibubble.includes('(Tinihero:'))
  const marks = await icard.locator('[data-diff]').evaluateAll((els) => els.map((e) => e.getAttribute('data-diff')))
  record('instr', 'the instructions card marks added and removed lines', marks.includes('add') && marks.includes('del'), marks.join(','))
  await page.locator('[data-toast="shown"]').waitFor({ state: 'detached', timeout: 8000 }).catch(() => undefined)
  await shot('instructions-card')
  await icard.locator('[data-instructions-save]').click()
  await page.locator('[data-instructions-card][data-instructions-state="saved"]').waitFor({ timeout: 10_000 })
  const proposed = readFileSync(instrFile, 'utf8')
  record('instr', 'Save instructions writes the file; the card says Saved', proposed.includes('- Runs a small web agency for local businesses.') && proposed.includes('- Never deploy, push or send anything without a yes.') && proposed.includes('How to work'))
} catch (err) {
  record('crash', String(err?.message ?? err).split('\n')[0], false)
  await shot('failure').catch(() => undefined)
} finally {
  await app.close().catch(() => undefined)
}

writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2))
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed. Results: ${join(out, 'results.json')}`)
process.exit(failed.length ? 1 : 0)
