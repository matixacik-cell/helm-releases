/**
 * Health check for the offline dot: is Claude Code installed and signed in?
 * Uses `claude auth status --json`, which reads the local login and makes NO model call.
 */
import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import type { EngineHealth } from '@shared/engine'

export type RunAuthStatus = (
  claudePath: string,
  env: Record<string, string>
) => Promise<{ stdout: string; failed: boolean }>

export const runAuthStatus: RunAuthStatus = (claudePath, env) =>
  new Promise((resolve) => {
    execFile(claudePath, ['auth', 'status', '--json'], { env, timeout: 10_000, windowsHide: true }, (err, stdout) => {
      resolve({ stdout: String(stdout ?? ''), failed: err !== null })
    })
  })

export async function checkClaudeHealth(
  claudePath: string,
  env: Record<string, string>,
  run: RunAuthStatus = runAuthStatus,
  isExecutable: (path: string) => Promise<boolean> = canExecute
): Promise<EngineHealth> {
  const checkedAt = Date.now()
  if (!(await isExecutable(claudePath))) {
    return { ok: false, detail: `Claude Code is not installed (looked for ${claudePath})`, checkedAt }
  }
  const { stdout, failed } = await run(claudePath, env)
  let status: Record<string, unknown> | undefined
  try {
    const parsed: unknown = JSON.parse(stdout)
    if (parsed && typeof parsed === 'object') status = parsed as Record<string, unknown>
  } catch {
    status = undefined
  }
  if (!status) {
    return {
      ok: false,
      detail: failed ? 'Could not check the Claude login (claude auth status failed)' : 'Could not read the Claude login status',
      checkedAt
    }
  }
  if (status.loggedIn !== true) {
    return { ok: false, detail: `Claude is not signed in. Log in with Claude in Settings > Subscriptions.`, checkedAt }
  }
  // Helm only ever runs on the Max subscription login, never on an API key.
  const method = typeof status.authMethod === 'string' ? status.authMethod : undefined
  if (method !== undefined && method !== 'claude.ai') {
    return {
      ok: false,
      detail: `Claude Code is signed in with "${method}", not a Claude Pro or Max login. Log in with Claude in Settings > Subscriptions.`,
      checkedAt
    }
  }
  return { ok: true, checkedAt }
}

async function canExecute(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}
