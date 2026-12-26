/**
 * Computer use, main-process entry.
 * `startComputer()` wires the native helper (warmed on Mac at launch), the service that
 * enforces the safety rules, the local API the `computer` tool calls, Helm's cursor
 * + the global Esc (only while Helm is in control), and the Settings page's IPC. Like
 * Codex, nothing else is on screen while Helm works: Esc, the chat's Stop and the
 * Dynamic Island's Stop take control back.
 */
import { OverlayLayer } from './overlay/layer'
import { WindowView } from './overlay/view'
import { Eyes } from './eyes/eyes'
import { buttonSheet } from './eyes/sheet'
import { PcEyes, pcName } from './eyes/pc'
import { watchWindow, watchWindowsWindow } from './overlay/watch'
import { windowsPoints } from './win-points'
import { WindowReader } from './window-reader'
import { readWezTermPane } from './live/wezterm-pane'
import { execFile } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { globalShortcut, powerMonitor, screen, type BrowserWindow, type IpcMain } from 'electron'
import type { EngineEvent } from '@shared/engine'
import { COMPUTER_IPC, type ComputerAccess, type ComputerSetupState } from '@shared/computer'

import { helperAllowedAgain, helperRenamed, installMacHelper, retireOldHelper } from './mac-helper'
import { CursorOverlay } from './cursor'
import type { CursorTheme } from './cursor-html'
import { SetupFlow } from './setup'
import { writeCensus } from './census'
import { ClickLog } from './click-log'
import { ComputerControlServer } from './control-server'
import { computerBinDir } from './engine-glue'
import { HelperProcess, helperCommand, windowsComputerOn } from './helper'
import { timingLog } from './live/timing'
import type { ReflexBrain } from './live/provider'
import { helmToolsPath } from '../native-tools'
import { ComputerService, MSG_MISSING, MSG_WIN_MISSING, MSG_WINDOWS, aiReason, windowsToolsReason } from './service'
import type { CheckReason, HelmToolsState } from '../helm-tools-check'

export { ComputerService } from './service'

export interface StartComputerOptions {
  privateWindow?: () => number | undefined
  hideForShot?: import('./service').ComputerServiceOptions['hideForShot']
  classify?: import('../logins/intent').Classifier
  vault?: import('../logins/store').Vault
  loginBox?: import('./service').ComputerServiceOptions['loginBox']
  ipcMain: IpcMain
  /** Into the chat event stream (like ChatManager's forward). */
  emit: (e: EngineEvent) => void
  enabled: () => boolean
  quietVoice?: () => void
  targets?: () => Promise<import('./live/spoken-target').SpeechTargets>
  /** The PC that sees for a call, as ssh knows it. Nothing = no eyes. */
  eyesPc?: string
  reflex?: (chatId: string, trace?: import('./live/timing').LiveTrace) => ReflexBrain | undefined
  accessOf: (chatId: string) => 'full' | 'ask'
  /** The chat's running turn only plans (plan mode): the computer may look, never act. */
  planning?: (chatId: string) => boolean
  /** Settings > Computer use: Show Helm's cursor / Faster (no cursor animation) / Glow around the screen. */
  reduceMotion?: () => boolean
  showCursor: () => boolean
  fast: () => boolean
  edgeGlow: () => boolean
  appPath: string
  packaged: boolean
  resourcesPath: string
  nodePath: string
  shotsDir: string
  /** Hidden test runs: nothing on screen, no global Esc (the test calls pressEsc()). */
  hidden: boolean
  /** Helm's live theme for the cursor (its accent). */
  cursorTheme: () => CursorTheme
  /** Open a System Settings pane (hidden runs record it instead); rejects when macOS does not take the URL. */
  openExternal: (url: string) => Promise<void>
  self: { pid: number; bundleIds: string[] }
  /** To the window(s): the setup's state. */
  broadcast: (channel: string, payload: unknown) => void
  dataDir: string
  /** The profile's one timing log writer (plain chats write to it too). */
  timing?: (line: string) => void
  /** Windows: the check that proves the native tools (the helper there) runs; Try again runs it once more. */
  tools?: { state(): HelmToolsState; check(why: CheckReason): Promise<HelmToolsState>; recheck(): void }
  /** Hidden tests on a Mac: act like Windows (the helper waits for the helm-tools check; the FakeComputer stands in). */
  testWindows?: boolean
}

export interface HelmComputer {
  watchVoiceEscape(on: boolean): void
  service: ComputerService
  access: ComputerAccess
  /** null = available. */
  unavailable(): string | null
  /** Why it is off, as the AI's tool guide says it (what to tell the user); null = available. */
  offReason(): string | null
  /** A chat started without it: Windows checks the helper again in the background. */
  recheck(): void
  cursor: CursorOverlay
  setup: SetupFlow
  /** Tests: what the global Esc would do. */
  pressEsc(): boolean
  /** Helm's theme changed: the cursor follows. */
  retheme(): void
  /** One of computer use's own transparent windows (main never paints them with the app background). */
  owns(win: BrowserWindow): boolean
  stop(): Promise<void>
}

// When Live was switched on from Helm, use the next regular app in the
// macOS window order. Only its PID leaves this fixed query. No app scripting,
// window titles or screenshots. The helper resolves it and still checks access.
function frontBehindHelm(): Promise<string | undefined> {
  const script = `
    ObjC.import('Cocoa')
    ObjC.import('CoreGraphics')
    function run() {
      const windows = $.CGWindowListCopyWindowInfo(17, 0)
      for (let i = 0; i < windows.count; ++i) {
        const win = windows.objectAtIndex(i)
        if (Number(win.objectForKey('kCGWindowLayer').js) !== 0) continue
        const pid = Number(win.objectForKey('kCGWindowOwnerPID').js)
        if (pid === ${process.pid}) continue
        const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid)
        if (app && app.activationPolicy === 0) return String(pid)
      }
      return ''
    }`
  return new Promise(resolve => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout: 1000 }, (error, stdout) => {
      const pid = stdout.trim()
      resolve(!error && /^[1-9]\d*$/.test(pid) ? pid : undefined)
    })
  })
}

// Windows: the helper lists the apps front to back, by name only.
async function frontBehindHelmOnWindows(helper: HelperProcess, self: string[]): Promise<string | undefined> {
  const { apps } = await helper.call<{ apps: { pid: number; bundleId: string; windows: { minimized?: boolean }[] }[] }>('apps')
  const app = apps.find((a) => a.pid !== process.pid && !self.includes(a.bundleId) && a.windows.some((w) => !w.minimized))
  return app && String(app.pid)
}

// If AX cannot identify a painted spot, match only the top regular window.
// The child receives two finite coordinates and returns a window number only.
function windowAt(x: number, y: number): Promise<number | undefined> {
  const script = `
    ObjC.import('CoreGraphics')
    function run(argv) {
      const x = Number(argv[0]), y = Number(argv[1])
      const windows = $.CGWindowListCopyWindowInfo(17, 0)
      for (let i = 0; i < windows.count; ++i) {
        const win = windows.objectAtIndex(i)
        if (Number(win.objectForKey('kCGWindowLayer').js) !== 0) continue
        const rect = ObjC.deepUnwrap(win.objectForKey('kCGWindowBounds'))
        if (x >= rect.X && y >= rect.Y && x < rect.X + rect.Width && y < rect.Y + rect.Height)
          return String(win.objectForKey('kCGWindowNumber').js)
      }
      return ''
    }`
  return new Promise(resolve => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, String(x), String(y)], { timeout: 1000 }, (error, stdout) =>
      resolve(!error && /^[1-9]\d*$/.test(stdout.trim()) ? Number(stdout.trim()) : undefined))
  })
}

// If the process-specific tap cannot be installed, watch physical input
// across apps. These HID counters reveal no key, text, app or pointer location.
// Electron's idle timer alone rounds away a second key within the same second.
function watchInput(stop: () => void) {
  const script = `
    ObjC.import('Foundation')
    ObjC.import('CoreGraphics')
    function run() {
      const types = [1, 3, 10, 22, 25]
      const counts = () => types.map(type => $.CGEventSourceCounterForEventType(1, type))
      const start = counts()
      const end = Date.now() + 180000
      while (Date.now() < end) {
        if (counts().some((count, i) => count !== start[i])) return 'input'
        $.NSThread.sleepForTimeInterval(0.03)
      }
    }`
  let closed = false
  const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout: 185_000 }, () => {
    // Unexpected exit also yields control. Never continue blind.
    if (!closed) stop()
  })
  return () => { closed = true; child.kill() }
}

export async function startComputer(o: StartComputerOptions): Promise<HelmComputer> {
  const start = Date.now()
  const forced = !!process.env.HELM_COMPUTER_HELPER?.trim()
  const platform = o.testWindows ? 'win32' : process.platform
  let macHelper: string | undefined
  if (platform === 'darwin' && !forced) {
    const source = o.packaged ? o.resourcesPath : join(o.appPath, 'build', 'computer')
    macHelper = await installMacHelper(source, o.dataDir).catch(() => {
      console.warn('Tinihero Computer could not be copied or verified.')
      return undefined
    })
    if (macHelper) void retireOldHelper(o.dataDir).catch(() => undefined)
  }
  // All launches, including restarts and permission requests, use this same copy.
  const cmd = () => helperCommand({ env: process.env, macHelper, helmTools: helmToolsPath(), nodeRunner: o.nodePath })
  // Windows' helper is the bundled native tools: until it has answered once (antivirus may hold or block it), it is off.
  const waitsForTools = platform === 'win32' && windowsComputerOn(process.env) && (!forced || !!o.testWindows)
  const unavailable = (): string | null => {
    if (platform !== 'darwin' && !forced && !(platform === 'win32' && windowsComputerOn(process.env))) return MSG_WINDOWS
    if (waitsForTools && o.tools?.state() !== 'ok') return windowsToolsReason(o.tools?.state())
    if (cmd()) return null
    return waitsForTools ? MSG_WIN_MISSING : MSG_MISSING
  }
  const winStatus = (): { retry?: boolean; checking?: boolean } => {
    if (!waitsForTools || !o.tools) return {}
    const st = o.tools.state()
    return st === 'ok' ? {} : { retry: true, ...(st === 'checking' || st === 'none' ? { checking: true } : {}) }
  }
  /** True while the helper with the new name lacks what macOS had allowed the old one. */
  const waitsForOk = (p: { accessibility: boolean; screenRecording: boolean }): boolean => {
    if (!macHelper || !helperRenamed(o.dataDir)) return false
    if (!p.accessibility || !p.screenRecording) return true
    helperAllowedAgain(o.dataDir)
    return false
  }
  const helper = new HelperProcess(cmd)
  const windows = process.platform === 'win32' && !o.hidden && !forced
  let helperScale = 1
  helper.onEvent((e) => {
    if (e.event === 'ready' && typeof e.scale === 'number') helperScale = e.scale
  })
  // One explicit diagnostic per opted-in start. Never exposed as an AI tool.
  if (platform === 'darwin' && process.env.HELM_COMPUTER_CENSUS === '1' && o.enabled() && (!o.hidden || forced)) {
    void writeCensus(helper, o.dataDir).catch(() => console.warn('Computer census could not be saved.'))
  }
  let escRegistered = false
  let voiceDriving = false
  const setEsc = (on: boolean) => {
    on ||= overlays.active
    if (o.hidden || on === escRegistered) return
    try {
      if (on) escRegistered = globalShortcut.register('Escape', () => void service.escPressed())
      else {
        globalShortcut.unregister('Escape')
        escRegistered = false
      }
    } catch {
      escRegistered = false
    }
  }
  const cursor = new CursorOverlay({
    offscreen: o.hidden,
    theme: o.cursorTheme,
    reduceMotion: o.reduceMotion,
    enabled: o.showCursor,
    fast: () => !service.speakingJob && o.fast(),
    glow: () => !service.speakingJob && o.edgeGlow(),
    // A run's first glide comes out of the user's own mouse (hidden runs: it appears at the target).
    mouse: () => (o.hidden ? null : screen.getCursorScreenPoint()),
    ...(windows ? { points: windowsPoints(() => helperScale, screen) } : {})
  })
  const reader = platform === 'darwin' && !o.hidden && !forced
    ? new WindowReader(join(o.packaged ? o.resourcesPath : join(o.appPath, '.cache/window-reader'), 'helm-read-window')) : undefined
  const overlays: OverlayLayer = new OverlayLayer({
    dataDir: o.dataDir,
    enabled: () => (platform === 'darwin' || platform === 'win32') && o.enabled() && (!o.hidden || forced),
    source: new WindowView(helper, join(o.shotsDir, 'overlays'), reader, app => service.fill.protectShot(app)),
    observe: windows ? watchWindowsWindow(helmToolsPath) : !o.hidden && !forced ? watchWindow : (id, _pid, changed) => {
      let stopped = false
      const sample = async () => {
        const { frame } = await helper.call<{ frame?: number[] }>('window', { window: id }).catch(() => ({ frame: undefined }))
        if (!stopped) changed(frame ? { frame: { x: frame[0]!, y: frame[1]!, w: frame[2]!, h: frame[3]! } } : 'gone')
      }
      void sample()
      const timer = setInterval(sample, 80)
      return () => { stopped = true; clearInterval(timer) }
    },
    paint: (scene, immediate) => {
      cursor.annotate(scene, immediate)
      setEsc(service.isActive || voiceDriving)
    }
  })
  const logPhase = o.timing ?? timingLog(o.dataDir)
  const pc = platform === 'darwin' && !o.hidden && !forced ? pcName(o.eyesPc) : undefined
  const eyes = pc ? new Eyes(new PcEyes(pc, logPhase)) : undefined
  const service: ComputerService = new ComputerService({
    overlays,
    helper,
    classify: o.classify,
    vault: (platform === 'darwin' || platform === 'win32') && (o.hidden ? forced : !forced) ? o.vault : undefined,
    loginBox: o.loginBox,
    eyes,
    buttonSheet,
    reflex: o.reflex,
    reader,
    terminalText: reader && readWezTermPane,
    targets: o.targets,
    quietVoice: o.quietVoice,
    frontBehindHelm: windows ? () => frontBehindHelmOnWindows(helper, o.self.bundleIds)
      : platform === 'darwin' && !o.hidden && !forced ? frontBehindHelm : undefined,
    logPhase,
    liveTiming: (chat, timing) => {
      if (o.hidden && process.env.HELM_COMPUTER_TRACE) {
        appendFileSync(process.env.HELM_COMPUTER_TRACE, JSON.stringify({ chat, timing }) + '\n')
      }
    },
    enabled: o.enabled,
    accessOf: o.accessOf,
    ...(o.planning ? { planning: o.planning } : {}),
    unavailable,
    emit: event => {
      if (event.type === 'computer-setup') setup.offer(event.chatId, event.missing)
      o.emit(event)
    },
    shotsDir: o.shotsDir,
    self: o.self,
    windowAt: !o.hidden && platform === 'darwin' && !forced ? windowAt : undefined,
    watchInput: !o.hidden && platform === 'darwin' && !forced ? watchInput : undefined,
    activitySample: !o.hidden && platform === 'darwin' && !forced
      ? () => ({ ...screen.getCursorScreenPoint(), idle: powerMonitor.getSystemIdleTime() }) : undefined,
    excludeWindows: () => {
      const owned = o.privateWindow?.()
      return owned ? [...cursor.windowNumbers(), owned] : cursor.windowNumbers()
    },
    hideForShot: o.hideForShot,
    mapsDir: join(o.dataDir, 'computer-maps'),
    clickLog: new ClickLog(join(o.dataDir, 'computer-clicks.json')),
    cursor,
    onActivity: ({ active, ending }) => {
      cursor.setActive(active, ending)
      setEsc(active || voiceDriving)
    }
  })
  const setup: SetupFlow = new SetupFlow({
    perms: async restart => {
      const st = await service.status(restart)
      if (!st.available) throw Error(st.reason)
      waitsForOk(st)
      return st
    },
    request: step => service.request(step),
    open: o.openExternal,
    onState: (st: ComputerSetupState) => o.broadcast(COMPUTER_IPC.setupState, st),
    finish: ok => service.finishSetup(ok),
    renamed: () => !!macHelper && helperRenamed(o.dataDir)
  })
  const server = new ComputerControlServer(service)
  // Live is registered only after the helper answers. No window, prompt or
  // screen capture on launch. Hidden runs must explicitly supply a fake.
  const [info] = await Promise.all([
    server.start(),
    platform === 'darwin' && (!o.hidden || forced) && service.warmHelper(start)
  ])

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handlers: Record<string, (arg: any) => unknown> = {
    [COMPUTER_IPC.status]: async () => {
      const st = await service.status()
      return { ...st, ...winStatus(), ...(st.available && waitsForOk(st) ? { renamed: true } : {}) }
    },
    [COMPUTER_IPC.retry]: async () => {
      await o.tools?.check('retry')
      return { ...(await service.status()), ...winStatus() }
    },
    [COMPUTER_IPC.test]: () => service.test(),
    [COMPUTER_IPC.request]: async () => {
      await setup.start()
      return service.status()
    },
    [COMPUTER_IPC.setup]: () => setup.start(),
    [COMPUTER_IPC.setupCancel]: () => setup.cancel(),
    [COMPUTER_IPC.shotImage]: (id: unknown) => {
      const p = typeof id === 'string' ? service.shotPath(id) : null
      if (!p) return null
      try {
        const buf = readFileSync(p)
        const mime = buf[0] === 0x89 ? 'image/png' : 'image/jpeg'
        return `data:${mime};base64,${buf.toString('base64')}`
      } catch {
        return null
      }
    },
    [COMPUTER_IPC.stop]: () => service.stopAll()
  }
  for (const [channel, fn] of Object.entries(handlers)) o.ipcMain.handle(channel, (_e, arg: unknown) => fn(arg))

  return {
    service,
    watchVoiceEscape(on: boolean) {
      voiceDriving = on
      setEsc(service.isActive || on)
    },
    get access() {
      return { url: info.url, token: info.token, binDir: computerBinDir(o.appPath), nodePath: o.nodePath }
    },
    unavailable,
    offReason: () => {
      const why = unavailable()
      return why && aiReason(why)
    },
    recheck: () => {
      if (waitsForTools) o.tools?.recheck()
    },
    cursor,
    setup,
    pressEsc: () => service.escPressed(),
    retheme: () => {
      cursor.retheme()
    },
    owns: (win) => cursor.owns(win),
    stop: async () => {
      overlays.clearAll()
      eyes?.stop()
      reader?.close()
      service.stopAll()
      for (const channel of Object.keys(handlers)) o.ipcMain.removeHandler(channel)
      setup.cancel()
      setEsc(false)
      cursor.destroy()
      await Promise.all([server.stop(), helper.shutdown()])
    }
  }
}
