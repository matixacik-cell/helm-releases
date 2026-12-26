#!/usr/bin/env node
/**
 * How fast the Terminal panel really is, on the packaged app with no AI usage. Three numbers:
 * key press to the character being drawn, a big dump (seq 1 200000) with how long the window froze,
 * and a full-screen program redrawing 30 times a second (scripts/lib/fake-tui.mjs).
 *
 *   npm run package && node scripts/perf-terminal.mjs [--label=x] [--exe=path] [--software]
 *
 * A real macOS window parked outside every display, with real GPU drawing (HELM_TEST_GPU): the offscreen
 * test window has none, so its numbers say little about the user's Mac. --software measures that one anyway.
 * Writes test-output/perf-terminal-<label>.json.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const software = argv.includes('--software')
const label = arg('label') ?? 'run'
const executablePath = arg('exe') ?? join(root, 'dist/mac-arm64/Helm.app/Contents/MacOS/Helm')
if (!existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first.')
  process.exit(2)
}
const out = mkdtempSync(join(tmpdir(), 'helm-perf-term-'))
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(out, 'ud'),
  HELM_ENV_FILE: join(out, 'e.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_WORKTREES_DIR: join(out, 'wt'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 's'),
  HELM_CLAUDE_DIR: join(out, 'c'),
  HELM_AUTOMATIONS_OS: 'off',
  ...(software ? {} : { HELM_TEST_PARKED_WINDOW: '1', HELM_TEST_GPU: '1' })
})
guardRun(env, { scratch: out, cwd: root })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
const round = (n) => Math.round(n * 10) / 10
/** Never hang a whole run on a window that stopped drawing. */
const within = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(`timed out: ${what}`) })])
const summarize = (g) => ({ frames: g.length, median_ms: round(median(g)), worst_ms: round(Math.max(...g)), over50ms: g.filter((x) => x > 50).length })

const app = await _electron.launch({ frameRate: 60, executablePath, args: [], env, cwd: root, timeout: 60_000 })
const pid = app.process().pid
const report = { label, gpu: !software }
let failed = false
try {
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = () => {}
    clipboard.write = () => {}
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {}
    globalThis.__helmOnTerminal = (tab) => {
      globalThis.__tab = tab
    }
  })
  const ta = page.locator('textarea[aria-label="Message"]').first()
  await ta.waitFor()
  await ta.fill('perf')
  await ta.press('Enter')
  await sleep(1500)
  await page.keyboard.press('Meta+j')
  await page.locator('[data-terminal-host] .xterm').waitFor()
  await sleep(1500)
  // The size a person uses it at: drag the panel's own edge up to nearly the whole window.
  const edge = await page.getByRole('separator', { name: 'Resize terminal' }).boundingBox()
  await page.mouse.move(edge.x + 300, edge.y + 3)
  await page.mouse.down()
  await page.mouse.move(edge.x + 300, 240, { steps: 10 })
  await page.mouse.up()
  await sleep(500)
  await page.mouse.click(700, 780)

  report.renderer = await page.evaluate(() => (document.querySelector('[data-terminal-host] canvas') ? 'webgl' : 'dom'))
  report.webgl_status = await app.evaluate(({ app: a }) => a.getGPUFeatureStatus().webgl)
  report.visibility = await page.evaluate(() => document.visibilityState)
  report.raf_ok = await within(page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(true)))), 4000, 'first animation frame').catch((e) => e.message)
  console.log('window', JSON.stringify(report))
  report.grid = await page.evaluate(() => [globalThis.__tab.term.cols, globalThis.__tab.term.rows, devicePixelRatio])

  await page.evaluate(() => {
    globalThis.__gaps = []
    globalThis.__long = 0
    let prev = performance.now()
    const tick = () => {
      const n = performance.now()
      globalThis.__gaps.push(n - prev)
      prev = n
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) globalThis.__long = Math.max(globalThis.__long, e.duration)
      }).observe({ entryTypes: ['longtask'] })
    } catch {
      /* no longtask */
    }
  })
  const drain = () => page.evaluate(() => { const g = globalThis.__gaps; globalThis.__gaps = []; const l = globalThis.__long; globalThis.__long = 0; return { g, l } })
  const line = async (s) => {
    await page.keyboard.type(s)
    await page.keyboard.press('Enter')
  }

  await line("PS1='$ '")
  await line('clear')
  await sleep(700)
  await drain()

  // 1. Key press -> the character drawn: from the keydown event's own timestamp to the frame after xterm rendered.
  const keys = []
  for (let i = 0; i < 120; i++) {
    await page.evaluate(() => {
      globalThis.__key = new Promise((resolve) => {
        const t = globalThis.__tab.term
        document.activeElement.addEventListener(
          'keydown',
          (e) => {
            const started = e.timeStamp
            const d = t.onRender(() => {
              d.dispose()
              requestAnimationFrame(() => resolve(performance.now() - started))
            })
          },
          { once: true, capture: true }
        )
      })
    })
    await page.keyboard.press('abcdefghij'[i % 10])
    keys.push(await within(page.evaluate(() => globalThis.__key), 5000, `key ${i}`))
    await sleep(20)
  }
  await page.keyboard.press('Control+u')
  await sleep(200)
  const keyFrames = await drain()
  report.key = { median_ms: round(median(keys)), worst_ms: round(Math.max(...keys)), n: keys.length, longest_task_ms: round(keyFrames.l) }
  console.log('key', JSON.stringify(report.key))

  // 2. seq 1 200000
  await line('clear')
  await sleep(500)
  await drain()
  await page.evaluate(() => {
    globalThis.__dumpDone = false
    globalThis.__dumpStart = 0
    const t = globalThis.__tab.term
    const r = t.onRender(() => {
      const b = t.buffer.active
      for (let i = b.length - 1; i >= Math.max(0, b.length - 4); i--) {
        if (b.getLine(i)?.translateToString(true).trim() === '200000') {
          r.dispose()
          requestAnimationFrame(() => {
            globalThis.__dumpMs = performance.now() - globalThis.__dumpStart
            globalThis.__dumpDone = true
          })
          return
        }
      }
    })
    document.activeElement.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Enter') globalThis.__dumpStart = e.timeStamp
      },
      { capture: true }
    )
  })
  await line('seq 1 200000')
  const started = Date.now()
  while (!(await page.evaluate(() => globalThis.__dumpDone))) {
    if (Date.now() - started > 180_000) throw new Error('dump timed out')
    await sleep(100)
  }
  const dumpFrames = await drain()
  report.dump = { total_ms: Math.round(await page.evaluate(() => globalThis.__dumpMs)), frames: summarize(dumpFrames.g), longest_task_ms: round(dumpFrames.l) }
  console.log('dump', JSON.stringify(report.dump))

  // Is the window still answering while it dumps? A real click partway through a second dump.
  await line('clear')
  await sleep(400)
  await page.evaluate(() => {
    globalThis.__clickSeen = 0
    document.addEventListener('mousedown', () => { globalThis.__clickSeen = performance.now() }, { capture: true, once: true })
  })
  await line('seq 1 200000')
  await sleep(250)
  const pressed = await page.evaluate(() => performance.now())
  await page.mouse.click(700, 780)
  let waited = 0
  while (!(await page.evaluate(() => globalThis.__clickSeen)) && waited < 30_000) {
    await sleep(20)
    waited += 20
  }
  report.dump.click_during_ms = round((await page.evaluate(() => globalThis.__clickSeen)) - pressed)
  console.log('click during dump', report.dump.click_during_ms)
  await sleep(12000)
  await line('clear')
  await sleep(400)
  await drain()

  // 3. A full-screen program redrawing ~30 times a second, 10 seconds long: plain lines, then every character coloured.
  const tui = join(root, 'scripts/lib/fake-tui.mjs')
  await page.evaluate(() => {
    const t = globalThis.__tab.term
    globalThis.__renders = 0
    t.onRender(() => globalThis.__renders++)
  })
  for (const heavy of [false, true]) {
    await page.evaluate(() => { globalThis.__renders = 0 })
    await drain()
    await line(`clear; '${process.execPath}' '${tui}' redraw 300 30 ${heavy ? 'heavy' : ''}`.trim())
    await sleep(800)
    await drain()
    await page.evaluate(() => { globalThis.__renders = 0 })
    const rstart = Date.now()
    let done = null
    while (Date.now() - rstart < 60_000) {
      done = await page.evaluate(() => {
        const b = globalThis.__tab.term.buffer.active
        for (let i = b.length - 1; i >= 0 && i > b.length - 80; i--) {
          const m = /REDRAW-DONE (\d+)/.exec(b.getLine(i)?.translateToString(true) ?? '')
          if (m) return Number(m[1])
        }
        return null
      })
      if (done !== null) break
      await sleep(250)
    }
    const f = await drain()
    const renders = await page.evaluate(() => globalThis.__renders)
    report[heavy ? 'redraw_heavy' : 'redraw'] = { program_ms: done, target_ms: 10000, renders, frames: summarize(f.g), longest_task_ms: round(f.l) }
    console.log(heavy ? 'redraw_heavy' : 'redraw', JSON.stringify(report[heavy ? 'redraw_heavy' : 'redraw']))
    await line('clear')
    await sleep(400)
  }

  // Memory afterwards, roughly (renderer's own heap).
  report.heap_mb = await page.evaluate(() => Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576))
  mkdirSync(join(root, 'test-output'), { recursive: true })
  writeFileSync(join(root, 'test-output', `perf-terminal-${label}.json`), JSON.stringify(report, null, 2) + '\n')
  console.log('REPORT', JSON.stringify(report))
} catch (e) {
  failed = true
  console.log('FAILED:', e.message)
} finally {
  await app.close().catch(() => {})
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* gone */
  }
  rmSync(out, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
