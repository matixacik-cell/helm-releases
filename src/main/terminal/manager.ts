/**
 * Real shells for the Terminal panel, through node-pty (prebuilt N-API binaries for
 * Mac arm64/x64 and Windows x64/arm64, so no rebuild per Electron version).
 * Output is batched (one IPC message per ~8 ms) and the last 256 KB is kept so the
 * panel can redraw after a reload. killAll() on quit: no orphan shells.
 * Electron-free; node-pty is loaded lazily so a missing native module only breaks
 * the terminal, never the app.
 */
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, win32 } from 'node:path'
import type { IPty, IWindowsPtyForkOptions } from 'node-pty'
import type { ShellId, ShellOption, TerminalCreateRequest, TerminalInfo } from '../../shared/terminal'
import { findGitBash } from '../platform'

type PtyModule = typeof import('node-pty')

const KEEP = 256 * 1024
/** The buffer may overshoot by this much, so a flood of output trims it once per this many characters, not per chunk. */
const KEEP_SLACK = 128 * 1024
const FLUSH_MS = 8
/** Windows' terminal layer asks once, at the start, what terminal it talks to, and holds the shell back up to 3 s for the answer. */
const WHO_ARE_YOU = '\x1b[c'
const XTERM = '\x1b[?1;2c'

export interface TerminalManagerOptions {
  onData: (id: string, data: string) => void
  onExit: (id: string, exitCode: number) => void
  /** Test seam / lazy loader. */
  loadPty?: () => PtyModule
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

interface Session {
  info: TerminalInfo
  pty: IPty
  buf: string
  pending: string
  timer: NodeJS.Timeout | null
}

/** Env vars that never reach the user's shell: Helm's own secrets, test knobs and Electron flags. */
export function terminalEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined) continue
    if (/^(ELECTRON_|HELM_|DEEPSEEK_GATE_|ANTHROPIC_|CLAUDECODE|CLAUDE_CODE_)/.test(k)) continue
    if (/^(npm_|NODE_OPTIONS$|VSCODE_|__CF)/.test(k)) continue
    env[k] = v
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'Helm'
  env.LANG ??= 'en_US.UTF-8'
  return env
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/** The shells this computer has. Mac: the user's login shell (zsh) first; Windows: PowerShell first. */
export function availableShells(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): ShellOption[] {
  if (platform === 'win32') {
    const out: ShellOption[] = []
    const sysRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows'
    const pf = [env.ProgramFiles, env.ProgramW6432, 'C:\\Program Files'].filter(Boolean) as string[]
    const pwsh = pf.map((p) => win32.join(p, 'PowerShell', '7', 'pwsh.exe')).find(isFile)
    const winPs = win32.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    out.push({ id: 'powershell', label: 'PowerShell', path: pwsh ?? (isFile(winPs) ? winPs : 'powershell.exe'), default: true })
    const gitBash = findGitBash(env)
    if (gitBash) out.push({ id: 'gitbash', label: 'Git Bash', path: gitBash })
    out.push({ id: 'cmd', label: 'Command Prompt', path: env.ComSpec || win32.join(sysRoot, 'System32', 'cmd.exe') })
    return out
  }
  const login = env.SHELL && existsSync(env.SHELL) ? env.SHELL : existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash'
  const out: ShellOption[] = []
  const isBash = /bash$/.test(login)
  out.push({ id: isBash ? 'bash' : 'zsh', label: isBash ? 'bash' : login.split('/').pop() || 'zsh', path: login, default: true })
  if (!isBash && existsSync('/bin/bash')) out.push({ id: 'bash', label: 'bash', path: '/bin/bash' })
  if (isBash && existsSync('/bin/zsh')) out.push({ id: 'zsh', label: 'zsh', path: '/bin/zsh' })
  return out
}

/** Login + interactive, so the user's PATH, aliases and prompt are all there. */
export function shellArgs(id: ShellId): string[] {
  switch (id) {
    case 'zsh':
    case 'bash':
      return ['-l']
    case 'gitbash':
      return ['--login', '-i']
    case 'powershell':
      return ['-NoLogo']
    default:
      return []
  }
}

/**
 * Windows: the terminal layer that comes with node-pty (conpty.dll + OpenConsole.exe), not the one built into Windows.
 * The built-in one keeps a program's request for the mouse to itself, so its clicks never arrive.
 */
function spawnOnWindows(pty: PtyModule, file: string, args: string[], opts: IWindowsPtyForkOptions): IPty {
  try {
    return pty.spawn(file, args, { ...opts, useConpty: true, useConptyDll: true })
  } catch (err) {
    // Its files are gone (a virus scanner took them): a terminal without the mouse beats no terminal.
    console.error(`[terminal] Tinihero's own terminal layer did not start, using the one in Windows: ${err instanceof Error ? err.message : String(err)}`)
    return pty.spawn(file, args, { ...opts, useConpty: true })
  }
}

/** node-pty 1.1.0 keeps one reader thread per shell for good when it runs on its own layer. */
function endReader(pty: IPty): void {
  ;(pty as unknown as { _agent?: { _conoutSocketWorker?: { dispose?: () => void } } })._agent?._conoutSocketWorker?.dispose?.()
}

function usableDir(dir: string | undefined): string {
  try {
    if (dir && statSync(dir).isDirectory()) return dir
  } catch {
    // fall through
  }
  return homedir()
}

export class TerminalManager {
  private readonly sessions = new Map<string, Session>()
  private pty: PtyModule | null = null
  private next = 1
  /** Windows: shells whose end node-pty has not reported yet, the closed ones too. */
  private readonly unreported = new Set<IPty>()
  private onReported: (() => void) | null = null

  constructor(private readonly opts: TerminalManagerOptions) {}

  private load(): PtyModule {
    if (this.pty) return this.pty
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    this.pty = this.opts.loadPty ? this.opts.loadPty() : (require('node-pty') as PtyModule)
    return this.pty
  }

  shells(): ShellOption[] {
    return availableShells(this.opts.env ?? process.env, this.opts.platform ?? process.platform)
  }

  create(req: TerminalCreateRequest): TerminalInfo {
    const shells = this.shells()
    const shell = shells.find((s) => s.id === req.shell) ?? shells.find((s) => s.default) ?? shells[0]
    if (!shell) throw new Error('No shell found on this computer')
    const cwd = usableDir(req.cwd)
    const cols = Math.max(2, Math.min(1000, Math.floor(req.cols) || 80))
    const rows = Math.max(1, Math.min(500, Math.floor(req.rows) || 24))
    const win = (this.opts.platform ?? process.platform) === 'win32'
    const options = {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: terminalEnv(this.opts.env ?? process.env)
    }
    const pty = win ? spawnOnWindows(this.load(), shell.path, shellArgs(shell.id), options) : this.load().spawn(shell.path, shellArgs(shell.id), options)
    const id = `t${this.next++}`
    const info: TerminalInfo = { id, title: shell.label, shell: shell.id, cwd, pid: pty.pid }
    const s: Session = { info, pty, buf: '', pending: '', timer: null }
    this.sessions.set(id, s)
    if (win) this.unreported.add(pty)
    let asked = !win
    pty.onData((d) => {
      // Answered here, so a shell starts at once even while the window is busy, and never again from the kept output.
      if (!asked && d.includes(WHO_ARE_YOU)) {
        asked = true
        pty.write(XTERM)
        d = d.replace(WHO_ARE_YOU, '')
      }
      s.buf += d
      if (s.buf.length > KEEP + KEEP_SLACK) s.buf = s.buf.slice(s.buf.length - KEEP)
      s.pending += d
      s.timer ??= setTimeout(() => this.flush(s), FLUSH_MS)
    })
    pty.onExit(({ exitCode }) => {
      if (win) endReader(pty)
      this.unreported.delete(pty)
      if (!this.unreported.size) this.onReported?.()
      this.flush(s)
      this.sessions.delete(id)
      this.opts.onExit(id, exitCode)
    })
    return info
  }

  private flush(s: Session): void {
    if (s.timer) clearTimeout(s.timer)
    s.timer = null
    if (!s.pending) return
    const data = s.pending
    s.pending = ''
    this.opts.onData(s.info.id, data)
  }

  write(id: string, data: string): void {
    this.sessions.get(id)?.pty.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const s = this.sessions.get(id)
    if (!s || !(cols > 1) || !(rows > 0)) return
    try {
      s.pty.resize(Math.min(1000, Math.floor(cols)), Math.min(500, Math.floor(rows)))
    } catch {
      // the shell just exited
    }
  }

  replay(id: string): string {
    const buf = this.sessions.get(id)?.buf ?? ''
    return buf.length > KEEP ? buf.slice(buf.length - KEEP) : buf
  }

  list(): TerminalInfo[] {
    return [...this.sessions.values()].map((s) => s.info)
  }

  pids(): number[] {
    return [...this.sessions.values()].map((s) => s.info.pid)
  }

  kill(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    this.sessions.delete(id)
    if (s.timer) clearTimeout(s.timer)
    try {
      s.pty.kill()
    } catch {
      // already gone
    }
    // A shell that ignores SIGHUP (or a busy child) still goes.
    if ((this.opts.platform ?? process.platform) !== 'win32') {
      const pid = s.info.pid
      setTimeout(() => {
        try {
          process.kill(pid, 0)
          process.kill(pid, 'SIGKILL')
        } catch {
          // gone
        }
      }, 1500).unref?.()
    }
  }

  /** Windows, after killAll: is there still a shell whose end has to be reported? */
  get ending(): boolean {
    return this.unreported.size > 0
  }

  /**
   * Resolves when every shell's end is reported, or after `ms`. node-pty reports it from a thread of its own; a Helm
   * that is already shutting down at that moment crashes instead of quitting.
   */
  whenEnded(ms: number): Promise<void> {
    if (!this.unreported.size) return Promise.resolve()
    return new Promise((done) => {
      const timer = setTimeout(done, ms)
      this.onReported = () => {
        clearTimeout(timer)
        done()
      }
    })
  }

  /** Quit: every shell goes, now. */
  killAll(): void {
    for (const id of [...this.sessions.keys()]) this.kill(id)
  }
}

/** Where a packaged app keeps node-pty's native files (outside the asar). Used by the after-pack check. */
export function unpackedPtyDir(resources: string): string {
  return join(resources, 'app.asar.unpacked', 'node_modules', 'node-pty')
}
