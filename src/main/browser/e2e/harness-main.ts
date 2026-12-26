/**
 * Hidden Electron harness for the built-in browser. NEVER shows a window, never
 * plays sound: show:false + offscreen rendering + hidden dock icon + muted views.
 *
 * Modes (HARNESS_MODE):
 *   e2e          drive a fixture page through the real control API, assert, exit 0/1
 *   shots        save test-output/screenshots/browser-*.png of the panel's states
 *   live-claude  run one tiny real `claude -p --model haiku` turn that uses the MCP tools
 *   live-pi      run one short real Pi (DeepSeek) RPC turn that uses the helm-browser CLI
 *
 * Built by e2e/build.mjs, started by e2e/run.mjs.
 */
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { startBrowser, type HelmBrowser } from '../index'
import { browserEnv, claudeMcpConfig, pathWithBrowserTools, BROWSER_NOTE_CLAUDE, BROWSER_NOTE_PI, CLAUDE_BROWSER_TOOLS } from '../engine-glue'
import type { BrowserState } from '../../../shared/browser'

const MODE = process.env.HARNESS_MODE ?? 'e2e'
const ROOT = resolve(process.env.HARNESS_ROOT ?? process.cwd())
const OUT = process.env.HARNESS_OUT ?? mkdtempSync(join(tmpdir(), 'helm-browser-harness-'))
const CHAT = 'chat-e2e'
const FIXTURES = join(ROOT, 'src', 'main', 'browser', 'e2e', 'fixtures')

app.setPath('userData', mkdtempSync(join(tmpdir(), 'helm-browser-userdata-')))
app.dock?.hide()
app.disableHardwareAcceleration()

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

// ------------------------------------------------------------------ fixture web server

function startFixtureServer(): Promise<{ server: Server; base: string }> {
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.png': 'image/png' }
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/'
    if (path.startsWith('/download/')) {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="report.zip"' })
      res.end('PK fake zip')
      return
    }
    const file = join(FIXTURES, path === '/' ? 'app.html' : path.slice(1))
    if (!file.startsWith(FIXTURES) || !existsSync(file)) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })))
}

/** A local port with nothing listening on it (for the "site not running" case). */
function deadPort(): Promise<number> {
  return new Promise((r) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port
      s.close(() => r(port))
    })
  })
}

// ------------------------------------------------------------------ window + browser

const states: BrowserState[] = []
let previewListener: ((url: string | null) => void) | null = null

async function setup(width: number, height: number, scenario: string): Promise<{ win: BrowserWindow; browser: HelmBrowser }> {
  const win = new BrowserWindow({
    width,
    height,
    useContentSize: true,
    show: false,
    backgroundColor: '#0b0b0c',
    webPreferences: {
      preload: join(__dirname, 'harness-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: true
    }
  })
  win.webContents.setAudioMuted(true)
  const browser = await startBrowser({
    window: win,
    ipcMain,
    appPath: ROOT,
    nodePath: process.execPath,
    offscreen: true,
    muted: true,
    partition: 'helm-browser-test'
  })
  const origEmit = win.webContents.send.bind(win.webContents)
  win.webContents.send = ((channel: string, ...args: unknown[]) => {
    if (channel === 'helm:browser:event') states.push(args[0] as BrowserState)
    origEmit(channel, ...args)
  }) as typeof win.webContents.send
  previewListener = (url) => win.webContents.send('harness:preview', url)
  const ready = new Promise<void>((r) => ipcMain.once('harness:ready', () => r()))
  await win.loadFile(join(__dirname, 'renderer', 'index.html'), { query: { scenario, chat: CHAT } })
  await Promise.race([ready, wait(5000)])
  await wait(300)
  return { win, browser }
}

// ------------------------------------------------------------------ control API client

async function api(browser: HelmBrowser, command: string, args: object = {}, token = browser.access.token) {
  const res = await fetch(`${browser.access.url}/v1/command`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ chat: CHAT, command, args })
  })
  const body = (await res.json()) as { ok: boolean; result?: any; error?: string }
  return { status: res.status, ...body }
}

function runChild(cmd: string, args: string[], env: NodeJS.ProcessEnv, input?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun) => {
    const child = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.on('close', (code) => resolveRun({ code, stdout, stderr }))
    child.stdin.end(input ?? '')
  })
}

// ------------------------------------------------------------------ e2e

async function e2e(): Promise<boolean> {
  const { server, base } = await startFixtureServer()
  const { win, browser } = await setup(900, 800, 'e2e')
  const results: { step: string; ok: boolean; detail?: string }[] = []
  const check = (step: string, ok: boolean, detail?: unknown) => {
    results.push({ step, ok, ...(ok ? {} : { detail: typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 600) }) })
  }

  try {
    const wc = () => browser.manager.webContentsFor(CHAT)!

    const unauth = await api(browser, 'snapshot', {}, 'wrong-token')
    check('rejects a wrong token (401)', unauth.status === 401, unauth)

    const nav = await api(browser, 'navigate', { url: `${base.replace('http://', '')}/app.html` })
    check('navigate opens the fixture page', nav.ok && nav.result.title === 'Tinihero test page', nav)
    check('view audio is muted', wc().isAudioMuted())

    // The panel (rendered by the harness renderer through the real preload/IPC) placed the view.
    const viewBounds = await win.webContents.executeJavaScript(
      `(() => { const r = document.querySelector('[data-browser-viewport]').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } })()`
    )
    const tabState = browser.manager.state(CHAT)
    check('panel reported its rect over IPC and shows the page', viewBounds.width > 0 && viewBounds.y >= 44 && tabState.url.endsWith('/app.html'), { viewBounds, tabState })
    const toolbarAddress = await win.webContents.executeJavaScript(`document.querySelector('section[aria-label=Browser]').innerText`)
    check('toolbar shows the address', String(toolbarAddress).includes('127.0.0.1'), toolbarAddress)

    const snap = await api(browser, 'snapshot')
    const names = (snap.result?.elements ?? []).map((e: { name: string }) => e.name)
    check(
      'snapshot lists the interactive elements',
      snap.ok && ['Your name', 'Say hello', 'Count', 'Go to page two'].every((n) => names.includes(n)) && !names.includes('Secret hidden button'),
      names
    )
    check('snapshot has formatted text for the AI', typeof snap.result?.formatted === 'string' && snap.result.formatted.includes('[e1] textbox "Your name"'), snap.result?.formatted)
    const countRef = snap.result.elements.find((e: { name: string }) => e.name === 'Count').ref
    const nameRef = snap.result.elements.find((e: { name: string }) => e.name === 'Your name').ref

    const click = await api(browser, 'click', { ref: countRef })
    check('click by ref (real mouse event)', click.ok && click.result.clicked.name === 'Count', click)
    const counted = await api(browser, 'wait_for', { text: 'Clicked 1 times', timeout_ms: 2000 })
    check('the click changed the page', counted.ok, counted)

    const click2 = await api(browser, 'click', { element: 'count' })
    const counted2 = await api(browser, 'wait_for', { text: 'Clicked 2 times', timeout_ms: 2000 })
    check('click by visible text', click2.ok && counted2.ok, { click2, counted2 })

    const typed = await api(browser, 'type', { ref: nameRef, text: 'Ada Lovelace', submit: true })
    check('type into a field + submit with Enter', typed.ok && typed.result.value === 'Ada Lovelace', typed)
    const hello = await api(browser, 'wait_for', { text: 'Hello, Ada Lovelace!', timeout_ms: 3000 })
    check('form submitted (greeting shown)', hello.ok, hello)
    const retype = await api(browser, 'type', { ref: nameRef, text: 'Grace' })
    check('type replaces the old text', retype.ok && retype.result.value === 'Grace', retype)
    const later = await api(browser, 'wait_for', { selector: '#later', timeout_ms: 3000 })
    check('wait_for selector (element appears after 400 ms)', later.ok, later)
    const never = await api(browser, 'wait_for', { text: 'never shows up', timeout_ms: 300 })
    check('wait_for times out with a clear error', !never.ok && never.status === 400 && /did not appear/.test(never.error ?? ''), never)

    const tab = await api(browser, 'press', { key: 'Tab' })
    const badKey = await api(browser, 'press', { key: 'Hyper+Q' })
    check('press a key; unknown keys rejected', tab.ok && !badKey.ok && badKey.status === 400, { tab, badKey })

    const down = await api(browser, 'scroll', { direction: 'down' })
    const top = await api(browser, 'scroll', { direction: 'top' })
    check('scroll down and back to top', down.ok && down.result.scrollY > 0 && top.ok && top.result.scrollY === 0, { down, top })

    const shot = await api(browser, 'screenshot')
    const png = shot.ok ? Buffer.from(shot.result.pngBase64, 'base64') : Buffer.alloc(0)
    check('screenshot returns a PNG', shot.ok && png.subarray(1, 4).toString() === 'PNG' && shot.result.width > 100, { ok: shot.ok, error: shot.error })
    if (png.length) writeFileSync(join(OUT, 'e2e-screenshot.png'), png)

    const consoleLog = await api(browser, 'console')
    check(
      'console() captured the page error',
      consoleLog.ok && consoleLog.result.entries.some((e: { level: string; message: string }) => e.level === 'error' && e.message.includes('on purpose')),
      consoleLog
    )
    const netErrors = await api(browser, 'network_errors')
    check(
      'network_errors() captured the 404',
      netErrors.ok && netErrors.result.entries.some((e: { url: string; status: number }) => e.url.endsWith('/missing.json') && e.status === 404),
      netErrors
    )

    // Annotate (the user's marking tool) sits inside the page and catches every click. The AI was told
    // "clicked" while Annotate's comment box opened instead (scout report helm-loops, 2b).
    const panelToggle = () => win.webContents.executeJavaScript(`document.querySelector('[data-annotate-toggle]')?.getAttribute('data-annotate-toggle') ?? null`)
    const countText = () => wc().executeJavaScript(`document.getElementById('count').textContent`)
    await win.webContents.executeJavaScript(`document.querySelector('[data-annotate-toggle]').click()`)
    for (let i = 0; i < 40 && (await panelToggle()) !== 'on'; i++) await wait(50)
    check('Annotate: the panel toggle turns it on', (await panelToggle()) === 'on' && browser.annotator.isOn(CHAT), { toggle: await panelToggle(), on: browser.annotator.isOn(CHAT) })
    const countBefore = await countText()
    // The user's own click while Annotate is on is caught by Annotate (that is its job): the page does not react.
    const rect = await wc().executeJavaScript(`(() => { const r = document.getElementById('count-btn').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
    wc().sendInputEvent({ type: 'mouseDown', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    wc().sendInputEvent({ type: 'mouseUp', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    await wait(200)
    check('Annotate: a click while it is on is caught (the page did not react)', (await countText()) === countBefore, { before: countBefore, after: await countText() })
    const aiClick = await api(browser, 'click', { ref: countRef })
    const n = Number(/Clicked (\d+) times/.exec(String(countBefore))?.[1] ?? -1)
    const countAfter = await countText()
    check("Annotate: the AI's click reaches the page (its own click handler ran)", aiClick.ok && countAfter === `Clicked ${n + 1} times`, { aiClick, countBefore, countAfter })
    check('Annotate: the answer says Tinihero closed the marking tool first', aiClick.ok && /closed the user's marking tool \(Annotate\) first/.test(aiClick.result?.note ?? ''), aiClick)
    check('Annotate: it is off in main and gone from the page', !browser.annotator.isOn(CHAT) && (await wc().executeJavaScriptInIsolatedWorld(1772, [{ code: 'window.__helmAnnotate ? window.__helmAnnotate.isOn() : false' }])) === false)
    for (let i = 0; i < 40 && (await panelToggle()) !== 'off'; i++) await wait(50)
    const panelNote = await win.webContents.executeJavaScript(`document.querySelector('section[aria-label=Browser]').innerText`)
    check("Annotate: the panel's toggle followed and says why", (await panelToggle()) === 'off' && String(panelNote).includes('Annotate closed: the AI is using this page.'), { toggle: await panelToggle(), panelNote })
    // The user closes Annotate themselves: no such line.
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('[role=status] button')].find((b) => b.textContent.trim() === 'Dismiss')?.click()`)
    await win.webContents.executeJavaScript(`document.querySelector('[data-annotate-toggle]').click()`)
    for (let i = 0; i < 40 && (await panelToggle()) !== 'on'; i++) await wait(50)
    await win.webContents.executeJavaScript(`document.querySelector('[data-annotate-toggle]').click()`)
    for (let i = 0; i < 40 && (await panelToggle()) !== 'off'; i++) await wait(50)
    await wait(150)
    const ownClose = await win.webContents.executeJavaScript(`document.querySelector('section[aria-label=Browser]').innerText`)
    check('Annotate: when he closes it himself the panel says nothing about the AI', (await panelToggle()) === 'off' && !String(ownClose).includes('Annotate closed'), ownClose)
    const plainClick = await api(browser, 'click', { ref: countRef })
    check('a click with Annotate off carries no note', plainClick.ok && plainClick.result.note === undefined && (await countText()) === `Clicked ${n + 2} times`, plainClick)
    // Typing and keys close it too (Annotate blocks a form's submit).
    await browser.annotator.set(CHAT, true)
    const typedOver = await api(browser, 'type', { ref: nameRef, text: 'Linus', submit: true })
    const helloLinus = await api(browser, 'wait_for', { text: 'Hello, Linus!', timeout_ms: 3000 })
    check('Annotate: typing with submit closes it first and the form really submits', typedOver.ok && typeof typedOver.result.note === 'string' && helloLinus.ok && !browser.annotator.isOn(CHAT), { typedOver, helloLinus })
    await browser.annotator.set(CHAT, true)
    const pressOver = await api(browser, 'press', { key: 'Tab' })
    check('Annotate: pressing a key closes it first', pressOver.ok && typeof pressOver.result.note === 'string' && !browser.annotator.isOn(CHAT), pressOver)

    // "clicked" only when the page got the click: a disabled button is said, a covered one is pressed directly.
    await wc().executeJavaScript(`(() => {
      const b = document.createElement('button'); b.id = 'off-btn'; b.textContent = 'Switched off'; b.disabled = true
      const c = document.createElement('button'); c.id = 'covered-btn'; c.textContent = 'Under a banner'; c.style.position = 'relative'
      c.onclick = () => { c.dataset.hit = '1' }
      const cover = document.createElement('div'); cover.id = 'cover'; cover.style.cssText = 'position:absolute;inset:-4px;background:rgba(0,0,0,.2)'
      const wrap = document.createElement('div'); wrap.style.cssText = 'position:relative;display:inline-block'
      wrap.append(c, cover)
      document.querySelector('.card').append(b, wrap)
    })()`)
    const offClick = await api(browser, 'click', { element: 'Switched off' })
    check('a disabled button is not reported as clicked', !offClick.ok && /disabled right now/.test(offClick.error ?? ''), offClick)
    const coveredClick = await api(browser, 'click', { element: 'Under a banner' })
    const coveredHit = await wc().executeJavaScript(`document.getElementById('covered-btn').dataset.hit ?? null`)
    check('a covered button is pressed directly and its handler ran', coveredClick.ok && coveredHit === '1', { coveredClick, coveredHit })

    const badRef = await api(browser, 'click', { ref: 'e999' })
    check('unknown ref -> 400 with advice', !badRef.ok && badRef.status === 400 && /snapshot/.test(badRef.error ?? ''), badRef)
    const badCmd = await api(browser, 'fly_to_moon')
    check('unknown command -> 400', !badCmd.ok && badCmd.status === 400, badCmd)

    const link = await api(browser, 'click', { element: 'Go to page two' })
    check('clicking a link navigates', link.ok && link.result.navigated && link.result.title === 'Page two', link)

    const blank = await api(browser, 'click', { element: 'Open the form in a new window' })
    await api(browser, 'wait_for', { text: 'Sign up for the newsletter', timeout_ms: 5000 })
    check('target=_blank opens in the same view', wc().getTitle() === 'Tinihero test page', { blank, title: wc().getTitle() })

    const back = await api(browser, 'back')
    check('back', back.ok && back.result.title === 'Page two', back)
    const fwd = await api(browser, 'forward')
    check('forward', fwd.ok && fwd.result.title === 'Tinihero test page', fwd)
    await api(browser, 'back')

    await api(browser, 'click', { element: 'Download the report' })
    await wait(500)
    const dl = browser.manager.state(CHAT).blockedDownload
    check('downloads are blocked and reported', dl?.filename === 'report.zip', dl)

    const reload = await api(browser, 'reload')
    check('reload', reload.ok && reload.result.title === 'Page two', reload)

    const port = await deadPort()
    const dead = await api(browser, 'navigate', { url: `localhost:${port}` })
    check('dead local address -> friendly error', !dead.ok && dead.status === 400 && /dev server/.test(dead.error ?? ''), dead)
    const panelText = await win.webContents.executeJavaScript(`document.querySelector('section[aria-label=Browser]').innerText`)
    check('panel shows the error state', panelText.includes(`Can't open localhost:${port}`) && /Try again/.test(panelText), panelText)

    const js = await api(browser, 'navigate', { url: 'javascript:alert(1)' })
    check('javascript: URLs refused', !js.ok && js.status === 400, js)

    check('AI indicator turned on while the AI drove', states.some((s) => s.chatId === CHAT && s.aiActive))
    check('favicon arrived as a data: URL', states.some((s) => s.favicon?.startsWith('data:image/')))

    // Both front doors, as real child processes, against this live view.
    await api(browser, 'navigate', { url: `${base}/app.html` })
    const env = { PATH: pathWithBrowserTools(process.env.PATH, browser.access.binDir), ...browserEnv(browser.access, CHAT) }
    const cli = await runChild(join(browser.access.binDir, 'helm-browser'), ['snapshot'], env)
    check('helm-browser CLI (Electron as Node) reads the page', cli.code === 0 && cli.stdout.includes('Page: Tinihero test page'), cli)
    const cliShotPath = join(OUT, 'cli-shot.png')
    const cliShot = await runChild(join(browser.access.binDir, 'helm-browser'), ['screenshot', cliShotPath], env)
    check('helm-browser screenshot saves a file', cliShot.code === 0 && existsSync(cliShotPath), cliShot)
    const mcpIn =
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'browser_snapshot', arguments: {} } },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'browser_screenshot', arguments: {} } }
      ]
        .map((m) => JSON.stringify(m))
        .join('\n') + '\n'
    const mcp = await runChild(join(browser.access.binDir, 'helm-browser-mcp'), [], env, mcpIn)
    const replies = mcp.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    const snapReply = replies.find((r) => r.id === 2)
    const shotReply = replies.find((r) => r.id === 3)
    check(
      'helm-browser-mcp serves snapshot text + screenshot image',
      snapReply?.result?.content?.[0]?.text?.includes('Page: Tinihero test page') && shotReply?.result?.content?.[0]?.type === 'image',
      { stdout: mcp.stdout.slice(0, 400), stderr: mcp.stderr }
    )
  } catch (err) {
    check('no crash', false, err instanceof Error ? err.stack : String(err))
  } finally {
    await browser.stop()
    server.close()
  }

  const failed = results.filter((r) => !r.ok)
  for (const r of results) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.step}${r.detail ? `\n      ${r.detail}` : ''}\n`)
  process.stdout.write(`\ne2e: ${results.length - failed.length}/${results.length} passed\n`)
  return failed.length === 0
}

// ------------------------------------------------------------------ shots

async function shots(): Promise<boolean> {
  const { server, base } = await startFixtureServer()
  const dir = process.env.HARNESS_SHOTS_DIR ?? join(ROOT, 'test-output', 'screenshots')
  mkdirSync(dir, { recursive: true })
  const sizes = (process.env.HARNESS_SHOT_SIZES ?? '640x860,480x720').split(',').map((s) => s.split('x').map(Number) as [number, number])
  const saved: string[] = []
  for (const [w, h] of sizes) {
    for (const scenario of ['empty', 'page', 'ai', 'error']) {
      states.length = 0
      const { win, browser } = await setup(w, h, `shot-${scenario}`)
      try {
        if (scenario === 'page' || scenario === 'ai') {
          await api(browser, 'navigate', { url: `${base}/app.html` })
          await wait(500)
          const img = await browser.manager.webContentsFor(CHAT)!.capturePage()
          previewListener?.(img.toDataURL())
          if (scenario === 'ai') {
            // Keep the indicator lit: the AI "types" while we photograph.
            await api(browser, 'type', { element: 'Your name', text: 'Ada' })
            const img2 = await browser.manager.webContentsFor(CHAT)!.capturePage()
            previewListener?.(img2.toDataURL())
            void api(browser, 'wait_for', { text: 'never', timeout_ms: 4000 }).catch(() => undefined)
          } else {
            await wait(3300) // let the AI indicator from navigate fade out
          }
        } else if (scenario === 'error') {
          await api(browser, 'navigate', { url: 'localhost:3000' })
          await wait(3300)
        }
        await wait(500)
        win.webContents.invalidate()
        await wait(150)
        const image = await win.webContents.capturePage()
        const file = join(dir, `browser-${scenario}-${w}x${h}.png`)
        writeFileSync(file, image.toPNG())
        saved.push(file)
      } finally {
        await browser.stop()
        win.destroy()
      }
    }
  }
  server.close()
  for (const f of saved) process.stdout.write(`shot: ${f}\n`)
  return saved.length > 0
}

// ------------------------------------------------------------------ live AI checks

function redact(text: string, secrets: (string | undefined)[]): string {
  let out = text
  for (const s of secrets) if (s && s.length > 6) out = out.split(s).join('[redacted]')
  return out
}

async function liveClaude(): Promise<boolean> {
  const { server, base } = await startFixtureServer()
  const { browser } = await setup(900, 800, 'live')
  const scratch = mkdtempSync(join(tmpdir(), 'helm-live-claude-'))
  const env: NodeJS.ProcessEnv = {
    HOME: process.env.HOME,
    USER: process.env.USER,
    LOGNAME: process.env.USER,
    PATH: pathWithBrowserTools('/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', browser.access.binDir),
    SHELL: '/bin/zsh',
    LANG: 'en_US.UTF-8',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: '1',
    ...browserEnv(browser.access, CHAT)
  }
  const prompt = `Open ${base}/app.html in the browser, take a snapshot, then reply with only the page title and the text on its submit button.`
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--model', 'haiku',
    '--permission-mode', 'bypassPermissions',
    '--setting-sources', '',
    '--strict-mcp-config',
    '--mcp-config', claudeMcpConfig(browser.access.binDir),
    '--disable-slash-commands',
    '--tools', 'Read,Write,Edit,Bash,Grep,Glob',
    '--no-session-persistence',
    '--append-system-prompt', BROWSER_NOTE_CLAUDE,
    prompt
  ]
  const started = Date.now()
  const child = spawn('/opt/homebrew/bin/claude', args, { cwd: scratch, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (c) => (stdout += c))
  child.stderr.on('data', (c) => (stderr += c))
  const code = await new Promise<number | null>((r) => {
    const t = setTimeout(() => child.kill('SIGTERM'), 180_000)
    child.on('exit', (c) => {
      clearTimeout(t)
      r(c)
    })
  })
  await wait(300)
  const secrets = [browser.access.token]
  writeFileSync(join(OUT, 'live-claude.jsonl'), redact(stdout, secrets))
  if (stderr) writeFileSync(join(OUT, 'live-claude.stderr.txt'), redact(stderr, secrets))

  const lines = stdout.split('\n').filter(Boolean).map((l) => {
    try {
      return JSON.parse(l)
    } catch {
      return null
    }
  })
  const init = lines.find((l) => l?.type === 'system' && l.subtype === 'init')
  const toolsUsed = lines
    .filter((l) => l?.type === 'assistant')
    .flatMap((l) => l.message.content.filter((c: { type: string }) => c.type === 'tool_use').map((c: { name: string; input: unknown }) => `${c.name} ${JSON.stringify(c.input)}`))
  const result = lines.find((l) => l?.type === 'result')
  const summary = {
    exitCode: code,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    model: init?.model,
    apiKeySource: init?.apiKeySource,
    mcpServers: init?.mcp_servers,
    browserToolsListed: (init?.tools ?? []).filter((t: string) => t.startsWith('mcp__helm-browser__')),
    allBrowserToolsListed: CLAUDE_BROWSER_TOOLS.every((t) => (init?.tools ?? []).includes(t)),
    toolsUsed,
    finalText: result?.result,
    isError: result?.is_error,
    viewUrlAfter: browser.manager.state(CHAT).url,
    sawAiIndicator: states.some((s) => s.aiActive)
  }
  writeFileSync(join(OUT, 'live-claude-summary.json'), JSON.stringify(summary, null, 2))
  process.stdout.write(redact(JSON.stringify(summary, null, 2), secrets) + '\n')
  await browser.stop()
  server.close()
  return code === 0 && !result?.is_error && toolsUsed.some((t: string) => t.startsWith('mcp__helm-browser__browser_snapshot'))
}

async function livePi(): Promise<boolean> {
  const gateToken = process.env.DEEPSEEK_GATE_TOKEN
  if (!gateToken) {
    process.stderr.write('live-pi: DEEPSEEK_GATE_TOKEN is not set in the env\n')
    return false
  }
  const template = process.env.HARNESS_PI_TEMPLATE
  if (!template) {
    process.stderr.write('live-pi: HARNESS_PI_TEMPLATE is not set in the env\n')
    return false
  }
  const { server, base } = await startFixtureServer()
  const { browser } = await setup(900, 800, 'live')
  const work = mkdtempSync(join(tmpdir(), 'helm-live-pi-'))
  const agentDir = join(work, 'pi-agent')
  mkdirSync(agentDir)
  cpSync(template, agentDir, { recursive: true })
  const scratch = join(work, 'project')
  mkdirSync(scratch)
  const env: NodeJS.ProcessEnv = {
    HOME: process.env.HOME,
    USER: process.env.USER,
    PATH: pathWithBrowserTools('/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', browser.access.binDir),
    SHELL: '/bin/zsh',
    LANG: 'en_US.UTF-8',
    PI_CODING_AGENT_DIR: agentDir,
    PI_OFFLINE: '1',
    DEEPSEEK_GATE_TOKEN: gateToken,
    HELM_CHAT_ID: CHAT,
    ...browserEnv(browser.access, CHAT)
  }
  const args = [
    '--mode', 'rpc',
    '--session-dir', join(work, 'sessions'),
    '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-extensions', '--no-themes',
    '--tools', 'read,bash,edit,write,grep,find,ls',
    '--thinking', 'low',
    '--append-system-prompt', BROWSER_NOTE_PI
  ]
  const started = Date.now()
  const child = spawn('/opt/homebrew/bin/pi', args, { cwd: scratch, env, stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  let settled = false
  const done = new Promise<void>((r) => {
    child.stdout.on('data', (c: Buffer) => {
      stdout += c.toString()
      if (!settled && stdout.includes('"type":"agent_settled"')) {
        settled = true
        r()
      }
    })
    child.on('exit', () => r())
  })
  child.stderr.on('data', (c) => (stderr += c))
  const prompt = `Use the helm-browser command: open ${base}/app.html, take a snapshot, then reply with only the page title and the text on its submit button.`
  child.stdin.write(JSON.stringify({ id: 'p1', type: 'prompt', message: prompt }) + '\n')
  const timer = setTimeout(() => child.kill('SIGTERM'), 240_000)
  await done
  clearTimeout(timer)
  child.stdin.end()
  const code = await new Promise<number | null>((r) => {
    if (child.exitCode !== null) r(child.exitCode)
    child.on('exit', (c) => r(c))
    setTimeout(() => {
      child.kill('SIGTERM')
    }, 5000)
  })
  const secrets = [browser.access.token, gateToken]
  writeFileSync(join(OUT, 'live-pi.jsonl'), redact(stdout, secrets))
  if (stderr) writeFileSync(join(OUT, 'live-pi.stderr.txt'), redact(stderr, secrets))

  const events = stdout.split('\n').filter(Boolean).map((l) => {
    try {
      return JSON.parse(l)
    } catch {
      return null
    }
  })
  const bashCalls = events
    .filter((e) => e?.type === 'tool_execution_start')
    .map((e) => `${e.toolName} ${JSON.stringify(e.args)}`)
  const ends = events.filter((e) => e?.type === 'tool_execution_end').map((e) => ({ isError: e.isError, text: String(e.result?.content?.[0]?.text ?? '').slice(0, 160) }))
  const lastAssistant = events.filter((e) => e?.type === 'message_end' && e.message?.role === 'assistant').at(-1)
  const finalText = (lastAssistant?.message?.content ?? []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('')
  const summary = {
    exitCode: code,
    settled,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    toolCalls: bashCalls,
    toolResults: ends,
    finalText,
    stopReason: lastAssistant?.message?.stopReason,
    viewUrlAfter: browser.manager.state(CHAT).url,
    sawAiIndicator: states.some((s) => s.aiActive)
  }
  const text = redact(JSON.stringify(summary, null, 2), secrets)
  writeFileSync(join(OUT, 'live-pi-summary.json'), text)
  process.stdout.write(text + '\n')
  await browser.stop()
  server.close()
  return settled && bashCalls.some((c) => c.includes('helm-browser') && c.includes('snapshot'))
}

// ------------------------------------------------------------------ main

void app.whenReady().then(async () => {
  let ok = false
  try {
    mkdirSync(OUT, { recursive: true })
    if (MODE === 'e2e') ok = await e2e()
    else if (MODE === 'shots') ok = await shots()
    else if (MODE === 'live-claude') ok = await liveClaude()
    else if (MODE === 'live-pi') ok = await livePi()
    else process.stderr.write(`Unknown HARNESS_MODE ${MODE}\n`)
  } catch (err) {
    process.stderr.write(`harness crashed: ${err instanceof Error ? err.stack : String(err)}\n`)
  }
  process.stdout.write(`harness output: ${OUT}\n`)
  app.exit(ok ? 0 : 1)
})

app.on('window-all-closed', () => undefined)
