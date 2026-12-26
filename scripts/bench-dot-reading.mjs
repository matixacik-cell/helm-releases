#!/usr/bin/env node
/**
 * How long a dot takes to read a long page on its own computer, step by step: the user asked a
 * dot to look at a cinema's program and it scrolled down a screen at a time, slowly.
 *
 * Real parts: the dot's computer (src/runner/computer/computer.ts) on a THROWAWAY headless Chrome
 * (its own temporary profile, --use-mock-keychain --password-store=basic, never a window, never the
 * user's Chrome or profile), Helm's control server, and the very tool programs the brains run:
 * helm-browser-mcp (Claude and ChatGPT/Codex) and the helm-browser command (DeepSeek/Pi). The model
 * is scripted (no AI usage): it does what the tools steer it to do.
 *   before: navigate, snapshot (the text stops at 8,000 characters), then scroll + screenshot a
 *           screen at a time to the bottom (what the user saw), then click the latest showing.
 *   after:  navigate, browser_page_text (the whole page at once), then click the latest showing.
 * Model time is not measured (no real model): each tool call is one model round trip, counted, and
 * shown at --turn-ms per turn (default 3000 ms, an assumption, said in the output).
 *
 * Run: node scripts/bench-dot-reading.mjs [--policy=before|after|both] [--path=mcp|cli|both]
 *        [--chrome=<path>] [--turn-ms=3000] [--label=x] [--out=<json>]
 * NOT through safe-run (Chrome under a temporary HOME shows a keychain dialog on the user's screen).
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createJiti } from 'jiti'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.env.HELM_SAFE_RUN === '1' || (process.env.HOME && process.env.HOME.startsWith(tmpdir()))) {
  console.error('Run this without safe-run: Chrome under a temporary HOME shows a keychain dialog on screen.')
  process.exit(2)
}
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d
const policies = arg('policy', 'both') === 'both' ? ['before', 'after'] : [arg('policy')]
const paths = arg('path', 'both') === 'both' ? ['mcp', 'cli'] : [arg('path')]
const TURN_MS = Number(arg('turn-ms', '3000'))
const label = arg('label', 'run')

/** --chrome, HELM_TEST_CHROMIUM, Playwright's (PLAYWRIGHT_BROWSERS_PATH), else the installed Chrome program (never its profile). */
function findChrome() {
  const given = arg('chrome') ?? process.env.HELM_TEST_CHROMIUM
  if (given) return given
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH
  try {
    for (const d of base ? readdirSync(base).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse() : []) {
      for (const p of [join(base, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'), join(base, d, 'chrome-linux64', 'chrome')]) if (existsSync(p)) return p
    }
  } catch {
    // none there
  }
  return process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium'
}

/* ------------------------------------------------------------------ the cinema */

const FILMS = [
  'The Glass Orchard', 'Northbound Static', 'A Field of Lanterns', 'Harbour of Small Hours', 'Copper Weather', 'The Last Ferry to Ilsa',
  'Paper Kingdoms', 'Saltwater Choir', 'Under the Signal Tower', 'Marigold Protocol', 'The Quiet Engineers', 'Seven Winters Late',
  'Velvet Interstate', 'A Map of Lost Rivers', 'Night Shift at the Planetarium', 'The Borrowed Coat', 'Hollow Bell Road', 'Static Bloom',
  'The Cartographer’s Daughter', 'Low Tide Parade', 'Iron Lullaby', 'Ghosts of the Arcade', 'Summer in Reverse', 'The Ninth Lighthouse',
  'Blue Hour Republic', 'Orchids for the Gardener', 'The Long Detour', 'Electric Pilgrims', 'Fathoms', 'The Clockmaker’s Strike',
  'Neon Orchard', 'Distant Thunder Club', 'The Honest Forger', 'Afterglow Avenue', 'Winter Radio', 'Midnight Lanterns'
]
const GENRES = ['Drama', 'Comedy', 'Thriller', 'Documentary', 'Animation', 'Sci-fi', 'Romance', 'Mystery']
const TIMES = ['11:15', '12:40', '13:30', '14:50', '16:10', '17:25', '18:40', '19:55', '20:30', '21:15', '22:05']
const filmTimes = (i) => (i === FILMS.length - 1 ? ['16:20', '19:10', '21:40', '23:45'] : TIMES.filter((_, k) => (k + i) % 2 === 0 || k === (i % TIMES.length)))
const LATEST = { film: FILMS.at(-1), time: '23:45' }

function cinemaHtml() {
  const films = FILMS.map((title, i) => `
    <article class="film">
      <div class="poster" style="background:hsl(${(i * 47) % 360} 45% 32%)"></div>
      <div>
        <h2>${title}</h2>
        <p class="meta">${1 + (i % 2)}h ${String((i * 13) % 60).padStart(2, '0')}m · ${GENRES[i % GENRES.length]} · ${['U', 'PG', '12A', '15'][i % 4]}</p>
        <p>A ${GENRES[i % GENRES.length].toLowerCase()} about ${title.toLowerCase()}: a small town, a long night and the people who stay to see how it ends. Presented in a new restoration with an introduction by the director on Friday.</p>
        <ul class="times">${filmTimes(i).map((t) => `<li><a href="/book?film=${i}&amp;time=${t}">${t}</a></li>`).join('')}</ul>
      </div>
    </article>`).join('')
  const nav = ['What’s on', 'Coming soon', 'Events', 'Members', 'Gift cards', 'Food & drink', 'Accessibility', 'Contact']
  const days = ['Today', 'Tue 9', 'Wed 10', 'Thu 11', 'Fri 12', 'Sat 13', 'Sun 14']
  return `<!doctype html><html><head><meta charset="utf-8"><title>Lumière Picture House — What’s on today</title>
<style>
body{margin:0;font:16px/1.45 system-ui,sans-serif;background:#111;color:#eee}
header{position:sticky;top:0;height:64px;background:#000;display:flex;gap:18px;align-items:center;padding:0 24px;z-index:2}
header a{color:#eee;text-decoration:none}
.days{display:flex;gap:8px;padding:16px 24px}.days button{padding:8px 14px}
main{padding:0 24px 80px}
.film{display:grid;grid-template-columns:220px 1fr;gap:24px;padding:24px 0;border-bottom:1px solid #333}
.poster{width:220px;height:320px;border-radius:6px}
.times{display:flex;gap:10px;list-style:none;padding:0}.times a{color:#ffd76a}
</style></head><body>
<header><strong>Lumière Picture House</strong>${nav.map((n) => `<a href="/${n.toLowerCase().replace(/\W+/g, '-')}">${n}</a>`).join('')}</header>
<div class="days">${days.map((d) => `<button>${d}</button>`).join('')}</div>
<main><h1>What’s on today</h1>${films}</main>
<footer style="padding:24px">Lumière Picture House · 12 Harbour Street · Box office 10:00–22:00</footer>
<img src="/pixel.gif" width="1" height="1" alt="">
</body></html>`
}

const PIXEL = Buffer.from('R0lGODlhAQABAAAAACw=', 'base64')
const site = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  if (url.pathname === '/pixel.gif') {
    // A slow third-party tracker, like most real cinema sites have: the page's load event waits for it.
    setTimeout(() => res.writeHead(200, { 'content-type': 'image/gif' }).end(PIXEL), 3000)
    return
  }
  if (url.pathname === '/book') {
    const film = FILMS[Number(url.searchParams.get('film'))] ?? 'Unknown'
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Book — ${film} ${url.searchParams.get('time')}</title><body style="font:16px system-ui;padding:40px"><h1>${film}</h1><p>Choose your seats for ${url.searchParams.get('time')}.</p></body>`)
    return
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(cinemaHtml())
})
await new Promise((r) => site.listen(0, '127.0.0.1', r))
const siteUrl = `http://127.0.0.1:${site.address().port}/whats-on`

/* ------------------------------------------------------------------ the dot's computer + Helm's tools */

const scratch = mkdtempSync(join(tmpdir(), 'helm-dot-reading-'))
// The computer imports the page agent as text (Vite's ?raw): hand jiti the same text.
const agentModule = join(scratch, 'page-agent-raw.mjs')
writeFileSync(agentModule, `export default ${JSON.stringify(readFileSync(join(root, 'src/main/browser/page-agent.js'), 'utf8'))}\n`)
const jiti = createJiti(import.meta.url, { alias: { '@shared': join(root, 'src/shared'), '../../main/browser/page-agent.js?raw': agentModule } })
const { DotComputer } = await jiti.import(join(root, 'src/runner/computer/computer.ts'))
const { ControlServer } = await jiti.import(join(root, 'src/main/browser/control-server.ts'))
const computer = new DotComputer({ dotId: 'bench', profile: join(scratch, 'profile'), chromium: findChrome(), width: 1440, height: 900, log: () => undefined })
const server = new ControlServer({ run: (_chat, cmd) => computer.run(cmd), extra: () => null }, { socket: false })
const info = await server.start()
const bin = join(root, 'src/main/browser/bin')
const toolEnv = { ...process.env, HELM_BROWSER_URL: info.url, HELM_BROWSER_TOKEN: info.token, HELM_BROWSER_CHAT: 'dot:bench', HELM_DOT_TOOLS: '1', HELM_DOT_BROWSER: '1' }

/** Claude's and Codex's path: one helm-browser-mcp for the chat, a JSON-RPC call per tool. */
function mcpClient() {
  const child = spawn(process.execPath, [join(bin, 'helm-browser-mcp.mjs')], { env: toolEnv, stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map()
  let id = 0
  createInterface({ input: child.stdout }).on('line', (l) => {
    const m = JSON.parse(l)
    waiting.get(m.id)?.(m)
    waiting.delete(m.id)
  })
  const rpc = (method, params) => new Promise((r) => {
    waiting.set(++id, r)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  return {
    rpc,
    async call(name, args) {
      const m = await rpc('tools/call', { name, arguments: args })
      const content = m.result?.content ?? []
      const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')
      const image = content.find((c) => c.type === 'image')
      if (m.result?.isError) throw new Error(text)
      return { text, imageBytes: image ? Buffer.from(image.data, 'base64').length : 0, imageType: image?.mimeType }
    },
    close: () => child.kill()
  }
}

/** DeepSeek/Pi's path: its bash runs the helm-browser command once per step. */
function cliClient() {
  const run = (argv) => new Promise((res, rej) => {
    const child = spawn(process.execPath, [join(bin, 'helm-browser.mjs'), ...argv], { env: toolEnv, cwd: scratch, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('exit', (code) => (code === 0 ? res(out) : rej(new Error(err.trim()))))
  })
  const CLI = {
    browser_navigate: (a) => ['navigate', a.url],
    browser_snapshot: () => ['snapshot'],
    browser_page_text: (a) => ['page-text', ...(a.from ? [String(a.from)] : [])],
    browser_scroll: (a) => ['scroll', a.direction, ...(a.amount ? [String(a.amount)] : [])],
    browser_screenshot: () => ['screenshot'],
    browser_click: (a) => ['click', a.ref ?? a.element]
  }
  return {
    rpc: async () => ({ result: { tools: [] } }),
    async call(name, args) {
      const text = await run(CLI[name](args))
      // The screenshot is a file the model then reads (one more step on Pi).
      const shot = /"path":\s*"([^"]+)"/.exec(text)?.[1]
      const bytes = shot && existsSync(shot) ? statSync(shot).size : 0
      return { text, imageBytes: bytes, imageType: shot ? (shot.endsWith('.jpg') ? 'image/jpeg' : 'image/png') : undefined }
    },
    close: () => undefined
  }
}

/* ------------------------------------------------------------------ the scripted model */

async function task(client, policy, path) {
  const steps = []
  const step = async (tool, args) => {
    const t0 = performance.now()
    const r = await client.call(tool, args)
    const ms = performance.now() - t0
    steps.push({ tool, args, ms: Math.round(ms), textChars: r.text.length, imageBytes: r.imageBytes, imageType: r.imageType })
    return r
  }
  await step('browser_navigate', { url: siteUrl })
  let read = ''
  if (policy === 'before') {
    const snap = await step('browser_snapshot', {})
    read = snap.text
    // The text stops at 8,000 characters (before this fix the snapshot called it "Visible text"): the model scrolls and looks.
    for (let i = 0; i < 60; i++) {
      const s = await step('browser_scroll', { direction: 'down' })
      const pos = JSON.parse(/\{[\s\S]*\}/.exec(s.text)?.[0] ?? '{}')
      steps.at(-1).scrolledTo = pos.scrollY
      await step('browser_screenshot', {})
      if (pos.atBottom) break
    }
  } else {
    let from = 0
    for (let i = 0; i < 10; i++) {
      const r = await step('browser_page_text', from ? { from } : {})
      read += r.text
      const more = /(?:from=|page-text )(\d+)/.exec(r.text.split('\n').slice(-3).join('\n'))
      if (!more) break
      from = Number(more[1])
    }
    assert.match(read, new RegExp(LATEST.film), 'the whole program was read, down to the last film')
    assert.match(read, new RegExp(LATEST.time), 'its latest showing was read')
  }
  const click = await step('browser_click', { element: LATEST.time })
  assert.match(click.text, /Book/, 'the booking page opened')
  const toolMs = steps.reduce((n, s) => n + s.ms, 0)
  // Pi gets a screenshot as a file and reads it in one more step.
  const turns = steps.length + 1 + (path === 'cli' ? steps.filter((s) => s.tool === 'browser_screenshot').length : 0)
  return { policy, steps, toolMs, turns, imageBytes: steps.reduce((n, s) => n + s.imageBytes, 0), totalAtTurnMs: toolMs + turns * TURN_MS }
}

const results = []
try {
  for (const path of paths) {
    for (const policy of policies) {
      const client = path === 'mcp' ? mcpClient() : cliClient()
      await client.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} })
      const tools = (await client.rpc('tools/list', {})).result?.tools ?? []
      if (path === 'mcp' && policy === 'after' && !tools.some((t) => t.name === 'browser_page_text')) {
        console.log(`[${path}] ${policy}: skipped (this build has no browser_page_text)`)
        client.close()
        continue
      }
      await computer.run({ name: 'navigate', url: 'about:blank' }).catch(() => undefined)
      const r = { path, ...(await task(client, policy, path)) }
      client.close()
      results.push(r)
      console.log(`\n[${path}] ${policy}: ${r.steps.length} tool calls, ${(r.toolMs / 1000).toFixed(1)} s in the browser and tools, ${r.turns} model turns, ${Math.round(r.imageBytes / 1024)} KB of pictures`)
      for (const s of r.steps) {
        console.log(`  ${s.tool.padEnd(20)} ${String(s.ms).padStart(6)} ms  ${s.imageBytes ? `${Math.round(s.imageBytes / 1024)} KB ${s.imageType}` : `${s.textChars} chars`}${s.scrolledTo !== undefined ? `  -> y=${s.scrolledTo}` : ''}`)
      }
      console.log(`  with the model at ${TURN_MS / 1000} s a turn (assumed, no real model): ${(r.totalAtTurnMs / 1000).toFixed(1)} s`)
    }
  }
} finally {
  computer.stop()
  await server.stop?.()
  site.close()
  await new Promise((r) => setTimeout(r, 500))
  rmSync(scratch, { recursive: true, force: true })
}
const out = arg('out')
if (out) writeFileSync(out, JSON.stringify({ label, turnMs: TURN_MS, results }, null, 2))
