#!/usr/bin/env node
/**
 * How smooth is the Dynamic Island's hover? (docs/HANDOFF-island.md, "Smooth hover")
 * Hidden, FakeEngine (no AI usage), scratch profile; two tasks stream while it is measured,
 * like real use. For the grow (hover) and the shrink (leave) it records:
 *   - every frame the island window really painted (offscreen `paint` events) -> deltas, long frames
 *   - requestAnimationFrame deltas inside the page
 *   - layouts / style recalcs during the animation (CDP Performance metrics)
 *   - every window setBounds (with time) during the hover
 *   - a strip of every 2nd painted frame -> docs/screenshots/island/hover-frames-{grow,fold}-<fps>.png
 *
 *   npm run package && node scripts/island-frames.mjs [--fps=60|120] [--label=after]
 *   npm run build && node scripts/island-frames.mjs --dev ...
 * Numbers -> docs/island-frames-<label>-<fps>.json
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const fps = Number(arg('fps') ?? 120)
const label = arg('label') ?? 'after'
/** --no-paint: rAF + layout only (copying every painted frame costs the main process time at 120 Hz). */
const paint = !argv.includes('--no-paint')
const out = mkdtempSync(join(tmpdir(), 'helm-island-frames-'))
const shotDir = join(root, 'docs', 'screenshots', 'island')
mkdirSync(shotDir, { recursive: true })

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
const t = (src, a) => app.evaluate((_e, [src, a]) => new Function('t', 'a', `return (${src})(t, a)`)(globalThis.__helmTest.island.test, a), [src.toString(), a])

const box = page.locator('textarea[aria-label="Message"]')
await box.waitFor()
// Turn it on the way he does: Settings > Appearance > the switch.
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
// Two tasks streaming while we measure (snapshots keep arriving, like real use).
for (const text of ['Look at the header, take your time', 'Check the footer too, take your time']) {
  await box.fill(text)
  await page.locator('button[aria-label="Send"]').click()
  await sleep(300)
  await page.keyboard.press('Meta+n')
  await box.waitFor()
}
await ip.waitForSelector('[data-island-status="working"]')
await sleep(900)

const cdp = await ip.context().newCDPSession(ip).catch(() => null)
if (cdp) await cdp.send('Performance.enable')
const metrics = async () => {
  if (!cdp) return null
  const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]))
  return { layouts: m.LayoutCount, styles: m.RecalcStyleCount, layoutMs: Math.round(m.LayoutDuration * 1000 * 10) / 10 }
}
const rafStart = () =>
  ip.evaluate(() => {
    window.__raf = []
    window.__rafOn = true
    const loop = (ts) => {
      window.__raf.push(ts)
      if (window.__rafOn) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
const rafStop = () =>
  ip.evaluate(() => {
    window.__rafOn = false
    const r = window.__raf
    const d = r.slice(1).map((x, i) => Math.round((x - r[i]) * 10) / 10)
    return { frames: r.length, max: d.length ? Math.max(...d) : 0, over20: d.filter((x) => x > 20).length, deltas: d }
  })
const diff = (a, b) => (a && b ? { layouts: b.layouts - a.layouts, styles: b.styles - a.styles, layoutMs: Math.round((b.layoutMs - a.layoutMs) * 10) / 10 } : null)
const cropTop = 2 * 300
const desk = [0x3a, 0x33, 0x2c]

async function measure(name, action) {
  const bounds0 = (await t((x) => x.boundsLog.length)) ?? 0
  await rafStart()
  const m0 = await metrics()
  if (paint) await t((x) => x.startFrames())
  const t0 = Date.now()
  await action()
  await sleep(450)
  const m1 = await metrics()
  const raf = await rafStop()
  const frames = paint ? await t((x, o) => x.finishFrames(o), { every: 2, cropTop, columns: 6, desk }) : { frames: 0, maxMs: 0, long: 0, deltas: [], strip: null }
  const bounds = (await t((x, n) => x.boundsLog.slice(n), bounds0)).map((b) => ({ afterMs: b.at - t0, height: b.bounds.height }))
  if (frames.strip) writeFileSync(join(shotDir, `hover-frames-${name}-${fps}.png`), Buffer.from(frames.strip, 'base64'))
  const r = {
    paintedFrames: frames.frames,
    paintMaxMs: frames.maxMs,
    paintOver20: frames.long,
    paintDeltas: frames.deltas,
    raf: { frames: raf.frames, maxMs: raf.max, over20: raf.over20, deltas: raf.deltas },
    work: diff(m0, m1),
    setBounds: bounds
  }
  console.log(`${name} @${fps}: painted ${r.paintedFrames} frames, max ${r.paintMaxMs} ms, >20 ms: ${r.paintOver20}; rAF max ${raf.max} ms, >20 ms: ${raf.over20}; layouts ${r.work?.layouts} (${r.work?.layoutMs} ms), styles ${r.work?.styles}; setBounds ${bounds.length} ${JSON.stringify(bounds)}`)
  return r
}

const w = (await t((x) => x.windows()))[0]
const grow = await measure('grow', async () => {
  // Onto the left wing of the pill (beside the notch).
  await t((x, p) => x.setCursor(p), { x: w.bounds.x + w.bounds.width / 2 - 185 / 2 - 30, y: w.bounds.y + 14 })
  await ip.mouse.move(w.bounds.width / 2 - 185 / 2 - 30, 14)
})
await sleep(300)
const fold = await measure('fold', async () => {
  // Away: below the card, inside the transparent window.
  await t((x, p) => x.setCursor(p), { x: w.bounds.x + w.bounds.width / 2, y: w.bounds.y + w.bounds.height - 2 })
  await ip.mouse.move(w.bounds.width / 2, w.bounds.height - 2)
})
await app.close().catch(() => undefined)
const file = join(root, 'docs', `island-frames-${label}-${fps}${paint ? '' : '-raf'}.json`)
writeFileSync(file, JSON.stringify({ fps, label, grow, fold }, null, 2))
console.log(`-> ${file}`)
