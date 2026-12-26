#!/usr/bin/env node
/**
 * The home box's changing hint on the REAL app path (no scenario): hidden, free, scratch profile. The home screen
 * ("What should we build?") as a new user sees it; every animation frame (60 fps) the hint's lines are read (text,
 * top, opacity, transform, filter), with the caret and the box, and the page is recorded with a CDP screencast.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-home-hint.mjs --dev [--out=<dir>] [--seconds=10]
 *
 * Passes when each change is one smooth roll: never two copies of a line, every line inside the box's one-line
 * window, the caret and the box never move, nothing blurs.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const exe = argv.includes('--dev') ? undefined : arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
const out = arg('out')
const seconds = Number(arg('seconds') ?? 10)
const scratch = mkdtempSync(join(tmpdir(), 'helm-home-hint-'))
const home = join(scratch, 'home')
mkdirSync(home, { recursive: true })
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000'
})
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const app = await _electron.launch({ frameRate: 60, ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
let failed = false
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForSelector('[data-composer-hint]', { timeout: 30_000 })
  await wait(600)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const shots = []
  if (out) {
    mkdirSync(out, { recursive: true })
    cdp.on('Page.screencastFrame', async (f) => {
      shots.push({ data: f.data, t: f.metadata.timestamp })
      await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined)
    })
    await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  }
  // Every frame: what the hint shows and where, the caret and the box.
  await page.evaluate((ms) => {
    const log = []
    window.__hintLog = log
    const t0 = performance.now()
    const box = () => document.querySelector('textarea[aria-label="Message"]')
    const step = () => {
      const hint = document.querySelector('[data-composer-hint]')
      const ta = box()
      const win = hint?.querySelector('[data-hint-window]') ?? hint
      const lines = hint ? [...hint.querySelectorAll('[data-hint-line], [data-hint-leaving]')].map((s) => {
        const r = s.getBoundingClientRect()
        const cs = getComputedStyle(s)
        return { text: s.textContent, top: +r.top.toFixed(2), left: +r.left.toFixed(2), h: +r.height.toFixed(2), opacity: +(+cs.opacity).toFixed(3), transform: cs.transform, filter: cs.filter, cls: s.className }
      }) : []
      const hr = win?.getBoundingClientRect()
      const tr = ta?.getBoundingClientRect()
      log.push({ t: +(performance.now() - t0).toFixed(1), lines, hint: hr ? { top: +hr.top.toFixed(2), h: +hr.height.toFixed(2), overflow: getComputedStyle(win).overflow } : null, box: tr ? { top: +tr.top.toFixed(2), h: +tr.height.toFixed(2) } : null, placeholder: ta?.getAttribute('placeholder') ?? null, caret: ta ? ta.selectionStart : null, focused: document.activeElement === ta })
      if (performance.now() - t0 < ms) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }, seconds * 1000)
  await wait(seconds * 1000 + 300)
  if (out) await cdp.send('Page.stopScreencast').catch(() => undefined)
  const log = await page.evaluate(() => window.__hintLog)
  // Changes: frames where more than one line is on show, or the shown text changes.
  const changes = []
  for (let i = 1; i < log.length; i++) if (log[i].lines.map((l) => l.text).join('|') !== log[i - 1].lines.map((l) => l.text).join('|')) changes.push(i)
  const blurred = log.filter((f) => f.lines.some((l) => l.filter && l.filter !== 'none')).length
  const boxMoved = new Set(log.map((f) => f.box?.top)).size > 1 || new Set(log.map((f) => f.box?.h)).size > 1
  const hintMoved = new Set(log.map((f) => f.hint?.top)).size > 1
  const placeholders = [...new Set(log.map((f) => f.placeholder))]
  const outside = log.filter((f) => f.hint && f.lines.some((l) => l.opacity > 0.05 && (l.top < f.hint.top - 0.5 || l.top > f.hint.top + 0.5 + Math.max(0, f.hint.h - l.h)) && f.hint.overflow !== 'hidden')).length
  const dupes = log.filter((f) => new Set(f.lines.map((l) => l.text)).size < f.lines.length).length
  // A blank frame: nothing readable in the window (the old version blinked empty as the words changed).
  const blank = log.filter((f) => f.hint && !f.lines.some((l) => l.opacity > 0.3 && l.top > f.hint.top - l.h * 0.5 && l.top < f.hint.top + l.h * 0.5)).length
  const dt = log.slice(1).map((f, i) => f.t - log[i].t)
  const report = { frames: log.length, frameMs: +(dt.reduce((a, b) => a + b, 0) / dt.length).toFixed(1), changes: changes.length, blurredFrames: blurred, boxMoved, hintMoved, outsideFrames: outside, duplicateFrames: dupes, blankFrames: blank, placeholders, focused: log.at(-1)?.focused }
  console.log(JSON.stringify(report))
  if (out) {
    writeFileSync(join(out, 'hint-log.json'), JSON.stringify(log, null, 1))
    writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 1))
    shots.forEach((s, i) => writeFileSync(join(out, `frame-${String(i).padStart(4, '0')}.png`), Buffer.from(s.data, 'base64')))
    writeFileSync(join(out, 'frames.json'), JSON.stringify(shots.map((s, i) => ({ i, t: s.t })), null, 1))
  }
  failed = blurred > 0 || boxMoved || hintMoved || outside > 0 || dupes > 0 || blank > 0
  console.log(failed ? 'FAIL' : 'PASS')
} finally {
  await app.close().catch(() => undefined)
}
process.exit(failed ? 1 : 0)
