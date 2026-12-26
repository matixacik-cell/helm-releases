/**
 * What the app asks this computer to do for the person's own accounts (main/hero-computer/service.ts), one command
 * each, over its SSH sign-in:
 *   helm-dots sign-in <claude|chatgpt|copilot|kimi>   the maker's own program signs in here, on this terminal
 *   helm-dots key <maker>                             an API key from stdin into state/.env (0600)
 *   helm-dots signed-in                               who is signed in and which keys are stored: names only
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { SERVER_SUBSCRIPTIONS, type ServerSubscriptionId } from '@shared/hero-computer'
import { API_KEY_PROVIDERS } from '@shared/api-key-providers'
import { providerInfo, type ProviderId } from '@shared/providers'
import type { Brains } from '../main/brains'
import { buildChildEnv } from '../main/engines/claude/launch'
import { setEnvKey } from '../main/env-file'
import { launchCommand } from '../main/platform'
import { acpCommand, type AcpSubscription } from '../main/subscriptions/acp'
import { codexCommand } from '../main/subscriptions/codex'
import type { SubscriptionService } from '../main/subscriptions/service'

type Launch = { command: string; args: string[]; env: Record<string, string> }

/** The official login of each program, in the form that works without a browser on this computer. */
export async function loginOf(id: ServerSubscriptionId, brains: Brains, subs: SubscriptionService, node: string): Promise<Launch> {
  if (id === 'claude') {
    const l = brains.claudeLauncher()
    if (!l) throw new Error('Claude’s program is not installed here.')
    const c = launchCommand(l, ['auth', 'login', '--claudeai'], node)
    return { ...c, env: { ...buildChildEnv(process.env), ...c.env } }
  }
  await subs.install(id)
  if (id === 'chatgpt') {
    const l = subs.codexLaunch()
    if (!l) throw new Error('ChatGPT’s program is not installed here.')
    const c = codexCommand(l.program, ['login', '--device-auth'], l.nodeRunner)
    return { ...c, env: { ...l.env, ...c.env } }
  }
  const l = subs.acpLaunch(id as AcpSubscription)
  if (!l || l.def.login.kind !== 'command') throw new Error('That program is not installed here.')
  const c = acpCommand(l.program, l.def.login.args, l.nodeRunner)
  return { ...c, env: { ...l.env, ...c.env } }
}

export async function signIn(id: string, brains: Brains, subs: SubscriptionService, node: string): Promise<number> {
  if (!(SERVER_SUBSCRIPTIONS as readonly string[]).includes(id)) throw new Error('Unknown subscription.')
  const c = await loginOf(id as ServerSubscriptionId, brains, subs, node)
  return new Promise((done, fail) => {
    // This terminal is the program's own; TERM=dumb keeps the link and the code plain text.
    const child = spawn(c.command, c.args, { env: { ...c.env, TERM: 'dumb', NO_COLOR: '1' }, stdio: 'inherit' })
    child.on('error', fail)
    child.on('close', (code) => done(code ?? 1))
  })
}

/** From stdin, so the key is never an argument other users here could read in the process list. */
export async function storeKey(id: string, state: string, input: NodeJS.ReadableStream = process.stdin): Promise<void> {
  const maker = API_KEY_PROVIDERS.some((p) => p.id === id) ? providerInfo(id as ProviderId) : undefined
  if (!maker) throw new Error('Unknown maker.')
  let key = ''
  for await (const part of input) {
    key += String(part)
    if (key.length > 4096) throw new Error('That is not a key.')
  }
  key = key.trim()
  if (!/^[\x21-\x7e]{6,2048}$/.test(key)) throw new Error('That is not a key.')
  setEnvKey(join(state, '.env'), maker.envKey as Parameters<typeof setEnvKey>[1], key)
}

export async function signedIn(brains: Brains): Promise<{ subscriptions: string[]; keys: string[] }> {
  const setup = await brains.setup(true)
  return {
    subscriptions: SERVER_SUBSCRIPTIONS.filter((id) => (id === 'claude' ? setup.claude.loggedIn : setup.subscriptions?.[id]?.connected)),
    keys: [...setup.keys]
  }
}
