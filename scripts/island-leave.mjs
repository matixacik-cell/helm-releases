#!/usr/bin/env node
/**
 * How long after the pointer leaves does the Dynamic Island start to fold?
 * Hidden, FakeEngine (no AI usage), under the no-real-files rule. Plays four exits (scripts/lib/island-leave.mjs)
 * with two task rows in the card and reports leaving the card -> the first frame where the shape really moved.
 *
 *   npm run package && node scripts/island-leave.mjs [--label=after] [--rounds=7] [--fps=120]
 *   npm run build && node scripts/island-leave.mjs --dev ...
 * Numbers -> test-output/island-leave-<label>.json
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'
import { installProbe, measureExit, measureReverse, summarize } from './lib/island-leave.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const label = arg('label') ?? 'after'
const rounds = Number(arg('rounds') ?? 7)
const fps = Number(arg('fps') ?? 120)
const out = mkdtempSync(join(tmpdir(), 'helm-island-leave-'))

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_FAKE_ENGINE: '1',
  HELM_ISLAND_NOTCH: '185x32',
  HELM_ISLAND_FPS: String(fps),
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
guardRun(env, { scratch: out })
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const box = page.locator('textarea[aria-label="Message"]')
await box.waitFor()
await page.keyboard.press('Meta+,')
await page.locator('[data-settings-nav] button', { hasText: 'Appearance' }).first().click()
await page.locator('[data-setting="island-on"] button[role="switch"]').click()
await page.keyboard.press('Escape')
await box.waitFor()
let ip = null
for (let i = 0; i < 100 && !ip; i++) {
  ip = app.windows().find((w) => w.url().includes('island.html')) ?? null
  if (!ip) await sleep(50)
}
await ip.waitForSelector('[data-island]')
for (const text of ['Look at the header, take your time', 'Check the footer too, take your time']) {
  await box.fill(text)
  await page.locator('button[aria-label="Send"]').click()
  await sleep(300)
  await page.keyboard.press('Meta+n')
  await box.waitFor()
}
await ip.waitForSelector('[data-island-status="working"]')
await sleep(700)

const hasWatch = await app.evaluate(() => typeof globalThis.__helmTest.island.test.setCursor === 'function')
await installProbe(ip)
const report = { label, fps, rounds, watch: hasWatch, exits: {} }
const run = async (key, name, opts) => {
  const r = []
  for (let i = 0; i < rounds; i++) r.push(await measureExit(app, ip, name, opts))
  report.exits[key] = { flip: summarize(r, 'flipMs'), visible: summarize(r, 'visibleMs'), raw: r.map((x) => x.visibleMs) }
  const v = report.exits[key].visible
  console.log(`${key}: leave -> first visible fold frame  median ${v.median ?? 'never'} ms, worst ${v.max ?? 'never'} ms, never folded ${v.neverFolded}/${v.rounds}  (attribute flip median ${report.exits[key].flip.median ?? 'never'} ms)`)
}
await run('slow', 'slow')
await run('flick', 'flick')
await run('top (no event past the edge)', 'top')
await run('side (no event past the edge)', 'side')
// Without the main-process check the page depends on this event, so show what it does when it does arrive.
if (!hasWatch) {
  await run('top (mouseleave arrives)', 'top', { leaveEvent: true })
  await run('side (mouseleave arrives)', 'side', { leaveEvent: true })
}
report.reverse = await measureReverse(app, ip)
console.log('re-enter during the fold:', JSON.stringify({ ...report.reverse, share: undefined }))
await app.close().catch(() => undefined)
mkdirSync(join(root, 'test-output'), { recursive: true })
const file = join(root, 'test-output', `island-leave-${label}.json`)
writeFileSync(file, JSON.stringify(report, null, 2))
console.log(`-> ${file}`)
