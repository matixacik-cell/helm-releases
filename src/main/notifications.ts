/**
 * Silent Mac notifications + the Dock badge (Needs you count).
 *
 * The renderer asks for a notification when a chat finishes or needs the user's OK;
 * this module shows it ONLY while Helm is not the focused app, always with
 * `silent: true`, and a click brings Helm
 * forward on that chat. In hidden test runs nothing is shown: the request is
 * recorded in `log` (the e2e test reads it through __helmTest).
 */
import type { NotifyRequest } from '@shared/ipc'

export interface NotifyWindow {
  isDestroyed(): boolean
  isFocused(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  show(): void
  restore(): void
  focus(): void
  webContents: { send(channel: string, ...args: unknown[]): void }
}

/** The bits of Electron this needs (passed in so tests run without Electron). */
export interface NotifyDeps {
  getWindow(): NotifyWindow | null
  /** true = test run: record, never show. */
  hidden: boolean
  /** Build and show a native notification; returns false if the system cannot. */
  showNative?(opts: { title: string; body: string; silent: true }, onClick: () => void): boolean
  setDockBadge?(text: string): void
  focusApp?(): void
  clickedChannel: string
}

export interface NotifyRecord extends NotifyRequest {
  at: number
  silent: true
}

/** Notify only when the user is not looking at Helm. */
export function shouldNotify(win: Pick<NotifyWindow, 'isFocused' | 'isVisible' | 'isMinimized'> | null): boolean {
  if (!win) return true
  return !(win.isVisible() && !win.isMinimized() && win.isFocused())
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

export class Notifier {
  /** Every notification Helm decided to show (shown for real only outside tests). */
  readonly log: NotifyRecord[] = []
  badge = ''

  constructor(private readonly deps: NotifyDeps) {}

  show(req: NotifyRequest): boolean {
    const chatId = String(req?.chatId ?? '')
    if (!chatId) return false
    const win = this.deps.getWindow()
    if (!this.deps.hidden && !shouldNotify(win)) return false
    const title = clip(String(req.title ?? 'Tinihero'), 80)
    const body = clip(String(req.body ?? ''), 180)
    this.log.push({ chatId, title, body, at: Date.now(), silent: true })
    if (this.deps.hidden) return true
    return this.deps.showNative?.({ title, body, silent: true }, () => this.click(chatId)) ?? false
  }

  /** The user clicked a notification: bring Helm forward and open the chat. */
  click(chatId: string): void {
    const win = this.deps.getWindow()
    if (!win || win.isDestroyed()) return
    if (!this.deps.hidden) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      this.deps.focusApp?.()
    }
    win.webContents.send(this.deps.clickedChannel, chatId)
  }

  setBadge(count: number): void {
    const n = Math.max(0, Math.floor(Number(count) || 0))
    this.badge = n > 0 ? String(n) : ''
    this.deps.setDockBadge?.(this.badge)
  }
}
