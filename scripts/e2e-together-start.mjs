#!/usr/bin/env node
/**
 * A brand-new Helm with no projects shares its first one, hidden, free, on a scratch profile
 * (fake realtime, a stand-in for GitHub's gh that makes a local bare repo; never real GitHub):
 * Together empty > Share a project > add a folder right in the sheet > Put it on GitHub (private)
 * > the code screen > Copy invite message. Shots at 2x into test-output/screenshots/together/share-*.
 *
 *   npm run build && node scripts/e2e-together-start.mjs --dev [--theme=light] [--no-shots]
 */
import './lib/forget-dist-on-exit.mjs'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeRealtime } from './lib/fake-realtime.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const theme = argv.find((a) => a.startsWith('--theme='))?.slice(8) ?? 'dark'
const exe = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (exe && !existsSync(exe)) (console.error(`No app at ${exe}.`), process.exit(2))
const shotDir = join(root, 'test-output', 'screenshots', 'together')
mkdirSync(shotDir, { recursive: true })

const out = mkdtempSync(join(tmpdir(), 'helm-e2e-start-'))
const folder = join(out, 'work', 'my first site')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, 'index.html'), '<h1>Hi</h1>\n')
writeFileSync(join(folder, '.env'), 'SECRET=never-shared\n')
const fakeGh = join(out, 'gh')
copyFileSync(join(root, 'scripts', 'lib', 'fake-gh.mjs'), fakeGh)
chmodSync(fakeGh, 0o755)
const ghDir = join(out, 'github')
mkdirSync(ghDir)
const empty = join(out, 'empty.env')
writeFileSync(empty, '')
const realtime = await startFakeRealtime({ key: 'anon-test' })
const env = { ...process.env }
for (const k of Object.keys(env)) if (/^(HELM_|DEEPSEEK_GATE|ANTHROPIC_|OPENAI_API|ELECTRON_RUN)/.test(k)) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(out, 'profile'),
  HELM_ENV_FILE: empty,
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_HOME: join(out, 'home'),
  HELM_KNOWLEDGE_DIR: join(out, 'kb'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_TEST_FOLDER: folder,
  HELM_GH_PATH: fakeGh,
  FAKE_GH_DIR: ghDir,
  HELM_TOGETHER_URL: realtime.url,
  HELM_TOGETHER_KEY: 'anon-test'
})

const results = []
const record = (name, pass, detail = '') => {
  results.push(pass)
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 200)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: out, timeout: 90_000 })
let crashed = false
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  await page.waitForFunction(() => !!window.helm?.together)
  await page.evaluate(async (t) => {
    await window.helm.onboarding.finish({ name: 'Parker', about: '' })
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: t } })
  }, theme)
  await page.reload()
  await page.waitForFunction(() => !!window.helm?.together)
  const shot = async (name) => {
    if (!shots) return
    await sleep(450)
    const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shotDir, `share-${name}-${theme}.png`), Buffer.from(b64, 'base64'))
  }

  await page.locator('[data-nav-item="together"]').click()
  await page.locator('[data-no-workspaces]').waitFor()
  record('no projects: Your projects has a real Add a project folder button', (await page.locator('[data-add-project]').count()) === 1)
  await page.locator('[data-share-open]').click()
  await page.locator('[data-share-drop]').waitFor()
  record('Share a project with no projects: the drop zone and Select folder are in the sheet', (await page.locator('[data-share-drop] [data-add-workspace-select]').count()) === 1)
  await shot('1-empty')

  await page.locator('[data-share-drop] [data-add-workspace-select]').click()
  await page.locator('[data-share-github-step="ready"]').waitFor()
  record('after picking a folder the flow continues in the sheet: Put it on GitHub', true)
  record('the folder became a workspace', (await page.locator('[data-workspace="my first site"]').count()) === 1)
  await shot('2-github')

  await page.locator('[data-publish-github]').click()
  await page.locator('[data-share-big]').waitFor()
  await page.waitForFunction(() => /^HELM-/.test(document.querySelector('[data-share-big]')?.textContent ?? ''), null, { timeout: 8000 })
  const code = await page.locator('[data-share-sheet] [data-share-code]').getAttribute('data-share-code')
  record('the code screen shows one short code', /^HELM-[2-9A-Z]{4}-[2-9A-Z]{3}$/.test(code ?? '') && (await page.locator('[data-share-big]').textContent()) === code, code ?? '')
  const bare = join(ghDir, 'my-first-site.git')
  const files = execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'HEAD'], { encoding: 'utf8' }).trim().split('\n')
  record('the repo got the project and never the .env', JSON.stringify(files) === '["index.html"]', files.join(','))
  record('the three short steps are under it', ((await page.locator('[data-share-steps]').textContent()) ?? '').includes('Join with a code'))
  await page.locator('[data-share-invite]').click()
  await sleep(200)
  const clip = await app.evaluate(() => globalThis.__helmTest.testSink.clipboard.at(-1))
  record('Copy invite message: the link, the code and where to download Tinihero', /helm:\/\/join\/HELM-/.test(clip) && clip.includes(code) && clip.includes('tinihero/releases/latest'), clip.split('\n')[0])
  await shot('3-code')
} catch (err) {
  crashed = true
  console.error(`FAILED: ${err instanceof Error ? err.message : String(err)}`)
} finally {
  await app.close().catch(() => undefined)
  await realtime.close?.()
}
const pass = results.filter(Boolean).length
console.log(`\n${pass}/${results.length} passed (${theme})`)
process.exit(crashed || pass !== results.length ? 1 : 0)
