/**
 * Helm's cursor (see cursor-html.ts: drawn in Helm's
 * theme): one transparent, click-through overlay per display at the 'status' level (never
 * 'screen-saver': that hides the user's real pointer), left out of screenshots (content
 * protection), never focused. Made when Helm takes control; between actions it stays
 * where it acted; when Helm lets go it fades out where it is (the windows go after a
 * quiet minute). The user's own mouse is never moved by it and keeps working. It follows
 * Helm's live theme (accent + light/dark) while it exists. The same windows draw the soft
 * screen-edge glow on EVERY display while Helm is in control (Settings: Glow around the
 * screen; Faster keeps it), fading in and out over 300 ms.
 * Hidden test runs render it offscreen (tests read `state` and capture frames).
 */
import { overlayCommand, overlayPage } from './overlay/page'
import type { Drawing } from './overlay/layer'
import { cursorTheme } from './cursor-html'
import { release } from 'node:os'
import { BrowserWindow, screen, type Display } from 'electron'
import { showOnAllDesktops } from '../overlay-window'
import { canHideFromPictures, type ScreenPoints } from './win-points'
import { EDGE_FADE_MS, FADE_MS, FAREWELL_MS, FAREWELL_TEXT, REST_HEADING, cursorHtml, displayFor, glideMs, glidePath, headingAfter, toLocal, type CursorTheme, type Farewell, type Point } from './cursor-html'

/** What ComputerService asks of the cursor (tests pass a fake). */
export interface CursorDriver {
  /** Animations on? (Settings: Show Helm's cursor, and not Faster.) */
  animated(): boolean
  /** Glide to `p` (screen points). Returns the glide's length in ms (0 = it appeared there). */
  to(p: Point): number
  /** The click bloom, `delayMs` from now (when the cursor lands). */
  click(p: Point, delayMs: number): void
  /** `ending`: why Helm let go (its name tag says so before it fades). */
  setActive(on: boolean, ending?: Farewell): void
}

export interface CursorOptions {
  reduceMotion?: () => boolean
  offscreen: boolean
  /** Helm's live accent and the text color on it. */
  theme: () => CursorTheme
  /** Settings > Computer use: Show Helm's cursor, and Faster (no animation). */
  enabled: () => boolean
  fast: () => boolean
  /** Settings > Computer use: Glow around the screen while Helm works. */
  glow: () => boolean
  /** Where the user's own mouse is (a run's first glide starts there); null = appear at the target. */
  mouse?: () => Point | null
  /** Windows: the helper's points -> this screen's (win-points.ts). Missing = they are the same. */
  points?: ScreenPoints
}

interface Overlay {
  win: BrowserWindow
  display: Display
  ready: Promise<void>
}

export class CursorOverlay implements CursorDriver {
  private overlays = new Map<number, Overlay>()
  private at: Point | null = null
  private shownOn: number | null = null
  /** The last glide: the heading it ended on and when it ended (it then settles to rest). */
  private heading = { end: REST_HEADING, at: 0 }
  private gone: ReturnType<typeof setTimeout> | null = null
  private active = false
  private notes: Drawing[] = []
  /** Tests: what it did last. */
  readonly state = {
    active: false,
    glides: 0,
    clicks: 0,
    last: null as Point | null,
    lastMs: 0,
    display: null as number | null,
    /** The heading the last glide ended on (degrees, 0 = up). */
    heading: REST_HEADING,
    /** The accent it wears now. */
    accent: '',
    /** Displays whose edges glow now. */
    edges: 0,
    /** What the tag said last as Helm let go. */
    farewell: ''
  }

  constructor(private readonly o: CursorOptions) {
    // A display came, went or changed size: fresh windows (the glow is made again at once while in control).
    const changed = () => {
      this.destroy()
      if (this.active) this.showEdges()
      if (this.notes.length) this.draw(this.notes, true)
    }
    screen.on('display-added', changed)
    screen.on('display-removed', changed)
    screen.on('display-metrics-changed', (_e, _d, what: string[]) => {
      if (what.some((w) => w !== 'workArea')) changed()
    })
  }

  animated(): boolean {
    return this.o.enabled() && !this.o.fast()
  }

  private overlay(d: Display): Overlay {
    const have = this.overlays.get(d.id)
    if (have && !have.win.isDestroyed()) return have
    const win = new BrowserWindow({
      ...d.bounds,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      focusable: false,
      enableLargerThanScreen: true,
      // Windows: a tool window is in no list of windows (Alt+Tab, the helper's own).
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : process.platform === 'win32' ? { type: 'toolbar' as const } : {}),
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: this.o.offscreen ? { deviceScaleFactor: 2 } : false, backgroundThrottling: false }
    })
    win.setIgnoreMouseEvents(true)
    win.setAlwaysOnTop(true, 'status')
    showOnAllDesktops(win)
    // A window made on a display with another scale than the main one gets the wrong size at first.
    if (process.platform === 'win32') win.setBounds(d.bounds)
    this.protect(win)
    win.webContents.setAudioMuted(true)
    if (this.o.offscreen) win.webContents.setFrameRate(120)
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const ready = new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()))
    const theme = this.o.theme()
    this.state.accent = theme.accent
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(cursorHtml(theme).replace("default-src 'none';", "default-src 'none'; img-src data:;").replace('</body>', overlayPage + '</body>'))}`)
    const o: Overlay = { win, display: d, ready }
    this.overlays.set(d.id, o)
    return o
  }

  private protect(win: BrowserWindow): void {
    if (canHideFromPictures(process.platform, release())) win.setContentProtection(true)
  }

  private show(win: BrowserWindow): void {
    if (this.o.offscreen || win.isVisible()) return
    win.showInactive()
    // Windows may forget it when a window was hidden.
    if (process.platform === 'win32') this.protect(win)
  }

  annotate(drawings: Drawing[], immediate: boolean) {
    this.draw(this.o.points ? drawings.map(this.o.points.drawing) : drawings, immediate)
  }

  private draw(notes: Drawing[], immediate: boolean) {
    const had = this.notes.length
    this.notes = notes
    if (notes.length) {
      if (this.gone) clearTimeout(this.gone)
      this.gone = null
      for (const d of screen.getAllDisplays()) {
        this.show(this.overlay(d).win)
      }
    }
    for (const o of this.overlays.values()) {
      if (!o.win.isDestroyed()) this.run(o, overlayCommand(notes, o.display.bounds, cursorTheme(undefined, false).accent, !!this.o.reduceMotion?.(), immediate))
    }
    if (had && !notes.length && !this.active) this.setActive(false)
  }

  private run(o: Overlay, js: string): void {
    void o.ready.then(() => (o.win.isDestroyed() ? undefined : o.win.webContents.executeJavaScript(js).catch(() => undefined)))
  }

  /** Helm's theme changed (Settings or the Mac's light/dark): the cursor follows at once. */
  retheme(): void {
    const t = this.o.theme()
    this.state.accent = t.accent
    for (const o of this.overlays.values()) {
      if (!o.win.isDestroyed()) this.run(o, `window.cursor.theme(${JSON.stringify(t.accent)}, ${JSON.stringify(t.ink)})`)
    }
    // The glow switch may have changed too.
    if (this.active) this.showEdges()
  }

  /** In control: every display's edges glow (or none, with the setting off). */
  private showEdges(): void {
    const on = this.o.glow()
    if (on) {
      for (const d of screen.getAllDisplays()) {
        this.show(this.overlay(d).win)
      }
    }
    for (const o of this.overlays.values()) if (!o.win.isDestroyed()) this.run(o, `window.cursor.edge(${on})`)
    this.state.edges = on ? this.overlays.size : 0
  }

  /** The overlay for a point (shown there, hidden on the other displays). */
  private on(p: Point): { o: Overlay; local: Point } {
    const displays = screen.getAllDisplays()
    const d = displayFor(p, displays) ?? screen.getPrimaryDisplay()
    const o = this.overlay(d)
    if (this.shownOn !== d.id) {
      for (const [id, other] of this.overlays) if (id !== d.id && !other.win.isDestroyed()) this.run(other, 'window.cursor.hide()')
      this.shownOn = d.id
      this.at = null
    }
    this.show(o.win)
    this.state.display = d.id
    return { o, local: toLocal(p, o.display.bounds) }
  }

  /** Where the arrow points now (a glide's end heading easing back to rest). */
  private headingNow(): number {
    return headingAfter(this.heading.end, Date.now() - this.heading.at)
  }

  private appear(o: Overlay, p: Point): void {
    const l = toLocal(p, o.display.bounds)
    this.run(o, `window.cursor.jump(${l.x},${l.y},${REST_HEADING})`)
    this.at = p
    this.heading = { end: REST_HEADING, at: 0 }
  }

  to(spot: Point): number {
    if (!this.animated() || !this.active) return 0
    const p = this.o.points?.point(spot) ?? spot
    const { o, local } = this.on(p)
    if (!this.at) {
      // A run's first glide comes out of the user's own mouse when it is on that display (else it appears there).
      const m = this.o.mouse?.() ?? null
      const b = o.display.bounds
      const fromMouse = m && m.x >= b.x && m.x < b.x + b.width && m.y >= b.y && m.y < b.y + b.height ? m : null
      this.appear(o, fromMouse ?? p)
      if (!fromMouse) {
        this.state.glides++
        this.state.last = p
        this.state.lastMs = 0
        return 0
      }
    }
    const from = this.at!
    const ms = glideMs(from, p)
    const pts = glidePath(toLocal(from, o.display.bounds), local, this.headingNow())
    this.run(o, `window.cursor.glide(${JSON.stringify(pts)},${ms})`)
    const end = pts[pts.length - 1]!.a
    this.heading = { end, at: Date.now() + ms }
    this.at = p
    this.state.glides++
    this.state.last = p
    this.state.lastMs = ms
    this.state.heading = end
    return ms
  }

  click(spot: Point, delayMs: number): void {
    if (!this.animated() || !this.active) return
    const p = this.o.points?.point(spot) ?? spot
    this.state.clicks++
    const { o } = this.on(p)
    this.run(o, `window.cursor.click(${Math.max(0, Math.round(delayMs))})`)
  }

  setActive(on: boolean, ending?: Farewell): void {
    // The goodbye shows only if the cursor is on screen.
    const bye = !on && ending && this.at && this.animated() ? FAREWELL_TEXT[ending] : null
    this.active = on
    this.state.active = on
    if (this.gone) clearTimeout(this.gone)
    this.gone = null
    if (on) {
      this.showEdges()
      return
    }
    this.at = null
    this.shownOn = null
    this.state.edges = 0
    if (bye) this.state.farewell = bye
    // The edges fade at once (the Mac is the user's again); the cursor says goodbye, fades where it is, then the windows hide.
    const leave = bye ? `window.cursor.farewell(${JSON.stringify(bye)})` : 'window.cursor.hide()'
    for (const o of this.overlays.values()) {
      if (o.win.isDestroyed()) continue
      this.run(o, `${leave}; window.cursor.edge(false)`)
      if (!this.o.offscreen) setTimeout(() => !this.active && !this.notes.length && !o.win.isDestroyed() && o.win.hide(), Math.max(FADE_MS, EDGE_FADE_MS) + (bye ? FAREWELL_MS : 0) + 40)
    }
    // Gone for good after a quiet minute (made again on the next use).
    if (!this.notes.length) this.gone = setTimeout(() => this.destroy(), 60_000)
  }

  /** The overlays' own window numbers (left out of whole-screen shots). */
  windowNumbers(): number[] {
    const out: number[] = []
    for (const o of this.overlays.values()) {
      if (o.win.isDestroyed()) continue
      const m = /^window:(\d+):/.exec(o.win.getMediaSourceId())
      if (m) out.push(Number(m[1]))
    }
    return out
  }

  /** True for one of the cursor's windows (main never repaints them with the app background). */
  owns(win: BrowserWindow): boolean {
    return [...this.overlays.values()].some((o) => o.win === win)
  }

  /** Tests: every overlay window (one per display) and whether it is left out of screen captures. */
  windows(): { displayId: number; bounds: Electron.Rectangle; displayBounds: Electron.Rectangle; contentProtected: boolean; focusable: boolean }[] {
    return [...this.overlays.values()]
      .filter((o) => !o.win.isDestroyed())
      .map((o) => ({ displayId: o.display.id, bounds: o.win.getBounds(), displayBounds: o.display.bounds, contentProtected: o.win.isContentProtected(), focusable: o.win.isFocusable() }))
  }

  /** Tests: the overlay of the primary display as a PNG (a crop of it). */
  async capture(rect?: { x: number; y: number; width: number; height: number }): Promise<Buffer> {
    const o = this.overlay(screen.getPrimaryDisplay())
    await o.ready
    return (await o.win.webContents.capturePage(rect)).toPNG()
  }

  /** Tests: appear at `from`, glide to `to` and click there (frame strips). Returns the glide's ms. */
  demo(from: Point, to: Point): number {
    this.setActive(true)
    const { o } = this.on(from)
    this.appear(o, from)
    const ms = this.to(to)
    this.click(to, ms)
    return ms
  }

  destroy(): void {
    for (const o of this.overlays.values()) if (!o.win.isDestroyed()) o.win.destroy()
    this.overlays.clear()
    this.at = null
    this.shownOn = null
  }
}
