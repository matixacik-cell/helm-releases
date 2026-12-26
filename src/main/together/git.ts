/**
 * The git commands "Work together" runs, with the user's own git and credentials.
 * Never asks in a terminal (GIT_TERMINAL_PROMPT=0: a missing login fails instead of hanging),
 * and Git Credential Manager's sign-in window on Windows only opens for something the person
 * just clicked (`interactive`): a background sync never pops up a browser. English output
 * (so problems can be told apart), no editor (rebase/merge keep their messages).
 * On Windows git is found fresh until it is there (PATH, then the usual install folders),
 * so installing it mid-session works without restarting Helm.
 */
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import { dirname, win32 } from 'node:path'
import { isJunk } from './flood'

export interface GitResult {
  ok: boolean
  stdout: string
  stderr: string
  /** It ran out of its time limit and was stopped (git itself said nothing wrong). */
  timedOut?: boolean
}

/** `onData` gets git's output as it comes, `input` is what git reads: then nothing is collected and `stdout` stays empty. A throw in it is a failed command. */
export type GitRunner = (cwd: string, args: string[], opts?: { timeoutMs?: number; interactive?: boolean; env?: Record<string, string>; stream?: { input: string; onData: (chunk: Buffer) => void } }) => Promise<GitResult>

/** A GitResult's stderr when git itself is not installed. */
export const GIT_MISSING = 'HELM_GIT_MISSING'

/**
 * git.exe on Windows: PATH first, then where installers put it (Helm's PATH is frozen at
 * launch, so a fresh install is not on it). HELM_GIT_SEARCH_DIRS (tests, ';' list) replaces the usual folders.
 */
export function findGitWindows(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string | null {
  const path = env.Path ?? env.PATH ?? ''
  const usual = env.HELM_GIT_SEARCH_DIRS !== undefined ? env.HELM_GIT_SEARCH_DIRS.split(';') : [env.ProgramFiles && win32.join(env.ProgramFiles, 'Git', 'cmd'), env['ProgramFiles(x86)'] && win32.join(env['ProgramFiles(x86)']!, 'Git', 'cmd'), env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'Programs', 'Git', 'cmd')]
  for (const dir of [...path.split(';'), ...usual]) {
    if (!dir) continue
    const exe = win32.join(dir, 'git.exe')
    if (exists(exe)) return exe
  }
  return null
}

let foundGit: string | null = null

/** What to run: 'git' off Windows; on Windows the full path, or null while it is not installed. */
function gitBinary(): string | null {
  if (process.platform !== 'win32') return 'git'
  if (foundGit && existsSync(foundGit)) return foundGit
  foundGit = findGitWindows()
  return foundGit
}

/** Clone flags: long paths on Windows (past 260 characters git would refuse the checkout). */
export function cloneArgs(repo: string, branch: string, folder: string, platform: string = process.platform): string[] {
  return [...(platform === 'win32' ? ['-c', 'core.longpaths=true'] : []), 'clone', '--branch', branch, '--', repo, folder]
}

/** Will the next GitHub push or pull open Git Credential Manager's sign-in? Only when GCM says it has no account. */
export async function githubSignInNeeded(git: GitRunner, cwd: string, repo: string | null, platform: string = process.platform): Promise<boolean> {
  if (platform !== 'win32' || !repo || !/^https:\/\/github\.com\//i.test(repo)) return false
  const r = await git(cwd, ['credential-manager', 'github', 'list'], { timeoutMs: 5_000 })
  return r.ok && !r.stdout.trim()
}

export function gitEnv(source: NodeJS.ProcessEnv = process.env, interactive = false): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(source)) if (typeof v === 'string' && !k.startsWith('GIT_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no', LC_ALL: 'C', LANG: 'C', ...(interactive ? {} : { GCM_INTERACTIVE: 'false' }) }
}

/** Tests only: HELM_TOGETHER_GIT_LOG=<file> appends every git command Work together runs (and how it ended). */
function logGit(cwd: string, args: string[], r: GitResult, ms: number): void {
  const file = process.env.HELM_TOGETHER_GIT_LOG
  if (!file) return
  try {
    appendFileSync(file, `${new Date().toISOString()} ${ms}ms ${r.ok ? 'ok ' : r.timedOut ? 'TIMEOUT' : 'ERR'} [${cwd}] git ${args.join(' ')}${r.ok ? '' : ` :: ${r.stderr.replace(/\s+/g, ' ').slice(0, 300)}`}\n`)
  } catch {
    // tests only
  }
}

export const runGit: GitRunner = (cwd, args, opts = {}) =>
  new Promise((resolve) => {
    const t0 = Date.now()
    const bin = gitBinary()
    if (!bin) return resolve({ ok: false, stdout: '', stderr: GIT_MISSING })
    const env = { ...gitEnv(process.env, opts.interactive), ...opts.env }
    // Found outside PATH: its own helpers (credential manager, sh) must resolve too.
    if (bin !== 'git') {
      const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'Path'
      env[key] = `${dirname(bin)};${env[key] ?? ''}`
    }
    if (opts.stream) {
      return streamGit(bin, args, { cwd, env, timeoutMs: opts.timeoutMs ?? 20_000 }, opts.stream, (r) => {
        logGit(cwd, args, r, Date.now() - t0)
        resolve(r)
      })
    }
    try {
      execFile(
        bin,
        args,
        { cwd, env, timeout: opts.timeoutMs ?? 20_000, windowsHide: true, maxBuffer: 256 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const missing = err && (err as NodeJS.ErrnoException).code === 'ENOENT' && existsSync(cwd)
          // execFile's own time limit killed it: `killed` is set, and git had no chance to say why.
          const timedOut = !!err && (err as { killed?: boolean }).killed === true
          const r: GitResult = { ok: err === null, stdout: String(stdout ?? ''), stderr: missing ? GIT_MISSING : String(stderr ?? ''), ...(timedOut ? { timedOut } : {}) }
          logGit(cwd, args, r, Date.now() - t0)
          resolve(r)
        }
      )
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: err instanceof Error ? err.message : String(err) })
    }
  })

function streamGit(bin: string, args: string[], o: { cwd: string; env: Record<string, string>; timeoutMs: number }, stream: { input: string; onData: (chunk: Buffer) => void }, done: (r: GitResult) => void): void {
  let stderr = ''
  let failed: string | null = null
  try {
    const child = spawn(bin, args, { cwd: o.cwd, env: o.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, o.timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      if (failed !== null) return
      try {
        stream.onData(chunk)
      } catch (err) {
        failed = err instanceof Error ? err.message : String(err)
        child.kill()
      }
    })
    child.stderr.on('data', (chunk: Buffer) => (stderr += String(chunk)))
    child.on('error', (err) => (failed ??= err.message))
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ ok: code === 0 && failed === null, stdout: '', stderr: failed ?? stderr, ...(timedOut ? { timedOut } : {}) })
    })
    // git is gone before it read everything: its exit code says so.
    child.stdin.on('error', () => undefined)
    child.stdin.end(stream.input)
  } catch (err) {
    done({ ok: false, stdout: '', stderr: err instanceof Error ? err.message : String(err) })
  }
}

export type GitProblem = 'sign-in' | 'permission' | 'behind' | 'network' | 'missing-branch' | 'too-big' | 'other'

/** What went wrong with a fetch / push / clone, from git's (English) words. */
export function gitProblem(stderr: string): GitProblem {
  // No login at all, or the sign-in window was closed (GCM falls through to git's own prompt, which is off).
  if (/could not read (Username|Password)|terminal prompts disabled|Authentication failed|Cannot prompt because|Invalid username or password|canceled by the user|user canceled/i.test(stderr)) return 'sign-in'
  if (/Permission to .* denied|returned error: 40[13]|Repository not found|access denied|not authorized/i.test(stderr)) return 'permission'
  if (/couldn't find remote ref|Remote branch .* not found/i.test(stderr)) return 'missing-branch'
  // GitHub refuses a file over 100 MB, and a push over 2 GB (before the "rejected" words below).
  if (/GH001|Large files detected|exceeds GitHub's file size limit|exceeds maximum allowed size|HTTP 413|Request Entity Too Large/i.test(stderr)) return 'too-big'
  // Someone pushed first, or at the same instant (the remote could not lock the branch): fetch, rebase, push again.
  if (/non-fast-forward|fetch first|Updates were rejected|\[rejected\]|cannot lock ref|failed to update ref|incorrect old value|stale info/i.test(stderr)) return 'behind'
  if (/Could not resolve host|unable to access|Connection (refused|timed out|reset)|Network is unreachable|Operation timed out|early EOF|Could not read from remote repository|timed out/i.test(stderr)) return 'network'
  return 'other'
}

/** The first meaningful line of git's complaint (for logs and the "other" case). */
export function gitFirstLine(stderr: string): string {
  const line = stderr
    .split(/\r?\n/)
    .map((l) => l.replace(/^(fatal|error|remote|hint):\s*/i, '').trim())
    .find((l) => l && !/^To /.test(l))
  return (line ?? 'git failed').slice(0, 200)
}

/**
 * Untracked files Helm never shares on its own: secrets (.env, keys), installs, OS junk and
 * tool leftovers (browser profiles, caches: `isJunk`). They stay on this computer, untracked.
 * Of tracked files only the secrets are kept back (secrets.ts).
 */
export function heldBack(path: string): boolean {
  return privateFile(path) || isJunk(path)
}

/** Secrets, installs and OS junk. */
function privateFile(path: string): boolean {
  const parts = path.replace(/\\/g, '/').split('/')
  const base = parts[parts.length - 1] ?? ''
  if (parts.includes('node_modules')) return true
  if (/^(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(base)) return true
  return secretFile(path)
}

/** A file whose name says it holds a key or a password. Also what a site preview never serves (sites/static-server.ts). */
export function secretFile(path: string): boolean {
  const base = path.replace(/\\/g, '/').split('/').pop() ?? ''
  if (/^\.env(\..+)?$/i.test(base) && !/\.(example|sample|template)$/i.test(base)) return true
  if (/\.(pem|key|p12|pfx|keystore|jks|ppk)$/i.test(base)) return true
  if (/^id_(rsa|ed25519|ecdsa|dsa)$/i.test(base)) return true
  if (/^(credentials|secrets?)\.json$/i.test(base) || /service[-_]?account.*\.json$/i.test(base)) return true
  return false
}

/** GitHub refuses files over 100 MB; Helm leaves anything over 50 MB out (with a note). */
export const MAX_SHARED_FILE_BYTES = 50 * 1024 * 1024
/** GitHub's own hard limit for one file. Nothing gets a file past it. */
export const GITHUB_MAX_FILE_BYTES = 100 * 1024 * 1024
