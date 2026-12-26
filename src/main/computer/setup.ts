import { PRIVACY_PANES_V2, type ComputerSetupState, type SetupStep } from '@shared/computer'

type Permissions = { accessibility: boolean; screenRecording: boolean }

export interface SetupDeps {
  perms(restart: boolean): Promise<Permissions>
  request(step: SetupStep): Promise<void>
  open(url: string): Promise<void>
  onState(s: ComputerSetupState): void
  finish(ok: boolean): void
  /** The helper came with a new name: the offer says why macOS asks again. */
  renamed?(): boolean
  pollMs?: number
}

export function paneUrls(step: SetupStep): string[] {
  return PRIVACY_PANES_V2[step]
}

function missing(p: Permissions, preferred?: SetupStep): SetupStep | undefined {
  if (preferred === 'screen' && !p.screenRecording) return 'screen'
  return !p.accessibility ? 'accessibility' : !p.screenRecording ? 'screen' : undefined
}

// One transient offer for the whole app. Only a deliberate press opens a pane.
// Focus and the bounded watch can update or retire the offer, never open Settings.
export class SetupFlow {
  private state: ComputerSetupState = { phase: 'idle' }
  private timer?: ReturnType<typeof setTimeout>
  private run = 0
  private opening = false

  constructor(private readonly d: SetupDeps) {}

  get current() { return this.state }

  private set(state: ComputerSetupState) {
    const { renamed: _, ...rest } = state
    this.state = rest.step && this.d.renamed?.() ? { ...rest, renamed: true } : rest
    this.d.onState(this.state)
  }

  private stop() {
    clearTimeout(this.timer)
    this.opening = false
    this.run++
  }

  offer(chatId: string, steps: SetupStep[]) {
    const step = steps[0]
    if (!step) return
    if (this.state.chatId === chatId && this.state.step === step) return
    this.stop()
    this.set({ phase: 'offered', chatId, step })
  }

  cancel() {
    this.stop()
    this.set({ phase: 'cancelled' })
    this.d.finish(false)
  }

  private complete() {
    this.stop()
    this.set({ phase: 'done' })
    this.d.finish(true)
  }

  async start(): Promise<ComputerSetupState> {
    if (this.opening || this.state.phase === 'waiting') return this.state
    this.opening = true
    const run = ++this.run
    const { chatId } = this.state
    try {
      const step = missing(await this.d.perms(true), this.state.step)
      if (run !== this.run) return this.state
      if (!step) {
        this.complete()
        return this.state
      }
      this.set({ phase: 'waiting', step, chatId })
      await this.d.request(step).catch(() => undefined)
      for (const url of paneUrls(step)) {
        if (run !== this.run) return this.state
        try {
          await this.d.open(url)
          if (run === this.run) this.watch(run, Date.now() + 120_000)
          return this.state
        } catch { /* Older macOS pane name next. */ }
      }
      if (run === this.run) this.set({ phase: 'offered', step, chatId })
    } catch {
      if (run === this.run) this.cancel()
    } finally {
      if (run === this.run) this.opening = false
    }
    return this.state
  }

  private watch(run: number, until: number) {
    this.timer = setTimeout(async () => {
      await this.refresh(false)
      if (run !== this.run) return
      if (Date.now() < until) this.watch(run, until)
      else this.set({ ...this.state, phase: 'offered' })
    }, this.d.pollMs ?? 1500)
  }

  async refresh(focus = true) {
    const run = this.run
    // Avoid respawning the helper on every timer tick. A return to Helm
    // can pick up a Screen Recording grant that requires a fresh process.
    const p = await this.d.perms(focus).catch(() => null)
    if (!p || run !== this.run || !this.state.step) return
    const step = missing(p, this.state.step)
    if (!step) this.complete()
    else if (step !== this.state.step || (focus && !this.opening && this.state.phase === 'waiting')) {
      this.stop()
      this.set({ phase: 'offered', step, chatId: this.state.chatId })
    }
  }
}
