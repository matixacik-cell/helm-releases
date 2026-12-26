#!/usr/bin/env node
/**
 * "Control your Chrome", for real, hidden: a THROWAWAY headless Chrome (its own temporary profile,
 * never the user's Chrome or profile, never a window) loads Helm for Chrome (the user copy Helm
 * writes, src/main/chrome/setup.ts) and connects to Helm's real bridge; Helm's real Chrome runner
 * then does what the AI would: open a test form, read it, type an email and a password, click
 * Sign up, read the result, screenshot, console, tabs, run_js. The in-page Stop is pressed with a
 * real mouse click, and Helm is refused until Resume. No Electron (low memory): the bridge and
 * runner are Electron-free. Frames of each step go to --shots=<dir>.
 * Run: node scripts/e2e-chrome-control.mjs [--shots=<dir>] [--chrome=<path>]
 * NOT through safe-run: it swaps HOME, and a Chrome under another HOME looks for a keychain there and
 * shows "Keychain Not Found" on the user's screen. This test reads no file of the user's; Chrome
 * runs headless on a temporary profile with --use-mock-keychain --password-store=basic (never a keychain).
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJiti } from 'jiti'
import { chromium } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.env.HELM_SAFE_RUN === '1' || (process.env.HOME && process.env.HOME.startsWith(tmpdir()))) {
  console.error('Run this without safe-run: Chrome under a temporary HOME shows a keychain dialog on screen.')
  process.exit(2)
}
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=')
const shots = arg('shots')
const chromePath = arg('chrome') ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'C:/Program Files/Google/Chrome/Application/chrome.exe')
if (shots) mkdirSync(shots, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'helm-chrome-control-'))
const jiti = createJiti(import.meta.url, { alias: { '@shared': join(root, 'src/shared') } })
const { ChromeBridge } = await jiti.import(join(root, 'src/main/chrome/bridge.ts'))
const { ChromeRunner } = await jiti.import(join(root, 'src/main/chrome/runner.ts'))
const { EXTENSION_ID, chromeLinkConfig, prepareExtension } = await jiti.import(join(root, 'src/main/chrome/setup.ts'))

// The test site: a sign-up form and its welcome page (nothing is stored).
const site = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  if (url.pathname === '/welcome') {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const email = new URLSearchParams(body).get('email') ?? ''
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html><title>Welcome</title><body style="font:16px system-ui;padding:60px"><h1>Welcome, ${email.replace(/[<>&]/g, '')}</h1><p>Your account is ready.</p><script>setTimeout(() => console.log('signed up'), 200)</script></body>`)
    })
    return
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(`<!doctype html><title>Sign up</title><body style="font:16px system-ui;padding:60px">
    <h1>Create your account</h1>
    <form action="/welcome" method="post" style="display:grid;gap:12px;max-width:320px">
      <label>Email <input name="email" type="email" autocomplete="email"></label>
      <label>Password <input name="password" type="password" autocomplete="new-password"></label>
      <button type="submit">Sign up</button>
    </form></body>`)
})
await new Promise((r) => site.listen(0, '127.0.0.1', r))
const siteUrl = `http://127.0.0.1:${site.address().port}`

const userData = join(scratch, 'user-data')
const config = chromeLinkConfig(userData)
const extensionDir = prepareExtension({ userData, source: join(root, 'src/main/chrome/extension'), pageAgent: readFileSync(join(root, 'src/main/browser/page-agent.js'), 'utf8'), config })
const bridge = new ChromeBridge({ extensionId: EXTENSION_ID, secret: config.secret, port: config.port })
await bridge.start()
const runner = new ChromeRunner(bridge)

const profile = join(scratch, 'chrome-profile')
const chrome = spawn(chromePath, [
  // Never the macOS keychain or a password store (a Chrome under another HOME showed a "Keychain Not Found" dialog).
  '--headless=new', '--use-mock-keychain', '--password-store=basic',
  '--remote-debugging-port=0', '--enable-unsafe-extension-debugging', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1100,760', 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let browser
try {
  const endpoint = await new Promise((res, rej) => {
    let buf = ''
    const t = setTimeout(() => rej(new Error('Chrome did not start')), 20_000)
    chrome.stderr.on('data', (d) => { buf += d; const m = /DevTools listening on (ws:\S+)/.exec(buf); if (m) { clearTimeout(t); res(m[1]) } })
  })
  browser = await chromium.connectOverCDP(endpoint)
  const cdp = await browser.newBrowserCDPSession()
  const loaded = await cdp.send('Extensions.loadUnpacked', { path: extensionDir })
  assert.equal(loaded.id, EXTENSION_ID, 'the manifest key gives Tinihero\'s fixed extension id')
  for (let i = 0; i < 100 && !bridge.connected; i++) await sleep(100)
  assert.ok(bridge.connected, 'Tinihero for Chrome connected to Tinihero')
  console.log(`connected: extension ${bridge.status().version}`)

  const context = browser.contexts()[0]
  const pageOf = (path) => context.pages().find((p) => p.url().startsWith(`${siteUrl}${path}`))
  let frame = 0
  const shot = async (path, label) => {
    const p = pageOf(path)
    if (!shots || !p) return
    await p.screenshot({ path: join(shots, `chrome-${String(++frame).padStart(2, '0')}-${label}.png`) })
  }

  // What the AI does (Helm's own browser commands, now in Chrome).
  const chat = 'chat-e2e'
  const opened = await runner.run(chat, { name: 'navigate', url: `${siteUrl}/form` })
  console.log('navigate:', JSON.stringify(opened))
  await shot('/form', 'opened')
  const snap = await runner.run(chat, { name: 'snapshot' })
  console.log('snapshot:\n' + snap.formatted.split('\n').slice(0, 12).join('\n'))
  assert.match(snap.formatted, /Create your account/)
  const email = await runner.run(chat, { name: 'type', target: { text: 'Email' }, text: 'amy@example.com', submit: false })
  assert.equal(email.value, 'amy@example.com')
  await shot('/form', 'email')
  const pw = await runner.run(chat, { name: 'type', target: { text: 'Password' }, text: 'correct-horse-battery', submit: false })
  assert.equal(pw.value, undefined, 'a password is never read back')
  assert.doesNotMatch(JSON.stringify(pw) + JSON.stringify(await runner.run(chat, { name: 'snapshot' })), /correct-horse-battery/)
  await shot('/form', 'password')
  const click = await runner.run(chat, { name: 'click', target: { text: 'Sign up' } })
  console.log('click:', JSON.stringify(click))
  assert.equal(click.navigated, true)
  const after = await runner.run(chat, { name: 'snapshot' })
  assert.match(after.formatted, /Welcome, amy@example.com/)
  await shot('/welcome', 'result')
  const picture = await runner.run(chat, { name: 'screenshot' })
  assert.equal(picture.mimeType, 'image/jpeg')
  assert.ok(picture.imageBase64.length > 1000 && picture.width <= 1280, 'a small JPEG')
  if (shots) writeFileSync(join(shots, 'chrome-what-the-ai-saw.jpg'), Buffer.from(picture.imageBase64, 'base64'))
  const logs = await runner.run(chat, { name: 'console', limit: 10 })
  console.log('console:', JSON.stringify(logs.entries))
  assert.ok(logs.entries.some((e) => e.text === 'signed up'))
  const tabs = await runner.extra(chat, 'tabs', {})
  assert.ok(tabs.tabs.some((t) => t.thisChat && t.helm), 'its tab is in the "Tinihero" group')
  const js = await runner.extra(chat, 'run_js', { code: 'document.title' })
  assert.equal(js.value, 'Welcome')

  // The indicator's Stop (a real mouse click into the page), then Helm is refused until Resume.
  const page = pageOf('/welcome')
  const dom = await page.context().newCDPSession(page)
  const { root: doc } = await dom.send('DOM.getDocument', { depth: -1, pierce: true })
  const find = (n) => (n.nodeName === 'BUTTON' && n.children?.some((c) => c.nodeValue === 'Stop') ? n : [...(n.children ?? []), ...(n.shadowRoots ?? [])].map(find).find(Boolean))
  const stopButton = find(doc)
  assert.ok(stopButton, 'the page shows "Tinihero is controlling this tab" with a Stop button')
  const box = (await dom.send('DOM.getBoxModel', { backendNodeId: stopButton.backendNodeId })).model.content
  await page.mouse.click((box[0] + box[4]) / 2, (box[1] + box[5]) / 2)
  for (let i = 0; i < 50 && !bridge.isStopped; i++) await sleep(100)
  assert.equal(bridge.status().state, 'stopped')
  await sleep(300)
  await shot('/welcome', 'stopped')
  await assert.rejects(runner.run(chat, { name: 'snapshot' }), /pressed Stop in Chrome/)
  bridge.setStopped(false)
  await sleep(300)
  assert.match((await runner.run(chat, { name: 'snapshot' })).formatted, /Welcome/)
  console.log('PASS: Tinihero drove a throwaway headless Chrome through Tinihero for Chrome: read, typed (password never read back), clicked, screenshot, console, tabs, run_js; Stop in the page stopped it')
} finally {
  await browser?.close().catch(() => undefined)
  chrome.kill('SIGKILL')
  await bridge.stop()
  site.close()
  await sleep(300)
  rmSync(scratch, { recursive: true, force: true })
}
