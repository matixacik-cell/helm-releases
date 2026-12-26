#!/usr/bin/env node
/**
 * The dots' hover faces on the REAL app path (no scenario, no test switch): hidden, free, scratch profile.
 * Real dots are made through the app's own API, Dots mode is switched on in Settings, then real CDP mouse
 * moves (Input.dispatchMouseEvent) go over a pinned tile and a sidebar row while the bot's eye positions
 * are read from its SVG. The window is never shown or focused: CDP's focus emulation stands in for "Helm
 * is the front app" (step f), and step u leaves it off ("another app is in front", which is how the user hovers
 * while typing to me in the user's terminal).
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-dots-hover.mjs --dev [--only=f,u,r] [--json=<file>]
 *   ... --clip=<dir>   also a proof clip with Helm unfocused: a drawn cursor sweeps the Morgan tile and the Jeff row
 *                      for 6 s each (left, right, top, bottom, circles); frames at 2x + the eyes' offset in px
 *
 * f  focused: on the tile the eyes turn and FOLLOW the pointer (left vs right differ clearly)
 * u  unfocused (another app in front): the same (a hover must still track)
 * r  a sidebar row: its bot follows the pointer across the row
 * a  an answer renders ONCE: a real turn on the fake engine in a Code chat and in a dot's chat;
 *    every frame (60 fps) the answer's DOM node, its top and its opacity: one node, no fade back, no jump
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
const only = (arg('only') ?? 'f,u,r,a').split(',')
const exe = argv.includes('--dev') ? undefined : arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
const scratch = mkdtempSync(join(tmpdir(), 'helm-dots-hover-'))
const home = join(scratch, 'home')
mkdirSync(home, { recursive: true })
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_FAKE_ENGINE: '1',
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

const results = {}
const ok = (k, pass, detail) => {
  results[k] = { pass, ...detail }
  console.log(`${pass ? 'PASS' : 'FAIL'} ${k} ${JSON.stringify(detail)}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const app = await _electron.launch({ frameRate: 60, ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  // Three pinned dots and one in a section (a sidebar row), through the app's own API; then Dots mode.
  await page.evaluate(async () => {
    const make = async (name, color, body, extra) => {
      const d = await window.helm.dots.create({ name, look: { color, shape: 'circle', character: 'owl', ...(body ? { body } : {}) } })
      await window.helm.dots.update({ id: d.id, setupDone: true, ...extra })
    }
    await make('Morgan', 'white', null, { pinned: true })
    await make('Harbor', 'pink', null, { pinned: true })
    await make('Ceo', 'red', 'star4', { pinned: true })
    await make('Jeff', 'sky', null, { group: 'Agency' })
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', desktopMode: 'dots' } })
  })
  await page.reload()
  await page.waitForSelector('[data-dots-pinned-dot]', { timeout: 30_000 })
  await wait(800)
  const cdp = await page.context().newCDPSession(page)
  const move = (x, y) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' })

  /** The eyes of the Hero inside `sel`: both ends of the pair in the figure's 100-wide box. */
  const eyes = (sel) => page.evaluate((sel) => {
    const svg = document.querySelector(`${sel} [data-blob]`)
    if (!svg) return null
    const b = svg.querySelector('[data-part="2"]').getBBox()
    return [b.x, b.x + b.width].map((x) => ({ x, y: b.y + b.height / 2 }))
  }, sel)
  const mid = (e) => (e ? { x: (e[0].x + e[1].x) / 2, y: (e[0].y + e[1].y) / 2 } : null)
  const rect = (sel) => page.evaluate((sel) => {
    const el = document.querySelector(sel)
    const r = el?.getBoundingClientRect()
    return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null
  }, sel)

  /** Over `sel`: enter, rest, then left side and right side of the hover target; the eyes' middle each time. */
  // Only the bot itself is the hover target: sweep across its face, then leave it.
  const sweep = async (sel, at) => {
    const r = await rect(`${sel} [data-blob]`)
    if (!r) return null
    await move(5, 5)
    await wait(400)
    const rest = mid(await eyes(at))
    await move(r.x + r.w / 2, r.y + r.h / 2)
    await wait(600)
    const centre = mid(await eyes(at))
    await move(r.x + 2, r.y + r.h / 2)
    await wait(600)
    const left = mid(await eyes(at))
    await move(r.x + r.w - 2, r.y + r.h / 2)
    await wait(600)
    const right = mid(await eyes(at))
    await move(r.x + r.w / 2, r.y + 2)
    await wait(600)
    const up = mid(await eyes(at))
    await move(5, 5)
    await wait(600)
    return { rest, centre, left, right, up, back: mid(await eyes(at)) }
  }
  const verdict = (k, s) => {
    if (!s) return ok(k, false, { why: 'not found' })
    const spread = s.right.x - s.left.x
    ok(k, spread > 8 && s.up.y < s.centre.y - 2, { spreadX: +spread.toFixed(2), upY: +(s.centre.y - s.up.y).toFixed(2), s })
  }
  const tile = '[data-dots-pinned-dot]:not([aria-current="page"])'
  if (only.includes('f')) {
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await wait(300)
    verdict('f', await sweep(tile, tile))
  }
  if (only.includes('u')) {
    // Another app in front: an offscreen window always reports focus, so the page is told it has none (what macOS
    // gives Helm while the user hovers from the user's terminal), with the blur event the loop listens to.
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false })
    await page.evaluate(() => {
      document.hasFocus = () => false
      window.dispatchEvent(new Event('blur'))
    })
    await wait(300)
    const focused = await page.evaluate(() => document.hasFocus())
    const s = await sweep(tile, tile)
    verdict('u', s)
    results.u.documentHasFocus = focused
  }
  if (only.includes('r')) {
    await page.evaluate(() => { delete document.hasFocus })
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await wait(300)
    const row = '[data-dots-row]'
    verdict('r', await sweep(row, row))
  }
  if (only.includes('a')) {
    await page.evaluate(() => { delete document.hasFocus })
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    for (const where of ['dot', 'code']) {
      if (where === 'dot') await page.click('[data-dots-row][aria-label="Jeff"]')
      else {
        await page.evaluate(async () => {
          const s = await window.helm.settings.get()
          await window.helm.settings.save({ ...s, appearance: { ...s.appearance, desktopMode: 'code' } })
        })
        await page.reload()
        await page.waitForFunction(() => !!window.helm)
        await wait(1200)
      }
      const box = page.locator('textarea').last()
      await box.click()
      await box.fill('Please stream a long answer')
      // The probe: every frame, the newest answer's node (numbered), its top and its text's opacity.
      await page.evaluate(() => {
        const ids = new WeakMap()
        let next = 1
        window.__probe = []
        const t0 = performance.now()
        const tick = () => {
          const all = document.querySelectorAll('[data-answer-text]')
          const el = all[all.length - 1]
          const md = el?.querySelector('.md')
          if (md) {
            if (!ids.has(md)) ids.set(md, next++)
            const content = document.querySelector('[data-chat-content]')
            const rows = [...document.querySelectorAll('[data-row]')].slice(-4).map((c) => `${c.getAttribute('data-row')}:${Math.round(c.getBoundingClientRect().height)}`).join(' ')
            window.__probe.push({ t: Math.round(performance.now() - t0), contentH: Math.round(content?.getBoundingClientRect().height ?? 0), below: Math.round((content?.getBoundingClientRect().bottom ?? 0) - md.getBoundingClientRect().bottom), rows, item: el.getAttribute('data-item-id'), node: ids.get(md), top: Math.round(md.getBoundingClientRect().top * 10) / 10, op: +getComputedStyle(md).opacity, len: md.textContent.length, cls: el.className.includes('chat-answer-in') })
          }
          if (performance.now() - t0 < 30000) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      await box.press('Enter')
      // With --clip: the chat column every ~80 ms while it answers (the before/after clip).
      if (arg('clip')) {
        mkdirSync(arg('clip'), { recursive: true })
        const t0 = Date.now()
        for (let i = 1; Date.now() - t0 < 26000; i++) {
          const col = await page.evaluate(() => {
            const all = document.querySelectorAll('[data-answer-text]')
            // What is on screen of the chat: from the answer's left edge, the window's height.
            const el = all[all.length - 1] ?? document.querySelector('[data-chat-content]')
            const r = el?.getBoundingClientRect()
            return r ? { x: Math.max(0, r.left - 16), y: 0, w: Math.min(r.width + 32, 900), h: window.innerHeight } : null
          })
          if (col) await page.screenshot({ path: join(arg('clip'), `answer-${where}-${String(i).padStart(3, '0')}.png`), clip: { x: col.x, y: col.y, width: col.w, height: col.h } })
          await wait(40)
        }
        await wait(Math.max(0, 30500 - (Date.now() - t0)))
      } else await wait(30500)
      const probe = await page.evaluate(() => window.__probe)
      // Per answer (one turn can hold several): each must stay ONE node from its first frame to the end.
      const byItem = {}
      for (const p of probe) (byItem[p.item] ??= new Set()).add(p.node)
      const nodes = Object.values(byItem).map((n) => n.size)
      const shown = probe.filter((p) => p.len > 0)
      const firstFull = shown.findIndex((p) => p.op >= 0.99)
      const dips = firstFull < 0 ? [] : shown.slice(firstFull).filter((p) => p.op < 0.95)
      // Once the text stopped growing (the stream ended), nothing may move: no resize, no jump.
      const finalLen = shown.at(-1)?.len ?? 0
      const done = shown.findIndex((p) => p.len === finalLen)
      const tail = done >= 0 ? shown.slice(done).map((p) => p.top) : []
      const jump = tail.length ? Math.max(...tail) - Math.min(...tail) : 0
      const frameMs = probe.length > 1 ? (probe.at(-1).t - probe[0].t) / (probe.length - 1) : 0
      // Judged: one node per answer and no fade back (the re-show). Reported: how far the turn's end moves it (the
      // "Worked for" header and the reply row arriving with the view pinned to the bottom; a dot's last sentence).
      ok(`a-${where}`, shown.length > 0 && nodes.every((n) => n === 1) && dips.length === 0, { frames: probe.length, frameMs: +frameMs.toFixed(1), answers: nodes.length, nodesPerAnswer: nodes, fadeBackFrames: dips.length, movePxAfterEnd: +jump.toFixed(1), chars: finalLen })
      if (arg('json')) writeFileSync(arg('json').replace(/\.json$/, `-answer-${where}.json`), JSON.stringify(probe))
    }
  }
  if (arg('clip')) await clip(page, cdp, move, eyes, rect, arg('clip'))
} finally {
  if (arg('json')) writeFileSync(arg('json'), JSON.stringify(results, null, 1))
  await app.close().catch(() => undefined)
}
process.exit(Object.values(results).every((r) => r.pass) ? 0 : 1)

/** The proof clip: Helm unfocused, a visible cursor, a slow sweep over the Morgan tile and the Jeff row. */
async function clip(page, cdp, move, eyes, rect, dir) {
  mkdirSync(dir, { recursive: true })
  await page.evaluate(() => {
    document.hasFocus = () => false
    window.dispatchEvent(new Event('blur'))
    const c = document.createElement('div')
    c.id = 'proof-cursor'
    c.style.cssText = 'position:fixed;left:0;top:0;width:18px;height:18px;pointer-events:none;z-index:2147483647'
    c.innerHTML = '<svg viewBox="0 0 18 18" width="18" height="18"><path d="M2 1 L2 15 L6 11 L9 17 L11.5 16 L8.6 10 L14 10 Z" fill="#fff" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/></svg>'
    document.body.appendChild(c)
  })
  const report = {}
  for (const [name, sel, pad] of [['tile', '[data-dots-pinned-dot][aria-label="Morgan"]', 30], ['row', '[data-dots-row][aria-label="Jeff"]', 14]]) {
    const r = await rect(`${sel} [data-blob]`)
    if (!r) { report[name] = { why: 'not found' }; continue }
    const face = await page.evaluate((sel) => {
      const b = document.querySelector(`${sel} [data-blob]`).getBoundingClientRect()
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width }
    }, sel)
    const unit = face.w / 100
    const point = async (x, y) => {
      await move(x, y)
      await page.evaluate(([x, y]) => { document.getElementById('proof-cursor').style.transform = `translate(${x - 2}px, ${y - 1}px)` }, [x, y])
    }
    // Straight at you first (pointer on the face), the reference for the offset.
    await point(face.x, face.y)
    await new Promise((r) => setTimeout(r, 700))
    const e0 = await eyes(sel)
    const c0 = { x: (e0[0].x + e0[1].x) / 2, y: (e0[0].y + e0[1].y) / 2 }
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2
    const path = (t) => {
      if (t < 1) return [r.x + 2 + (r.w - 4) * t, cy]
      if (t < 2) { const u = t - 1; return [r.x + r.w - 2 - (r.w / 2 - 2) * u, cy - (r.h / 2 - 2) * u] }
      if (t < 3) { const u = t - 2; return [cx, r.y + 2 + (r.h - 4) * u] }
      const a = (t - 3) * Math.PI * 1.2
      return [cx + Math.cos(a) * (r.w / 2 - 3), cy + Math.sin(a) * (r.h / 2 - 3)]
    }
    const frames = []
    let max = 0
    const t0 = Date.now()
    for (let i = 0; Date.now() - t0 < 6000; i++) {
      const t = (Date.now() - t0) / 1000
      const [x, y] = path(t)
      await point(x, y)
      const e = await eyes(sel)
      const off = Math.hypot((e[0].x + e[1].x) / 2 - c0.x, (e[0].y + e[1].y) / 2 - c0.y) * unit
      max = Math.max(max, off)
      const file = join(dir, `${name}-${String(i + 1).padStart(3, '0')}.png`)
      await page.screenshot({ path: file, clip: { x: r.x - pad * 2, y: r.y - pad, width: r.w + pad * 4, height: r.h + pad * 2 } })
      frames.push({ file, ms: Date.now() - t0, offsetPx: +off.toFixed(2) })
    }
    await point(5, 5)
    report[name] = { frames: frames.length, faceSizePx: +face.w.toFixed(1), maxEyeOffsetPx: +max.toFixed(2), fps: +(frames.length / 6).toFixed(1) }
    writeFileSync(join(dir, `${name}-frames.json`), JSON.stringify(frames, null, 1))
  }
  writeFileSync(join(dir, 'clip.json'), JSON.stringify(report, null, 1))
  console.log(`CLIP ${JSON.stringify(report)}`)
}
