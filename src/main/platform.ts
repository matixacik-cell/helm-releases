/**
 * Everything that differs between macOS and Windows for the engines: where the
 * Claude Code CLI, Git Bash and Pi live, the PATH a child gets, and how a
 * child and everything it started are stopped. Electron-free (unit-tested with
 * fake file systems), so main, engines and tests can share it.
 */
import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, posix, win32 } from 'node:path'
import { EDITION } from '@shared/edition'

/** Path rules of a platform (Windows paths stay right even when tested on a Mac). */
const pathOf = (platform: Platform) => (platform === 'win32' ? win32 : posix)

export type Platform = 'darwin' | 'win32' | 'linux'
export const PLATFORM: Platform = (process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux') as Platform
export const IS_WIN = PLATFORM === 'win32'

type Env = Record<string, string | undefined>

/** Case-insensitive env read (Windows has `Path`, `USERPROFILE`, ...). */
export function envGet(env: Env, key: string): string | undefined {
  if (env[key] !== undefined) return env[key]
  const lower = key.toLowerCase()
  for (const k of Object.keys(env)) if (k.toLowerCase() === lower) return env[k]
  return undefined
}

export interface FsProbe {
  isFile(path: string): boolean
  read(path: string): string | undefined
}

export const realFs: FsProbe = {
  isFile(path) {
    try {
      if (!statSync(path).isFile()) return false
      if (!IS_WIN) accessSync(path, constants.X_OK)
      return true
    } catch {
      return false
    }
  },
  read(path) {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return undefined
    }
  }
}

/**
 * How to run a found program. `kind: 'exe'` = run `path` directly; `kind: 'node'`
 * = a JavaScript entry that Helm runs with its own Electron as Node
 * (ELECTRON_RUN_AS_NODE=1), so a friend without Node can still use it.
 */
export interface Launcher {
  kind: 'exe' | 'node'
  path: string
}

/** Command + args for a launcher (node launchers run on `nodePath`). */
export function launchCommand(l: Launcher, args: readonly string[], nodePath: string): { command: string; args: string[]; env: Record<string, string> } {
  if (l.kind === 'node') return { command: nodePath, args: [l.path, ...args], env: { ELECTRON_RUN_AS_NODE: '1' } }
  return { command: l.path, args: [...args], env: {} }
}

/**
 * The binary Helm runs its Node-mode children on (Pi, the browser tools).
 * On macOS the main app binary started with ELECTRON_RUN_AS_NODE still registers
 * as a foreground app, so every child got a blank "exec" Dock icon. The app's own
 * background helper (`Contents/Frameworks/<Name> Helper.app`, LSUIElement) runs
 * Node just the same without one. Elsewhere, or when no helper is there: execPath.
 */
export function nodeRunnerPath(execPath: string, platform: Platform = PLATFORM, fs: FsProbe = realFs): string {
  if (platform !== 'darwin') return execPath
  const m = /^(.*\.app)\/Contents\/MacOS\/([^/]+)$/.exec(execPath)
  if (!m) return execPath
  const [, app, name] = m
  // The packager names the helpers after the product, which is not always the program's own file name.
  for (const n of [name, EDITION.name]) {
    const helper = `${app}/Contents/Frameworks/${n} Helper.app/Contents/MacOS/${n} Helper`
    if (fs.isFile(helper)) return helper
  }
  return execPath
}

/* ------------------------------------------------------------------ Claude */

/** Where the npm global prefix puts packages (the default prefix; a custom one is found via PATH). */
function npmGlobalRoots(env: Env, platform: Platform): string[] {
  const { join } = pathOf(platform)
  const roots: string[] = []
  if (platform === 'win32') {
    const appData = envGet(env, 'APPDATA')
    if (appData) roots.push(join(appData, 'npm', 'node_modules'))
  } else {
    roots.push('/opt/homebrew/lib/node_modules', '/usr/local/lib/node_modules')
    const home = envGet(env, 'HOME') || homedir()
    roots.push(join(home, '.npm-global', 'lib', 'node_modules'))
  }
  return roots
}

/**
 * The npm package `@anthropic-ai/claude-code`: a native binary in newer versions
 * (bin/claude[.exe]), a cli.js in older ones. Returns how to run it.
 */
export function claudeFromNpmPackage(pkgDir: string, platform: Platform, fs: FsProbe = realFs): Launcher | null {
  const { join } = pathOf(platform)
  const pj = fs.read(join(pkgDir, 'package.json'))
  if (!pj) return null
  let bin: unknown
  try {
    bin = (JSON.parse(pj) as { bin?: unknown }).bin
  } catch {
    return null
  }
  const rel = typeof bin === 'string' ? bin : bin && typeof bin === 'object' ? (bin as Record<string, string>).claude : undefined
  const candidates: string[] = []
  if (platform === 'win32') candidates.push(join(pkgDir, 'bin', 'claude.exe'))
  if (rel) candidates.push(join(pkgDir, rel))
  candidates.push(join(pkgDir, 'cli.js'))
  for (const c of candidates) {
    if (!fs.isFile(c)) continue
    if (/\.(c|m)?js$/i.test(c)) return { kind: 'node', path: c }
    if (platform === 'win32' && !/\.exe$/i.test(c)) continue
    return { kind: 'exe', path: c }
  }
  return null
}

/**
 * Find the official Claude Code CLI.
 * Mac: HELM_CLAUDE_PATH, /opt/homebrew/bin/claude, ~/.local/bin/claude, /usr/local/bin/claude, npm global.
 * Windows: HELM_CLAUDE_PATH, %USERPROFILE%\.local\bin\claude.exe (native installer),
 *          npm global (%APPDATA%\npm\node_modules\@anthropic-ai\claude-code), then PATH.
 * Last on both: the copy "Log in with Claude" got (`ownDir`), so the user's own, which updates itself, always wins.
 */
export function findClaude(env: Env = process.env, platform: Platform = PLATFORM, fs: FsProbe = realFs, ownDir?: string): Launcher | null {
  const forced = envGet(env, 'HELM_CLAUDE_PATH')
  if (forced) return /\.(c|m)?js$/i.test(forced) ? { kind: 'node', path: forced } : { kind: 'exe', path: forced }
  const { join } = pathOf(platform)
  const home = (platform === 'win32' ? envGet(env, 'USERPROFILE') : envGet(env, 'HOME')) || homedir()
  const direct =
    platform === 'win32'
      ? [join(home, '.local', 'bin', 'claude.exe')]
      : ['/opt/homebrew/bin/claude', join(home, '.local', 'bin', 'claude'), '/usr/local/bin/claude', join(home, '.claude', 'local', 'claude')]
  for (const p of direct) if (fs.isFile(p)) return { kind: 'exe', path: p }
  for (const root of npmGlobalRoots(env, platform)) {
    const l = claudeFromNpmPackage(join(root, '@anthropic-ai', 'claude-code'), platform, fs)
    if (l) return l
  }
  // A claude on PATH (Windows: claude.exe; claude.cmd shims point into an npm prefix).
  for (const dir of (envGet(env, 'PATH') ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
    if (platform === 'win32') {
      if (fs.isFile(join(dir, 'claude.exe'))) return { kind: 'exe', path: join(dir, 'claude.exe') }
      if (fs.isFile(join(dir, 'claude.cmd'))) {
        const l = claudeFromNpmPackage(join(dir, 'node_modules', '@anthropic-ai', 'claude-code'), platform, fs)
        if (l) return l
      }
    } else if (fs.isFile(join(dir, 'claude'))) {
      return { kind: 'exe', path: join(dir, 'claude') }
    }
  }
  const own = ownDir && join(ownDir, platform === 'win32' ? 'claude.exe' : 'claude')
  if (own && fs.isFile(own)) return { kind: 'exe', path: own }
  return null
}

/* ----------------------------------------------------------------- Git Bash */

/**
 * Windows only: Git for Windows' bash.exe. Claude Code needs it on Windows
 * (CLAUDE_CODE_GIT_BASH_PATH) and Pi's bash tool uses it.
 */
export function findGitBash(env: Env = process.env, fs: FsProbe = realFs): string | null {
  const { join, dirname } = win32
  const forced = envGet(env, 'CLAUDE_CODE_GIT_BASH_PATH')
  if (forced && fs.isFile(forced)) return forced
  const roots = [envGet(env, 'ProgramFiles'), envGet(env, 'ProgramW6432'), envGet(env, 'ProgramFiles(x86)'), 'C:\\Program Files']
  const local = envGet(env, 'LOCALAPPDATA')
  const cands: string[] = []
  for (const r of roots) if (r) cands.push(join(r, 'Git', 'bin', 'bash.exe'))
  if (local) cands.push(join(local, 'Programs', 'Git', 'bin', 'bash.exe'))
  // git.exe on PATH (…\Git\cmd\git.exe) -> …\Git\bin\bash.exe
  for (const dir of (envGet(env, 'PATH') ?? '').split(';').filter(Boolean)) {
    if (fs.isFile(join(dir, 'git.exe'))) cands.push(join(dirname(dir), 'bin', 'bash.exe'))
  }
  for (const c of cands) if (fs.isFile(c)) return c
  return null
}

/* ---------------------------------------------------------------------- Pi */

/**
 * Pi, the engine for every API-key brain. Helm ships its own copy (staged by
 * scripts/stage-pi.mjs into resources/pi) and runs it with Electron as Node.
 * Order: packaged resources/pi -> dev build/pi -> dev node_modules -> /opt/homebrew/bin/pi.
 */
export function findPi(opts: { resourcesPath?: string; appPath?: string; env?: Env }, fs: FsProbe = realFs): Launcher | null {
  const env = opts.env ?? process.env
  const forced = envGet(env, 'HELM_PI_PATH')
  if (forced) return /\.(c|m)?js$/i.test(forced) ? { kind: 'node', path: forced } : { kind: 'exe', path: forced }
  const rel = join('dist', 'bundle', 'cli.js')
  const cands: string[] = []
  if (opts.resourcesPath) cands.push(join(opts.resourcesPath, 'pi', rel))
  if (opts.appPath) {
    cands.push(join(opts.appPath, 'build', 'pi', rel))
    cands.push(join(opts.appPath, 'node_modules', '@earendil-works', 'pi-coding-agent', rel))
  }
  for (const c of cands) if (fs.isFile(c)) return { kind: 'node', path: c }
  if (PLATFORM === 'darwin' && fs.isFile('/opt/homebrew/bin/pi')) return { kind: 'exe', path: '/opt/homebrew/bin/pi' }
  return null
}

/* -------------------------------------------------------------------- PATH */

/**
 * The PATH an engine child gets. Mac: Homebrew + system (what the engines were
 * verified with). Windows: the user's own PATH (git, node, VS Code...) plus
 * Git's folders so bash and git always resolve.
 */
export function childPath(env: Env = process.env, platform: Platform = PLATFORM, gitBash?: string | null): string {
  if (platform !== 'win32') return '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
  const parts = (envGet(env, 'PATH') ?? '').split(';').filter(Boolean)
  const { join, dirname } = win32
  if (gitBash) {
    const gitRoot = dirname(dirname(gitBash))
    for (const p of [join(gitRoot, 'cmd'), join(gitRoot, 'usr', 'bin')]) if (!parts.some((x) => x.toLowerCase() === p.toLowerCase())) parts.push(p)
  }
  return parts.join(';')
}

/** Prepend a folder to a PATH value (platform delimiter), without duplicates. */
export function prependPath(path: string | undefined, dir: string, platform: Platform = PLATFORM): string {
  const sep = platform === 'win32' ? ';' : ':'
  const rest = (path ?? '').split(sep).filter((p) => p && p !== dir)
  return [dir, ...rest].join(sep)
}

/** Append a folder to a PATH value: anything already on PATH wins over it. */
export function appendPath(path: string | undefined, dir: string, platform: Platform = PLATFORM): string {
  const sep = platform === 'win32' ? ';' : ':'
  return [...(path ?? '').split(sep).filter((p) => p && p !== dir), dir].join(sep)
}

/**
 * Basic variables a child must inherit on this platform. Windows programs
 * (Node, git, Claude Code) break without SystemRoot, TEMP, APPDATA and friends.
 */
export const WINDOWS_BASE_VARS = [
  'SystemRoot',
  'SystemDrive',
  'windir',
  'COMSPEC',
  'PATHEXT',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'USERNAME',
  'USERDOMAIN',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'CommonProgramFiles',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS'
] as const

export function windowsBaseEnv(source: Env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of WINDOWS_BASE_VARS) {
    const v = envGet(source, k)
    if (v) out[k] = v
  }
  return out
}

/* --------------------------------------------------------------- processes */

/**
 * Spawn options that work on both: Mac puts the child in its own process group
 * (so a hard stop takes its commands too); Windows must NOT detach (that opens a
 * console window) and hides any console.
 */
export function spawnGroupOptions(): { detached: boolean; windowsHide: boolean } {
  return { detached: !IS_WIN, windowsHide: true }
}

/** Stop a child and everything it started. Windows: taskkill /T (tree); Mac: the process group. */
export function killTree(pid: number | undefined, signal: NodeJS.Signals, fallback: () => void): void {
  if (pid === undefined) return fallback()
  if (IS_WIN) {
    try {
      const args = ['/PID', String(pid), '/T']
      if (signal === 'SIGKILL') args.push('/F')
      const k = spawn('taskkill', args, { windowsHide: true, stdio: 'ignore' })
      k.on('error', () => fallback())
      if (signal !== 'SIGKILL') {
        // A console app without a window ignores the polite request; force it shortly after.
        setTimeout(() => {
          try {
            spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
          } catch {
            // ignore
          }
        }, 1500).unref?.()
      }
    } catch {
      fallback()
    }
    return
  }
  try {
    process.kill(-pid, signal)
  } catch {
    fallback()
  }
}

/** Run a program and capture stdout (never throws). */
export function runQuiet(
  command: string,
  args: string[],
  opts: { env?: Record<string, string>; timeoutMs?: number; cwd?: string } = {}
): Promise<{ stdout: string; stderr: string; failed: boolean }> {
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        { env: opts.env, timeout: opts.timeoutMs ?? 10_000, windowsHide: true, ...(opts.cwd ? { cwd: opts.cwd } : {}), maxBuffer: 8 * 1024 * 1024 },
        (err, stdout, stderr) => resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), failed: err !== null })
      )
    } catch {
      resolve({ stdout: '', stderr: '', failed: true })
    }
  })
}

/**
 * Run a program with `input` on its stdin; resolves with its stdout (rejects on a
 * non-zero exit or the timeout, killing the whole tree). Hidden window on Windows.
 */
export function runWithInput(
  command: string,
  args: string[],
  opts: { env?: Record<string, string>; cwd?: string; input: string; timeoutMs?: number }
): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = ''
    let err = ''
    let done = false
    const finish = (fn: () => void) => {
      if (done) return
      done = true
      clearTimeout(timer)
      fn()
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, { env: opts.env, ...(opts.cwd ? { cwd: opts.cwd } : {}), stdio: ['pipe', 'pipe', 'pipe'], ...spawnGroupOptions() })
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
      return
    }
    const timer = setTimeout(() => {
      killTree(child.pid, 'SIGKILL', () => child.kill('SIGKILL'))
      finish(() => reject(new Error('timed out')))
    }, opts.timeoutMs ?? 60_000)
    child.stdout?.on('data', (d: Buffer) => {
      if (out.length < 1_000_000) out += d.toString('utf8')
    })
    child.stderr?.on('data', (d: Buffer) => {
      if (err.length < 20_000) err += d.toString('utf8')
    })
    child.on('error', (e) => finish(() => reject(e)))
    child.on('close', (code) => finish(() => (code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').pop() || `exit ${code}`)))))
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(opts.input)
  })
}
