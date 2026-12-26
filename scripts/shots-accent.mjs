#!/usr/bin/env node
/**
 * Hidden screenshots of the accent words (the colored key word) on the REAL
 * app, FakeEngine (no AI usage), scratch profile, in each look:
 *
 *   npm run package && node scripts/shots-accent.mjs        (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/shots-accent.mjs --dev
 *   [--looks=dark,light,mono,ember--light]   (default: dark,light + the 3 other themes on home)
 *
 * Writes test-output/screenshots/accent-<page>--<look>.png for: home (Plan pill on, model
 * chip), automations, sites, knowledge, skills, wiki (not generated), profile,
 * onboarding. Also checks every [data-accent] sits where the design rules allow
 * (a heading, the Plan pill, the model chip, the wiki tree note, a Profile stat).
 * Never on screen (HELM_HIDDEN), never the user's real profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const isWin = process.platform === 'win32'
const shotPrefix = arg('prefix') ? `${arg('prefix')}-` : ''
const looksArg = argv.find((a) => a.startsWith('--looks='))?.slice(8)
const LOOKS = looksArg ? looksArg.split(',') : ['dark', 'light', 'mono', 'ember', 'liquid-glass', 'mono--light', 'ember--light', 'liquid-glass--light']
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
mkdirSync(shotDir, { recursive: true })
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0

for (const look of LOOKS) {
  const theme = look.includes('light') ? 'light' : 'dark'
  const colorway = ['mono', 'ember', 'liquid-glass'].find((p) => look.includes(p)) ?? 'codex'
  const full = look === 'dark' || look === 'light'
  // The welcome has no accent word: only the app's own screens are checked.
  for (const onboarding of [false]) {
    const out = mkdtempSync(join(tmpdir(), 'helm-accent-'))
    const site = join(out, 'harbor-bakery')
    mkdirSync(site)
    writeFileSync(join(site, 'index.html'), '<!doctype html><title>Harbor</title><h1>Harbor</h1>')
    const userData = join(out, 'userData')
    mkdirSync(userData)
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({ profile: onboarding ? { name: '', onboarded: false } : { name: 'Morgan', onboarded: true }, appearance: { theme, colorway } })
    )
    const env = { ...process.env }
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
    Object.assign(env, {
      HELM_HIDDEN: '1',
      HELM_SCALE: '2',
      HELM_FAKE_ENGINE: '1',
      HELM_USER_DATA: userData,
      HELM_ENV_FILE: join(out, 'empty.env'),
      HELM_TEST_FOLDER: site,
      HELM_CHATS_DIR: join(out, 'chats'),
      HELM_HOME: join(out, 'Helm'),
      HELM_SKILLS_DIR: join(out, 'skills'),
      HELM_CLAUDE_DIR: join(out, 'claude'),
      HELM_WORKTREES_DIR: join(out, 'worktrees'),
      HELM_UPDATE_DELAY_MS: '600000000',
      HELM_AUTOMATIONS_OS: 'off',
      ...(onboarding ? { HELM_FORCE_ONBOARDING: '1' } : {})
    })
    writeFileSync(env.HELM_ENV_FILE, '')
    const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
    const page = await app.firstWindow()
    page.setDefaultTimeout(20_000)
    const shot = async (name) => {
      await sleep(400)
      const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
      writeFileSync(join(shotDir, `${shotPrefix}accent-${name}--${look}.png`), Buffer.from(b64, 'base64'))
      console.log(`wrote ${shotPrefix}accent-${name}--${look}.png`)
    }
    /** Every accent word on screen: where it is, and is it an allowed spot? */
    const checkAccents = async (name, min = 1) => {
      const found = await page.evaluate(() =>
        [...document.querySelectorAll('[data-accent]')].map((el) => {
          const ok = !!el.closest('h1, [data-plan-pill], [aria-label^="Brain:"], [data-stat="Current streak"], [data-wiki-empty]')
          const cs = getComputedStyle(el)
          return { where: el.getAttribute('data-accent'), text: el.textContent ?? '', ok, clip: cs.backgroundClip || cs.webkitBackgroundClip, image: cs.backgroundImage.slice(0, 16) }
        })
      )
      const bad = found.filter((f) => !f.ok || !/text/.test(f.clip) || !/gradient/.test(f.image))
      const pass = found.length >= min && bad.length === 0
      if (!pass) failures++
      console.log(`${pass ? 'PASS' : 'FAIL'}  [${look}] ${name}: ${found.map((f) => `${f.where}:"${f.text}"`).join(', ')}${bad.length ? `  BAD ${JSON.stringify(bad)}` : ''}`)
    }
    try {
      if (onboarding) {
        await page.locator('h1', { hasText: 'Welcome to Tinihero' }).waitFor()
        await checkAccents('onboarding')
        await shot('onboarding')
        continue
      }
      await page.getByLabel('Message').waitFor()
      // A workspace + one chat today (Profile shows a 1-day streak).
      const now = Date.now()
      await page.evaluate(
        ({ site, now }) =>
          localStorage.setItem(
            'helm.state.v1',
            JSON.stringify({
              projects: [{ id: 'proj_a', name: 'harbor-bakery', path: site, color: '#5b9cf5' }],
              chats: {
                c1: { id: 'c1', projectId: 'proj_a', title: 'Make the menu work on phones', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now - 60000, updatedAt: now - 60000, timeline: [{ kind: 'user', id: 'u1', text: 'Make the menu work on phones', at: now - 60000 }, { kind: 'text', id: 't1', text: 'Done: the menu opens on tap now.', done: true }] }
              },
              draft: { brain: 'claude', access: 'full' },
              activeProjectId: null,
              helpers: {}
            })
          ),
        { site, now }
      )
      await page.reload()
      await page.getByLabel('Message').waitFor()
      // Home: Plan mode on (⇧Tab in the box), so the Plan pill shows next to the model chip.
      await page.getByLabel('Message').focus()
      await page.keyboard.press('Shift+Tab')
      await page.locator('[data-plan-pill]').waitFor()
      await checkAccents('home', 3)
      await shot('home')
      if (!full) continue
      for (const key of ['automations', 'sites', 'knowledge', 'skills']) {
        await page.locator(`[data-nav-item="${key}"]`).click()
        await page.locator(`[data-feature-page="${key}"] [data-accent]`).first().waitFor()
        await checkAccents(key)
        await shot(key)
      }
      // Repo Wiki of the workspace (not generated yet).
      await page.locator('[data-workspace="harbor-bakery"]').first().click()
      await page.locator('[data-nav-item="more"]').click()
      await page.locator('[role="menu"][aria-label="More"] [role^="menuitem"]', { hasText: 'Repo Wiki' }).click()
      await page.locator('[data-feature-page="wiki"] [data-wiki-empty] [data-accent]').waitFor()
      await page.locator('[data-feature-page="wiki"] h1 [data-accent]').first().waitFor()
      await checkAccents('wiki', 2)
      await shot('wiki')
      // Profile.
      await page.keyboard.press(isWin ? 'Control+,' : 'Meta+,')
      await page.locator('nav[aria-label="Settings pages"] button', { hasText: 'Profile' }).click()
      await page.locator('main[aria-label="Settings"] [data-accent]').first().waitFor()
      await checkAccents('profile', 2)
      await shot('profile')
    } catch (e) {
      failures++
      console.log(`FAIL  [${look}] ${e instanceof Error ? e.message.split('\n')[0] : e}`)
    } finally {
      await app.close().catch(() => undefined)
      rmSync(out, { recursive: true, force: true })
    }
  }
}
console.log(failures ? `${failures} check(s) failed` : 'all accent checks passed')
process.exit(failures ? 1 : 0)
