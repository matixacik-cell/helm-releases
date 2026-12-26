/** The speech helper over JSON lines (Tinihero Dictation.app, or scripts/lib/fake-dictation.mjs in tests). Started on demand. */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface HelperCommand {
  command: string
  args: string[]
  env: Record<string, string>
}

/** A Windows program cannot start without these (the DLL loader needs SystemRoot); the rest is what the C runtime reads. */
const WIN_ENV = ['SystemRoot', 'SYSTEMROOT', 'SystemDrive', 'windir', 'ProgramData', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'HELM_DICTATION_CPU', 'HELM_DICTATION_THREADS', 'HELM_DICTATION_CONSENT_KEY']

export function dictationCommand(o: { env: NodeJS.ProcessEnv; packaged: boolean; resourcesPath: string; appPath: string; nodeRunner: string; platform?: NodeJS.Platform }): HelperCommand | null {
  const base: Record<string, string> = {}
  const win = (o.platform ?? process.platform) === 'win32'
  for (const k of ['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'PATH', ...(win ? WIN_ENV : [])]) if (o.env[k]) base[k] = o.env[k]!
  const forced = o.env.HELM_DICTATION_HELPER?.trim()
  if (forced) {
    for (const k of Object.keys(o.env)) if (k.startsWith('HELM_DICTATION_FAKE_')) base[k] = o.env[k]!
    if (/\.(m?js)$/.test(forced)) return { command: o.nodeRunner, args: [forced], env: { ...base, ELECTRON_RUN_AS_NODE: '1' } }
    return { command: forced, args: [], env: base }
  }
  if (win) {
    const file = o.packaged ? join(o.resourcesPath, 'dictation', WIN_EXE) : join(o.appPath.replace(/app\.asar(\.unpacked)?$/, ''), 'build', 'dictation-win', WIN_EXE)
    return existsSync(file) ? { command: file, args: [], env: base } : null
  }
  if ((o.platform ?? process.platform) !== 'darwin') return null
  const exe = ['Tinihero Dictation.app', 'Contents', 'MacOS', 'tinihero-dictation']
  const built = join('build', 'dictation')
  const file = o.packaged ? join(o.resourcesPath, ...exe) : join(o.appPath.replace(/app\.asar(\.unpacked)?$/, ''), built, ...exe)
  return existsSync(file) ? { command: file, args: [], env: base } : null
}

const WIN_EXE = 'helm-dictation.exe'

/** Windows: the smart pass's model runner (a second process, so it loads only when it is wanted). */
export function smartCommand(o: { env: NodeJS.ProcessEnv; packaged: boolean; resourcesPath: string; appPath: string; platform?: NodeJS.Platform }): HelperCommand | null {
  if ((o.platform ?? process.platform) !== 'win32') return null
  const file = o.packaged ? join(o.resourcesPath, 'dictation', 'helm-smart.exe') : join(o.appPath.replace(/app\.asar(\.unpacked)?$/, ''), 'build', 'dictation-win', 'helm-smart.exe')
  if (!existsSync(file)) return null
  const env: Record<string, string> = {}
  for (const k of WIN_ENV) if (o.env[k]) env[k] = o.env[k]!
  return { command: file, args: [], env }
}

export type HelperEvent = { event: string; [k: string]: unknown }
export class HelperFailure extends Error {}

interface Pending {
  resolve: (v: Record<string, unknown>) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class DictationHelper {
  private child: ChildProcess | null = null
  private buf = ''
  private id = 1
  private readonly pending = new Map<number, Pending>()
  onEvent: (e: HelperEvent) => void = () => undefined

  constructor(private readonly cmd: () => HelperCommand | null) {}

  get available(): boolean {
    return this.cmd() !== null
  }

  private ensure(): ChildProcess {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child
    const c = this.cmd()
    if (!c) throw new HelperFailure('unavailable')
    const child = spawn(c.command, c.args, { env: c.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    this.child = child
    this.buf = ''
    child.stdout!.setEncoding('utf8').on('data', (d: string) => this.onData(d))
    child.on('error', () => this.failAll('failed'))
    child.on('exit', () => {
      if (this.child === child) this.child = null
      this.failAll('failed')
    })
    child.stdin!.on('error', () => undefined)
    return child
  }

  private onData(d: string): void {
    this.buf += d
    for (let i; (i = this.buf.indexOf('\n')) >= 0; ) {
      const line = this.buf.slice(0, i).trim()
      this.buf = this.buf.slice(i + 1)
      if (!line) continue
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (typeof msg.event === 'string') {
        this.onEvent(msg as HelperEvent)
        continue
      }
      const id = typeof msg.id === 'number' ? msg.id : -1
      const p = this.pending.get(id)
      if (!p) continue
      this.pending.delete(id)
      clearTimeout(p.timer)
      if (msg.ok === true) p.resolve({ ...((msg.result as Record<string, unknown>) ?? {}) })
      else p.reject(new HelperFailure(String(msg.error ?? 'failed')))
    }
  }

  private failAll(code: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new HelperFailure(code))
      this.pending.delete(id)
    }
  }

  call<T = Record<string, unknown>>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    let child: ChildProcess
    try {
      child = this.ensure()
    } catch (err) {
      return Promise.reject(err)
    }
    const id = this.id++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new HelperFailure('failed'))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: Record<string, unknown>) => void, reject, timer })
      child.stdin!.write(`${JSON.stringify({ id, cmd, ...args })}\n`)
    })
  }

  async stop(): Promise<void> {
    const c = this.child
    this.child = null
    if (!c || c.exitCode !== null) return
    c.stdin!.end()
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        c.kill('SIGKILL')
        resolve()
      }, 1200)
      c.once('exit', () => {
        clearTimeout(t)
        resolve()
      })
    })
  }
}
