import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { DotsPairTarget } from '@shared/dots-pairing'
import { PHONE_DEFAULT_PORT } from '@shared/phone-link'
import { DOT_NAME } from '@shared/edition'
import { isTailscaleV4 } from '../phone/tailscale'

const execute = promisify(execFile)

export function pairBase({ host, port }: DotsPairTarget): string {
  return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`
}

export async function tailnetPeers(): Promise<string[]> {
  const commands = process.platform === 'darwin'
    ? ['tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']
    : ['tailscale']
  for (const command of commands) {
    try {
      const { stdout } = await execute(command, ['status', '--json'], { timeout: 3500, maxBuffer: 2 * 1024 * 1024 })
      type Peer = { Online?: boolean; TailscaleIPs?: string[] }
      const s = JSON.parse(stdout) as { Peer?: Record<string, Peer>; BackendState?: string }
      if (s.BackendState !== 'Running') return []
      return [...new Set(Object.values(s.Peer ?? {})
        .filter((p) => p.Online)
        .flatMap((p) => p.TailscaleIPs ?? []).filter(isTailscaleV4))].slice(0, 100)
    } catch { /* Try the other CLI location. */ }
  }
  return []
}

export async function findDotsPairTarget(known: DotsPairTarget | undefined, fetchImpl = fetch, peers = tailnetPeers): Promise<DotsPairTarget> {
  const responds = async (target: DotsPairTarget): Promise<boolean> => {
    try {
      const response = await fetchImpl(`${pairBase(target)}/v1/hello`, { redirect: 'error', signal: AbortSignal.timeout(1800) })
      const result = await response.json() as { helm?: boolean; dotsPairing?: boolean }
      return response.ok && result.helm === true && result.dotsPairing === true
    } catch { return false }
  }
  if (known && await responds(known)) return known
  const targets = (await peers()).map((host) => ({ host, port: PHONE_DEFAULT_PORT }))
  const found = (await Promise.all(targets.map(async (target) => await responds(target) ? target : null))).filter((t): t is DotsPairTarget => !!t)
  if (found.length === 1) return found[0]!
  if (found.length > 1) throw new Error(`More than one ${DOT_NAME.Dots} computer answered. Enter the address of the one you want below.`)
  throw new Error(`Could not find a ${DOT_NAME.Dots} computer. Check Tailscale on both devices, or use its address and code.`)
}
