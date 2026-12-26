/**
 * This Mac's Tailscale address: the only address the phone link listens on. An IPv4 address in
 * Tailscale's range (100.64.0.0/10) on Tailscale's own network interface (macOS: a utun tunnel;
 * Windows: "Tailscale"; Linux: tailscale0). Some internet providers also hand out 100.64/10 on
 * the Wi-Fi itself, so the range alone is never enough.
 */
import { networkInterfaces } from 'node:os'

export function isTailscaleV4(address: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  return a === 100 && b >= 64 && b <= 127
}

export function isTailscaleIface(name: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'darwin') return /^utun\d+$/.test(name)
  if (platform === 'win32') return /tailscale/i.test(name)
  return /^tailscale\d*$/.test(name)
}

export function tailscaleAddress(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces(), platform: NodeJS.Platform = process.platform): string | null {
  for (const [name, list] of Object.entries(ifaces)) {
    if (!isTailscaleIface(name, platform)) continue
    for (const i of list ?? []) {
      if (i.family === 'IPv4' && !i.internal && isTailscaleV4(i.address)) return i.address
    }
  }
  return null
}
