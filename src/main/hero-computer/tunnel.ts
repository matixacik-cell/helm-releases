/**
 * The way from here to the Heroes' program on their computer. That program listens only on 127.0.0.1 there; this
 * opens a port on 127.0.0.1 here and carries every connection through the SSH sign-in. No new open port on either
 * side. The program still asks every connection for the token from pairing, so another app on this computer that
 * finds the port gets no further than it would without it.
 */
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { SshError, type SshSession } from './ssh'

/** Where the Heroes' program listens there (src/shared/phone-link.ts PHONE_DEFAULT_PORT). */
export const HERO_PORT = 47861

export class HeroTunnel {
  private server: Server | undefined
  private listening: Promise<number> | undefined
  private session: Promise<SshSession> | undefined
  private readonly sockets = new Set<Socket>()
  private stopped: SshError | undefined
  private last: string | undefined

  constructor(private readonly open: () => Promise<SshSession>, private readonly port = HERO_PORT) {}

  /** Why the last connection did not get through, in plain words. */
  get why(): string | undefined {
    return this.last
  }

  /** The port here. It stays the same until `close`; the SSH line behind it comes and goes. */
  local(): Promise<number> {
    return (this.listening ??= new Promise<number>((ok, fail) => {
      const s = createServer({ allowHalfOpen: false }, (c) => void this.carry(c))
      this.server = s
      s.once('error', (e) => {
        this.listening = undefined
        fail(e)
      })
      s.listen(0, '127.0.0.1', () => ok((s.address() as AddressInfo).port))
    }))
  }

  private line(): Promise<SshSession> {
    // A changed fingerprint is never tried again on its own: only a new setup clears it.
    if (this.stopped) return Promise.reject(this.stopped)
    if (this.session) return this.session
    const p = this.open()
    this.session = p
    const drop = (): void => {
      if (this.session === p) this.session = undefined
    }
    p.then((s) => {
      s.whenClosed(() => {
        drop()
        for (const c of this.sockets) c.destroy()
      })
    }, (e) => {
      drop()
      if (e instanceof SshError && e.kind === 'hostkey') this.stopped = e
    })
    return p
  }

  private async carry(c: Socket): Promise<void> {
    this.sockets.add(c)
    c.on('error', () => c.destroy())
    c.on('close', () => this.sockets.delete(c))
    try {
      const there = await (await this.line()).forward(this.port)
      this.last = undefined
      if (c.destroyed) return void there.destroy()
      there.on('error', () => c.destroy())
      there.on('close', () => c.destroy())
      c.on('close', () => there.destroy())
      c.pipe(there).pipe(c)
    } catch (e) {
      this.last = e instanceof Error ? e.message : String(e)
      c.destroy()
    }
  }

  close(): void {
    void this.session?.then((s) => s.end(), () => undefined)
    this.session = undefined
    for (const c of this.sockets) c.destroy()
    this.server?.close()
    this.server = undefined
    this.listening = undefined
    this.stopped = undefined
    this.last = undefined
  }
}
