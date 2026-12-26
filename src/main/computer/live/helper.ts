import { randomUUID } from 'node:crypto'
import type { ComputerHelper, HelperEvent } from '../helper'
import type { AppInfo } from '../safety'
import { isFrame } from '../shot-map'
import type { LiveSession } from './session'
import type { LiveFrame } from './frames'

// Keep the full budget even for a silent app. Only rechecked direct clicks may settle early.
export const liveSettle = { gap_ms: 0, settle_ms: 150, max_nodes: 220 }

/** Only watch an app after ComputerService has granted read access to it. */
export class AppWatch {
  private app?: AppInfo
  private token?: string
  private enabled = false
  private looking = false
  private newest?: LiveFrame
  private readonly waiters = new Set<() => void>()

  constructor(private readonly helper: ComputerHelper, private readonly session: Pick<LiveSession, 'signal' | 'observed'>) {}

  select(app: AppInfo, frames = false): void {
    if (!app.pid || !this.helper.capabilities?.watch) return
    const enabled = (frames || this.looking) && !!this.helper.capabilities.frames
    if (this.app?.pid === app.pid && this.enabled === enabled) return
    this.clear()
    this.app = app
    this.enabled = enabled
    const watch = this.token = randomUUID()
    void this.helper.call('watch', { app: String(app.pid), on: true, ...(enabled ? { frames: true, watch } : {}) }).then(r => {
      if (this.token === watch && r.frames === false) {
        this.enabled = false
        this.reset()
      }
    }).catch(() => {
      if (this.token === watch) this.close()
    })
  }

  /** Pictures of this one window until `rest()`, for the eyes. */
  look(app: AppInfo) {
    this.looking = true
    this.select(app)
    return this.latest(app.name)
  }

  rest(): void {
    if (!this.looking) return
    this.looking = false
    if (this.app) this.select(this.app)
  }

  receive(e: HelperEvent): void {
    if (e.event === 'ready') this.clear()
    if (!this.app) return
    if (e.event === 'frame_reset' && e.watch === this.token) { this.reset(); return }
    if ((e.app as AppInfo | undefined)?.pid !== this.app.pid) return
    if (e.event === 'changes' && typeof e.changes === 'string') this.session.observed(this.app.name, e.changes)
    if (!this.enabled || e.event !== 'frame' || e.watch !== this.token) return
    const { frame, width, height, window, jpeg, captured_ms: captured, time_ms: sent } = e
    if (!isFrame(frame) || typeof width !== 'number' || typeof height !== 'number' ||
        ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 1280) ||
        typeof window !== 'number' || !Number.isSafeInteger(window) || window <= 0 ||
        typeof captured !== 'number' || !Number.isFinite(captured) || captured < 0 ||
        typeof sent !== 'number' || !Number.isFinite(sent) || sent + 1 < captured ||
        typeof jpeg !== 'string' || !jpeg || jpeg.length > 4_000_000 ||
        (this.newest && captured <= this.newest.captured)) return
    // Helper uptime and renderer wall time have different origins. Carry
    // capture-to-encode latency across the pipe, then use a monotonic clock.
    this.newest = { frame, width, height, jpeg, captured, window, watch: this.token!,
      at: performance.now() - Math.max(0, sent - captured), pid: this.app.pid!,
      app: (this.app.bundleId || this.app.name).toLowerCase(), label: this.app.name }
    this.wake()
  }

  current(frame: LiveFrame) {
    return this.newest?.watch === frame.watch && this.newest.window === frame.window
  }

  // Wait only for cold start or the first update after dispatch. A static
  // window can keep its last frame indefinitely. Never request a screenshot.
  async latest(app: string, after?: number): Promise<LiveFrame | undefined> {
    if (!this.enabled || this.app?.name !== app || this.session.signal.aborted) return
    const token = this.token
    if (!this.newest || (after !== undefined && this.newest.at < after)) {
      await new Promise<void>(resolve => {
        const wake = () => {
          // A buffer captured before dispatch can still be in the encoder.
          if (!this.newest || after === undefined || this.newest.at >= after) finish()
        }
        const finish = () => {
          clearTimeout(timer)
          this.waiters.delete(wake)
          this.session.signal.removeEventListener('abort', finish)
          resolve()
        }
        const timer = setTimeout(finish, this.newest ? 350 : 900)
        this.waiters.add(wake)
        this.session.signal.addEventListener('abort', finish, { once: true })
      })
    }
    if (token === this.token && !this.session.signal.aborted) return this.newest
  }

  private wake() { for (const fn of this.waiters) fn() }
  private reset() { this.newest = undefined; this.wake() }
  private clear() {
    this.app = undefined
    this.token = undefined
    this.enabled = false
    this.reset()
  }

  close(): void {
    if (!this.app) return
    this.clear()
    void this.helper.call('watch', { on: false }).catch(() => undefined)
  }
}
