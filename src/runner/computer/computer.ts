/**
 * One dot's computer on the dots computer: its own Chromium with its own profile (its logins and
 * cookies, never another dot's), on its own virtual screen (Xvfb) as its own Linux user. The dot's
 * AI drives it with the browser tools (the same commands as Helm's browser panel on the Mac,
 * browser/commands.ts); the user watches it, or takes control when it needs the user, through the pictures
 * and input of `watch` / `input`.
 *
 * Started on first use, stopped when idle; the profile stays on disk, so logins survive.
 * Without a virtual screen (a Mac running the tests) Chromium runs headless, same everything else.
 *
 * Chromium speaks the DevTools protocol over a pipe (cdp.ts): no port is ever opened.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import PAGE_AGENT from '../../main/browser/page-agent.js?raw'
import { BadCommandError, type Command, type Target } from '../../main/browser/commands'
import { formatSnapshot, type PageSnapshot, type PageText } from '../../main/browser/snapshot-format'
import { normalizeAddress } from '../../main/browser/url'
import { START_URL, type ScreenIn, type ScreenTab } from '@shared/dot-screen'
import { Cdp } from './cdp'
import { Desktop } from './desktop'
import { DESKTOP_SETUP, wallpaper } from './desktop-config'
import { aiKey, viewerKey, type CdpKey } from './keys'
import { DESKTOP_START_URL, NATIVE_NEW_TAB, START_BINDING, START_MANIFEST, START_SCRIPT, keepSite, startPageHtml, type StartInfo, type StartSite } from './start-page'
import { DOT_NAME } from '@shared/edition'

export interface ComputerSpec {
  dotId: string
  /** Chromium's profile folder (the dot's logins). */
  profile: string
  /** The Chromium program. */
  chromium: string
  /** Linux: its virtual screen's number (Xvfb :<n>). None: headless (tests). */
  display?: number
  desktop?: boolean
  /** Linux: run as this user (`sudo -n -u`), so no two dots share files. */
  user?: string
  width: number
  height: number
  log(line: string): void
  approve?(card: { title: string; detail: string }): Promise<boolean | string>
  /** What its start page shows (its name, look and recent sites); none = a plain "Nothing open yet". */
  start?(): StartInfo
  /** A web page it opened (for the start page's Recent). */
  visited?(site: StartSite): void
}

export interface Frame {
  jpeg: Buffer
  /** The page's size in CSS pixels. */
  w: number
  h: number
}

const RISKY_CLICK = /^(send|post|publish|buy|pay|purchase|place order|confirm payment|delete|empty trash|remove permanently|submit order)(\b|$)/i
const CAPTCHA = /\b(?:captcha|recaptcha|hcaptcha|not a robot|verify (?:that )?you(?: are|'re) (?:a )?human)\b/i
const CAPTCHA_HANDOFF = 'This looks like a CAPTCHA. Use browser_needs_you so the owner can complete it.'
const LOAD_TIMEOUT_MS = 15_000
/** The AI's screenshots: a small JPEG (a big PNG costs the model seconds per look). */
const SHOT_MAX_WIDTH = 1280
const SHOT_QUALITY = 70
const AGENT_WORLD = 'helm-agent'
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * What runs as the dot's user on Linux: a virtual screen with its own X cookie, then Chromium on it,
 * with the DevTools pipe on fds 3 and 4 (this script's stdin and stdout, through sudo).
 */
export const LINUX_SCRIPT = `set -u
N="$1"; CHROME="$2"; PROFILE="$3"; W="$4"; H="$5"; ART="$6"; HOME_URL="$7"; HOME_PAGE="$8"; MANIFEST="$9"; HOME_SCRIPT="\${10}"
umask 077
[ -x "$CHROME" ] || { echo "This ${DOT_NAME.Dot}’s user cannot launch Chromium at $CHROME" >&2; exit 1; }
mkdir -p "$PROFILE"
XA="$HOME/.Xauthority"
XSOCK="/tmp/.X11-unix/X$N"
XLOCK="/tmp/.X$N-lock"
if [ -S "$XSOCK" ]; then
  OLD=$(tr -d '[:space:]' < "$XLOCK" 2>/dev/null || true)
  case "$OLD" in ''|*[!0-9]*) echo "Display :$N is already in use" >&2; exit 1;; esac
  [ "$(stat -c %u "/proc/$OLD" 2>/dev/null)" = "$(id -u)" ] &&
    [ "$(cat "/proc/$OLD/comm" 2>/dev/null)" = Xvfb ] &&
    tr '\\000' '\\n' < "/proc/$OLD/cmdline" | sed -n 2p | { read -r display; [ "$display" = ":$N" ]; } ||
    { echo "Display :$N is already in use" >&2; exit 1; }
  kill -TERM "$OLD" 2>/dev/null || true
  i=0; while [ -e "$XSOCK" ] && [ $i -lt 40 ]; do sleep 0.05; i=$((i+1)); done
  [ ! -e "$XSOCK" ] || { echo "The old ${DOT_NAME.Dot} display :$N did not close" >&2; exit 1; }
fi
xauth -q -f "$XA" add ":$N" . "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \\n')" 2>/dev/null
Xvfb ":$N" -screen 0 "\${W}x\${H}x24" -nolisten tcp -auth "$XA" >/dev/null 2>&1 &
XP=$!
trap 'kill $XP \${CP:-} \${DP:-} \${WP:-} \${PP:-} \${MP:-} 2>/dev/null || true' EXIT
trap 'exit 143' TERM HUP INT
i=0; while [ ! -S "$XSOCK" ] && [ $i -lt 100 ] && kill -0 "$XP" 2>/dev/null; do sleep 0.05; i=$((i+1)); done
[ -S "$XSOCK" ] && kill -0 "$XP" 2>/dev/null || { echo "Xvfb did not start on :$N" >&2; exit 1; }
if [ -n "$ART" ]; then
${DESKTOP_SETUP}
  set -- --window-position=120,65 --window-size="$((W-240)),$((H-165))" --keep-alive-for-test \\
    --load-extension="$D/start" --homepage="$HOME_URL" --disable-sync --disable-signin-promo-on-avatar-pill-for-testing --force-dark-mode
else
  set -- --window-position=0,0 --window-size="$W,$H" --kiosk
fi
exec 3<&0 4>&1
DISPLAY=":$N" XAUTHORITY="$XA" "$CHROME" --remote-debugging-pipe --user-data-dir="$PROFILE" --no-first-run --no-default-browser-check \\
  --password-store=basic --no-sandbox --disable-dev-shm-usage --ozone-platform=x11 --force-device-scale-factor=1 \\
  "$@" --disable-features=Translate,MediaRouter \\
  --test-type --disable-infobars --hide-crash-restore-bubble "$HOME_URL" </dev/null >/dev/null &
CP=$!
exec 3<&- 4>&-
wait "$CP"
`

interface Page {
  targetId: string
  sessionId: string
  mainFrame: string
  agentCtx: number | null
  loading: boolean
  /** Its document is parsed and the network has quietened (Chrome's networkAlmostIdle): the AI may read it while a slow tracker still loads. */
  ready: boolean
  /** DOMContentLoaded seen for the current document. */
  parsed: boolean
  url: string
  title: string
  /** The last page reported to `visited` (each once). */
  told?: string
}

/** The start page shows in an empty tab (a new one, or one that went back to about:blank). */
const isBlank = (url: string): boolean => url === '' || url === START_URL || url === NATIVE_NEW_TAB || url === DESKTOP_START_URL

export class DotComputer {
  private child: ChildProcess | null = null
  private cdp: Cdp | null = null
  private starting: Promise<void> | null = null
  private page: Page | null = null
  /** Pages in the order they opened (a popup closes: back to the one before). */
  private readonly opened: string[] = []
  private readonly sessions = new Map<string, Page>()
  private readonly attaching = new Set<string>()
  private readonly consoleLog: { level: string; text: string; at: number }[] = []
  private readonly netErrors: { url: string; error: string; at: number }[] = []
  private readonly requests = new Map<string, string>()
  private queue: Promise<unknown> = Promise.resolve()
  private readonly viewers = new Map<(f: Frame) => void, { width: number; keepAwake: boolean }>()
  private commands = 0
  private readonly desktop?: Desktop
  private readonly infoListeners = new Set<() => void>()
  private casting: string | null = null
  private castWidth = 1280
  private lastFrame: Frame | null = null
  /** When the AI or a viewer last used it (the idle stop). */
  lastUsed = Date.now()

  constructor(readonly spec: ComputerSpec) {
    if (spec.desktop && spec.display !== undefined) this.desktop = new Desktop({ ...spec, display: spec.display })
  }

  get fullDesktop(): boolean { return !!this.desktop }

  async focusBrowser(): Promise<void> {
    await this.desktop?.focusBrowser()
    if (this.desktop && this.page) await this.showTab(this.page.targetId)
  }

  readClipboard(): Promise<string> { return this.desktop?.readClipboard() ?? Promise.resolve('') }

  releaseInput(): void { this.desktop?.release() }

  async desktopTool(args: Record<string, unknown>, allowed: () => boolean): Promise<unknown> {
    if (!this.desktop) throw new BadCommandError(`This ${DOT_NAME.Dot}’s desktop is unavailable.`)
    this.commands++
    try {
      await this.ensure()
      return await this.desktop.tool(args, async (title) => {
        if (!this.spec.approve || await this.spec.approve({ title, detail: `An input action in the ${DOT_NAME.Dot}’s local desktop app.` }) !== true) {
          throw new BadCommandError('The owner did not approve this desktop action.')
        }
      }, allowed)
    } finally {
      this.lastUsed = Date.now()
      this.commands--
    }
  }

  /** An active command or full-size Watch holds the computer awake. */
  get inUse(): boolean {
    return !!this.starting || this.commands > 0 || [...this.viewers.values()].some((v) => v.keepAwake)
  }

  get running(): boolean {
    return !!this.cdp && !this.cdp.closed
  }

  get info(): { url: string; title: string; w: number; h: number; tabs: ScreenTab[] } {
    const blank = isBlank(this.page?.url ?? '')
    return {
      url: this.page?.url ?? '',
      title: blank ? (this.spec.start?.().name ?? '') : (this.page?.title ?? ''),
      w: this.desktop ? this.spec.width : (this.lastFrame?.w ?? this.spec.width),
      h: this.desktop ? this.spec.height : (this.lastFrame?.h ?? this.spec.height),
      tabs: this.tabs()
    }
  }

  /** Its open tabs, in the order they opened (the shown one active). */
  tabs(): ScreenTab[] {
    const pages = [...this.sessions.values()]
    return this.opened
      .map((id) => pages.find((p) => p.targetId === id))
      .filter((p): p is Page => !!p)
      .map((p) => ({ id: p.targetId, title: isBlank(p.url) ? 'New tab' : p.title || p.url, url: p.url, active: p === this.page }))
  }

  /* ------------------------------------------------------------------ start and stop */

  /** Start it (once; later calls wait for the same start). */
  ensure(): Promise<void> {
    if (this.running && (this.page || this.desktop)) return Promise.resolve()
    this.starting ??= this.start().finally(() => (this.starting = null))
    return this.starting
  }

  private async start(): Promise<void> {
    const s = this.spec
    let write: Writable
    let read: Readable
    let child: ChildProcess
    if (s.display !== undefined) {
      if (!s.user) mkdirSync(s.profile, { recursive: true, mode: 0o700 })
      const start = s.start?.() ?? { name: '', recent: [] }
      const args = ['-c', LINUX_SCRIPT, 'helm-dot', String(s.display), s.chromium, s.profile, String(s.width), String(s.height),
        this.desktop ? wallpaper(start) : '', this.desktop ? NATIVE_NEW_TAB : START_URL,
        this.desktop ? startPageHtml(start, true) : '', START_MANIFEST, START_SCRIPT]
      child = s.user ? spawn('sudo', ['-n', '-u', s.user, '-H', '--', '/bin/sh', ...args], { stdio: ['pipe', 'pipe', 'pipe'] }) : spawn('/bin/sh', args, { stdio: ['pipe', 'pipe', 'pipe'] })
      write = child.stdin!
      read = child.stdout!
    } else {
      mkdirSync(s.profile, { recursive: true, mode: 0o700 })
      child = spawn(
        s.chromium,
        [
          '--remote-debugging-pipe',
          `--user-data-dir=${s.profile}`,
          '--headless=new',
          '--no-first-run',
          '--no-default-browser-check',
          '--password-store=basic',
          '--use-mock-keychain',
          '--force-device-scale-factor=1',
          `--window-size=${s.width},${s.height}`,
          '--disable-features=Translate,MediaRouter',
          'about:blank'
        ],
        { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] }
      )
      write = child.stdio[3] as Writable
      read = child.stdio[4] as Readable
    }
    this.child = child
    let errText = ''
    child.stderr?.on('data', (d: Buffer) => (errText = (errText + d.toString()).slice(-2000)))
    const cdp = new Cdp((t) => void write.write(t))
    this.cdp = cdp
    read.on('data', (d: Buffer) => cdp.feed(d))
    write.on('error', () => undefined)
    const exited = new Promise<void>((resolve) => {
      child.on('exit', (code) => {
        if (this.child === child) this.gone(`the browser stopped (${code ?? 'signal'})${errText ? `: ${errText.trim().split('\n').at(-1)}` : ''}`)
        resolve()
      })
      child.on('error', (e) => {
        if (this.child === child) this.gone(`the browser did not start: ${e.message}`)
        resolve()
      })
    })
    cdp.on((method, params, sessionId) => this.onEvent(method, params, sessionId))
    try {
      await Promise.race([cdp.send('Browser.getVersion', {}, undefined, 20_000), exited.then(() => Promise.reject(new Error('The browser stopped while starting.')))])
      await cdp.send('Target.setDiscoverTargets', { discover: true })
      const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string }[] }>('Target.getTargets')
      const first = targetInfos.find((t) => t.type === 'page')
      // The first window can open while Chromium is still registering its New Tab extension.
      // Open the real home through Chromium after startup, before any screen viewer is attached.
      if (this.desktop) {
        const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: NATIVE_NEW_TAB })
        await this.attach(targetId)
        if (first) await cdp.send('Target.closeTarget', { targetId: first.targetId }).catch(() => undefined)
      } else {
        const targetId = first ? first.targetId : (await cdp.send<{ targetId: string }>('Target.createTarget', { url: START_URL })).targetId
        await this.attach(targetId)
      }
      s.log(`computer of ${s.dotId}: up${s.display !== undefined ? ` on :${s.display}` : ' (headless)'}${s.user ? ` as ${s.user}` : ''}`)
    } catch (e) {
      this.stop()
      throw e instanceof Error ? e : new Error(String(e))
    }
  }

  private gone(why: string): void {
    this.spec.log(`computer of ${this.spec.dotId}: ${why}`)
    this.cdp?.close(new Error(`The ${DOT_NAME.dot}'s computer stopped (${why}).`))
    this.cdp = null
    this.child = null
    this.page = null
    this.sessions.clear()
    this.attaching.clear()
    this.opened.length = 0
    this.casting = null
    this.desktop?.stop()
    this.lastFrame = null
    this.emitInfo()
  }

  /** Close it (the profile stays). */
  stop(): void {
    const child = this.child
    const cdp = this.cdp
    if (!child) return
    void cdp?.send('Browser.close', {}, undefined, 3_000).catch(() => undefined)
    const t = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL')
      // As its own user, anything left (the virtual screen) goes with the user's processes.
      if (this.spec.user) spawn('sudo', ['-n', '-u', this.spec.user, '--', 'pkill', '-KILL', '-u', this.spec.user], { stdio: 'ignore' }).on('error', () => undefined)
    }, 4_000)
    t.unref?.()
    child.once('exit', () => clearTimeout(t))
    this.gone('stopped')
  }

  /* ------------------------------------------------------------------ pages */

  private async attach(targetId: string): Promise<Page> {
    const cdp = this.need()
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
    const page: Page = { targetId, sessionId, mainFrame: '', agentCtx: null, loading: false, ready: false, parsed: false, url: '', title: '' }
    this.sessions.set(sessionId, page)
    await Promise.all([
      cdp.send('Page.enable', {}, sessionId),
      cdp.send('Runtime.enable', {}, sessionId),
      cdp.send('Network.enable', {}, sessionId),
      cdp.send('Page.setLifecycleEventsEnabled', { enabled: true }, sessionId),
      // The start page's box (only an empty tab listens to it: see Runtime.bindingCalled).
      cdp.send('Runtime.addBinding', { name: START_BINDING }, sessionId).catch(() => undefined),
      // The page is exactly the computer's size: a browser on a screen with no window manager keeps
      // ~56 px of its own at the top even in kiosk mode (measured on the VM: 1279 x 743 of 1280 x 800).
      !this.desktop && cdp.send('Emulation.setDeviceMetricsOverride', { width: this.spec.width, height: this.spec.height, deviceScaleFactor: 1, mobile: false }, sessionId).catch(() => undefined)
    ])
    const tree = await cdp.send<{ frameTree: { frame: { id: string; url: string } } }>('Page.getFrameTree', {}, sessionId)
    page.mainFrame = tree.frameTree.frame.id
    page.url = tree.frameTree.frame.url
    this.opened.push(targetId)
    this.setPage(page)
    if (isBlank(page.url)) await this.showStart(page)
    return page
  }

  /** Helm's start page in an empty tab (never a white box). */
  private async showStart(page: Page): Promise<void> {
    const cdp = this.cdp
    if (!cdp || !page.mainFrame) return
    const info = this.spec.start?.() ?? { name: 'Nothing open yet', recent: [] }
    if (this.desktop && page.url !== DESKTOP_START_URL) {
      if (page.url !== NATIVE_NEW_TAB) await cdp.send('Page.navigate', { url: NATIVE_NEW_TAB }, page.sessionId).catch(() => undefined)
      return
    }
    await cdp.send('Page.setDocumentContent', { frameId: page.mainFrame, html: startPageHtml(info, !!this.desktop) }, page.sessionId).catch(() => undefined)
  }

  /** The address bar or the start page's box: an address, or words to search for. */
  async go(raw: string): Promise<void> {
    this.lastUsed = Date.now()
    let url: string
    try {
      url = normalizeAddress(raw)
    } catch (err) {
      throw new BadCommandError((err as Error).message)
    }
    if (url.startsWith('file:')) throw new BadCommandError('Only web pages open here.')
    const page = await this.current()
    if (isBlank(url)) return this.showStart(page)
    const r = await this.need().send<{ errorText?: string }>('Page.navigate', { url }, page.sessionId, LOAD_TIMEOUT_MS + 5_000)
    if (r.errorText) throw new BadCommandError(`Could not open ${url}: ${r.errorText}.`)
  }

  /** Tests: run a script in the shown page (its own world, never the AI's). */
  async evaluateForTest(expression: string): Promise<unknown> {
    const page = await this.current()
    const r = await this.need().send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression, returnByValue: true, userGesture: true }, page.sessionId)
    return r.result.value
  }

  /** Show another of its tabs. */
  async showTab(targetId: string): Promise<void> {
    const page = [...this.sessions.values()].find((p) => p.targetId === targetId)
    if (!page) return
    // The tab the user picked is "the last one opened" from now on (closing a popup comes back to it).
    const at = this.opened.indexOf(targetId)
    if (at >= 0) this.opened.splice(at, 1)
    this.opened.push(targetId)
    this.setPage(page)
    await this.cdp?.send('Target.activateTarget', { targetId }).catch(() => undefined)
  }

  /** Its title read fresh once a page has loaded (until then the browser names it by its address). */
  private async freshTitle(page: Page): Promise<void> {
    const t = await this.cdp?.send<{ targetInfo: { url: string; title: string } }>('Target.getTargetInfo', { targetId: page.targetId }).catch(() => null)
    if (!t || !this.sessions.has(page.sessionId)) return
    page.url = t.targetInfo.url
    page.title = t.targetInfo.title
    this.told(page)
    this.emitInfo()
  }

  /** A web page it opened, once per address and title, for the start page's Recent. */
  private told(page: Page): void {
    // A title that is only its address (no scheme) is no title yet.
    const bare = page.url.replace(/^https?:\/\//i, '')
    if (!this.spec.visited || !keepSite(page.url) || !page.title || page.title === page.url || page.title === bare) return
    const key = `${page.url}\n${page.title}`
    if (page.told === key) return
    page.told = key
    this.spec.visited({ url: page.url, title: page.title })
  }

  private setPage(page: Page): void {
    const was = this.page
    this.page = page
    this.emitInfo()
    if (this.casting && was?.sessionId !== page.sessionId) void this.cast()
  }

  private onEvent(method: string, params: Record<string, unknown>, sessionId: string | undefined): void {
    const page = sessionId ? this.sessions.get(sessionId) : undefined
    switch (method) {
      case 'Target.targetCreated':
      case 'Target.targetInfoChanged': {
        const t = params.targetInfo as { targetId: string; type: string; url: string; title: string; openerId?: string; attached?: boolean }
        if (t.type !== 'page') return
        const known = [...this.sessions.values()].find((p) => p.targetId === t.targetId)
        if (known) {
          known.url = t.url
          known.title = t.title
          this.told(known)
          // Every tab's title is in the tab strip.
          this.emitInfo()
        } else if (this.page && !this.attaching.has(t.targetId) &&
            (t.url === DESKTOP_START_URL || t.url === NATIVE_NEW_TAB || (method === 'Target.targetCreated' && t.openerId))) {
          // A native New Tab or a sign-in popup may have no page session yet.
          this.attaching.add(t.targetId)
          void this.attach(t.targetId).catch(() => undefined).finally(() => this.attaching.delete(t.targetId))
        }
        return
      }
      case 'Target.targetDestroyed':
      case 'Target.detachedFromTarget': {
        const id = (params.targetId as string | undefined) ?? [...this.sessions.values()].find((p) => p.sessionId === params.sessionId)?.targetId
        if (!id) return
        for (const [sid, p] of this.sessions) if (p.targetId === id) this.sessions.delete(sid)
        const at = this.opened.indexOf(id)
        if (at >= 0) this.opened.splice(at, 1)
        this.emitInfo()
        if (this.page?.targetId === id) {
          const back = [...this.sessions.values()].find((p) => p.targetId === this.opened.at(-1))
          if (back) this.setPage(back)
          else {
            this.page = null
            void this.cdp
              ?.send<{ targetId: string }>('Target.createTarget', { url: this.desktop ? NATIVE_NEW_TAB : START_URL })
              .then(({ targetId }) => this.attach(targetId))
              .catch(() => undefined)
          }
        }
        return
      }
    }
    if (!page) return
    switch (method) {
      case 'Page.frameStartedLoading':
        if (params.frameId === page.mainFrame) {
          page.loading = true
          page.ready = false
        }
        return
      case 'Page.lifecycleEvent':
        if (params.frameId !== page.mainFrame) return
        if (params.name === 'init') {
          page.parsed = false
          page.ready = false
        } else if (params.name === 'DOMContentLoaded') page.parsed = true
        // A tracker or an ad that never finishes no longer holds the AI up (it waited for the load event).
        else if (params.name === 'networkAlmostIdle' && page.parsed) page.ready = true
        return
      case 'Page.frameStoppedLoading':
        if (params.frameId === page.mainFrame) {
          page.loading = false
          void this.freshTitle(page)
        }
        return
      case 'Page.frameNavigated': {
        const f = params.frame as { id: string; parentId?: string; url: string }
        if (!f.parentId) {
          page.mainFrame = f.id
          page.url = f.url
          this.emitInfo()
          if (isBlank(f.url)) void this.showStart(page)
        }
        return
      }
      case 'Runtime.bindingCalled':
        // Only Helm's start page may use it (any other page in the tab cannot steer the browser).
        if (params.name === START_BINDING && isBlank(page.url)) {
          void this.go(String(params.payload ?? '')).catch((e: unknown) => this.spec.log(`computer of ${this.spec.dotId}: ${e instanceof Error ? e.message : String(e)}`))
        }
        return
      case 'Page.navigatedWithinDocument':
        if (params.frameId === page.mainFrame) {
          page.url = String(params.url)
          if (page === this.page) this.emitInfo()
        }
        return
      case 'Runtime.executionContextsCleared':
        page.agentCtx = null
        return
      case 'Runtime.executionContextDestroyed':
        if (params.executionContextId === page.agentCtx) page.agentCtx = null
        return
      case 'Runtime.consoleAPICalled': {
        const args = (params.args as { value?: unknown; description?: string }[] | undefined) ?? []
        const text = args.map((a) => (a.value !== undefined ? String(a.value) : (a.description ?? ''))).join(' ')
        this.consoleLog.push({ level: String(params.type), text: text.slice(0, 500), at: Date.now() })
        if (this.consoleLog.length > 200) this.consoleLog.shift()
        return
      }
      case 'Network.requestWillBeSent': {
        const r = params.request as { url: string }
        this.requests.set(String(params.requestId), r.url)
        if (this.requests.size > 500) this.requests.delete(this.requests.keys().next().value as string)
        return
      }
      case 'Network.loadingFailed': {
        if (params.canceled) return
        this.netErrors.push({ url: (this.requests.get(String(params.requestId)) ?? '').slice(0, 300), error: String(params.errorText), at: Date.now() })
        if (this.netErrors.length > 200) this.netErrors.shift()
        return
      }
      case 'Page.screencastFrame': {
        void this.cdp?.send('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId).catch(() => undefined)
        if (page !== this.page) return
        const meta = params.metadata as { deviceWidth: number; deviceHeight: number }
        const frame: Frame = { jpeg: Buffer.from(String(params.data), 'base64'), w: Math.round(meta.deviceWidth), h: Math.round(meta.deviceHeight) }
        const sizeChanged = !this.lastFrame || this.lastFrame.w !== frame.w || this.lastFrame.h !== frame.h
        this.lastFrame = frame
        if (sizeChanged) this.emitInfo()
        for (const v of this.viewers.keys()) v(frame)
        return
      }
    }
  }

  private need(): Cdp {
    if (!this.cdp || this.cdp.closed) throw new Error(`The ${DOT_NAME.dot}'s computer is not running.`)
    return this.cdp
  }

  private async current(): Promise<Page> {
    await this.ensure()
    if (!this.page) await wait(300)
    if (!this.page) throw new Error(`The ${DOT_NAME.dot}'s computer has no page open.`)
    return this.page
  }

  /* ------------------------------------------------------------------ watching */

  /** Pictures of the page as it changes (the last one at once). Returns: stop watching. */
  watch(onFrame: (f: Frame) => void, maxWidth = 1280, keepAwake = true): () => void {
    if (keepAwake) this.lastUsed = Date.now()
    this.viewers.set(onFrame, { width: maxWidth, keepAwake })
    if (this.lastFrame) onFrame(this.lastFrame)
    if (this.desktop) this.castDesktop()
    else if (maxWidth > this.castWidth || !this.casting) {
      this.castWidth = Math.max(320, Math.min(1920, Math.round(maxWidth)))
      void this.cast()
    }
    return () => {
      this.viewers.delete(onFrame)
      if (keepAwake) this.lastUsed = Date.now()
      if (this.desktop) this.castDesktop()
      else if (this.viewers.size === 0) void this.uncast()
    }
  }

  private castDesktop(): void {
    if (!this.desktop) return
    if (!this.viewers.size) {
      this.desktop.stop()
      this.lastFrame = null
      return
    }
    const width = Math.max(320, Math.min(this.spec.width, Math.max(...Array.from(this.viewers.values(), (v) => v.width))))
    this.desktop.watch(width, (jpeg) => {
      this.lastFrame = { jpeg, w: this.spec.width, h: this.spec.height }
      for (const viewer of this.viewers.keys()) viewer(this.lastFrame)
    })
  }

  onInfo(listener: () => void): () => void {
    this.infoListeners.add(listener)
    return () => this.infoListeners.delete(listener)
  }

  private emitInfo(): void {
    for (const l of [...this.infoListeners]) l()
  }

  private async cast(): Promise<void> {
    if (this.desktop) return
    const page = await this.current().catch(() => null)
    if (!page || !this.cdp) return
    if (this.casting && this.casting !== page.sessionId) await this.cdp.send('Page.stopScreencast', {}, this.casting).catch(() => undefined)
    this.casting = page.sessionId
    await this.cdp
      .send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: this.castWidth, maxHeight: Math.round((this.castWidth * this.spec.height) / this.spec.width), everyNthFrame: 1 }, page.sessionId)
      .catch((e: unknown) => this.spec.log(`computer of ${this.spec.dotId}: no pictures (${e instanceof Error ? e.message : String(e)})`))
  }

  private async uncast(): Promise<void> {
    const sid = this.casting
    this.casting = null
    if (sid && this.cdp) await this.cdp.send('Page.stopScreencast', {}, sid).catch(() => undefined)
  }

  /** A picture now (a page that stands still sends none on its own). */
  async still(): Promise<Frame | null> {
    if (this.desktop) return { jpeg: await this.desktop.still(), w: this.spec.width, h: this.spec.height }
    const page = await this.current().catch(() => null)
    if (!page || !this.cdp) return null
    const shot = await this.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 70 }, page.sessionId).catch(() => null)
    if (!shot) return null
    const m = await this.metrics(page)
    return { jpeg: Buffer.from(shot.data, 'base64'), w: m.w, h: m.h }
  }

  /** What the AI sees: the visible part of the page as a small JPEG (at most SHOT_MAX_WIDTH wide). */
  private async shot(page: Page): Promise<{ imageBase64: string; mimeType: 'image/jpeg'; width: number; height: number; url: string }> {
    const cdp = this.need()
    const m = await cdp
      .send<{ cssLayoutViewport: { clientWidth: number; clientHeight: number }; cssVisualViewport: { pageX: number; pageY: number } }>('Page.getLayoutMetrics', {}, page.sessionId)
      .catch(() => null)
    const w = m?.cssLayoutViewport.clientWidth ?? this.spec.width
    const h = m?.cssLayoutViewport.clientHeight ?? this.spec.height
    const scale = w > SHOT_MAX_WIDTH ? SHOT_MAX_WIDTH / w : 1
    const clip = scale < 1 ? { clip: { x: m?.cssVisualViewport.pageX ?? 0, y: m?.cssVisualViewport.pageY ?? 0, width: w, height: h, scale } } : {}
    const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: SHOT_QUALITY, ...clip }, page.sessionId)
    return { imageBase64: shot.data, mimeType: 'image/jpeg', width: Math.round(w * scale), height: Math.round(h * scale), url: page.url }
  }

  private async metrics(page: Page): Promise<{ w: number; h: number }> {
    const m = await this.need()
      .send<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>('Page.getLayoutMetrics', {}, page.sessionId)
      .catch(() => null)
    return { w: m?.cssLayoutViewport.clientWidth ?? this.spec.width, h: m?.cssLayoutViewport.clientHeight ?? this.spec.height }
  }

  /* ------------------------------------------------------------------ the user's hands */

  /** The user's mouse, keys and text (only while the user is in control: the caller checks). */
  async input(m: ScreenIn, allowed: () => boolean = () => true): Promise<void> {
    this.lastUsed = Date.now()
    if (this.desktop && m.k !== 'go' && m.k !== 'nav' && m.k !== 'tab') return this.desktop.input(m, allowed)
    const page = await this.current()
    const cdp = this.need()
    const sid = page.sessionId
    switch (m.k) {
      case 'mouse': {
        const type = m.type === 'move' ? 'mouseMoved' : m.type === 'down' ? 'mousePressed' : 'mouseReleased'
        const button = m.type === 'move' ? 'none' : (m.button ?? 'left')
        await cdp.send('Input.dispatchMouseEvent', { type, x: m.x, y: m.y, button, clickCount: m.clicks ?? 1, modifiers: m.mods ?? 0 }, sid)
        return
      }
      case 'tap':
        await this.click(m.x, m.y)
        return
      case 'wheel':
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: m.x, y: m.y, deltaX: m.dx, deltaY: m.dy }, sid)
        return
      case 'key': {
        const k = viewerKey(m.key, m.code, m.text, m.mods ?? 0)
        await this.key(k, m.type)
        return
      }
      case 'text':
        await cdp.send('Input.insertText', { text: m.text }, sid)
        return
      case 'nav':
        await this.history(m.to)
        return
      case 'go':
        await this.go(m.to)
        return
      case 'tab':
        await this.showTab(m.id)
        return
      case 'watch':
        return
    }
  }

  private async click(x: number, y: number): Promise<void> {
    const page = await this.current()
    const cdp = this.need()
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }, page.sessionId)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, page.sessionId)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, page.sessionId)
  }

  private async key(k: CdpKey, type: 'down' | 'up' | 'press'): Promise<void> {
    const page = await this.current()
    const cdp = this.need()
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers: k.modifiers }
    if (type !== 'up') await cdp.send('Input.dispatchKeyEvent', { ...base, type: k.text ? 'keyDown' : 'rawKeyDown', ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) }, page.sessionId)
    if (type !== 'down') await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' }, page.sessionId)
  }

  private async history(to: 'back' | 'forward' | 'reload'): Promise<void> {
    const page = await this.current()
    const cdp = this.need()
    if (to === 'reload') {
      await cdp.send('Page.reload', {}, page.sessionId)
      return
    }
    const h = await cdp.send<{ currentIndex: number; entries: { id: number }[] }>('Page.getNavigationHistory', {}, page.sessionId)
    const entry = h.entries[h.currentIndex + (to === 'back' ? -1 : 1)]
    if (!entry) throw new BadCommandError(to === 'back' ? 'There is no page to go back to.' : 'There is no page to go forward to.')
    await cdp.send('Page.navigateToHistoryEntry', { entryId: entry.id }, page.sessionId)
  }

  /* ------------------------------------------------------------------ the AI's commands */

  /** One browser command from the dot's AI (one at a time). */
  run(cmd: Command): Promise<unknown> {
    this.lastUsed = Date.now()
    this.commands++
    const job = this.queue.then(() => this.exec(cmd))
    this.queue = job.catch(() => undefined)
    return job.finally(() => {
      this.lastUsed = Date.now()
      this.commands--
    })
  }

  private async exec(cmd: Command): Promise<unknown> {
    const page = await this.current()
    const cdp = this.need()
    const sid = page.sessionId
    switch (cmd.name) {
      case 'status':
        return { ...(await this.result()), loading: page.loading }
      case 'navigate': {
        let url: string
        try {
          url = normalizeAddress(cmd.url)
        } catch (err) {
          throw new BadCommandError((err as Error).message)
        }
        if (url.startsWith('file:')) throw new BadCommandError(`Use the ${DOT_NAME.Dot}’s terminal to work with its own files.`)
        const r = await cdp.send<{ errorText?: string }>('Page.navigate', { url }, sid, LOAD_TIMEOUT_MS + 5_000)
        if (r.errorText) throw new BadCommandError(`Could not open ${url}: ${r.errorText}.`)
        await this.settle(LOAD_TIMEOUT_MS)
        return await this.result()
      }
      case 'back':
      case 'forward':
      case 'reload':
        await this.history(cmd.name)
        await wait(80)
        await this.settle(LOAD_TIMEOUT_MS)
        return await this.result()
      case 'snapshot': {
        await this.requirePage()
        const snap = await this.agent<PageSnapshot>('__helmAgent.snapshot()')
        return { ...snap, formatted: formatSnapshot(snap) }
      }
      case 'page_text': {
        await this.requirePage()
        const { ok: _ok, ...text } = await this.agent<PageText & AgentResult>(`__helmAgent.pageText(${JSON.stringify(cmd.from ?? 0)})`)
        return text
      }
      case 'click': {
        await this.requirePage()
        const target = await this.resolve(cmd.target)
        if (CAPTCHA.test(target.name) || CAPTCHA.test(page.title)) throw new BadCommandError(CAPTCHA_HANDOFF)
        const before = this.page?.url
        const ref = JSON.stringify(target.ref)
        if (RISKY_CLICK.test(target.name) && this.spec.approve) {
          const allowed = await this.spec.approve({ title: `Click “${target.name}”?`, detail: page.url })
          if (allowed !== true) throw new BadCommandError('The owner did not approve this browser action.')
        }
        const pt = await this.agent<AgentResult & { x: number; y: number; clear: boolean; disabled?: boolean }>(`__helmAgent.point(${ref})`)
        if (!pt.ok) throw new BadCommandError(pt.error ?? 'Could not find that element')
        if (pt.disabled) throw new BadCommandError(`"${target.name}" is disabled right now, so a click does nothing. Take a snapshot to see what the page needs first.`)
        if (pt.clear) {
          await this.click(pt.x, pt.y)
        } else {
          const r = await this.agent<AgentResult>(`__helmAgent.domClick(${ref})`)
          if (!r.ok) throw new BadCommandError(r.error ?? 'Click failed')
        }
        await this.afterInput()
        return { clicked: { ref: target.ref, role: target.role, name: target.name }, ...(await this.result()), navigated: this.page?.url !== before }
      }
      case 'type': {
        await this.requirePage()
        const target = await this.resolve(cmd.target)
        if (CAPTCHA.test(target.name) || CAPTCHA.test(page.title)) throw new BadCommandError(CAPTCHA_HANDOFF)
        if (cmd.text && (await this.agent<boolean>(`__helmAgent.secret(${JSON.stringify(target.ref)})`))) {
          throw new BadCommandError(
            `"${target.name || 'That field'}" is a password, card or code field: you never type those. Hand the browser to the user with browser_needs_you (helm-browser needs-you "<what they should do>"), then carry on when they are done.`
          )
        }
        const f = await this.agent<AgentResult>(`__helmAgent.focusField(${JSON.stringify(target.ref)}, ${JSON.stringify(cmd.text)})`)
        if (!f.ok) throw new BadCommandError(f.error ?? 'Could not focus that field')
        if (f.done) await this.afterInput()
        else if (cmd.text) await cdp.send('Input.insertText', { text: cmd.text }, sid)
        else await this.key(aiKey('Backspace')!, 'press')
        const value = f.done ? f.value : await this.agent<string | null>(`__helmAgent.readValue(${JSON.stringify(target.ref)})`)
        const before = this.page?.url
        if (cmd.submit) {
          if (target.role !== 'searchbox' && this.spec.approve && await this.spec.approve({ title: 'Submit this form?', detail: page.url }) !== true) {
            throw new BadCommandError('The owner did not approve submitting the form.')
          }
          await this.key(aiKey('Enter')!, 'press')
          await this.afterInput()
        }
        return {
          typed: { ref: target.ref, name: target.name },
          value: f.done || target.role === 'textbox' || target.role === 'searchbox' ? value : undefined,
          submitted: cmd.submit,
          ...(await this.result()),
          navigated: this.page?.url !== before
        }
      }
      case 'press': {
        await this.requirePage()
        if (CAPTCHA.test(page.title)) throw new BadCommandError(CAPTCHA_HANDOFF)
        const k = aiKey(cmd.key)
        if (!k) throw new BadCommandError(`Unknown key "${cmd.key}". Examples: Enter, Tab, Escape, ArrowDown, Backspace, Control+A`)
        if ((k.key === 'Enter' || !!k.text || k.modifiers !== 0) && await this.agent<boolean>('__helmAgent.secretFocused()')) {
          throw new BadCommandError('This is a credential field. Use browser_needs_you so the owner can sign in.')
        }
        const before = this.page?.url
        await this.key(k, 'press')
        await this.afterInput()
        return { pressed: cmd.key, ...(await this.result()), navigated: this.page?.url !== before }
      }
      case 'scroll': {
        await this.requirePage()
        const ref = cmd.target ? (await this.resolve(cmd.target)).ref : null
        const r = await this.agent<AgentResult>(`__helmAgent.scroll(${JSON.stringify(cmd.direction ?? null)}, ${JSON.stringify(cmd.amount ?? 0)}, ${JSON.stringify(ref)})`)
        if (!r.ok) throw new BadCommandError(r.error ?? 'Scroll failed')
        await wait(80)
        const { ok: _ok, ...rest } = r
        return cmd.screenshot ? { ...rest, ...(await this.shot(page)) } : rest
      }
      case 'screenshot': {
        await this.requirePage()
        if (cmd.phone) throw new BadCommandError(`Phone-size screenshots are not on the ${DOT_NAME.dots} computer yet: take a normal screenshot.`)
        return await this.shot(page)
      }
      case 'console':
        return { entries: this.consoleLog.slice(-(cmd.limit ?? 50)) }
      case 'network_errors':
        return { entries: this.netErrors.slice(-(cmd.limit ?? 50)) }
      case 'wait_for': {
        await this.requirePage()
        const started = Date.now()
        const timeout = Math.min(cmd.timeoutMs, 30_000)
        for (;;) {
          const r = await this.agent<AgentResult & { found?: boolean }>(`__helmAgent.find(${JSON.stringify(cmd.text ?? null)}, ${JSON.stringify(cmd.selector ?? null)})`).catch(
            () => ({ ok: true, found: false }) as AgentResult & { found?: boolean }
          )
          if (!r.ok) throw new BadCommandError(r.error ?? 'wait_for failed')
          if (r.found) return { found: true, waitedMs: Date.now() - started }
          if (Date.now() - started >= timeout) throw new BadCommandError(`${cmd.text ? `Text "${cmd.text}"` : `Selector "${cmd.selector}"`} did not appear within ${Math.round(timeout / 100) / 10} s.`)
          await wait(200)
        }
      }
    }
  }

  /** Where the page is now (its title read fresh: the browser names a page by its address until the title comes). */
  private async result(): Promise<{ url: string; title: string }> {
    const page = this.page
    if (page && this.cdp) {
      const t = await this.cdp.send<{ targetInfo: { url: string; title: string } }>('Target.getTargetInfo', { targetId: page.targetId }).catch(() => null)
      if (t) {
        page.url = t.targetInfo.url
        page.title = t.targetInfo.title
      }
    }
    return { url: this.page?.url ?? '', title: this.page?.title ?? '' }
  }

  private async requirePage(): Promise<void> {
    const url = this.page?.url ?? ''
    if (isBlank(url)) throw new BadCommandError('No page is open yet. Use navigate first.')
    await this.settle(LOAD_TIMEOUT_MS)
  }

  /** Until the page is up: loaded, or parsed with the network quiet (never a fixed wait after that). */
  private async settle(timeoutMs: number): Promise<void> {
    const started = Date.now()
    await wait(30)
    while (this.page?.loading && !this.page.ready && Date.now() - started < timeoutMs) await wait(50)
  }

  private async afterInput(): Promise<void> {
    await wait(150)
    await this.settle(10_000)
  }

  private async agent<T>(call: string): Promise<T> {
    const page = await this.current()
    const cdp = this.need()
    for (let attempt = 0; attempt < 2; attempt++) {
      if (page.agentCtx === null) {
        const w = await cdp.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: page.mainFrame, worldName: AGENT_WORLD, grantUniveralAccess: false }, page.sessionId)
        page.agentCtx = w.executionContextId
      }
      try {
        const r = await cdp.send<{ result: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
          'Runtime.evaluate',
          { expression: `${PAGE_AGENT}\n;${call}`, contextId: page.agentCtx, returnByValue: true, awaitPromise: true },
          page.sessionId
        )
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'The page agent failed')
        return r.result.value as T
      } catch (e) {
        // The page changed under it (a navigation): a new world, once.
        if (attempt === 0 && /context|Cannot find/i.test(e instanceof Error ? e.message : '')) {
          page.agentCtx = null
          continue
        }
        throw e
      }
    }
    throw new Error('The page agent failed')
  }

  private async resolve(target: Target): Promise<{ ref: string; name: string; role: string }> {
    const r = await this.agent<AgentResult & { ref: string; name: string; role: string }>(`__helmAgent.resolve(${JSON.stringify(target)})`)
    if (!r.ok) throw new BadCommandError(r.error ?? 'Element not found')
    return { ref: r.ref, name: r.name, role: r.role }
  }
}

interface AgentResult {
  ok: boolean
  error?: string
  [key: string]: unknown
}
