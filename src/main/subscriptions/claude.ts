/**
 * "Log in with Claude": Claude Code's own official login (`claude auth login --claudeai`), and Claude Code itself
 * from Anthropic's release server when this computer has none. The program opens Anthropic's page in the browser and
 * keeps the login; nothing here reads or stores it. A code the page gives back goes to the program's input, as in a
 * terminal, and nowhere else.
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { cleanCode, readSignIn } from '../hero-computer/signin'
import { PLATFORM, killTree, spawnGroupOptions, type Platform } from '../platform'
import { nodePlatform } from './acp'
import { claudeRelease, installFromManifest, type InstallProgress } from './install'

/** What Anthropic's install.sh and install.ps1 read. */
export const CLAUDE_RELEASES = 'https://downloads.claude.ai/claude-code-releases'

/** Tinihero's own copy, used only when the computer has no Claude Code of its own. */
export const ownClaudeDir = (userData: string): string => join(userData, 'clis', 'claude')

export async function installClaude(userData: string, onProgress: (p: InstallProgress) => void, opts: { base?: string; fetchImpl?: typeof fetch; signal?: AbortSignal; platform?: Platform; arch?: string } = {}): Promise<void> {
  const platform = opts.platform ?? PLATFORM
  const at = nodePlatform(platform, opts.arch ?? process.arch)
  if (!at) throw new Error('Claude Code has no version for this computer.')
  await installFromManifest(
    { dir: ownClaudeDir(userData), vendor: 'Anthropic', release: claudeRelease(opts.base ?? CLAUDE_RELEASES, at), bin: platform === 'win32' ? 'claude.exe' : 'claude', name: 'Claude Code', again: 'Log in with Claude' },
    onProgress,
    { ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.signal ? { signal: opts.signal } : {}) }
  ).catch((e: unknown) => {
    // What fetch says when the internet is gone, also halfway ("fetch failed", "terminated").
    throw e instanceof TypeError ? new Error('The download of Claude Code stopped. Check your internet and try again.') : e
  })
}

export interface ClaudeLogin {
  done: Promise<void>
  /** A code from Anthropic's page. False = it cannot be one, so the program was not asked. */
  code: (value: string) => boolean
}

const HALF_CODE = 'That is not the whole code. Copy all of it, also the # in the middle.'

export function claudeLogin(
  c: { command: string; args: string[]; env: Record<string, string> },
  o: { signal: AbortSignal; timeoutMs: number; show: (s: { url?: string; code: boolean; problem?: string }) => void }
): ClaudeLogin {
  const child = spawn(c.command, c.args, { env: { ...c.env, TERM: 'dumb', NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'], ...spawnGroupOptions() })
  // The program can be gone by the time a code is sent: its exit says so.
  child.stdin.on('error', () => undefined)
  let out = ''
  let told = ''
  let problem: string | undefined
  const tell = () => {
    const url = readSignIn('claude', out).url
    const code = /paste code/i.test(out)
    const now = JSON.stringify([url, code, problem])
    if ((!url && !code) || now === told) return
    told = now
    o.show({ ...(url ? { url } : {}), code, ...(problem ? { problem } : {}) })
  }
  const read = (d: Buffer) => {
    const text = d.toString('utf8')
    out = (out + text).slice(-8000)
    if (/full code|invalid code/i.test(text)) problem = HALF_CODE
    tell()
  }
  child.stdout.on('data', read)
  child.stderr.on('data', read)
  const done = new Promise<void>((resolve, reject) => {
    const stop = () => killTree(child.pid, 'SIGTERM', () => child.kill('SIGTERM'))
    const end = (error?: string) => {
      clearTimeout(timer)
      o.signal.removeEventListener('abort', aborted)
      if (error) reject(new Error(error))
      else resolve()
    }
    const aborted = () => {
      stop()
      end('Stopped.')
    }
    const timer = setTimeout(() => {
      stop()
      end('The login took too long. Try again.')
    }, o.timeoutMs)
    o.signal.addEventListener('abort', aborted, { once: true })
    if (o.signal.aborted) aborted()
    child.on('error', () => end('Claude Code did not start. Try again.'))
    child.on('close', (code) => end(code === 0 ? undefined : 'Claude did not finish the login. Try again.'))
  })
  return {
    done,
    code: (value) => {
      const code = cleanCode(value)
      problem = code ? undefined : HALF_CODE
      if (code) child.stdin.write(`${code}\n`)
      tell()
      return !!code
    }
  }
}
