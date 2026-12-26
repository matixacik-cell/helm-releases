/**
 * Built-in browser, main-process entry. Integration calls `startBrowser()` once
 * the main window exists.
 */
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow, IpcMain } from 'electron'
import { BROWSER_IPC, type BrowserState } from '../../shared/browser'
import { ControlServer, type BrowserCommandRunner } from './control-server'
import { browserBinDir, type BrowserAccess } from './engine-glue'
import { registerBrowserIpc } from './ipc'
import { BrowserManager } from './manager'
import { Annotator, registerAnnotateIpc } from './annotate'

export * from '../../shared/browser'
export * from './engine-glue'
export { BrowserManager, BROWSER_PARTITION } from './manager'
export { ControlServer } from './control-server'

export interface StartBrowserOptions {
  window: BrowserWindow
  ipcMain: IpcMain
  /** app.getAppPath() */
  appPath: string
  /** process.execPath (Electron runs the tools as Node via ELECTRON_RUN_AS_NODE). */
  nodePath: string
  /** Shots/tests only. */
  offscreen?: boolean
  offscreenScale?: number
  muted?: boolean
  partition?: string
  /** The AI started using a chat's browser (e.g. open the panel if that chat is on screen). */
  onAiActivity?: (chatId: string) => void
  /** Annotate: where element crops are saved (<dir>/<chatId>/annotation-*.png). */
  attachmentsDir?: string
  /** "Control your Chrome" (src/main/chrome): while `active`, the AI's browser commands go to the user's Chrome. */
  chrome?: { active: () => boolean; runner: BrowserCommandRunner }
}

export interface HelmBrowser {
  manager: BrowserManager
  annotator: Annotator
  /** Hand to browserEnv(access, chatId) / claudeMcpConfig(access.binDir) when spawning an engine. */
  access: BrowserAccess
  stop(): Promise<void>
}

export async function startBrowser(opts: StartBrowserOptions): Promise<HelmBrowser> {
  const { window } = opts
  const manager = new BrowserManager({
    window,
    emit: (state: BrowserState) => {
      if (!window.isDestroyed()) window.webContents.send(BROWSER_IPC.event, state)
    },
    onAiActivity: opts.onAiActivity,
    offscreen: opts.offscreen,
    ...(opts.offscreenScale ? { offscreenScale: opts.offscreenScale } : {}),
    muted: opts.muted,
    partition: opts.partition
  })
  const unregister = registerBrowserIpc(opts.ipcMain, manager)
  const annotator = new Annotator({
    webContentsFor: (chatId) => manager.webContentsFor(chatId),
    attachmentsDir: opts.attachmentsDir ?? join(tmpdir(), 'helm-attachments'),
    emit: (a) => {
      if (!window.isDestroyed()) window.webContents.send(BROWSER_IPC.annotation, a)
    },
    onChange: (chatId, on, forAi) => {
      if (!window.isDestroyed()) window.webContents.send(BROWSER_IPC.annotateState, { chatId, on, forAi })
    }
  })
  // Annotate swallows every click on the page: Helm closes it before the AI clicks, types or presses a key.
  manager.setAnnotateCloser((chatId) => annotator.closeForAi(chatId))
  const unregisterAnnotate = registerAnnotateIpc(opts.ipcMain, annotator)
  // One control API for every brain; the switch in Settings > Browser picks the user's Chrome or the panel.
  const chrome = opts.chrome
  const runner: BrowserCommandRunner = chrome
    ? {
        run: (chatId, command) => (chrome.active() ? chrome.runner.run(chatId, command) : manager.run(chatId, command)),
        extra: (chatId, name, args) => (chrome.active() ? (chrome.runner.extra?.(chatId, name, args) ?? null) : null)
      }
    : manager
  const server = new ControlServer(runner)
  const info = await server.start()
  return {
    manager,
    annotator,
    access: { url: info.url, token: info.token, binDir: browserBinDir(opts.appPath), nodePath: opts.nodePath, ...(info.socket ? { socket: info.socket } : {}) },
    stop: async () => {
      unregister()
      unregisterAnnotate()
      await server.stop()
      manager.disposeAll()
    }
  }
}
