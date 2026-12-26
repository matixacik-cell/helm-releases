#!/usr/bin/env node
/**
 * Hidden check of `helm-browser screenshot --phone` on the REAL app. Free: no AI turns.
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-phone-shot.mjs   (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-phone-shot.mjs --dev
 *
 * A local test page shows a red bar only under `@media (max-width: 400px)` and reports its
 * width to the test server on every load. The browser panel is opened at 700x600, then:
 *   - Pi's path: the `helm-browser` command (Helm's native tool, and the .mjs fallback)
 *   - Claude's path: the `helm-browser-mcp` server, tool browser_screenshot
 * Each takes a desktop shot (no red bar) and a phone shot (390x844, red bar,
 * the page laid out 390 wide). The panel keeps its size and its page is never reloaded.
 */
import './lib/forget-dist-on-exit.mjs'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'helm-e2e-phone-')))
const CHAT = 'phone-shot-chat'
const PANEL = { x: 320, y: 80, width: 700, height: 600 }

// ---------------------------------------------------------------- the test page
const loads = []
const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phone test</title>
<style>body{margin:0;background:#fff;font:16px sans-serif}#phone{display:none;height:120px;background:#f00}@media (max-width: 400px){#phone{display:block}}</style></head>
<body><div id="phone"></div><p>Phone test page</p>
<script>fetch('/load?w=' + innerWidth + '&phone=' + matchMedia('(max-width: 400px)').matches)</script></body></html>`
const server = createServer((req, res) => {
  if (req.url.startsWith('/load')) {
    const q = new URL(req.url, 'http://x').searchParams
    loads.push({ w: Number(q.get('w')), phone: q.get('phone') === 'true' })
    res.end('ok')
    return
  }
  res.setHeader('content-type', 'text/html')
  res.end(PAGE)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const pageUrl = `http://127.0.0.1:${server.address().port}/`

// ---------------------------------------------------------------- launch hidden
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_USER_DATA: env.HELM_USER_DATA || join(scratch, 'userData'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_ENV_FILE: join(scratch, 'empty.env')
})
const appDir = dev ? root : join(root, 'dist', 'mac-arm64', 'Helm.app')
const executablePath = dev ? undefined : join(appDir, 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
await app.firstWindow()

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Size + is the top-left pixel red, read with Electron's own PNG decoder. */
const look = (pngBase64) =>
  app.evaluate(({ nativeImage }, b64) => {
    const img = nativeImage.createFromBuffer(Buffer.from(b64, 'base64'))
    const { width, height } = img.getSize()
    const px = img.toBitmap().subarray(((10 * width) + 10) * 4, ((10 * width) + 10) * 4 + 4) // BGRA at (10,10)
    return { width, height, red: px[2] > 200 && px[1] < 60 && px[0] < 60 }
  }, pngBase64)

const panelState = () =>
  app.evaluate(async (_e, chat) => {
    const wc = globalThis.__helmTest.browser.manager.webContentsFor(chat)
    return { width: await wc.executeJavaScript('innerWidth'), url: wc.getURL() }
  }, CHAT)

function run(cmd, args, extraEnv, input) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(cmd, args, { env: { ...env, ...extraEnv }, cwd: scratch })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('error', reject)
    child.on('close', (code) => resolveRun({ code, stdout, stderr }))
    if (input !== undefined) child.stdin.end(input)
  })
}

try {
  const access = await app.evaluate(() => {
    const a = globalThis.__helmTest.browser.access
    return { url: a.url, token: a.token, binDir: a.binDir, nodePath: a.nodePath }
  })
  await app.evaluate((_e, [chat, bounds]) => globalThis.__helmTest.browser.manager.show(chat, bounds), [CHAT, PANEL])
  const toolEnv = { HELM_BROWSER_URL: access.url, HELM_BROWSER_TOKEN: access.token, HELM_BROWSER_CHAT: CHAT, HELM_BROWSER_NODE: access.nodePath }
  const nativeBin = dev ? join(root, 'native', 'helm-tools', 'target', 'release', 'helm-tools') : join(appDir, 'Contents', 'Resources', 'native', 'tinihero-tools')
  const cli = join(access.binDir, 'helm-browser')

  const nav = await run(cli, ['navigate', pageUrl], { ...toolEnv, HELM_TOOLS_BIN: '' })
  if (nav.code !== 0) throw new Error(`navigate failed: ${nav.stderr}`)
  await sleep(500)
  const panelLoads = loads.length
  const start = await panelState()
  record('panel page laid out at the panel width, no phone CSS', start.width === PANEL.width && loads.length === 1 && !loads[0].phone, JSON.stringify(start))

  const checkPair = async (label, desktopB64, phoneB64, loadsBefore) => {
    const d = await look(desktopB64)
    const p = await look(phoneB64)
    // Hidden runs paint offscreen at the window's size (the page in its top-left), so the desktop
    // shot is wider than the panel; on the user's screen it is the panel itself.
    record(`${label}: desktop shot is not phone-sized and has no phone marker`, d.width >= PANEL.width && !d.red, JSON.stringify(d))
    record(`${label}: phone shot is 390x844 and shows the phone marker`, p.width === 390 && p.height === 844 && p.red, JSON.stringify(p))
    const fresh = loads.slice(loadsBefore)
    record(`${label}: the phone copy laid out 390 CSS px wide with the mobile CSS`, fresh.length === 1 && fresh[0].w === 390 && fresh[0].phone, JSON.stringify(fresh))
    const panel = await panelState()
    record(`${label}: the panel keeps its size and page`, panel.width === PANEL.width && panel.url === pageUrl, JSON.stringify(panel))
  }

  // ---------------- Pi: the helm-browser command (native tool first, then the .mjs fallback)
  for (const [label, extra] of [
    ['Pi CLI (native tool)', { HELM_TOOLS_BIN: nativeBin }],
    ['Pi CLI (.mjs)', { HELM_TOOLS_BIN: '' }]
  ]) {
    const desk = await run(cli, ['screenshot', join(scratch, 'desk.png')], { ...toolEnv, ...extra })
    const before = loads.length
    const phone = await run(cli, ['screenshot', '--phone', join(scratch, 'phone.png')], { ...toolEnv, ...extra })
    if (desk.code !== 0 || phone.code !== 0) throw new Error(`${label}: ${desk.stderr}${phone.stderr}`)
    const out = JSON.parse(phone.stdout)
    record(`${label}: prints the phone shot's path and phone: true`, out.phone === true && out.width === 390 && out.height === 844, phone.stdout.trim().replace(/\s+/g, ' '))
    await checkPair(label, readFileSync(join(scratch, 'desk.png')).toString('base64'), readFileSync(join(scratch, 'phone.png')).toString('base64'), before)
  }

  // ---------------- Claude: the helm-browser-mcp server, as Claude Code runs it
  const mcpInput =
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'browser_screenshot', arguments: {} } }
    ]
      .map((m) => JSON.stringify(m))
      .join('\n') + '\n'
  const before = loads.length
  const mcp = await run(join(access.binDir, 'helm-browser-mcp'), [], toolEnv, mcpInput)
  const answers = mcp.stdout.trim().split('\n').map((l) => JSON.parse(l))
  const before2 = loads.length
  record('Claude tool: the desktop shot loads nothing', before2 === before, `${before2 - before} loads`)
  const mcpPhone = await run(join(access.binDir, 'helm-browser-mcp'), [], toolEnv, JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'browser_screenshot', arguments: { phone: true } } }) + '\n')
  const phoneAnswer = JSON.parse(mcpPhone.stdout.trim())
  const tool = answers.find((a) => a.id === 2).result.tools.find((t) => t.name === 'browser_screenshot')
  record('Claude tool: browser_screenshot offers phone', tool.inputSchema.properties.phone?.type === 'boolean', tool.description.slice(-90))
  record('Claude tool: answer says phone', /^Phone screenshot of /.test(phoneAnswer.result.content[1].text), phoneAnswer.result.content[1].text)
  await checkPair('Claude tool', answers.find((a) => a.id === 3).result.content[0].data, phoneAnswer.result.content[0].data, before2)

  record('the panel page was loaded once, never reloaded by a phone shot', loads.slice(0, panelLoads).length === 1 && loads.slice(panelLoads).every((l) => l.phone && l.w === 390), `${loads.length} loads`)
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length)
  record('no phone window left behind', windows === 1, `${windows} window(s)`)
} catch (err) {
  record('run', false, err instanceof Error ? err.message : String(err))
} finally {
  await app.close().catch(() => undefined)
  server.close()
  rmSync(scratch, { recursive: true, force: true })
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
