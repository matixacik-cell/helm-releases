/**
 * Free ports and the Wi-Fi address (phone preview). Electron-free.
 */
import { createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { SiteFramework } from '../../shared/sites'

/** Where each framework usually runs (so the user's habits stay: Next on 3000, Vite on 5173). */
export const DEFAULT_PORT: Record<SiteFramework, number> = {
  next: 3000,
  vite: 5173,
  astro: 4321,
  nuxt: 3000,
  sveltekit: 5173,
  remix: 5173,
  gatsby: 8000,
  cra: 3000,
  angular: 4200,
  'vue-cli': 8080,
  parcel: 1234,
  node: 3000,
  static: 5500
}

function tryListen(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer()
    s.unref()
    s.once('error', (err: NodeJS.ErrnoException) => {
      // No IPv6 on this machine: that address cannot clash.
      resolve(err.code === 'EAFNOSUPPORT' || err.code === 'EADDRNOTAVAIL')
    })
    s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(true)))
  })
}

/** Nothing listens on this port (any address: a server on 127.0.0.1, ::1 or 0.0.0.0 all count). */
export async function isPortFree(port: number): Promise<boolean> {
  for (const host of ['0.0.0.0', '127.0.0.1', '::', '::1']) {
    if (!(await tryListen(port, host))) return false
  }
  return true
}

/** The first free port from `start` on, skipping `taken` (ports Helm already handed out). */
export async function pickPort(start: number, taken: ReadonlySet<number> = new Set(), tries = 200): Promise<number> {
  for (let p = start; p < start + tries && p < 65535; p++) {
    if (taken.has(p)) continue
    if (await isPortFree(p)) return p
  }
  throw new Error(`No free port between ${start} and ${start + tries}`)
}

const SKIP_IFACE = /^(lo|utun|tun|tailscale|docker|veth|vmnet|vboxnet|bridge|awdl|llw|zt|vEthernet|VirtualBox|VMware|Loopback)/i

function isPrivateV4(a: string): boolean {
  return /^10\./.test(a) || /^192\.168\./.test(a) || /^172\.(1[6-9]|2\d|3[01])\./.test(a)
}

/**
 * This computer's address on the Wi-Fi / LAN (what the user's phone can reach), or null.
 * Prefers Wi-Fi (en0 on a Mac, "Wi-Fi" on Windows); skips VPNs such as Tailscale.
 */
export function lanAddress(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string | null {
  const found: { name: string; address: string }[] = []
  for (const [name, list] of Object.entries(ifaces)) {
    if (SKIP_IFACE.test(name)) continue
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal || !isPrivateV4(i.address)) continue
      found.push({ name, address: i.address })
    }
  }
  const rank = (n: string) => (/^(en0|wi-?fi|wlan|wlp)/i.test(n) ? 0 : /^(en|eth|Ethernet)/i.test(n) ? 1 : 2)
  found.sort((a, b) => rank(a.name) - rank(b.name))
  return found[0]?.address ?? null
}
