/**
 * Automations, wired into Electron: IPC (`helm:automations:*`), the OS scheduler
 * for this platform, the wake control and the service. See service.ts.
 *
 * OS scheduler mode (`HELM_AUTOMATIONS_OS`): 'on' = real LaunchAgents / tasks
 * (default for the installed app), 'dry' = Mac plist files only, into
 * HELM_LAUNCH_AGENTS_DIR, never launchctl (tests), 'off' = Helm's own timer only
 * (dev builds, tests by default). Tests never touch the user's ~/Library or run pmset.
 */
import { spawn } from 'node:child_process'
import type { IpcMain } from 'electron'
import { AUTOMATIONS_IPC } from '@shared/automations'
import type { NotifyRequest } from '@shared/ipc'
import { AutomationService, type AutomationDeps, type RunChats } from './service'
import { AutomationStore } from './store'
import { launchdScheduler, taskScheduler, type OsScheduler, type Runner } from './os'
import { macWake, windowsWake, type WakeControl } from './wake'

export { AutomationService } from './service'

/** Run a program quietly (no window on Windows); never throws. */
export const runProgram: Runner = (command, args, opts = {}) =>
  new Promise((resolve) => {
    try {
      const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()))
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
      child.on('error', (err) => resolve({ code: 1, stdout, stderr: stderr || err.message }))
      child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
      child.stdin.end(opts.input ?? '')
    } catch (err) {
      resolve({ code: 1, stdout: '', stderr: err instanceof Error ? err.message : String(err) })
    }
  })

export interface StartAutomationsOptions {
  ipcMain: IpcMain
  chats: RunChats
  dataDir: string
  reserveFolder(title: string): string
  push(channel: string, payload: unknown): void
  notify(req: NotifyRequest): void
  notificationsOn(): boolean
  /** Helm's executable (the OS starts it with --run-automation). */
  exe: string
  /** The installed app (not dev) and not a test/shots run. */
  installed: boolean
  /** Hidden test run: never pmset, never real OS entries unless asked. */
  test: boolean
  onIdle?(): void
  env?: Record<string, string | undefined>
  /** A dot's schedule fired (dots/service.ts runs the turn in the dot's chat). */
  runDot?: AutomationDeps['runDot']
}

export function pickOsScheduler(o: { platform: string; mode: string; exe: string; launchAgentsDir?: string | undefined; taskPath?: string | undefined; run: Runner }): OsScheduler | undefined {
  if (o.mode === 'off') return undefined
  if (o.platform === 'darwin') {
    if (o.mode === 'dry') return o.launchAgentsDir ? launchdScheduler({ dir: o.launchAgentsDir, exe: o.exe }) : undefined
    return launchdScheduler({ exe: o.exe, run: o.run, ...(o.launchAgentsDir ? { dir: o.launchAgentsDir } : {}) })
  }
  if (o.platform === 'win32' && o.mode === 'on') return taskScheduler({ exe: o.exe, run: o.run, ...(o.taskPath ? { taskPath: o.taskPath } : {}) })
  return undefined
}

export function startAutomations(o: StartAutomationsOptions): AutomationService {
  const env = o.env ?? process.env
  const mode = env.HELM_AUTOMATIONS_OS ?? (o.installed ? 'on' : 'off')
  const os = pickOsScheduler({ platform: process.platform, mode, exe: o.exe, launchAgentsDir: env.HELM_LAUNCH_AGENTS_DIR, taskPath: env.HELM_TASK_PATH, run: runProgram })
  let wake: WakeControl | undefined
  if (process.platform === 'darwin') wake = macWake(o.test ? null : runProgram)
  else if (process.platform === 'win32') wake = windowsWake(runProgram)
  const timeout = Number(env.HELM_AUTOMATION_TIMEOUT_MS)
  const service = new AutomationService({
    store: new AutomationStore(o.dataDir),
    chats: o.chats,
    reserveFolder: o.reserveFolder,
    push: o.push,
    notify: o.notify,
    notificationsOn: o.notificationsOn,
    ...(os ? { os } : {}),
    ...(wake ? { wake } : {}),
    platform: process.platform,
    ...(Number.isFinite(timeout) && timeout > 0 ? { runTimeoutMs: timeout } : {}),
    ...(o.onIdle ? { onIdle: o.onIdle } : {}),
    ...(o.runDot ? { runDot: o.runDot } : {})
  })
  const I = AUTOMATIONS_IPC
  o.ipcMain.handle(I.list, () => service.state())
  o.ipcMain.handle(I.save, (_e, input: unknown) => service.save(input))
  o.ipcMain.handle(I.remove, (_e, id: string) => service.remove(String(id)))
  o.ipcMain.handle(I.setEnabled, (_e, r: { id: string; enabled: boolean }) => service.setEnabled(String(r?.id), r?.enabled === true))
  o.ipcMain.handle(I.runNow, (_e, id: string) => service.runNow(String(id)))
  o.ipcMain.handle(I.stopRun, (_e, runId: string) => service.stopRun(String(runId)))
  o.ipcMain.handle(I.repair, () => service.repair())
  o.ipcMain.handle(I.setWake, (_e, enabled: boolean) => service.setWake(enabled === true))
  o.ipcMain.handle(I.dismiss, (_e, runId: string) => service.dismiss(String(runId)))
  o.ipcMain.on(I.hello, (_e, known: unknown) => service.hello(Array.isArray(known) ? known.filter((x): x is string => typeof x === 'string') : []))
  return service
}
