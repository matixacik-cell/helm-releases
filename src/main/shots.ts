/**
 * Offscreen screenshot mode for `npm run shots`. Integration-owned.
 *
 * The window is created with show:false + offscreen rendering, so nothing ever
 * appears on screen. For each size we resize, wait for the renderer to settle,
 * capture the page and save a PNG.
 *
 * Readiness: the renderer calls `window.helm.app.shotReady()` once the screen for
 * the requested scenario is fully drawn (e.g. after a fake chat finished). If it
 * never does, we capture anyway after HELM_SHOTS_READY_TIMEOUT ms (default 10000).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ipcMain, type BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'

export interface ShotSize {
  width: number
  height: number
}

export interface ShotsConfig {
  scenario: string
  outDir: string
  sizes: ShotSize[]
  readyTimeoutMs: number
  settleMs: number
  /** Device pixel ratio of the PNGs (2 = Retina). CSS layout is the same at any scale. */
  scale: number
  /** Motion proof: after the stills, capture this many frames of the first size... */
  frames: number
  /** ...this many ms apart, into <outDir>/<scenario>-frames/frame-NN.png. */
  frameMs: number
}

export const DEFAULT_SHOT_SIZES: ShotSize[] = [
  { width: 2560, height: 1440 },
  { width: 1440, height: 900 },
  { width: 1100, height: 720 }
]

export function parseSizes(value: string | undefined): ShotSize[] {
  if (!value) return DEFAULT_SHOT_SIZES
  return value.split(',').map((part) => {
    const m = /^(\d+)x(\d+)$/.exec(part.trim())
    if (!m) throw new Error(`Bad size "${part}", expected WIDTHxHEIGHT`)
    return { width: Number(m[1]), height: Number(m[2]) }
  })
}

export function readShotsConfig(env: NodeJS.ProcessEnv): ShotsConfig | null {
  if (env.HELM_SHOTS !== '1') return null
  const scenario = env.HELM_SCENARIO || 'default'
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(scenario)) throw new Error(`Bad scenario name "${scenario}"`)
  return {
    scenario,
    outDir: env.HELM_SHOTS_DIR || join(process.cwd(), 'test-output', 'screenshots'),
    sizes: parseSizes(env.HELM_SHOTS_SIZES),
    readyTimeoutMs: Number(env.HELM_SHOTS_READY_TIMEOUT || 10_000),
    settleMs: Number(env.HELM_SHOTS_SETTLE || 400),
    scale: parseScale(env.HELM_SHOTS_SCALE),
    frames: Math.max(0, Math.min(900, Number(env.HELM_SHOTS_FRAMES || 0))),
    frameMs: Math.max(16, Number(env.HELM_SHOTS_FRAME_MS || 250))
  }
}

export function parseScale(value: string | undefined): number {
  if (!value) return 1
  const n = Number(value)
  if (!Number.isFinite(n) || n < 1 || n > 3) throw new Error(`Bad scale "${value}", expected 1 to 3`)
  return n
}

/** `<scenario>-<W>x<H>.png`, or `...@2x.png` at scale 2. */
export function shotFileName(scenario: string, size: ShotSize, scale: number): string {
  return `${scenario}-${size.width}x${size.height}${scale !== 1 ? `@${scale}x` : ''}.png`
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function waitForReady(win: BrowserWindow, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      ipcMain.removeListener(IPC.shotReady, onReady)
      resolve(false)
    }, timeoutMs)
    function onReady(e: Electron.IpcMainEvent): void {
      if (e.sender !== win.webContents) return
      clearTimeout(timer)
      ipcMain.removeListener(IPC.shotReady, onReady)
      resolve(true)
    }
    ipcMain.on(IPC.shotReady, onReady)
  })
}

export async function runShots(win: BrowserWindow, cfg: ShotsConfig): Promise<string[]> {
  mkdirSync(cfg.outDir, { recursive: true })
  const ready = await waitForReady(win, cfg.readyTimeoutMs)
  if (!ready) process.stderr.write(`shots: renderer never called shotReady(), capturing anyway\n`)

  const files: string[] = []
  for (const size of cfg.sizes) {
    win.setContentSize(size.width, size.height)
    await wait(cfg.settleMs)
    win.webContents.invalidate()
    await wait(100)
    const image = await win.webContents.capturePage()
    const { width, height } = image.getSize()
    if (width === 0 || height === 0) throw new Error(`Empty capture at ${size.width}x${size.height}`)
    const file = join(cfg.outDir, shotFileName(cfg.scenario, size, cfg.scale))
    writeFileSync(file, image.toPNG())
    files.push(file)
  }
  if (cfg.frames > 0) {
    // Real motion, captured live: the window keeps animating offscreen between captures.
    const size = cfg.sizes[0]!
    win.setContentSize(size.width, size.height)
    // HELM_SHOTS_FPS=120: the offscreen page paints at that rate (a ProMotion screen), for frame-timing checks.
    const fps = Number(process.env.HELM_SHOTS_FPS)
    if (fps > 0) win.webContents.setFrameRate(fps)
    await wait(cfg.settleMs)
    const dir = join(cfg.outDir, `${cfg.scenario}-frames`)
    rmSync(dir, { recursive: true, force: true }) // no stale frames from a longer run
    mkdirSync(dir, { recursive: true })
    // Motion scenarios start their animation now (window.__helmOnFrames), so frame 1 is the trigger.
    await win.webContents.executeJavaScript('void (window.__helmOnFrames && window.__helmOnFrames())', true).catch(() => undefined)
    // A scenario with its own clock (window.__helmFrameAt(i): draw frame i, resolve once painted)
    // gets exact, evenly spaced frames however long a capture takes (motion previews as video).
    const stepped = await win.webContents.executeJavaScript('typeof window.__helmFrameAt === "function"', true).catch(() => false)
    const t0 = Date.now()
    const log: string[] = []
    for (let i = 0; i < cfg.frames; i++) {
      const due = t0 + i * cfg.frameMs
      if (stepped) await win.webContents.executeJavaScript(`window.__helmFrameAt(${i})`, true)
      else if (Date.now() < due) await wait(due - Date.now())
      win.webContents.invalidate()
      const image = await win.webContents.capturePage()
      const file = join(dir, `frame-${String(i + 1).padStart(3, '0')}.png`)
      writeFileSync(file, image.toPNG())
      files.push(`${file} (+${Date.now() - t0} ms)`)
      log.push(`frame-${String(i + 1).padStart(3, '0')} ${Date.now() - t0}`)
    }
    writeFileSync(join(dir, 'frames.log'), `${log.join('\n')}\n`)
    // A scenario's own per-frame numbers (window.__helmFrameStats(): e.g. every painted hover frame) -> frame-stats.json.
    const stats = await win.webContents.executeJavaScript('typeof window.__helmFrameStats === "function" ? JSON.stringify(window.__helmFrameStats()) : null', true).catch(() => null)
    if (typeof stats === 'string') writeFileSync(join(dir, 'frame-stats.json'), stats)
  }
  return files
}
