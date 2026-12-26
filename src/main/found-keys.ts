/**
 * Looks for API keys the user already has on this computer, for the model menu's "Use it" button.
 * It reads ONLY the environment variables of the makers the menu leads with (`MENU_KEY_PROVIDERS`), as a
 * terminal here would see them: a Mac app started from the Dock does not get what ~/.zshrc sets, so
 * the user's own shell is asked for those names and nothing else. No file of another program is read.
 * The values stay in main: the window learns the maker and the variable's name.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { MENU_KEY_PROVIDERS, apiKeyProvider, type ApiKeyProvider } from '@shared/api-key-providers'
import { killTree, spawnGroupOptions } from './platform'

type Env = Record<string, string | undefined>
export interface KeyOnComputer { key: string; source: string }

const NAMES = MENU_KEY_PROVIDERS.map((id) => ({ id, name: apiKeyProvider(id)!.envKey }))
const SHELL_LIMIT_MS = 5000
const MAX_OUTPUT = 256 * 1024
/** What a shell needs to find its own start files. None of the app's private values go along. */
const SHELL_VARS = ['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'ZDOTDIR', 'XDG_CONFIG_HOME'] as const

/** Those names as an interactive login shell exports them ({} when it fails, hangs or has none). */
export function readShellKeys(shell: string, env: Env, limitMs = SHELL_LIMIT_MS): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    // Start files may print anything: only lines with this run's mark count.
    const mark = `keys-${randomUUID()}:`
    const script = `for n in ${NAMES.map((n) => n.name).join(' ')}; do printf "\\n${mark}%s=%s\\n" "$n" "$(/usr/bin/printenv "$n")"; done`
    const childEnv: Record<string, string> = { SHELL: shell, TERM: 'dumb', PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', DISABLE_AUTO_UPDATE: 'true', ZSH_TMUX_AUTOSTART: 'false' }
    for (const name of SHELL_VARS) if (env[name]) childEnv[name] = env[name]
    let out = ''
    let done = false
    const finish = (found: Record<string, string>) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(found)
    }
    const child = spawn(shell, ['-i', '-l', '-c', `/bin/sh -c '${script}'`], { env: childEnv, stdio: ['ignore', 'pipe', 'ignore'], ...spawnGroupOptions() })
    const stop = () => killTree(child.pid, 'SIGKILL', () => child.kill('SIGKILL'))
    const timer = setTimeout(() => { stop(); finish({}) }, limitMs)
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8')
      if (out.length > MAX_OUTPUT) { stop(); finish({}) }
    })
    child.once('error', () => finish({}))
    child.once('close', () => finish(Object.fromEntries(out.split('\n').flatMap((line) => {
      if (!line.startsWith(mark)) return []
      const at = line.indexOf('=')
      const value = line.slice(at + 1).trim()
      return value ? [[line.slice(mark.length, at), value]] : []
    }))))
  })
}

/** `shell` null = only the app's own environment (Windows already has the user's variables there; hidden test runs). */
export async function findKeys(env: Env, shell: string | null, readShell = readShellKeys): Promise<Map<ApiKeyProvider, KeyOnComputer>> {
  const fromShell = shell ? await readShell(shell, env).catch(() => ({} as Record<string, string>)) : {}
  return new Map(NAMES.flatMap(({ id, name }) => {
    const key = fromShell[name] || env[name]?.trim()
    return key ? [[id, { key, source: name }] as const] : []
  }))
}
