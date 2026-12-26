/**
 * The Chrome DevTools Protocol over Chromium's `--remote-debugging-pipe`: JSON messages, each
 * ended by a NUL byte, written to the browser's fd 3 and read from its fd 4. No port is opened, so
 * nothing else on the dots computer (another dot, a page) can reach a dot's browser.
 *
 * Sessions are "flat" (Target.attachToTarget flatten: true): a page's commands carry its sessionId.
 */
export type CdpListener = (method: string, params: Record<string, unknown>, sessionId: string | undefined) => void

interface Pending {
  method: string
  ok(result: Record<string, unknown>): void
  fail(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

export class CdpError extends Error {}

export class Cdp {
  private next = 1
  private buf = ''
  private readonly pending = new Map<number, Pending>()
  private readonly listeners = new Set<CdpListener>()
  private closedWith: Error | null = null

  constructor(
    private readonly write: (text: string) => void,
    private readonly timeoutMs = 30_000
  ) {}

  /** Bytes from the browser (fd 4). */
  feed(chunk: Buffer | string): void {
    this.buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    for (;;) {
      const end = this.buf.indexOf('\0')
      if (end < 0) break
      const text = this.buf.slice(0, end)
      this.buf = this.buf.slice(end + 1)
      let msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: string }; sessionId?: string }
      try {
        msg = JSON.parse(text)
      } catch {
        continue
      }
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id)
        if (!p) continue
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.fail(new CdpError(`${p.method}: ${msg.error.message ?? 'failed'}`))
        else p.ok(msg.result ?? {})
      } else if (typeof msg.method === 'string') {
        for (const l of [...this.listeners]) l(msg.method, msg.params ?? {}, msg.sessionId)
      }
    }
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = this.timeoutMs): Promise<T> {
    if (this.closedWith) return Promise.reject(this.closedWith)
    const id = this.next++
    return new Promise<T>((ok, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        fail(new CdpError(`${method}: the browser did not answer in ${Math.round(timeoutMs / 1000)} s`))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { method, ok: ok as (r: Record<string, unknown>) => void, fail, timer })
      try {
        this.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`)
      } catch (e) {
        this.pending.delete(id)
        clearTimeout(timer)
        fail(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  on(listener: CdpListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The browser went away: every waiting call fails with `why`. */
  close(why: Error): void {
    if (this.closedWith) return
    this.closedWith = why
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.fail(why)
      this.pending.delete(id)
    }
    this.listeners.clear()
  }

  get closed(): boolean {
    return this.closedWith !== null
  }
}
