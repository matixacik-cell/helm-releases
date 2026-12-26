#!/usr/bin/env node
/**
 * Hidden end-to-end check of the Together page on the REAL app: FakeEngine and HELM_FAKE_TOGETHER
 * (two shared projects + two people instead of Work together). No AI usage, no network,
 * scratch profile / folders:
 *
 *   npm run package && node scripts/e2e-together-ui.mjs      (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-together-ui.mjs --dev [--theme=light] [--no-shots]
 *
 * Steps: Together opens at once (measured) with both cards and sidebar avatars; the corner dot while
 * working; a friend arrives; Sync now; conflict -> Let Helm merge; Join (Work together's sheet: a typo,
 * then a real code); Share; Leave; the page's states; a chat an older version saved (its screenshot and
 * console kinds, an intent that is gone) opens as an ordinary one.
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
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-together-ui-'))
const shotDir = arg('shots') ?? join(root, 'docs', 'screenshots', 'together')
mkdirSync(shotDir, { recursive: true })
const siteDir = join(out, 'work', 'acme-site')
/** The first canned project (src/shared/together-fake.ts FAKE_APP_DIR): a name only, never a folder here. */
const appDir = '/Users/you/Projects/rescue-animals'
mkdirSync(siteDir, { recursive: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_FAKE_ENGINE: '1',
  HELM_FAKE_TOGETHER: '1',
  HELM_FAKE_TOGETHER_DIRS: siteDir,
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
  await sleep(350)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}${theme === 'dark' ? '' : `--${theme}`}.png`), Buffer.from(b64, 'base64'))
}
const fakeT = (fn, a) => app.evaluate(({}, [fn, a]) => globalThis.__helmTest.togetherFake[fn](...(a ?? [])), [fn, a])
const has = async (sel) => (await page.locator(sel).count()) > 0
const attr = (sel, a) => page.locator(sel).first().getAttribute(a)
/** Click `sel` in the page and time how long until `until` is on screen (ms, painted frame). */
const timedClick = (sel, until) =>
  page.evaluate(
    ([sel, until]) =>
      new Promise((done) => {
        const t0 = performance.now()
        document.querySelector(sel).click()
        const look = () => (document.querySelector(until) ? requestAnimationFrame(() => done(performance.now() - t0)) : requestAnimationFrame(look))
        look()
      }),
    [sel, until]
  )

const seedState = (extra = {}) => ({
  projects: [{ id: 'p_site', name: 'acme-site', path: siteDir, color: '#5ba4f7' }],
  chats: {},
  draft: { brain: 'claude', access: 'full' },
  activeProjectId: null,
  helpers: {},
  ...extra
})

try {
  await page.locator('textarea[aria-label="Message"]').waitFor()
  await page.evaluate(
    async ([theme, st]) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme } })
      localStorage.setItem('helm.state.v1', JSON.stringify(st))
    },
    [theme, seedState()]
  )
  await page.reload()
  await page.locator('textarea[aria-label="Message"]').waitFor()
  // Helm loads the nav pages' code once it is idle after start (App.tsx); a person's first click comes later than that.
  await sleep(2500)

  // --- open
  record('open', 'sidebar: avatars next to the shared workspace', (await page.locator('[data-workspace="acme-site"] [data-avatar]').count()) === 2)
  const openMs = await timedClick('[data-nav-item="together"]', '[data-shared-project]')
  record('open', 'Together opens with its cards in under 100 ms', openMs < 100, `${openMs.toFixed(1)} ms`)
  const names = await page.locator('[data-shared-project]').evaluateAll((els) => els.map((e) => e.getAttribute('data-shared-project')))
  record('open', 'both shared projects listed', names.join(',') === 'rescue-animals,acme-site', names.join(','))
  record('open', "the other person's live line", ((await page.locator('[data-shared-project="rescue-animals"] [data-activity]').textContent()) ?? '').startsWith("Parker's Tinihero: making the boss slower"))
  record('open', 'sync in plain words', /^Synced \d+ s ago$/.test((await page.locator('[data-shared-project="acme-site"] [data-sync-state]').textContent()) ?? ''))

  // --- avatars
  await fakeT('people', [appDir, { working: true }, { working: true, activity: 'adding a coin counter' }])
  await page.locator('[data-shared-project="rescue-animals"] [data-avatar="Parker"] [data-avatar-dot]').waitFor()
  record('avatars', 'working = a small dot on the corner, no animation', (await page.locator('[data-shared-project="rescue-animals"] [data-avatar="Parker"] [data-avatar-dot] circle').evaluate((e) => getComputedStyle(e).animationName)) === 'none')
  const tip = await attr('[data-shared-project="rescue-animals"] [data-avatar="Parker"]', 'aria-label')
  record('avatars', 'hover words', /^Parker · making the boss slower · (just now|\d+ min ago)$/.test(tip ?? ''), tip)
  await page.evaluate(() => document.querySelector('[data-page="together"] .overflow-y-auto')?.scrollTo(0, 0))
  await shot('e2e-avatars-working')
  const site = (await fakeT('list')).find((p) => p.workspace === siteDir)
  await fakeT('patch', [siteDir, { people: [...site.people, { ...site.people[1], id: 'u-ana', name: 'Ana', initial: 'A', working: false, activity: '' }] }])
  await page.locator('[data-shared-project="acme-site"] [data-avatar="Ana"]').waitFor()
  record('avatars', 'a friend who arrives hatches in (once)', await page.locator('[data-shared-project="acme-site"] [data-avatar="Ana"]').evaluate((el) => el.classList.contains('avatar-arrive')))
  record('avatars', 'the sidebar row shows the newcomer too', (await page.locator('[data-workspace="acme-site"] [data-avatar]').count()) === 3)

  // --- sync
  const syncMs = await timedClick('[data-shared-project="acme-site"] [data-sync-now]', '[data-shared-project="acme-site"] [data-sync-state="syncing"]')
  record('sync', 'Sync now says Syncing… at once', syncMs < 100, `${syncMs.toFixed(1)} ms`)
  await page.waitForFunction(() => document.querySelector('[data-shared-project="acme-site"] [data-sync-state]')?.getAttribute('data-sync-state') === 'idle')
  record('sync', 'then Synced just now', ((await page.locator('[data-shared-project="acme-site"] [data-sync-state]').textContent()) ?? '') === 'Synced just now')
  await fakeT('patch', [siteDir, { sync: { state: 'conflict', lastAt: Date.now(), message: 'Parker changed the same lines in Hero.tsx' } }])
  await page.locator('[data-shared-project="acme-site"] [data-resolve]').click()
  await sleep(100)
  record('sync', 'conflict: Let Tinihero merge asks main', (await fakeT('calls')).includes(`resolve:${siteDir}`))

  // --- join / share (Work together's own sheets)
  await page.locator('[data-join-open]').click()
  const joinBox = page.locator('[data-join-sheet] input, [data-join-sheet] textarea').first()
  await joinBox.fill('HELM-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE')
  await page.locator('[data-join-error]').first().waitFor()
  record('join', 'a mistyped code says so before anything downloads', true, (await page.locator('[data-join-error]').first().textContent()) ?? '')
  const newCode = await app.evaluate(() => globalThis.__helmTest.togetherFake.newCode('https://github.com/acme/yoga-site'))
  await joinBox.fill(newCode)
  await page.locator('[data-join-confirm]').click()
  // Work together's Join adds the folder as a workspace and opens a task there.
  await page.locator('[data-workspace="yoga-site"]').waitFor({ timeout: 20_000 })
  record('join', 'a real code joins: the project is a workspace, with its avatars in the sidebar', (await page.locator('[data-workspace="yoga-site"] [data-avatar]').count()) === 2)
  await page.locator('[data-nav-item="together"]').click()
  await page.waitForFunction(() => document.querySelectorAll('[data-shared-project]').length === 3)
  record('join', 'and a third card on Together', true)
  await page.locator('[data-share-open]').click()
  await page.locator('[data-share-workspace="acme-site"]').click()
  await page.waitForFunction(() => document.querySelector('[data-share-sheet] [data-share-code]')?.getAttribute('data-share-code'))
  const shared = (await fakeT('list')).find((p) => p.workspace === siteDir)
  record('share', "Share a project -> Work together's sheet with the project's code", (await attr('[data-share-sheet] [data-share-code]', 'data-share-code')) === shared.code)
  await shot('e2e-together-share')
  await page.keyboard.press('Escape')

  // --- leave
  const joined = (await fakeT('list')).find((p) => p.repo === 'https://github.com/acme/yoga-site')
  await page.locator('[data-shared-project]').nth(2).scrollIntoViewIfNeeded()
  await page.locator('[data-shared-project]').nth(2).locator('[data-leave]').click()
  await page.waitForFunction(() => document.querySelectorAll('[data-shared-project]').length === 2)
  record('leave', 'Leave takes the card away', (await fakeT('calls')).includes(`leave:${joined.workspace}`))

  // --- the page's states
  const before = await fakeT('list')
  const gitOnly = before.filter((p) => p.workspace === siteDir)
  const once = (label) => page.evaluate((label) => [...document.querySelectorAll('[data-page="together"] button')].filter((b) => b.textContent?.trim() === label).length, label)
  const words = () => page.locator('[data-channel-words]').textContent()
  await fakeT('set', [[]])
  await page.waitForFunction(() => document.querySelectorAll('[data-shared-project]').length === 0)
  record('page', 'empty: the slim 3-step line shows', (await page.locator('[data-how-step]').count()) === 3)
  record('page', 'empty: each header button appears once', (await once('Join with a code')) === 1 && (await once('Share a project')) === 1)
  record('page', 'empty: Online with the user\'s name', (await words()) === 'Online' && (await has('[data-you-card] [data-avatar]')))
  record('page', 'your projects: a row with its readiness and Share', ((await page.locator('[data-workspace-row="acme-site"] [data-readiness]').textContent()) ?? '').startsWith('On GitHub: acme/acme-site') && (await has('[data-workspace-row="acme-site"] [data-row-share]')))
  const rowY = () => page.locator('[data-your-projects]').evaluate((e) => e.getBoundingClientRect().top)
  const y0 = await rowY()
  await fakeT('channel', ['offline'])
  await page.waitForFunction(() => document.querySelector('[data-you-card]')?.getAttribute('data-channel') === 'offline')
  record('page', 'offline: says so, and nothing moved', (await words()) === 'Offline: check your internet' && (await rowY()) === y0)
  await fakeT('channel', ['not-set-up'])
  await page.waitForFunction(() => document.querySelector('[data-you-card]')?.getAttribute('data-channel') === 'not-set-up')
  record('page', 'no channel: Not set up', (await words()) === 'Not set up')
  await fakeT('channel', ['online'])
  await page.waitForFunction(() => document.querySelector('[data-you-card]')?.getAttribute('data-channel') === 'online')
  await fakeT('set', [gitOnly])
  await page.waitForFunction(() => document.querySelectorAll('[data-shared-project]').length === 1)
  await fakeT('people', [gitOnly[0].workspace, { working: false, activity: '' }])
  await page.waitForFunction(() => document.querySelectorAll('[data-shared-project] [data-avatar]').length === 2)
  record('page', 'shared: 2 avatars on the card, the 3-step line is gone', (await page.locator('[data-shared-project] [data-avatar]').count()) === 2 && !(await has('[data-how-steps]')))
  record('page', 'shared row: Shared + code, Copy code, Stop sharing', ((await page.locator('[data-workspace-row="acme-site"] [data-shared-tag]').textContent()) ?? '').startsWith('Shared · HELM-') && (await has('[data-workspace-row="acme-site"] [data-copy-code]')) && (await has('[data-workspace-row="acme-site"] [data-stop-sharing]')))
  const cardH = () => page.locator('[data-shared-project]').first().evaluate((e) => e.getBoundingClientRect().height)
  const h0 = await cardH()
  await fakeT('people', [gitOnly[0].workspace, { working: true, activity: 'fixing the hero', at: Date.now() }])
  await page.locator('[data-shared-project] [data-activity]').first().waitFor()
  record('page', 'presence arriving does not change the card height', (await cardH()) === h0)
  await fakeT('set', [before])
  await page.waitForFunction(() => document.querySelectorAll('[data-shared-project]').length === 2)

  // --- a chat an older version saved: kinds and an intent this version no longer makes
  await sleep(1800) // the app saves when it is quiet (up to 1.4 s); a save still waiting would be written on reload
  const st = await page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1')))
  const now = Date.now()
  st.chats.c_game = {
    id: 'c_game', projectId: null, dir: join(out, 'chats', 'game'), title: 'Boss fight', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now, updatedAt: now + 1,
    timeline: [
      { kind: 'user', id: 'u1', text: 'The volcano boss is way too fast, make it slower', intent: 'roblox', at: now },
      { kind: 'roblox-console', id: 'k1', lines: [{ at: now, kind: 'error', text: 'ServerScriptService.Server.Boss:42: attempt to index nil with "Humanoid"' }, { at: now + 1, kind: 'output', text: 'Boss spawned' }] },
      { kind: 'text', id: 'x1', text: 'The boss walks at 14 now. I fixed the Boss:42 error and played again: no errors left.', done: true },
      { kind: 'roblox-shot', id: 's1', path: join(root, 'build', 'icon.png'), at: now }
    ]
  }
  await page.evaluate((st) => localStorage.setItem('helm.state.v1', JSON.stringify(st)), st)
  await page.reload()
  await page.locator('[data-chat-row="c_game"]').click()
  await page.locator('[data-steps-toggle]').click()
  await page.locator('[data-picture-key="saved:s1"]').waitFor()
  record('chat', 'a saved screenshot = a step that opens it, no card', (await page.locator('[data-chat-scroller] img').count()) === 0)
  record('chat', 'console lines = a step', ((await page.locator('[data-chat-scroller]').textContent()) ?? '').includes('Read the console'))
  record('chat', 'an intent that is gone draws no chip', !(await has('[data-chat-scroller] [data-intent-chip]')))
  await sleep(300)
  await shot('e2e-older-chat')
  // A second open (the page was shown before): still instant.
  await page.locator('[data-nav-item="sites"]').click()
  await sleep(300)
  const again = await timedClick('[data-nav-item="together"]', '[data-shared-project]')
  record('open', 'opening Together again is instant too', again < 100, `${again.toFixed(1)} ms`)
} catch (err) {
  record('run', 'no crash', false, err instanceof Error ? err.stack : String(err))
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64')).catch(() => null)
  if (b64) writeFileSync(join(out, 'fail.png'), Buffer.from(b64, 'base64')), console.log(`debug shot: ${join(out, 'fail.png')}`)
} finally {
  await app.close().catch(() => undefined)
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed${theme === 'dark' ? '' : ` (${theme})`}`)
process.exit(failed.length ? 1 : 0)
