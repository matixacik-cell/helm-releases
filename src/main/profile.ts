/**
 * The first-run setup's suggestions: a first name from git (user.name) or the
 * computer account. Nothing is sent anywhere.
 */
import { execFileSync } from 'node:child_process'
import { userInfo } from 'node:os'
import { IS_WIN } from './platform'

function quiet(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

/** "Morgan", "Jane Doe" -> "Jane"; account names like "jdoe" are capitalised. */
export function firstName(full: string): string {
  const w = full.trim().split(/\s+/)[0] ?? ''
  if (!w || /[@\\/]/.test(w)) return ''
  return w.length > 1 && w === w.toLowerCase() ? w[0]!.toUpperCase() + w.slice(1) : w
}

export function profileDefaults(): { name: string } {
  const fromGit = firstName(quiet(IS_WIN ? 'git' : '/usr/bin/git', ['config', '--global', 'user.name']))
  if (fromGit) return { name: fromGit }
  if (!IS_WIN) {
    const full = firstName(quiet('/usr/bin/id', ['-F']))
    if (full) return { name: full }
  }
  let account = ''
  try {
    account = userInfo().username
  } catch {
    // ignore
  }
  return { name: firstName(account) }
}
