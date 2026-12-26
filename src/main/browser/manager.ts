/**
 * BrowserManager: owns the built-in browser.
 *
 * One Electron WebContentsView per chat (created lazily, the first time the panel
 * opens or the AI uses the browser). Why per chat and not one shared view: each
 * chat works on its own project/dev server, so its page, history and the AI's
 * place in it must survive switching chats, and two chats running at once (plan
 * step 5) must not fight over one page. All views share one session partition
 * (`persist:helm-browser`), so logins persist in Helm but the user's normal Chrome is
 * never touched.
 *
 * The view is a separate layer on top of the Helm window. The renderer's
 * BrowserPanel reports its placeholder rect; we put the view exactly there and
 * hide it when the panel closes (the page keeps running).
 *
 * The AI drives the same view through `run()` (called by the ControlServer).
 */
import { BrowserWindow, type Session, WebContentsView, session as electronSession, type WebContents } from 'electron'
import { BadCommandError, MAX_WAIT_MS, type Command, type Target } from './commands'
import type { BrowserCommandRunner } from './control-server'
import { emptyBrowserState, type BrowserAction, type BrowserBounds, type BrowserState } from '../../shared/browser'
import { parseKey } from './keys'
import PAGE_AGENT from './page-agent.js?raw'
import { RingBuffer } from './ring-buffer'
import { ShotCache } from './shot-cache'
import { formatSnapshot, type PageSnapshot, type PageText } from './snapshot-format'
import { BadUrlError, isAllowedUrl, normalizeAddress } from './url'

export const BROWSER_PARTITION = 'persist:helm-browser'
/** Isolated JS world for the page agent (page scripts cannot see it). */
const AGENT_WORLD = 1771
const LOAD_TIMEOUT_MS = 15_000
const SCREENSHOT_MAX_WIDTH = 1280
/** `screenshot --phone`: a real phone's screen in CSS pixels (iPhone 14/15/16). */
export const PHONE_SIZE = { width: 390, height: 844 } as const
/** After the phone copy loaded: time for fonts and entrance animations. */
const PHONE_SETTLE_MS = 400
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen'])

export interface ConsoleEntry {
  at: number
  level: 'debug' | 'info' | 'warning' | 'error'
  message: string
  source?: string
}

export interface NetworkErrorEntry {
  at: number
  url: string
  method: string
  /** HTTP status for 4xx/5xx answers. */
  status?: number
  /** Chromium error for requests that never got an answer, e.g. net::ERR_CONNECTION_REFUSED. */
  error?: string
  resourceType: string
}

export interface BrowserManagerOptions {
  window: BrowserWindow
  /** Called with the full state whenever a chat's page changes (wire to IPC push). */
  emit: (state: BrowserState) => void
  /** Called when the AI sends a command for a chat (the UI may open the panel). */
  onAiActivity?: (chatId: string) => void
  partition?: string
  /** Tests/screenshots only: render views offscreen so nothing ever appears on screen. */
  offscreen?: boolean
  /** Offscreen only: pixel density of the rendered page (2 = Retina, matches the window's shots). */
  offscreenScale?: number
  /** Mute page audio (tests). */
  muted?: boolean
  /** How long "AI is using the browser" stays lit after the AI's last command. */
  aiIdleMs?: number
}

/** In the AI's answer when Helm had to close the user's Annotate tool before acting on the page. */
export const ANNOTATE_CLOSED_NOTE = "Tinihero closed the user's marking tool (Annotate) first: it was open on this page and catches every click."

interface Tab {
  chatId: string
  view: WebContentsView
  state: BrowserState
  console: RingBuffer<ConsoleEntry>
  network: RingBuffer<NetworkErrorEntry>
  panelOpen: boolean
  bounds: BrowserBounds | null
  aiTimer: ReturnType<typeof setTimeout> | null
  /** Serialises AI commands per chat so two never interleave on one page. */
  queue: Promise<unknown>
  faviconUrl: string | null
  /** The last screenshot, so an unchanged page is not encoded again. */
  shots: ShotCache
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const configuredSessions = new WeakSet<Session>()

export class BrowserManager implements BrowserCommandRunner {
  private readonly tabs = new Map<string, Tab>()
  private readonly byWebContents = new Map<number, Tab>()
  private readonly session: Session
  private visibleChat: string | null = null
  private disposed = false
  /** Hidden windows of phone screenshots still being taken (closed on dispose). */
  private readonly phoneWindows = new Set<BrowserWindow>()
  /** Annotate (annotate.ts) sits inside the page and swallows clicks: closed before the AI acts. True = it was open. */
  private closeAnnotate: (chatId: string) => Promise<boolean> = async () => false

  /** Wired by startBrowser: how to close the chat's Annotate tool. */
  setAnnotateCloser(close: (chatId: string) => Promise<boolean>): void {
    this.closeAnnotate = close
  }

  /** Before the AI clicks, types or presses a key. The note goes into its answer. */
  private async clearForAi(tab: Tab): Promise<{ note?: string }> {
    const closed = await this.closeAnnotate(tab.chatId).catch(() => false)
    return closed ? { note: ANNOTATE_CLOSED_NOTE } : {}
  }

  constructor(private readonly opts: BrowserManagerOptions) {
    this.session = electronSession.fromPartition(opts.partition ?? BROWSER_PARTITION)
    this.configureSession()
  }

  // ---------------------------------------------------------------- panel (renderer) side

  state(chatId: string): BrowserState {
    return this.tabs.get(chatId)?.state ?? emptyBrowserState(chatId)
  }

  show(chatId: string, bounds: BrowserBounds): BrowserState {
    for (const t of this.tabs.values()) {
      if (t.chatId !== chatId && t.panelOpen) {
        t.panelOpen = false
        this.updateVisibility(t)
      }
    }
    const tab = this.ensureTab(chatId)
    tab.panelOpen = true
    this.visibleChat = chatId
    this.setBounds(chatId, bounds)
    return tab.state
  }

  setBounds(chatId: string, bounds: BrowserBounds): void {
    const tab = this.tabs.get(chatId)
    if (!tab) return
    const b = sanitizeBounds(bounds)
    tab.bounds = b
    if (!tab.view.webContents.isDestroyed()) {
      tab.view.setBounds(b)
      this.emulatePanelSize(tab)
    }
    this.updateVisibility(tab)
  }

  hide(chatId: string): void {
    const tab = this.tabs.get(chatId)
    if (this.visibleChat === chatId) this.visibleChat = null
    if (!tab) return
    tab.panelOpen = false
    this.updateVisibility(tab)
  }

  async navigate(chatId: string, input: string): Promise<BrowserState> {
    const tab = this.ensureTab(chatId)
    let url: string
    try {
      url = normalizeAddress(input)
    } catch (err) {
      if (err instanceof BadUrlError) throw new BadCommandError(err.message)
      throw err
    }
    this.load(tab, url)
    return tab.state
  }

  async action(chatId: string, action: BrowserAction): Promise<BrowserState> {
    const tab = this.ensureTab(chatId)
    const wc = tab.view.webContents
    const history = wc.navigationHistory
    if (action === 'back' && history.canGoBack()) history.goBack()
    else if (action === 'forward' && history.canGoForward()) history.goForward()
    else if (action === 'reload') {
      // Reload after a failed load retries the address that failed.
      if (tab.state.error) this.load(tab, tab.state.error.url)
      else wc.reload()
    } else if (action === 'stop') wc.stop()
    return tab.state
  }

  disposeChat(chatId: string): void {
    const tab = this.tabs.get(chatId)
    if (!tab) return
    this.tabs.delete(chatId)
    if (this.visibleChat === chatId) this.visibleChat = null
    if (tab.aiTimer) clearTimeout(tab.aiTimer)
    const wc = tab.view.webContents
    this.byWebContents.delete(wc.id)
    if (!this.opts.window.isDestroyed()) this.opts.window.contentView.removeChildView(tab.view)
    if (!wc.isDestroyed()) wc.close()
  }

  disposeAll(): void {
    this.disposed = true
    for (const id of [...this.tabs.keys()]) this.disposeChat(id)
    for (const w of this.phoneWindows) if (!w.isDestroyed()) w.destroy()
    this.phoneWindows.clear()
  }

  /** For tests/shots: the chat's WebContents. */
  /** The page currently shown in the panel (and where), or null. Used for hidden-test screenshots. */
  visibleView(): { chatId: string; webContents: WebContents; bounds: BrowserBounds } | null {
    const tab = this.visibleChat ? this.tabs.get(this.visibleChat) : undefined
    if (!tab || !tab.panelOpen || !tab.bounds || tab.view.webContents.isDestroyed()) return null
    if (!tab.view.getVisible()) return null
    return { chatId: tab.chatId, webContents: tab.view.webContents, bounds: tab.bounds }
  }

  webContentsFor(chatId: string): WebContents | null {
    return this.tabs.get(chatId)?.view.webContents ?? null
  }

  // ---------------------------------------------------------------- AI side

  async run(chatId: string | null, command: Command): Promise<unknown> {
    const id = chatId ?? this.visibleChat
    if (!id) {
      throw new BadCommandError('No chat id (HELM_BROWSER_CHAT is not set) and no browser panel is open.')
    }
    if (this.disposed) throw new Error('Tinihero is closing')
    const tab = this.ensureTab(id)
    this.markAi(tab)
    const job = tab.queue.then(() => this.exec(tab, command))
    tab.queue = job.catch(() => undefined)
    try {
      return await job
    } finally {
      this.markAi(tab)
    }
  }

  private async exec(tab: Tab, cmd: Command): Promise<unknown> {
    const wc = tab.view.webContents
    switch (cmd.name) {
      case 'status':
        return { ...tab.state, panelOpen: tab.panelOpen }
      case 'navigate': {
        let url: string
        try {
          url = normalizeAddress(cmd.url)
        } catch (err) {
          throw new BadCommandError((err as Error).message)
        }
        this.load(tab, url)
        await this.settle(tab, LOAD_TIMEOUT_MS)
        return this.pageResult(tab, true)
      }
      case 'back':
      case 'forward':
      case 'reload': {
        const h = wc.navigationHistory
        if (cmd.name === 'back' && !h.canGoBack()) throw new BadCommandError('There is no page to go back to.')
        if (cmd.name === 'forward' && !h.canGoForward()) throw new BadCommandError('There is no page to go forward to.')
        await this.action(tab.chatId, cmd.name)
        await wait(50)
        await this.settle(tab, LOAD_TIMEOUT_MS)
        return this.pageResult(tab, true)
      }
      case 'snapshot': {
        await this.requirePage(tab)
        const snap = await this.agent<PageSnapshot>(tab, '__helmAgent.snapshot()')
        return { ...snap, formatted: formatSnapshot(snap) }
      }
      case 'page_text': {
        await this.requirePage(tab)
        const { ok: _ok, ...text } = await this.agent<PageText & AgentResult>(tab, `__helmAgent.pageText(${JSON.stringify(cmd.from ?? 0)})`)
        return text
      }
      case 'click': {
        await this.requirePage(tab)
        const cleared = await this.clearForAi(tab)
        const target = await this.resolve(tab, cmd.target)
        const before = wc.getURL()
        const ref = JSON.stringify(target.ref)
        const pt = await this.agent<AgentResult & { x: number; y: number; clear: boolean; disabled?: boolean }>(tab, `__helmAgent.point(${ref})`)
        if (!pt.ok) throw new BadCommandError(pt.error ?? 'Could not find that element')
        // A click on a disabled control does nothing: say so instead of "clicked".
        if (pt.disabled) throw new BadCommandError(`"${target.name}" is disabled right now, so a click does nothing. Take a snapshot to see what the page needs first.`)
        const domClick = async (): Promise<void> => {
          const r = await this.agent<AgentResult>(tab, `__helmAgent.domClick(${ref})`)
          if (!r.ok) throw new BadCommandError(r.error ?? 'Click failed')
        }
        if (pt.clear) {
          // "clicked" is only said when the page got the click: the page agent listens for it.
          await this.agent<AgentResult>(tab, `__helmAgent.watchClick(${ref})`)
          wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y })
          wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
          wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
          await this.afterInput(tab)
          // No answer or armed:false = the page is a new document now: the click went somewhere.
          const seen = await this.agent<ClickSeen>(tab, '__helmAgent.clickSeen()').catch((): ClickSeen => ({ ok: true, armed: false }))
          if (seen.armed && !seen.got) {
            // The mouse click never arrived: press the element itself, so the answer is true.
            await domClick()
            await this.afterInput(tab)
          } else if (seen.armed && !seen.on) {
            throw new BadCommandError(
              `The click did not land on "${target.name}": it hit ${seen.other ? `"${seen.other}"` : 'something else'} (the page moved, or something covers it). Take a snapshot to see what is on the page now.`
            )
          }
        } else {
          await domClick()
          await this.afterInput(tab)
        }
        return {
          clicked: { ref: target.ref, role: target.role, name: target.name },
          ...cleared,
          ...this.pageResult(tab, false),
          navigated: wc.getURL() !== before
        }
      }
      case 'type': {
        await this.requirePage(tab)
        const cleared = await this.clearForAi(tab)
        const target = await this.resolve(tab, cmd.target)
        const f = await this.agent<AgentResult>(tab, `__helmAgent.focusField(${JSON.stringify(target.ref)}, ${JSON.stringify(cmd.text)})`)
        if (!f.ok) throw new BadCommandError(f.error ?? 'Could not focus that field')
        if (f.done) await this.afterInput(tab)
        else if (cmd.text) await wc.insertText(cmd.text)
        else this.pressKey(wc, 'Backspace')
        const value = f.done ? f.value : await this.agent<string | null>(tab, `__helmAgent.readValue(${JSON.stringify(target.ref)})`)
        const before = wc.getURL()
        if (cmd.submit) {
          this.pressKey(wc, 'Enter')
          await this.afterInput(tab)
        }
        return {
          typed: { ref: target.ref, name: target.name },
          value: f.done || target.role === 'textbox' || target.role === 'searchbox' ? value : undefined,
          submitted: cmd.submit,
          ...cleared,
          ...this.pageResult(tab, false),
          navigated: wc.getURL() !== before
        }
      }
      case 'press': {
        await this.requirePage(tab)
        const cleared = await this.clearForAi(tab)
        const before = wc.getURL()
        this.pressKey(wc, cmd.key)
        await this.afterInput(tab)
        return { pressed: cmd.key, ...cleared, ...this.pageResult(tab, false), navigated: wc.getURL() !== before }
      }
      case 'scroll': {
        await this.requirePage(tab)
        let ref: string | null = null
        if (cmd.target) ref = (await this.resolve(tab, cmd.target)).ref
        const r = await this.agent<AgentResult>(
          tab,
          `__helmAgent.scroll(${JSON.stringify(cmd.direction ?? null)}, ${JSON.stringify(cmd.amount ?? 0)}, ${JSON.stringify(ref)})`
        )
        if (!r.ok) throw new BadCommandError(r.error ?? 'Scroll failed')
        await wait(80)
        const { ok: _ok, ...rest } = r
        if (!cmd.screenshot) return rest
        const image = await wc.capturePage()
        return image.isEmpty() ? rest : { ...rest, ...tab.shots.encode(image, SCREENSHOT_MAX_WIDTH), url: wc.getURL() }
      }
      case 'screenshot': {
        await this.requirePage(tab)
        if (cmd.phone) return await this.phoneShot(tab)
        const image = await wc.capturePage()
        if (image.isEmpty()) {
          throw new BadCommandError('The page could not be photographed (is the browser panel open?). Use snapshot to read it instead.')
        }
        return { ...tab.shots.encode(image, SCREENSHOT_MAX_WIDTH), url: wc.getURL() }
      }
      case 'console':
        return { entries: tab.console.list(cmd.limit ?? 50) }
      case 'network_errors':
        return { entries: tab.network.list(cmd.limit ?? 50) }
      case 'wait_for': {
        await this.requirePage(tab)
        const started = Date.now()
        const timeout = Math.min(cmd.timeoutMs, MAX_WAIT_MS)
        for (;;) {
          if (!wc.isLoading() || cmd.selector || cmd.text) {
            const r = await this.agent<AgentResult & { found?: boolean }>(
              tab,
              `__helmAgent.find(${JSON.stringify(cmd.text ?? null)}, ${JSON.stringify(cmd.selector ?? null)})`
            ).catch(() => ({ ok: true, found: false }) as AgentResult & { found?: boolean })
            if (!r.ok) throw new BadCommandError(r.error ?? 'wait_for failed')
            if (r.found) return { found: true, waitedMs: Date.now() - started }
          }
          if (Date.now() - started >= timeout) {
            const what = cmd.text ? `Text "${cmd.text}"` : `Selector "${cmd.selector}"`
            throw new BadCommandError(`${what} did not appear within ${Math.round(timeout / 100) / 10} s.`)
          }
          await wait(200)
        }
      }
    }
  }

  // ---------------------------------------------------------------- internals

  /**
   * `screenshot --phone`: the same address loaded fresh (same session: same logins) in a
   * hidden offscreen window of a real phone's size, with mobile emulation (meta viewport,
   * mobile media queries). The panel the user sees is never touched. Its own window, not
   * the panel's view: emulating the visible view re-lays it out in front of the user, and a
   * hidden view in a visible window paints nothing. The page sits in a child view, so the
   * window's own page (the one app broadcasts reach) stays blank.
   */
  private async phoneShot(tab: Tab): Promise<unknown> {
    const url = tab.view.webContents.getURL()
    const { width, height } = PHONE_SIZE
    const win = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      skipTaskbar: true,
      focusable: false,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    this.phoneWindows.add(win)
    const view = new WebContentsView({
      webPreferences: {
        partition: this.opts.partition ?? BROWSER_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        backgroundThrottling: false,
        offscreen: true
      }
    })
    const wc = view.webContents
    try {
      view.setBackgroundColor('#ffffff')
      wc.setAudioMuted(true)
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      wc.on('will-navigate', (e) => {
        if (!isAllowedUrl(e.url)) e.preventDefault()
      })
      win.contentView.addChildView(view)
      view.setBounds({ x: 0, y: 0, width, height })
      let failed: Error | null = null
      const loaded = wc.loadURL(url).catch((err: Error) => {
        failed = err
      })
      // A page that never finishes loading is photographed as it is after the usual wait.
      await Promise.race([loaded, wait(LOAD_TIMEOUT_MS)])
      if (failed || wc.isDestroyed() || !wc.getURL()) throw new BadCommandError(`The page could not be loaded at phone size${failed ? `: ${(failed as Error).message}` : ''}.`)
      // Only once a page is there (emulating an empty view crashed Electron 44).
      wc.enableDeviceEmulation({ screenPosition: 'mobile', screenSize: { width, height }, viewPosition: { x: 0, y: 0 }, viewSize: { width, height }, deviceScaleFactor: 1, scale: 1 })
      await Promise.race([wc.executeJavaScript('document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))', true).catch(() => undefined), wait(2_000)])
      await wait(PHONE_SETTLE_MS)
      const image = await wc.capturePage()
      if (image.isEmpty()) throw new BadCommandError('The page could not be photographed at phone size. Use snapshot to read it instead.')
      return { ...new ShotCache().encode(image, width), url: wc.getURL(), phone: true }
    } finally {
      if (!wc.isDestroyed()) wc.close()
      this.phoneWindows.delete(win)
      if (!win.isDestroyed()) win.destroy()
    }
  }

  private ensureTab(chatId: string): Tab {
    const existing = this.tabs.get(chatId)
    if (existing) return existing
    if (this.opts.window.isDestroyed()) throw new Error('Tinihero window is closed')

    const view = new WebContentsView({
      webPreferences: {
        partition: this.opts.partition ?? BROWSER_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        // Keep timers/rendering going while the panel is closed so the AI can still drive it.
        backgroundThrottling: false,
        offscreen:
          this.opts.offscreen === true
            ? (this.opts.offscreenScale ?? 1) !== 1
              ? { deviceScaleFactor: this.opts.offscreenScale! }
              : true
            : false
      }
    })
    view.setBackgroundColor('#ffffff')
    view.setVisible(false)
    if (typeof view.setBorderRadius === 'function') view.setBorderRadius(0)
    const wc = view.webContents
    if (this.opts.muted) wc.setAudioMuted(true)
    this.opts.window.contentView.addChildView(view)

    const tab: Tab = {
      chatId,
      view,
      state: emptyBrowserState(chatId),
      shots: new ShotCache(),
      console: new RingBuffer<ConsoleEntry>(200),
      network: new RingBuffer<NetworkErrorEntry>(100),
      panelOpen: false,
      bounds: null,
      aiTimer: null,
      queue: Promise.resolve(),
      faviconUrl: null
    }
    this.tabs.set(chatId, tab)
    this.byWebContents.set(wc.id, tab)
    this.wire(tab)
    return tab
  }

  private wire(tab: Tab): void {
    const wc = tab.view.webContents

    // target=_blank / window.open: open in this same view.
    wc.setWindowOpenHandler(({ url }) => {
      if (isAllowedUrl(url) && url !== 'about:blank') setImmediate(() => this.load(tab, url))
      return { action: 'deny' }
    })
    wc.on('will-navigate', (e) => {
      if (!isAllowedUrl(e.url)) e.preventDefault()
    })
    wc.on('did-start-loading', () => this.patch(tab, { loading: true }))
    wc.on('did-stop-loading', () => this.patch(tab, { loading: false, ...this.nav(tab) }))
    wc.on('did-finish-load', () => this.emulatePanelSize(tab))
    wc.on('did-stop-loading', () => this.emulatePanelSize(tab))
    wc.on('did-start-navigation', (e) => {
      if (e.isMainFrame && !e.isSameDocument && tab.state.error) this.patch(tab, { error: null })
    })
    wc.on('did-navigate', (_e, url) => {
      this.patch(tab, { url, error: null, ...this.nav(tab) })
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) this.patch(tab, { url, ...this.nav(tab) })
    })
    wc.on('page-title-updated', (_e, title) => this.patch(tab, { title }))
    wc.on('page-favicon-updated', (_e, favicons) => {
      const url = favicons[0]
      if (url) void this.loadFavicon(tab, url)
    })
    wc.on('did-fail-load', (_e, code, description, validatedURL, isMainFrame) => {
      // -3 = ERR_ABORTED: a navigation was replaced by another one. Not an error.
      if (!isMainFrame || code === -3) return
      this.patch(tab, { error: { code, description, url: validatedURL }, loading: false, url: validatedURL, ...this.nav(tab) })
    })
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return
      this.patch(tab, { error: { code: -1, description: 'PAGE_CRASHED', url: tab.state.url }, loading: false })
    })
    wc.on('console-message', (e) => {
      tab.console.push({ at: Date.now(), level: e.level, message: e.message.slice(0, 2000), source: e.sourceId ? `${e.sourceId}:${e.lineNumber}` : undefined })
    })
  }

  private configureSession(): void {
    const s = this.session
    if (configuredSessions.has(s)) return
    configuredSessions.add(s)

    // Look like plain Chrome: some sites refuse "Electron" user agents.
    s.setUserAgent(s.getUserAgent().replace(/ Electron\/\S+/, '').replace(/ helm\/\S+/i, ''))
    s.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)))
    s.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission))
    s.setDevicePermissionHandler(() => false)

    // Downloads are blocked; the panel tells the user which file was refused.
    s.on('will-download', (event, item, wc) => {
      event.preventDefault()
      const tab = wc ? this.byWebContents.get(wc.id) : undefined
      if (!tab) return
      const filename = item.getFilename()
      tab.console.push({ at: Date.now(), level: 'warning', message: `Download blocked by Tinihero: ${filename}` })
      this.patch(tab, { blockedDownload: { filename, url: item.getURL(), at: Date.now() } })
    })

    s.webRequest.onCompleted((d) => {
      if (d.statusCode < 400 || d.webContentsId === undefined) return
      this.byWebContents.get(d.webContentsId)?.network.push({
        at: Date.now(),
        url: d.url.slice(0, 500),
        method: d.method,
        status: d.statusCode,
        resourceType: d.resourceType
      })
    })
    s.webRequest.onErrorOccurred((d) => {
      if (d.webContentsId === undefined || d.error === 'net::ERR_ABORTED') return
      this.byWebContents.get(d.webContentsId)?.network.push({
        at: Date.now(),
        url: d.url.slice(0, 500),
        method: d.method,
        error: d.error,
        resourceType: d.resourceType
      })
    })
  }

  private load(tab: Tab, url: string): void {
    this.patch(tab, { error: null, loading: true, url })
    tab.view.webContents.loadURL(url).catch(() => {
      /* failures arrive through did-fail-load */
    })
  }

  private nav(tab: Tab): Pick<BrowserState, 'canGoBack' | 'canGoForward'> {
    const wc = tab.view.webContents
    if (wc.isDestroyed()) return { canGoBack: false, canGoForward: false }
    return { canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward() }
  }

  /**
   * Offscreen views (tests/shots) paint at the window's size whatever their bounds,
   * so the page would lay out at desktop width. Emulate the panel's size instead
   * (the page then paints into the top-left of the frame). Only once a page is
   * there: emulating on an empty view crashed Electron 44.
   */
  private emulatePanelSize(tab: Tab): void {
    const wc = tab.view.webContents
    const b = tab.bounds
    if (!this.opts.offscreen || !b || wc.isDestroyed() || !wc.getURL()) return
    wc.enableDeviceEmulation({
      screenPosition: 'desktop',
      screenSize: { width: b.width, height: b.height },
      viewPosition: { x: 0, y: 0 },
      viewSize: { width: b.width, height: b.height },
      deviceScaleFactor: this.opts.offscreenScale ?? 1,
      scale: 1
    })
  }

  private patch(tab: Tab, change: Partial<BrowserState>): void {
    if (!this.tabs.has(tab.chatId)) return
    tab.state = { ...tab.state, ...change }
    if (change.url !== undefined || change.error !== undefined) this.updateVisibility(tab)
    this.opts.emit(tab.state)
  }

  private updateVisibility(tab: Tab): void {
    const hasPage = tab.state.url !== '' && tab.state.url !== 'about:blank'
    const visible = tab.panelOpen && tab.bounds !== null && hasPage && tab.state.error === null
    tab.view.setVisible(visible)
  }

  private markAi(tab: Tab): void {
    if (tab.aiTimer) clearTimeout(tab.aiTimer)
    if (!tab.state.aiActive) {
      this.patch(tab, { aiActive: true })
      this.opts.onAiActivity?.(tab.chatId)
    }
    tab.aiTimer = setTimeout(() => {
      tab.aiTimer = null
      this.patch(tab, { aiActive: false })
    }, this.opts.aiIdleMs ?? 3_000)
  }

  private async loadFavicon(tab: Tab, url: string): Promise<void> {
    tab.faviconUrl = url
    try {
      let dataUrl: string
      if (url.startsWith('data:image/')) dataUrl = url
      else {
        const res = await this.session.fetch(url)
        const type = res.headers.get('content-type') ?? ''
        if (!res.ok || !type.startsWith('image/')) return
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > 200_000) return
        dataUrl = `data:${type.split(';')[0]};base64,${buf.toString('base64')}`
      }
      if (tab.faviconUrl === url) this.patch(tab, { favicon: dataUrl })
    } catch {
      /* no favicon is fine */
    }
  }

  private async agent<T>(tab: Tab, call: string): Promise<T> {
    const wc = tab.view.webContents
    if (wc.isDestroyed()) throw new Error('The browser for this chat was closed')
    return (await wc.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{ code: `${PAGE_AGENT}\n;${call}` }])) as T
  }

  private async resolve(tab: Tab, target: Target): Promise<{ ref: string; name: string; role: string }> {
    const r = await this.agent<AgentResult & { ref: string; name: string; role: string }>(tab, `__helmAgent.resolve(${JSON.stringify(target)})`)
    if (!r.ok) throw new BadCommandError(r.error ?? 'Element not found')
    return { ref: r.ref, name: r.name, role: r.role }
  }

  private async requirePage(tab: Tab): Promise<void> {
    if (tab.state.url === '' || tab.state.url === 'about:blank') {
      throw new BadCommandError('No page is open yet. Use navigate first (for example to http://localhost:3000).')
    }
    await this.settle(tab, LOAD_TIMEOUT_MS)
    if (tab.state.error) {
      const e = tab.state.error
      throw new BadCommandError(`The page ${e.url} failed to load (${e.description}). ${hintFor(e.description)}`.trim())
    }
  }

  /** Waits until the page stops loading (or the timeout passes). */
  private async settle(tab: Tab, timeoutMs: number): Promise<void> {
    const wc = tab.view.webContents
    const started = Date.now()
    while (wc.isLoading() && Date.now() - started < timeoutMs) await wait(50)
  }

  private async afterInput(tab: Tab): Promise<void> {
    await wait(150)
    await this.settle(tab, 10_000)
  }

  private pressKey(wc: WebContents, key: string): void {
    const parsed = parseKey(key)
    if (!parsed) throw new BadCommandError(`Unknown key "${key}". Examples: Enter, Tab, Escape, ArrowDown, Backspace, Meta+A`)
    const { keyCode, modifiers, char } = parsed
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (char !== null) wc.sendInputEvent({ type: 'char', keyCode: char, modifiers })
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }

  private pageResult(tab: Tab, failOnError: boolean): { url: string; title: string } {
    const e = tab.state.error
    if (failOnError && e) {
      throw new BadCommandError(`Could not open ${e.url}: ${e.description}. ${hintFor(e.description)}`.trim())
    }
    const wc = tab.view.webContents
    return { url: wc.getURL(), title: wc.getTitle() }
  }
}

interface AgentResult {
  ok: boolean
  error?: string
  [key: string]: unknown
}

/** page-agent.js clickSeen(): did the real mouse click reach the page (got), and the element (on)? */
interface ClickSeen {
  ok: boolean
  armed: boolean
  got?: boolean
  on?: boolean
  other?: string
}

function hintFor(description: string): string {
  if (/CONNECTION_REFUSED|EMPTY_RESPONSE/.test(description)) return 'Nothing is answering at that address; if it is a local site, start its dev server first.'
  if (/NAME_NOT_RESOLVED/.test(description)) return 'That website name does not exist (check the spelling).'
  if (/INTERNET_DISCONNECTED/.test(description)) return 'The Mac is offline.'
  return ''
}

function sanitizeBounds(b: BrowserBounds): BrowserBounds {
  const n = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0)
  return { x: n(b.x), y: n(b.y), width: n(b.width), height: n(b.height) }
}
