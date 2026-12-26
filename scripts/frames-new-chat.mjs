#!/usr/bin/env node
/**
 * Frame recorder for "New chat". Launches the app HIDDEN (offscreen, FakeEngine, scratch
 * profile, Codex layout unless --classic), opens a chat with an answer, then clicks New chat and
 * records every painted frame (offscreen `paint` events) until the view has been still for
 * 400 ms, plus a DOM log per animation frame: which view shows, the composer's box, whether the
 * shell (rail, sidebar, main) is still the same element (a remount = a new element).
 * A good run: the first painted frame is already the new-chat screen, and nothing after it moves.
 *
 *   node scripts/frames-new-chat.mjs [--dev] [--exe=...] [--classic] [--from=chat|home] [--out=dir]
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
const classic = argv.includes('--classic')
const from = arg('from') ?? 'chat'
const scratch = mkdtempSync(join(tmpdir(), 'helm-frames-chat-'))
const out = arg('out') ?? join(scratch, 'frames')
mkdirSync(out, { recursive: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_TEST_LAYOUT: classic ? 'classic' : 'codex',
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
page.setDefaultTimeout(20_000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = false

try {
  await page.locator('textarea').first().waitFor()
  await sleep(600)
  if (from === 'chat') {
    // A chat with an answer, the way the user usually is when the user starts a new one.
    await page.locator('textarea').first().fill('Say hi in one line.')
    await page.keyboard.press('Enter')
    await page.locator('[data-user-message]').first().waitFor()
    for (let i = 0; i < 60; i++) {
      if (!(await page.evaluate(() => !!document.querySelector('[aria-label^="Stop"]')))) break
      await sleep(200)
    }
    await sleep(1200)
  }
  // Main: keep every painted frame (offscreen rendering paints on change only).
  await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents
    globalThis.__frames = []
    globalThis.__onPaint = (_e, _dirty, image) => globalThis.__frames.push({ t: Date.now(), jpg: image.toJPEG(72) })
    wc.on('paint', globalThis.__onPaint)
  })
  await page.evaluate(() => {
    const log = []
    window.__domLog = log
    const rect = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]
    }
    const first = {
      rail: document.querySelector('[data-rail]'),
      sidebar: document.querySelector('[data-codex-sidebar], aside'),
      main: document.querySelector('main')
    }
    const t0 = performance.now()
    window.__clickAt = null
    window.addEventListener('pointerdown', () => { window.__clickAt ??= Math.round(performance.now() - t0) }, { capture: true, once: true })
    const tick = () => {
      log.push({
        ms: Math.round(performance.now() - t0),
        view: document.querySelector('[data-codex-home]') ? 'home' : document.querySelector('[data-user-message]') ? 'chat' : document.querySelector('[data-new-task]') ? 'new-task' : 'other',
        composer: rect('[data-composer]'),
        title: rect('h1'),
        header: rect('[data-codex-topbar], header'),
        remount: Object.entries(first)
          .filter(([k, el]) => el && el !== document.querySelector(k === 'rail' ? '[data-rail]' : k === 'sidebar' ? '[data-codex-sidebar], aside' : 'main'))
          .map(([k]) => k)
          .join(',') || '-',
        opacity: (() => {
          const el = document.querySelector('[data-codex-home] > div, [data-new-task]')
          return el ? getComputedStyle(el).opacity : '-'
        })()
      })
      if (log.length < 90) requestAnimationFrame(tick)
    }
    window.__startDomLog = () => requestAnimationFrame(tick)
  })
  const tClick = await app.evaluate(() => Date.now())
  await page.evaluate(() => window.__startDomLog())
  const newChat = classic ? page.getByRole('button', { name: /^New Task/ }).first() : page.locator('[data-codex-sidebar] button', { hasText: 'New chat' }).first()
  await newChat.click()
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
  const clickAt = await page.evaluate(() => window.__clickAt)
  frames.forEach((f, i) => writeFileSync(join(out, `${String(i).padStart(2, '0')}-${f.t - tClick}ms.jpg`), Buffer.from(f.b64, 'base64')))
  console.log(`new chat (${classic ? 'classic' : 'codex'}, from ${from}): ${frames.length} frames painted after the click -> ${out}`)
  for (const f of frames) console.log(`  frame +${f.t - tClick} ms`)
  let prev = ''
  const changes = []
  for (const d of dom) {
    const key = JSON.stringify({ ...d, ms: 0 })
    if (key !== prev) {
      console.log(`  dom +${d.ms} ms ${JSON.stringify(d)}`)
      changes.push(d)
    }
    prev = key
  }
  // The first logged state is the old view; every state after it is a change the user can see.
  const seen = changes.length - 1
  const shownAt = changes[1]?.ms
  if (clickAt != null && shownAt != null) console.log(`  pointer down at +${clickAt} ms, new view drawn at +${shownAt} ms: ${shownAt - clickAt} ms from press to new chat`)
  const remounted = dom.some((d) => d.remount !== '-')
  console.log(`RESULT: ${seen} visible change(s) after the click${remounted ? ', SHELL REMOUNTED' : ''}`)
  if (seen > 1 || remounted) failed = true
} finally {
  await app.close().catch(() => undefined)
}
process.exit(failed ? 1 : 0)
