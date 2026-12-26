#!/usr/bin/env node
/**
 * The Sites page's pictures in the REAL app, hidden and free: 20 animated plain HTML sites are photographed.
 * One hidden capture window at a time, none left after, never on screen, small files on disk, and the main
 * process's memory stays flat (the last ten pictures against the first ten).
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-site-pictures.mjs [--exe=<packed Helm>]     (about a minute)
 */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'helm-e2e-site-pictures-')))
const SITES = 20
/** Stop at once above this, whatever the reason. */
const LIMIT_MB = 1500
const dirs = Array.from({ length: SITES }, (_, i) => {
  const dir = join(scratch, `ZZ-TEST site ${i + 1}`)
  mkdirSync(dir)
  writeFileSync(join(dir, 'index.html'), `<!doctype html><style>@keyframes m{to{translate:600px 200px}}body{font:80px Helvetica;background:hsl(${i * 18} 60% 90%)}b{position:absolute;width:500px;height:300px;background:hsl(${i * 18} 60% 40%);animation:m 1s linear infinite}</style><h1>ZZ-TEST ${i + 1}</h1><b></b>`)
  return dir
})
const env = { ...process.env, HELM_HIDDEN: '1', HELM_SCALE: '1', HELM_FAKE_ENGINE: '1', HELM_USER_DATA: join(scratch, 'userData'), HELM_CHATS_DIR: join(scratch, 'Chats'), HELM_HOME: join(scratch, 'Helm'), HELM_SKILLS_DIR: join(scratch, 'skills'), HELM_WORKTREES_DIR: join(scratch, 'worktrees'), HELM_ENV_FILE: join(scratch, 'empty.env') }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
writeFileSync(env.HELM_ENV_FILE, '')

const exe = process.argv.find((a) => a.startsWith('--exe='))?.slice(6)
const app = await _electron.launch({ freeFrames: false, ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
let failed = 0
const check = (name, ok, detail) => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  -- ${detail}`)
}
try {
  const page = await app.firstWindow()
  await page.waitForFunction(() => !!window.helm)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setFrameRate(1))
  await page.evaluate((all) => {
    window.__pictures = []
    window.helm.sites.onPicture((p) => window.__pictures.push({ id: p.id, length: p.src.length }))
    return Promise.all(all.map((dir) => window.helm.sites.picture(dir)))
  }, dirs)
  const sizes = []
  let most = 0
  let visible = 0
  let top = 0
  let done = 0
  for (const t0 = Date.now(); done < SITES && Date.now() - t0 < 100_000; ) {
    const now = await app.evaluate(({ app: electron, BrowserWindow }) => ({
      extra: BrowserWindow.getAllWindows().length - 1,
      visible: BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length,
      main: Math.round(process.memoryUsage.rss() / 1048576),
      all: Math.round(electron.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024)
    }))
    done = await page.evaluate(() => window.__pictures.length)
    most = Math.max(most, now.extra)
    visible = Math.max(visible, now.visible)
    top = Math.max(top, now.all)
    sizes.push({ done, main: now.main })
    if (now.all > LIMIT_MB) {
      check('stays small', false, `stopped at ${now.all} MB`)
      break
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  const files = readdirSync(join(env.HELM_USER_DATA, 'site-pictures')).map((f) => Math.round(statSync(join(env.HELM_USER_DATA, 'site-pictures', f)).size / 1024))
  const left = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length - 1)
  const mean = (list) => Math.round(list.reduce((a, b) => a + b.main, 0) / Math.max(1, list.length))
  const first = mean(sizes.filter((s) => s.done >= 2 && s.done < 10))
  const last = mean(sizes.filter((s) => s.done >= 12))
  check('every site has a picture', done === SITES && files.length === SITES, `${done} taken, ${files.length} files`)
  check('one capture window at a time, none left, none on screen', most === 1 && left === 0 && visible === 0, `most ${most}, left ${left}, visible ${visible}`)
  check('pictures are small', Math.max(...files) < 200, `largest ${Math.max(...files)} KB`)
  check('memory stays flat', last - first < 60, `main process ${first} MB in the first ten, ${last} MB in the last; all of Tinihero at most ${top} MB`)
} finally {
  await app.close().catch(() => {})
  rmSync(scratch, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
