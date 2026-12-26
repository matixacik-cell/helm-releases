/**
 * Auto-update: checks quietly in the background
 * (10 s after start, then every hour), downloads at once with a progress card
 * (resumable; a verified download survives a quit), verifies, and only then
 * shows the "Helm <v> is ready · Restart to update" popup. If the person closes
 * Helm instead, the update installs at that point, silently, without reopening.
 * Every step is a line in <userData>/update.log.
 *
 * - Shared flow: core.ts (feed, download.ts, signature).
 * - Windows: the NSIS installer + our Ed25519 signature (win.ts).
 * - macOS: Helm's own updater for the unsigned app (mac.ts).
 * Feed: the public GitHub repo matixacik-cell/tinihero (latest release).
 *
 * Every install goes through main's before-quit (index.ts): planQuit decides,
 * prepareInstall re-checks the signature, index.ts stops everything Helm
 * started, launchInstall starts the installer last. An installer started any
 * earlier kills Helm mid-quit (NSIS force-stops whatever runs from its folder).
 *
 * Test seams (never set in normal use):
 *   HELM_UPDATE_URL       feed base URL (local test feed); also allows updating an unpackaged app
 *   HELM_UPDATE_PUBKEY    another public key (base64 SPKI), tests only
 *   HELM_UPDATE_NO_RELAUNCH=1  swap/install but do not reopen (hidden runs never reopen anyway)
 *   HELM_UPDATE_DELAY_MS  first check delay (default 10 s)
 *   HELM_UPDATE_LOG       append every state as a JSON line to this file (tests without a UI driver)
 *   HELM_UPDATE_SHOT      hidden runs: when ready, save a PNG of the window (with the popup) here
 *   HELM_UPDATE_TEST_INSTALL=1  hidden runs: press "Restart to update" by itself once ready
 *   HELM_UPDATE_RETRY_MS  first retry after a broken download (default 30 s)
 *   HELM_UPDATE_STALL_MS  no bytes for this long = the download broke (default 60 s)
 */
import { appendFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { App, IpcMain } from 'electron'
import { IPC, type UpdateCheck, type UpdateState } from '@shared/ipc'
import { UPDATE_DOWNLOAD_PAGE } from '@shared/update-failure'
import { createUpdateLog } from './log'
import { mb } from './download'
import { bundleVersion, homeCandidates } from './handoff'
import { canWriteDir, chooseHome, realish, windowsInstallDir } from './home'
import { MacUpdater, appBundleOf, readApplyLog, readApplyLogAll } from './mac'
import { clearPending, pendingOutcome, readPending, writePending } from './pending'
import { UPDATE_FEED_URL, UPDATE_PUBLIC_KEY } from './public-key'
import { WinUpdater } from './win'

export interface StartUpdaterOptions {
  app: App
  ipcMain: IpcMain
  /** Send the state to every window. */
  broadcast: (channel: string, payload: unknown) => void
  /** HELM_HIDDEN test run: never reopen a visible app. */
  hidden: boolean
  /** Shots: no updater at all. */
  shots: boolean
  /** A task is running right now: nothing may install. */
  isBusy: () => boolean
  openExternal: (url: string) => void
  revealFile: (path: string) => void
  /** Hidden runs: a PNG of the window (HELM_UPDATE_SHOT). */
  capture?: () => Promise<Buffer>
  env?: NodeJS.ProcessEnv
}

/** How an install comes about: the person pressed Restart, or just closed Helm. */
export type QuitPlan = 'restart' | 'close'

export interface HelmUpdater {
  checkNow(): Promise<void>
  /** "Restart to update". */
  install(): Promise<boolean>
  state(): UpdateState
  stop(): void
  /** Called as Helm starts to quit: should this quit install the update? */
  planQuit(ctx: { busy: boolean; osEnding: boolean; headless: boolean }): QuitPlan | null
  /** The signature re-check. False = do not install (it says why by itself). */
  prepareInstall(plan: QuitPlan): Promise<boolean>
  /** Starts the installer; Helm must quit right after. `stopped` = what had to be force-stopped first. */
  launchInstall(plan: QuitPlan, stopped: string[]): boolean
  /** One line in update.log (main's quit sequence). */
  note(line: string): void
}

export const CHECK_EVERY_MS = 60 * 60 * 1000

export function startUpdater(o: StartUpdaterOptions): HelmUpdater {
  const env = o.env ?? process.env
  const workDir = join(o.app.getPath('userData'), 'updates')
  const updateLog = createUpdateLog(join(o.app.getPath('userData'), 'update.log'))
  let current: UpdateState = { state: 'idle' }
  /** "Check for updates" waits for the first answer (found / up to date / failed), never for the whole download. */
  const stateWaiters = new Set<() => void>()
  const setState = (s: UpdateState) => {
    // Once ready, stay ready (a later check must not hide the popup), unless the install itself was refused.
    if (current.state === 'ready' && s.state !== 'ready' && s.failure !== 'changed' && s.failure !== 'install') return
    const next: UpdateState = s.state === 'error' ? { ...s, logPath: updateLog.path } : s
    if (s.state === 'error') updateLog.write(`${s.failure ?? 'error'}: ${s.detail ?? 'no detail'}`)
    current = next
    for (const w of [...stateWaiters]) w()
    stateWaiters.clear()
    o.broadcast(IPC.updateState, next)
    if (env.HELM_UPDATE_LOG) {
      try {
        appendFileSync(env.HELM_UPDATE_LOG, JSON.stringify({ t: Date.now(), ...next }) + '\n')
      } catch {
        // test log only
      }
    }
    if (s.state === 'ready' && !s.waiting && o.hidden) void testHooks()
  }
  /** Hidden test runs only: screenshot the popup, then press Restart. */
  const testHooks = async () => {
    await new Promise((r) => setTimeout(r, 1200))
    if (env.HELM_UPDATE_SHOT && o.capture) {
      try {
        writeFileSync(env.HELM_UPDATE_SHOT, await o.capture())
      } catch (err) {
        log(`update shot failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (env.HELM_UPDATE_TEST_INSTALL === '1') await api.install()
  }
  const log = (line: string) => process.stdout.write(`helm: ${line}\n`)
  /** Every update step: update.log (and the terminal in dev). */
  const note = (line: string) => {
    updateLog.write(line)
    log(`update: ${line}`)
  }
  const feedBase = env.HELM_UPDATE_URL?.trim() || UPDATE_FEED_URL
  const publicKey = env.HELM_UPDATE_PUBKEY?.trim() || UPDATE_PUBLIC_KEY
  const relaunch = !o.hidden && env.HELM_UPDATE_NO_RELAUNCH !== '1'
  const enabled = !o.shots && (o.app.isPackaged || !!env.HELM_UPDATE_URL) && (process.platform === 'darwin' || process.platform === 'win32')

  const exePath = o.app.getPath('exe')
  /** Where this copy runs from: the .app (Mac) or Helm.exe's folder (Windows). */
  const bundle = process.platform === 'darwin' ? appBundleOf(exePath) : null
  const runningPath = process.platform === 'darwin' ? (bundle ? realish(bundle) : null) : dirname(exePath)
  /**
   * Helm's home (home.ts): where every update goes and what reopens, whatever copy runs.
   * Hidden test runs and dev builds keep their own folder unless a test names the
   * install paths (HELM_INSTALL_PATHS): a test never touches the real /Applications.
   */
  const homeKnown = enabled && (o.hidden ? !!env.HELM_INSTALL_PATHS : o.app.isPackaged)
  const installPath = !homeKnown
    ? runningPath
    : process.platform === 'darwin'
      ? chooseHome(runningPath, homeCandidates(env), bundleVersion, canWriteDir)
      : (windowsInstallDir() ?? runningPath)
  const num = (v: string | undefined) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined)
  const base = {
    feedBase,
    publicKey,
    currentVersion: o.app.getVersion(),
    workDir,
    setState,
    log: note,
    retryMs: num(env.HELM_UPDATE_RETRY_MS),
    stallMs: num(env.HELM_UPDATE_STALL_MS)
  }
  let impl: MacUpdater | WinUpdater | null = null
  if (enabled && process.platform === 'darwin') impl = new MacUpdater({ ...base, exePath, home: installPath ?? exePath })
  else if (enabled && process.platform === 'win32') impl = new WinUpdater(base)

  /** "Restart to update" was pressed and passed its signature check. */
  let restartWanted = false
  /** An install failed last time: show why, and do not quietly try again this session. */
  let holdChecks = false
  let waitTimer: NodeJS.Timeout | null = null

  o.ipcMain.handle(IPC.updateGet, () => current)
  o.ipcMain.handle(IPC.updateInstall, async () => {
    await api.install()
  })
  o.ipcMain.handle(IPC.updateCheck, async (): Promise<UpdateCheck> => {
    holdChecks = false
    if (impl && current.state !== 'ready' && current.state !== 'downloading') {
      note('check: asked by hand (Check for updates / Try again)')
      let wake!: () => void
      const answered = new Promise<void>((resolve) => (wake = resolve))
      stateWaiters.add(wake)
      try {
        await Promise.race([api.checkNow(), answered])
      } finally {
        stateWaiters.delete(wake)
      }
    }
    return { ...current, enabled: !!impl, current: o.app.getVersion() }
  })
  o.ipcMain.handle(IPC.updateOpenDownload, () => o.openExternal(UPDATE_DOWNLOAD_PAGE))
  o.ipcMain.handle(IPC.updateRevealLog, () => o.revealFile(updateLog.path))

  if (impl) {
    const pending = readPending(workDir)
    const outcome = pending ? pendingOutcome(pending, o.app.getVersion(), Date.now()) : null
    const apply = process.platform === 'darwin' ? readApplyLog(workDir) : null
    if (pending) {
      const all = process.platform === 'darwin' ? readApplyLogAll(workDir) : null
      if (all) note(`apply log: ${all.replace(/\n/g, ' | ')}`)
    }
    if (pending && outcome === 'installed') {
      const samePlace = !pending.installPath || pending.installPath === runningPath
      note(`installed: ${pending.from} -> ${o.app.getVersion()}, relaunched from ${runningPath ?? exePath}${samePlace ? '' : ` (meant for ${pending.installPath})`}`)
      clearPending(workDir)
    } else if (pending && outcome === 'failed') {
      clearPending(workDir)
      holdChecks = true
      note(`install failed: meant to install ${pending.to} into ${pending.installPath ?? '?'}, this is ${o.app.getVersion()} from ${runningPath ?? exePath}`)
      setState({
        state: 'error',
        failure: 'install',
        version: pending.to,
        detail: `Tried to install ${pending.to} and this is still ${o.app.getVersion()}.${apply ? ` Installer said: ${apply}` : ' The installer left no reason.'}`
      })
    } else if (pending) {
      note(`start: an install of ${pending.to} was started ${Math.round((Date.now() - pending.at) / 1000)} s ago and may still be running`)
    }
  }

  const timers: NodeJS.Timeout[] = []
  if (impl) {
    note(`start: Tinihero ${o.app.getVersion()} from ${runningPath ?? exePath}, updates from ${feedBase}`)
    note(`home: running from ${runningPath ?? exePath}, home is ${installPath ?? '?'}${process.platform === 'darwin' && installPath ? ` (${bundleVersion(installPath) ?? 'not installed'})` : ''}, updates install into ${installPath ?? '?'}`)
    const first = Number(env.HELM_UPDATE_DELAY_MS ?? 10_000)
    const quietCheck = () => {
      if (!holdChecks) void api.checkNow()
    }
    timers.push(setTimeout(quietCheck, Number.isFinite(first) ? first : 10_000))
    const every = setInterval(quietCheck, CHECK_EVERY_MS)
    every.unref?.()
    timers.push(every)
  }

  const waitForTask = (): boolean => {
    if (!o.isBusy()) return false
    if (waitTimer) return true
    note('a task is running: the restart waits for it to finish')
    setState({ ...current, waiting: true })
    waitTimer = setInterval(() => {
      if (o.isBusy()) return
      if (waitTimer) clearInterval(waitTimer)
      waitTimer = null
      void api.install()
    }, 2_000)
    return true
  }

  const api: HelmUpdater = {
    checkNow: async () => {
      await impl?.check()
    },
    install: async () => {
      if (!impl || current.state !== 'ready') return false
      note(`Restart to update pressed (${current.version})`)
      if (waitForTask()) return true
      if (!(await impl.verifyForInstall())) return false
      // Reading the signature and unpacking can take long enough for a new task to start.
      if (waitForTask()) return true
      restartWanted = true
      note('quitting to install')
      o.app.quit()
      return true
    },
    state: () => current,
    stop: () => {
      impl?.stop()
      timers.forEach((t) => clearTimeout(t))
      if (waitTimer) clearInterval(waitTimer)
      waitTimer = null
    },
    planQuit: ({ busy, osEnding, headless }) => {
      if (!impl) return null
      if (current.state === 'downloading') {
        const p = impl.progress
        note(`quit while downloading ${current.version ?? ''}${p ? ` (${mb(p.received)} of ${mb(p.total)})` : ''}: it resumes on the next start`)
        return null
      }
      if (current.state !== 'ready') return null
      if (restartWanted) return 'restart'
      const plan = busy || osEnding || headless ? null : 'close'
      note(
        plan
          ? `quit with ${current.version} ready: installing it now (Tinihero closes, no reopen)`
          : `quit with ${current.version} ready but ${busy ? 'a task is running' : osEnding ? 'the Mac is shutting down' : 'this is a background run'}: not installing now, it stays ready`
      )
      return plan
    },
    prepareInstall: async (plan) => {
      if (!impl) return false
      // Restart already checked it, before Helm started to quit.
      return plan === 'restart' ? true : impl.verifyForInstall()
    },
    launchInstall: (plan, stopped) => {
      if (!impl) return false
      const to = current.version ?? ''
      note(`installing ${to} (${plan === 'restart' ? 'Restart to update' : 'closing Tinihero'}); ${stopped.length ? `had to force-stop: ${stopped.join('; ')}` : 'nothing else was running'}`)
      writePending(workDir, { from: o.app.getVersion(), to, at: Date.now(), ...(installPath ? { installPath } : {}) })
      const started = impl.launch(plan === 'restart' && relaunch)
      if (!started) {
        clearPending(workDir)
        note('install: the installer could not be started')
      }
      return started
    },
    note
  }
  return api
}
