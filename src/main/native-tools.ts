/**
 * Where Helm's native binary is (native/helm-tools). It is optional: without it the tools run
 * their .mjs on Electron-as-Node and the task monitor asks PowerShell or ps. Electron-free.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { chmodSync, copyFileSync, linkSync, mkdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { TOOLS_NAME } from '@shared/edition'
import { LineAccumulator } from './line-accumulator'

export const helmToolsName = (platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? 'helm-tools.exe' : 'helm-tools')

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/** The same program in the packaged app (scripts/after-pack.cjs names it). */
export const packedToolsName = (platform: NodeJS.Platform = process.platform): string => TOOLS_NAME + (platform === 'win32' ? '.exe' : '')

/** HELM_TOOLS_BIN wins, then the packaged copy, then a local `npm run native:build`. */
export function findHelmTools(
  o: { resourcesPath?: string; appPath?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform },
  exists: (path: string) => boolean = isFile
): string | undefined {
  const name = helmToolsName(o.platform)
  const candidates = [
    (o.env ?? process.env).HELM_TOOLS_BIN,
    o.resourcesPath && join(o.resourcesPath, 'native', packedToolsName(o.platform)),
    o.appPath && join(o.appPath, 'native', 'helm-tools', 'target', 'release', name)
  ]
  return candidates.find((c): c is string => !!c && exists(c))
}

/** What one "does it run here?" check saw: written to <userData>/native-tools.log, never guessed. */
export interface VerifyResult {
  ok: boolean
  ms: number
  /** Exit code (null when it never started or was stopped). */
  code: number | null
  signal: string | null
  /** No answer in time: stopped (antivirus may still be scanning it). */
  timedOut: boolean
  stdout: string
  stderr: string
  /** Why it could not start at all (ENOENT, EACCES, EPERM, UNKNOWN...). */
  error?: string
}

/**
 * Does the binary really run here (right CPU, not blocked by the OS or antivirus)? Claude's hook refuses every command
 * when the binary it was given cannot start, and the tools on PATH have no second try, so an unproven binary is never handed out.
 */
export function checkHelmTools(exe: string, timeoutMs = 10_000): Promise<VerifyResult> {
  const t0 = Date.now()
  return new Promise((resolve) => {
    const done = (r: Omit<VerifyResult, 'ms'>) => resolve({ ...r, ms: Date.now() - t0 })
    try {
      execFile(exe, ['version'], { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
        const out = String(stdout ?? '')
        const errOut = String(stderr ?? '').trim()
        if (!err) return done({ ok: out.startsWith('helm-tools '), code: 0, signal: null, timedOut: false, stdout: out.trim(), stderr: errOut })
        const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null; code?: number | string | null }
        const code = typeof e.code === 'number' ? e.code : null
        const startError = typeof e.code === 'string' ? e.code : undefined
        done({ ok: false, code, signal: e.signal ?? null, timedOut: !!e.killed && !startError, stdout: out.trim(), stderr: errOut, ...(startError ? { error: startError } : {}) })
      })
    } catch (err) {
      done({ ok: false, code: null, signal: null, timedOut: false, stdout: '', stderr: '', error: (err as NodeJS.ErrnoException).code ?? String(err) })
    }
  })
}

export const verifyHelmTools = (exe: string, timeoutMs = 10_000): Promise<boolean> => checkHelmTools(exe, timeoutMs).then((r) => r.ok)

/** One check in plain words, for the log. */
export function describeVerify(r: VerifyResult): string {
  const secs = r.ms >= 1000 ? `${(r.ms / 1000).toFixed(1)} s` : `${r.ms} ms`
  const tail = [r.stderr && `stderr: ${r.stderr.slice(0, 400)}`, !r.ok && r.stdout && `stdout: ${r.stdout.slice(0, 200)}`].filter(Boolean).join('; ')
  const what = r.ok
    ? `ok in ${secs} (${r.stdout})`
    : r.error
      ? `could not start (${r.error}) after ${secs}`
      : r.timedOut
        ? `no answer in ${secs}, stopped (antivirus may still be checking it)`
        : r.code === 0
          ? `answered something unexpected in ${secs}`
          : `failed: ${r.code !== null ? `exit code ${r.code}` : `stopped by ${r.signal ?? 'the system'}`} after ${secs}`
  return tail ? `${what}; ${tail}` : what
}

let found: string | undefined

export function setHelmTools(path: string | undefined): void {
  found = path
}

export const helmToolsPath = (): string | undefined => found

/** Added to a chat's environment: the shell shims use the binary only when this is set. */
export const helmToolsEnv = (): Record<string, string> => (found ? { HELM_TOOLS_BIN: found } : {})

/** The tools that exist natively: each gets its own executable name, so calling it starts no shell or shim. */
const LINKED_TOOLS = ['helm-browser', 'helm-sites', 'helm-knowledge']

let linkDir: string | undefined

/**
 * Hardlinks (or, across volumes, copies) of helm-tools named after each tool, in `dir`. The binary
 * picks its job from the name it was run as. Quick when they are already right, so it can run at startup.
 */
export function linkNativeTools(dir: string, exe: string | undefined = found, platform: NodeJS.Platform = process.platform): string | undefined {
  linkDir = undefined
  if (!exe) return undefined
  try {
    mkdirSync(dir, { recursive: true })
    const source = statSync(exe, { bigint: true })
    for (const tool of LINKED_TOOLS) {
      const target = join(dir, platform === 'win32' ? `${tool}.exe` : tool)
      const now = statSync(target, { bigint: true, throwIfNoEntry: false })
      if (now && (now.ino === source.ino || (now.size === source.size && now.mtimeMs === source.mtimeMs))) continue
      if (now) rmSync(target, { force: true })
      try {
        linkSync(exe, target)
      } catch {
        copyFileSync(exe, target)
        chmodSync(target, 0o755)
        const st = statSync(exe)
        utimesSync(target, st.atime, st.mtime)
      }
    }
    linkDir = dir
  } catch {
    // Nothing to worry about: the shims still reach the same binary, or the .mjs.
  }
  return linkDir
}

/** PATH with the native tools first, so they win over the shell shims further along it. */
export function withNativeTools(path: string | undefined, platform: NodeJS.Platform = process.platform): string {
  const sep = platform === 'win32' ? ';' : ':'
  const rest = (path ?? '').split(sep).filter((p) => p && p !== linkDir)
  return (linkDir ? [linkDir, ...rest] : rest).join(sep)
}

/** Below this much input, doing the work here is quicker than starting a process. HELM_NATIVE_MIN overrides (tests). */
export function nativeMin(fallback: number): number {
  const set = process.env.HELM_NATIVE_MIN
  return set === undefined || set === '' ? fallback : Number(set)
}

/**
 * Runs a helm-tools subcommand off the main thread. `onLine`, when given, gets each stdout line as it
 * arrives, so a very large answer is parsed piece by piece. Null means "do it the TypeScript way":
 * no binary, it could not start, it failed or it took too long.
 */
export function runHelmTools(args: string[], input?: string | Buffer, opts: { timeoutMs?: number; onLine?: (line: string) => void } = {}): Promise<Buffer | null> {
  const exe = found ?? process.env.HELM_TOOLS_BIN
  if (!exe) return Promise.resolve(null)
  return new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: 'pipe' })
    } catch {
      resolve(null)
      return
    }
    const chunks: Buffer[] = []
    const lines = new LineAccumulator()
    let done = false
    const finish = (out: Buffer | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(out)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(null)
    }, opts.timeoutMs ?? 300_000)
    if (opts.onLine) child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c: Buffer | string) => {
      if (!opts.onLine) return void chunks.push(c as Buffer)
      try {
        for (const line of lines.push(c as string)) opts.onLine(line)
      } catch {
        child.kill()
        finish(null)
      }
    })
    child.stderr.on('data', () => undefined)
    child.stdin.on('error', () => undefined)
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code === 0 ? Buffer.concat(chunks) : null))
    child.stdin.end(input)
  })
}
