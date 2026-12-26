/**
 * "Type the code instead" without typing an address: while a pairing code is on screen (10
 * minutes at most), the Mac names itself on the local network with Bonjour, the same way a
 * printer does. The record carries the Mac's Tailscale address + port + name, so the phone finds
 * it and then pairs over Tailscale as usual. Nothing listens on the Wi-Fi: this is only a
 * signpost, and pairing still needs the code. Gone as soon as the code is used, cancelled or runs out.
 *
 * Mac only (`/usr/bin/dns-sd`, part of macOS). Elsewhere the phone falls back to the last Mac it
 * knew or the address field.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { PHONE_LINK_VERSION } from '@shared/phone-link'

/** The service the iPhone app browses for (listed in its Info.plist NSBonjourServices). */
export const BONJOUR_TYPE = '_helm-phone._tcp'

export interface AdvertInfo {
  name: string
  type: string
  host: string
  port: number
  mac: string
}

/** dns-sd's arguments: register `name` of `type`, then the TXT record (key=value, each under 255 bytes). */
export function bonjourArgs(a: AdvertInfo): string[] {
  const name = a.name.replace(/[\u0000-\u001f]/g, '').slice(0, 60) || 'Tinihero'
  return ['-R', name, a.type, 'local', String(a.port), `host=${a.host}`, `port=${a.port}`, `mac=${a.mac.slice(0, 80)}`, `v=${PHONE_LINK_VERSION}`]
}

export class BonjourAdvert {
  private child: ChildProcess | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly program = '/usr/bin/dns-sd') {}

  get on(): boolean {
    return this.child !== null
  }

  /** Advertise until `until` (ms epoch) or stop(). */
  start(info: AdvertInfo, until: number): void {
    this.stop()
    if (process.platform !== 'darwin') return
    try {
      const child = spawn(this.program, bonjourArgs(info), { stdio: 'ignore' })
      child.on('error', () => {
        if (this.child === child) this.child = null
      })
      child.on('exit', () => {
        if (this.child === child) this.child = null
      })
      this.child = child
    } catch {
      return
    }
    this.timer = setTimeout(() => this.stop(), Math.max(0, until - Date.now()))
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const c = this.child
    this.child = null
    if (c && c.exitCode === null) c.kill('SIGTERM')
  }
}
