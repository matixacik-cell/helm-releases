/**
 * The Dynamic Island's windows (src/shared/island.ts has the contract). One small
 * frameless, transparent, always-on-top window per display that gets an island:
 * over the menu bar, on every Space and over full-screen apps, never in the Dock
 * or the app switcher, never takes focus. Made only while Settings > Dynamic
 * Island is on; destroyed when it goes off.
 *
 * Cheap: nothing polls while it is closed. The main window pushes snapshots, display
 * changes come as events, and the only timer is the end of a 3 s "Done". The window
 * lets clicks through except over what is visible (mouse moves are forwarded so the
 * page sees the pointer reach the pill). While the card is open, and only then, main
 * reads the real pointer position to know the moment it leaves (pointer.ts).
 */
import { BrowserWindow, screen, type Display, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import {
  INITIAL_MACHINE,
  ISLAND_IPC,
  cardRows,
  islandDisplays,
  islandGeometry,
  islandStep,
  nextWake,
  parseNotchOverride,
  readAction,
  type IslandAction,
  type IslandDisplay,
  type IslandGeometry,
  type IslandLayout,
  type IslandMachine,
  type IslandSnapshot,
  type IslandView,
  type Rect
} from '@shared/island'
import { VOICE, type VoiceStatus, type VoiceLevels } from '@shared/live-voice'
import type { HelmSettings } from '@shared/settings'
import { guessNotch, probeNotches, type NotchMap } from './notch'
import { FrameRecorder, type FrameReport } from './frames'
import { islandWindowOptions, setUpIslandWindow } from './window-options'
import { LeaveWatch, nextPollMs } from './pointer'

export interface IslandOptions {
  ipcMain: IpcMain
  settings: () => HelmSettings
  /** Hidden test / shots run: offscreen, never shown. */
  offscreen: boolean
  offscreenScale: number
  preload: string
  /** The island page: a dev-server URL or the built file. */
  page: { url: string } | { file: string }
  mainWindow: () => BrowserWindow | null
  /** Bring Helm's window forward (does nothing in hidden runs). */
  showApp: () => void
  /** Answer an "Ask for approval" request. */
  respond: (chatId: string, requestId: string, allow: boolean) => Promise<void>
  /** Stop a task (its computer use at once, then its turn). */
  stop: (chatId: string) => Promise<void>
  /** Test knob HELM_ISLAND_NOTCH. */
  notchOverride?: string
  /** Test knob HELM_ISLAND_FPS: the offscreen frame rate (60 = a normal screen, 120 = ProMotion). */
  offscreenFps?: number
}

interface IslandWin {
  displayId: number
  win: BrowserWindow
  geometry: IslandGeometry
  layout: IslandLayout
  /** It should be on screen (hidden runs track this instead of showing). */
  visible: boolean
  loaded: boolean
  /** Runs only while the card is open. */
  pointerTimer?: ReturnType<typeof setTimeout>
}

export interface IslandService {
  /** Settings changed: make, move or remove windows. */
  apply(): void
  voice(status: VoiceStatus | null): void
  level(value: VoiceLevels): void
  /** True for an island window (main skips them when it broadcasts or recolors windows). */
  isIsland(win: BrowserWindow): boolean
  stop(): void
  /** Test hooks (hidden runs). */
  test: {
    windows(): { displayId: number; bounds: Electron.Rectangle; visible: boolean; interactive: boolean; expanded: boolean; geometry: IslandGeometry }[]
    machine(): IslandMachine
    capture(displayId?: number): Promise<string | null>
    setNotch(v: string | undefined): void
    acts: IslandAction[]
    /** Every window move/resize: when, and to where (a hover must not resize anything). */
    boundsLog: { at: number; displayId: number; bounds: Electron.Rectangle }[]
    /** Record every painted frame of the first island window, then report deltas + a strip. */
    /** Hidden runs have no real pointer: where the test says it is. */
    setCursor(p: { x: number; y: number } | null): void
    /** How many pointer checks are running (0 whenever no card is open). */
    pointerChecks(): number
    startFrames(): void
    finishFrames(opts: { every: number; cropTop: number; columns: number; desk: [number, number, number] }): FrameReport
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The page's card rectangle, checked (it is a renderer). */
function readRect(v: unknown): Rect | undefined {
  if (!isRecord(v)) return undefined
  const { x, y, width, height } = v
  return [x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n)) ? { x, y, width, height } as Rect : undefined
}

export function startIsland(opts: IslandOptions): IslandService {
  const wins = new Map<number, IslandWin>()
  let snapshot: IslandSnapshot = { rows: [] }
  let machine: IslandMachine = INITIAL_MACHINE
  let wake: ReturnType<typeof setTimeout> | undefined
  let notches: NotchMap = new Map()
  let probed = false
  let notchOverride = parseNotchOverride(opts.notchOverride)
  let listening = false
  let syncing = 0
  const acts: IslandAction[] = []
  const boundsLog: { at: number; displayId: number; bounds: Electron.Rectangle }[] = []
  const recorder = new FrameRecorder()
  let testCursor: { x: number; y: number } | null = null
  const setBounds = (w: IslandWin, b: Electron.Rectangle) => {
    if (opts.offscreen) boundsLog.push({ at: Date.now(), displayId: w.displayId, bounds: b })
    w.win.setBounds(b)
  }

  let voice: VoiceStatus | undefined
  const enabled = () => opts.settings().island.enabled

  function displayInfo(d: Display): IslandDisplay {
    const notch = notchOverride !== undefined ? notchOverride : notches.has(d.id) ? notches.get(d.id)! : guessNotch(d)
    return { id: d.id, bounds: d.bounds, workArea: d.workArea, notch }
  }

  function viewFor(w: IslandWin): IslandView {
    const s = opts.settings()
    return {
      ...(voice ? { voice } : {}),
      mode: voice && machine.mode === 'hidden' ? 'idle' : machine.mode,
      working: machine.working,
      rows: cardRows(snapshot, Date.now()),
      size: s.island.size,
      geometry: w.geometry,
      expandSeq: machine.expandSeq,
      colorway: s.appearance.colorway,
      reduceMotion: s.appearance.reduceMotion
    }
  }

  function setVisible(w: IslandWin, on: boolean): void {
    if (w.visible === on) return
    w.visible = on
    if (opts.offscreen || w.win.isDestroyed()) return
    if (on && w.loaded) w.win.showInactive()
    else if (!on) w.win.hide()
  }

  function push(): void {
    for (const w of wins.values()) {
      if (w.win.isDestroyed()) continue
      setVisible(w, !!voice || machine.mode !== 'hidden')
      if (w.loaded) w.win.webContents.send(ISLAND_IPC.view, viewFor(w))
    }
  }

  function step(): void {
    const now = Date.now()
    machine = islandStep(machine, snapshot, now, opts.settings().island.showIdle)
    clearTimeout(wake)
    const ms = nextWake(machine, now)
    if (ms !== null) wake = setTimeout(step, ms + 20)
    push()
  }

  /** Only the mouse: the window keeps its size (resizing it mid-animation made the hover stutter). */
  function applyLayout(w: IslandWin): void {
    if (w.win.isDestroyed()) return
    w.win.setIgnoreMouseEvents(!w.layout.interactive, { forward: true })
  }

  /** Hidden runs must never read the user's real pointer. */
  const pointer = () => (opts.offscreen ? testCursor : screen.getCursorScreenPoint())

  function stopWatching(w: IslandWin): void {
    clearTimeout(w.pointerTimer)
    w.pointerTimer = undefined
  }

  /** The card is open: follow the real pointer at the display's refresh rate until it folds. */
  function watchPointer(w: IslandWin): void {
    if (w.pointerTimer !== undefined) return
    const hz = screen.getAllDisplays().find((d) => d.id === w.displayId)?.displayFrequency || 60
    const watch = new LeaveWatch(w.layout.interactive)
    const frameMs = Math.round(1000 / Math.min(120, Math.max(60, hz)))
    const look = (): void => {
      w.pointerTimer = undefined
      const card = w.layout.card
      if (w.win.isDestroyed() || !w.layout.expanded || !card) return
      const p = pointer()
      if (p) {
        const on = { x: w.geometry.window.x + card.x, y: w.geometry.window.y + card.y, width: card.width, height: card.height }
        if (watch.sample(Date.now(), p, on, w.geometry.window)) {
          w.layout = { ...w.layout, interactive: false }
          applyLayout(w)
          w.win.webContents.send(ISLAND_IPC.fold)
          return
        }
      }
      w.pointerTimer = setTimeout(look, nextPollMs(watch.distance, frameMs))
    }
    w.pointerTimer = setTimeout(look, frameMs)
  }

  /** A new place or size (display change, Size setting): the one time the window moves. */
  function place(w: IslandWin, g: IslandGeometry): void {
    const same = JSON.stringify(g.window) === JSON.stringify(w.geometry.window)
    w.geometry = g
    if (!same && !w.win.isDestroyed()) setBounds(w, g.window)
  }

  function create(d: IslandDisplay): IslandWin {
    const geometry = islandGeometry(d, opts.settings().island.size)
    const win = new BrowserWindow(islandWindowOptions({ platform: process.platform, bounds: geometry.window, preload: opts.preload, offscreen: opts.offscreen, offscreenScale: opts.offscreenScale }))
    const w: IslandWin = { displayId: d.id, win, geometry, layout: { expanded: false, interactive: false }, visible: false, loaded: false }
    win.webContents.setAudioMuted(true)
    if (opts.offscreen && opts.offscreenFps) win.webContents.setFrameRate(opts.offscreenFps)
    // Level, Spaces / full-screen apps, click-through: see window-options.ts.
    setUpIslandWindow(win, process.platform)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.once('did-finish-load', () => {
      w.loaded = true
      if (w.visible && !opts.offscreen) win.showInactive()
      win.webContents.send(ISLAND_IPC.view, viewFor(w))
    })
    win.on('closed', () => {
      stopWatching(w)
      if (wins.get(d.id)?.win === win) wins.delete(d.id)
    })
    if ('url' in opts.page) void win.loadURL(`${opts.page.url}/island.html`)
    else void win.loadFile(opts.page.file)
    return w
  }

  const onDisplays = () => {
    probed = false
    void sync()
  }
  // The Dock showing / hiding changes only the work area: nothing to move, no new probe.
  const onMetrics = (_e: unknown, _d: Display, changed: string[]) => {
    if (changed.some((c) => c !== 'workArea')) onDisplays()
  }

  function listen(on: boolean): void {
    if (on === listening) return
    listening = on
    if (on) {
      screen.on('display-added', onDisplays)
      screen.on('display-removed', onDisplays)
      screen.on('display-metrics-changed', onMetrics)
    } else {
      screen.off('display-added', onDisplays)
      screen.off('display-removed', onDisplays)
      screen.off('display-metrics-changed', onMetrics)
    }
  }

  async function sync(): Promise<void> {
    const gen = ++syncing
    if (!enabled()) {
      listen(false)
      clearTimeout(wake)
      for (const w of wins.values()) if (!w.win.isDestroyed()) w.win.destroy()
      wins.clear()
      return
    }
    listen(true)
    // Ask the Mac about notches before placing anything (no jump from a guess to the real size).
    if (!probed && notchOverride === undefined && process.platform === 'darwin') {
      const map = await probeNotches()
      if (gen !== syncing) return
      notches = map
      probed = true
    }
    if (!enabled()) return
    const s = opts.settings().island
    const want = islandDisplays(screen.getAllDisplays(), screen.getPrimaryDisplay().id, s.otherDisplays).map(displayInfo)
    for (const [id, w] of wins) {
      if (!want.some((d) => d.id === id)) {
        if (!w.win.isDestroyed()) w.win.destroy()
        wins.delete(id)
      }
    }
    for (const d of want) {
      const old = wins.get(d.id)
      if (!old) {
        wins.set(d.id, create(d))
        continue
      }
      place(old, islandGeometry(d, s.size))
    }
    step()
    // The main window sends its newest snapshot (it only sends while the island is on).
    const main = opts.mainWindow()
    if (main && !main.isDestroyed()) main.webContents.send(ISLAND_IPC.resend)
  }

  const byEvent = (e: IpcMainEvent | IpcMainInvokeEvent): IslandWin | undefined => [...wins.values()].find((w) => !w.win.isDestroyed() && w.win.webContents === e.sender)

  opts.ipcMain.on(ISLAND_IPC.publish, (e, raw: unknown) => {
    const main = opts.mainWindow()
    if (!main || main.isDestroyed() || e.sender !== main.webContents) return
    if (!isRecord(raw) || !Array.isArray(raw.rows)) return
    snapshot = { rows: raw.rows as IslandSnapshot['rows'] }
    if (wins.size > 0) step()
  })
  opts.ipcMain.handle(ISLAND_IPC.current, (e) => {
    const w = byEvent(e)
    return w ? viewFor(w) : null
  })
  opts.ipcMain.on(ISLAND_IPC.layout, (e, raw: unknown) => {
    const w = byEvent(e)
    if (!w || !isRecord(raw)) return
    const interactive = raw.interactive === true
    const changed = interactive !== w.layout.interactive
    w.layout = { expanded: raw.expanded === true, interactive, card: readRect(raw.card) }
    if (changed) applyLayout(w)
    if (w.layout.expanded && w.layout.card) watchPointer(w)
    else stopWatching(w)
  })
  opts.ipcMain.on(ISLAND_IPC.act, (e, raw: unknown) => {
    if (!byEvent(e)) return
    const a = readAction(raw)
    if (!a) return
    acts.push(a)
    if (acts.length > 50) acts.shift()
    if (a.type === 'respond') {
      void opts.respond(a.chatId, a.requestId, a.allow).catch(() => undefined)
      return
    }
    if (a.type === 'stop') {
      void opts.stop(a.chatId).catch(() => undefined)
      return
    }
    // Open and Revise bring Helm forward; Approve builds in the background.
    if (a.type !== 'approve-plan') opts.showApp()
    const main = opts.mainWindow()
    if (main && !main.isDestroyed()) main.webContents.send(ISLAND_IPC.action, a)
  })

  void sync()

  return {
    apply: () => void sync(),
    voice: status => {
      const next = status?.chatId ? status : undefined
      if (voice?.state === next?.state && voice?.ready === next?.ready && voice?.chatId === next?.chatId) return
      voice = next
      push()
    },
    level: value => {
      if (!voice) return
      for (const w of wins.values()) if (w.loaded && !w.win.isDestroyed()) w.win.webContents.send(VOICE.level, value)
    },
    isIsland: (win) => [...wins.values()].some((w) => w.win === win),
    stop: () => {
      syncing++
      listen(false)
      clearTimeout(wake)
      for (const w of wins.values()) {
        stopWatching(w)
        if (!w.win.isDestroyed()) w.win.destroy()
      }
      wins.clear()
    },
    test: {
      windows: () =>
        [...wins.values()]
          .filter((w) => !w.win.isDestroyed())
          .map((w) => ({ displayId: w.displayId, bounds: w.win.getBounds(), visible: w.visible, interactive: w.layout.interactive, expanded: w.layout.expanded, geometry: w.geometry })),
      machine: () => machine,
      capture: async (displayId) => {
        const w = displayId === undefined ? [...wins.values()][0] : wins.get(displayId)
        if (!w || w.win.isDestroyed()) return null
        const img = await w.win.webContents.capturePage()
        return img.toPNG().toString('base64')
      },
      setNotch: (v) => {
        notchOverride = parseNotchOverride(v)
        void sync()
      },
      acts,
      boundsLog,
      setCursor: (p) => {
        testCursor = p
      },
      pointerChecks: () => [...wins.values()].filter((w) => w.pointerTimer !== undefined).length,
      startFrames: () => {
        const w = [...wins.values()][0]
        if (w && !w.win.isDestroyed()) recorder.start(w.win)
      },
      finishFrames: (o) => recorder.finish(o)
    }
  }
}
