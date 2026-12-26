#!/usr/bin/env node
/**
 * Frame recorder for the "New site" / "Create with Helm" jump. Launches the app HIDDEN (offscreen,
 * FakeEngine, scratch profile), opens the page, then records every painted frame
 * (offscreen `paint` events) from the click until the view has been still for
 * 400 ms, plus a per-animation-frame DOM log (chip, gallery, sentence, composer box,
 * covers decoded). Writes frames to --out and prints the timeline.
 *
 *   node scripts/frames-new-site.mjs [--dev] [--which=new-site|make-site|create-with-helm] [--out=dir] [--strip=prefix]
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const which = arg('which') ?? 'new-site'
const scratch = mkdtempSync(join(tmpdir(), 'helm-frames-'))
const out = arg('out') ?? join(scratch, 'frames')
mkdirSync(out, { recursive: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: join(scratch, 'empty.env'),
  HELM_CHATS_DIR: join(scratch, 'chats'),
  HELM_HOME: join(scratch, 'Helm'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000'
})
writeFileSync(env.HELM_ENV_FILE, '')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ frameRate: 60, ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function recordJump(page, app, click) {
  // Main: keep every painted frame (offscreen rendering paints on change only).
  await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents
    globalThis.__frames = []
    globalThis.__onPaint = (_e, _dirty, image) => globalThis.__frames.push({ t: Date.now(), jpg: image.toJPEG(72) })
    wc.on('paint', globalThis.__onPaint)
  })
  // Renderer: one DOM snapshot per animation frame.
  await page.evaluate(() => {
    const log = []
    window.__domLog = log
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
        ms: Math.round(performance.now() - t0),
        page: document.querySelector('[data-feature-page]')?.getAttribute('data-feature-page') ?? null,
        chip: !!document.querySelector('[data-composer] [data-intent-chip]'),
        gallery: rect('[data-site-gallery]'),
        sentence: !!document.querySelector('[data-automation-sentence]'),
        composer: rect('[data-composer]'),
        title: rect('h1'),
        covers: imgs.length ? imgs.filter((i) => i.complete && i.naturalWidth > 0).length + '/' + imgs.length : '-'
      })
      if (log.length < 90) requestAnimationFrame(tick)
    }
    window.__startDomLog = () => requestAnimationFrame(tick)
  })
  const tClick = await app.evaluate(() => Date.now())
  await page.evaluate(() => window.__startDomLog())
  await click()
  // Until still: no new paint for 400 ms (max 3 s).
  for (let i = 0; i < 30; i++) {
    await sleep(100)
    const last = await app.evaluate(() => globalThis.__frames.at(-1)?.t ?? 0)
    if (last && Date.now() - last > 400) break
  }
  const frames = await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.off('paint', globalThis.__onPaint)
    const f = globalThis.__frames.map((x) => ({ t: x.t, b64: x.jpg.toString('base64') }))
    globalThis.__frames = []
    return f
  })
  const dom = await page.evaluate(() => window.__domLog)
  return { tClick, frames, dom }
}

try {
  await page.getByLabel('Message').waitFor()
  await sleep(500)
  let click
  if (which === 'create-with-helm') {
    await page.locator('[data-nav-item="automations"]').click()
    await page.locator('[data-create-with-helm]').first().waitFor()
    click = () => page.locator('[data-create-with-helm]').first().click()
  } else {
    await page.locator('[data-nav-item="sites"]').click()
    await page.locator('[data-page="sites"]').waitFor()
    const label = which === 'make-site' ? 'Make a site with Tinihero' : 'New site'
    await page.locator('[data-page="sites"] button', { hasText: label }).first().waitFor()
    click = () => page.locator('[data-page="sites"] button', { hasText: label }).first().click()
  }
  await sleep(800)
  const { tClick, frames, dom } = await recordJump(page, app, click)
  const strip = arg('strip')
  frames.forEach((f, i) => writeFileSync(join(out, `${strip ? strip + '-' : ''}${String(i).padStart(2, '0')}-${f.t - tClick}ms.jpg`), Buffer.from(f.b64, 'base64')))
  console.log(`${which}: ${frames.length} frames painted after the click -> ${out}`)
  for (const f of frames) console.log(`  frame +${f.t - tClick} ms`)
  let prev = ''
  for (const d of dom) {
    const key = JSON.stringify({ ...d, ms: 0 })
    if (key !== prev) console.log(`  dom +${d.ms} ms ${JSON.stringify(d)}`)
    prev = key
  }
} finally {
  await app.close().catch(() => undefined)
}
