import type { VoiceLanguage, VoiceEvent, VoiceLevels, VoiceStatus, VoiceState, VoiceOwner } from '@shared/live-voice'
import { EchoGuard, wordsOf } from './echo'
import { asksNothing } from './utterance'
import type { Conversation } from './conversation'
import { Jobs } from './jobs'

export interface Connection {
  close(): Promise<void>
  quiet(id?: number): void
  heard?(id: number): string
  voicing?(packets: number, pauseId?: number): void
  mute(muted: boolean): void
  /** held: fetch the sound now, play it at release. */
  say(id: number, text: string, language?: VoiceLanguage, tail?: Promise<string>, held?: boolean): void
  hold?(id: number): void
  release?(id: number): void
}

export interface CallOptions {
  available(): boolean
  cancelWarm?(): void
  permission(): Promise<boolean>
  idleSeconds(): number
  maxSeconds: number
  attempts: number
  connect(receive: (e: VoiceEvent) => void): Connection
  conversation(chatId: string, access: 'ask' | 'full', output: {
    activity(): void; changed(): void; quiet(id?: number): void; release(id: number): void; say(text: string, language?: VoiceLanguage, tail?: Promise<string>, held?: boolean): number
  }, jobs: Jobs): Pick<Conversation, 'receive' | 'dispose' | 'busy' | 'stop' | 'mute'> & Partial<Pick<Conversation, 'interruptSpeech' | 'driving' | 'watching' | 'context' | 'modelEvent' | 'owns' | 'bubble' | 'modelFailed' | 'modelStarted' | 'typed'>> & { readonly listening?: boolean }
  status(s: VoiceStatus | null): void
  level(v: VoiceLevels): void
  usage(start: number, end: number): number
  timing?(phase: 'live_capture_ms' | 'live_connect_ms', pressedAt: number, readyAt: number): void
  measure?(e: VoiceEvent): void
}

type Owner = VoiceOwner

/** A single connection across all panes. Invalidate callbacks synchronously,
 * then await teardown before a new caller or dictation takes the microphone. */
export class VoiceCall {
  private owner?: Owner
  private connection?: Connection
  private conversation?: ReturnType<CallOptions['conversation']>
  // Work handed to the chat. It outlives a dropped connection and the call.
  private jobs?: Jobs
  private released = Promise.resolve()
  private generation = 0
  private audio = 0
  // known: a start that asks for nothing, already weighed against this reply.
  private reply?: { id: number; text: string; partial: string; known?: string }
  private settling?: ReturnType<typeof setTimeout>
  private echo = new EchoGuard()
  private partial = ''
  private onset?: Extract<VoiceEvent, { type: 'hearing' }>
  private last = 0
  private attempts = 0
  private pressedAt?: number
  private capturing = false
  private since = 0
  private muted = false
  private shown: VoiceState = 'idle'
  private holdUntil = 0
  private breathUntil = 0
  private idleAt = 0
  private transition?: ReturnType<typeof setTimeout>
  private hearing = false
  private speaking = false
  private lastLevel = -Infinity
  private denied = false
  private notice?: string
  private provisional?: ReturnType<typeof setTimeout>
  private falseStops = 0
  private get packets() { return this.falseStops === 0 ? 5 : this.falseStops === 1 ? 7 : 0 }
  private tick?: ReturnType<typeof setInterval>
  private deadline?: ReturnType<typeof setTimeout>
  private retry?: ReturnType<typeof setTimeout>

  constructor(private readonly o: CallOptions) {}

  get chatId() { return this.owner?.chatId }
  context(owner: Owner) {
    if (!this.owner || owner.chatId !== this.owner.chatId) return
    if (owner.access !== this.owner.access) return void this.off()
    Object.assign(this.owner, { plan: !!owner.plan, history: owner.history, brain: owner.brain, model: owner.model })
    this.conversation?.context?.(this.owner)
  }
  private work(chatId: string) { return this.jobs?.chatId === chatId ? this.jobs : undefined }
  owns(chatId: string, id: string) { return !!this.work(chatId)?.owns(id) }
  requestWords(chatId: string, id: string) { return this.work(chatId)?.list.find(job => job.id === id)?.words }
  requestTrace(chatId: string, id: string) { return this.work(chatId)?.list.find(job => job.id === id)?.trace }
  bubble(chatId: string, id: string) {
    if (this.chatId === chatId) this.conversation?.bubble?.(id)
  }
  modelFailed(chatId: string, id: string, removed = false) {
    if (this.chatId === chatId && this.conversation) return this.conversation.modelFailed?.(id, removed)
    this.work(chatId)?.fail(id, 'The chat couldn’t start it.')
  }
  /** Judged before the chat shows a typed line: hide it, or answer it here. */
  async typed(chatId: string, text: string) {
    if (this.chatId === chatId) return this.conversation?.typed?.(text)
  }
  get driving() { return !!this.conversation?.driving }
  modelStarted(chatId: string, id?: string) {
    if (this.chatId === chatId && this.conversation) return this.conversation.modelStarted?.(id)
    if (id) this.work(chatId)?.start(id)
  }
  modelEvent(event: import('@shared/engine').EngineEvent) {
    if (this.chatId === event.chatId && this.conversation) return this.conversation.modelEvent?.(event)
    this.work(event.chatId)?.event(event)
  }
  private get state(): VoiceState {
    if (this.muted) return 'muted'
    if (this.provisional) return 'listening'
    return this.speaking ? 'speaking' : this.hearing || this.conversation?.listening ? 'listening'
      : this.conversation?.busy ? 'working' : 'idle'
  }

  get status(): VoiceStatus | null {
    if (!this.o.available()) return null
    return { state: this.shown, chatId: this.chatId, access: this.owner?.access, ready: !!this.since,
      capturing: this.capturing, canStop: !!(this.conversation?.busy || this.conversation?.watching || this.reply),
      minutes: this.o.usage(0, Date.now()), denied: this.denied, notice: this.notice }
  }

  // Only delay presentation. Speech, approval readiness and computer actions
  // use the actual events, including when a short state never reaches the UI.
  private publish() {
    clearTimeout(this.transition)
    const next = this.state
    const now = Date.now()
    if (next !== 'idle') this.idleAt = 0
    if (!this.since || next === 'muted' || this.shown === 'muted') {
      this.shown = next
      this.holdUntil = this.breathUntil = this.idleAt = 0
    } else if (next !== this.shown) {
      // The reply may still be buffering when the job finishes.
      if (next === 'idle' && !this.idleAt) this.idleAt = now + 450
      const due = Math.max(this.holdUntil, this.idleAt, this.shown === 'listening' ? this.breathUntil : 0)
      if (due > now) this.transition = setTimeout(() => this.publish(), due - now)
      else {
        this.shown = next
        this.holdUntil = now + 600
      }
    }
    this.o.status(this.status)
  }

  apply() {
    if (!this.o.available()) void this.off()
    else this.publish()
  }

  async start(owner: Owner, pressedAt = Date.now()) {
    if (this.owner || !this.o.available()) return
    const now = Date.now()
    this.pressedAt = Number.isSafeInteger(pressedAt) && pressedAt <= now && now - pressedAt < 60_000 ? pressedAt : now
    this.owner = owner
    // The chat has whatever ended between two calls. Never report it late.
    if (this.jobs?.chatId === owner.chatId) this.jobs.leave()
    else this.jobs = new Jobs(owner.chatId)
    this.muted = false
    this.denied = false
    this.notice = undefined
    this.attempts = 0
    this.falseStops = 0
    const generation = ++this.generation
    this.publish()
    await this.released
    if (generation !== this.generation) return
    const granted = await this.o.permission().catch(() => false)
    if (generation !== this.generation) return
    if (!granted) {
      this.denied = true
      return this.off()
    }
    this.open(owner)
  }

  private open(owner: Owner) {
    if (owner !== this.owner) return
    if (!this.o.available()) return void this.off()
    const generation = ++this.generation
    const current = () => this.generation === generation
    const activity = () => { this.last = Date.now() }
    const fail = async () => {
      if (!current()) return
      if (++this.attempts > this.o.attempts) return this.off('Live lost the call. Turn Live on to try again.')
      const lostInput = this.capturing && !this.since
      await this.release()
      if (this.owner === owner && lostInput) this.notice = 'Live lost the connection. Please repeat your request.'
      if (this.owner === owner) this.retry = setTimeout(() => this.open(owner), 800 * this.attempts)
    }
    this.deadline = setTimeout(fail, 15_000)
    try {
      this.connection = this.o.connect(e => {
        if (!current()) return
        this.o.measure?.(e)
        if (e.type === 'closed' || e.type === 'failed') { void fail(); return }
        if (e.type === 'capturing') {
          if (!this.capturing && this.pressedAt !== undefined) this.o.timing?.('live_capture_ms', this.pressedAt, Date.now())
          this.capturing = true
          this.publish()
          return
        }
        if (e.type === 'connected' && !this.since) {
          // A reconnect has a new audio page but continues the same call.
          if (this.falseStops) this.connection?.voicing?.(this.packets)
          this.since = Date.now()
          if (this.pressedAt !== undefined) {
            this.o.timing?.('live_connect_ms', this.pressedAt, this.since)
            this.pressedAt = undefined
          }
          activity()
          clearTimeout(this.deadline)
          this.deadline = setTimeout(() => void this.off('Live reached its call limit.'), (this.o.maxSeconds - 1) * 1000)
          this.conversation = this.o.conversation(owner.chatId, owner.access, {
            activity, changed: () => { if (current()) this.publish() },
            quiet: id => { if (current()) this.quiet(id) },
            release: id => { if (current()) this.connection?.release?.(id) },
            say: (text, language, tail, held) => {
              const id = ++this.audio
              if (current()) {
                if (this.reply) this.quiet(this.reply.id)
                this.reply = { id, text, partial: this.partial }
                const rest = tail?.then(suffix => {
                  if (!suffix || !current() || this.reply?.id !== id) return ''
                  this.reply.text += ' ' + suffix
                  if (this.speaking) this.echo.start(this.reply.text)
                  return suffix
                })
                if (held) this.connection?.say(id, text, language, rest, true)
                else this.connection?.say(id, text, language, rest)
              }
              return id
            }
          }, this.jobs!)
          this.conversation.context?.(owner)
          this.tick = setInterval(() => {
            const now = Date.now()
            // Someone who asked to be told is waiting for a voice, not for silence.
            if (!this.conversation?.busy && !this.conversation?.watching && now - this.last >= this.o.idleSeconds() * 1000) {
              void this.off('Live stopped after a quiet spell.')
            } else if (now - this.since >= 5000) {
              this.o.usage(this.since, now)
              this.since = now
              this.publish()
            }
          }, 1000)
          this.publish()
        } else if (e.type === 'level') {
          const now = performance.now()
          if (!this.muted && now - this.lastLevel >= 1000 / 30) {
            this.lastLevel = now
            this.o.level(e.value)
          }
        } else if (e.type === 'voiced') {
          if (this.muted || !this.speaking || this.reply?.id !== e.id || this.provisional || !this.packets) return
          // Keep the stream, echo reference and heard prefix intact. A real
          // word still runs quiet() immediately, including during this pause.
          const id = e.id
          this.connection?.voicing?.(this.packets, id)
          this.provisional = setTimeout(() => {
            this.provisional = undefined
            if (!current() || this.reply?.id !== id) return
            this.falseStops++
            this.connection?.voicing?.(this.packets)
            this.publish()
          }, 1100)
          this.holdUntil = 0
          this.publish()
        } else {
          const user = e.type === 'hearing' || e.type === 'turn-end' || e.type === 'words'
          if ((user || e.type === 'still') && this.muted) return
          // Scribe emits hearing immediately before the first transcript,
          // including for echo. Don't open a turn or arm a card on that alone.
          if (e.type === 'hearing' && (this.reply || this.echo.active)) { this.onset = e; return }
          if (e.type === 'words' && e.role === 'user') {
            const text = this.echo.accept(e.text, e.final, this.partial)
            if (!text) {
              if (e.final) this.onset = undefined
              return
            }
            e = { ...e, text }
            const words = wordsOf(text)
            const reply = this.reply
            if (reply && !reply.partial && !this.speaking && asksNothing(text)) {
              // "So", and not a sound of the reply yet. Nothing in it changes
              // the answer, so the answer waits for more words, not for good.
              reply.known = words
              this.connection?.hold?.(reply.id)
              clearTimeout(this.settling)
              if (e.final) this.connection?.release?.(reply.id)
              else this.settling = setTimeout(() => { if (current()) this.connection?.release?.(reply.id) }, 1000)
            } else if (reply && reply.known !== words && (!reply.partial || this.speaking && reply.partial !== words)) {
              this.hearing = true
              this.quiet(reply.id, !reply.partial)
            }
            // Once the partial commits, further words belong to a new turn,
            // even if the answer began streaming before the commit.
            if (e.final && this.reply) this.reply.partial = ''
            if (this.onset) this.conversation?.receive(this.onset)
            this.onset = undefined
            this.partial = e.final ? '' : words
          }
          const before = this.state
          if (e.type === 'hearing' || (e.type === 'words' && e.role === 'user')) activity()
          if (user) this.breathUntil = e.type === 'turn-end' && this.hearing ? Date.now() + 900 : 0
          if (e.type === 'hearing') this.hearing = true
          if (e.type === 'turn-end') this.hearing = false
          if (e.type === 'words' && e.role === 'user') this.hearing = !e.final
          if (e.type === 'playing' || e.type === 'played') {
            if (e.id !== this.reply?.id) return
            this.speaking = e.type === 'playing'
            if (this.speaking) {
              this.connection?.release?.(e.id)
              this.echo.start(this.reply.text)
            } else {
              this.clearPause()
              this.echo.end()
              this.reply = undefined
            }
          }
          this.conversation?.receive(e)
          if (before !== this.state || user && e.type !== 'words' || e.type === 'words' && e.final) this.publish()
        }
      })
      // A mute while waiting for permission or reconnect must cover the buffer too.
      if (this.muted) this.connection.mute(true)
    } catch { void fail() }
  }

  mute(muted: boolean) {
    if (!this.owner || this.muted === muted) return
    this.muted = muted
    this.echo = new EchoGuard()
    this.partial = ''
    this.onset = undefined
    this.clearPause()
    this.hearing = false
    this.connection?.mute(muted)
    this.conversation?.mute(muted)
    this.publish()
  }

  private clearPause() {
    clearTimeout(this.provisional)
    this.provisional = undefined
  }

  quiet(id?: number, retire = false) {
    const reply = this.reply
    if (id !== undefined && id !== reply?.id) return
    this.clearPause()
    clearTimeout(this.settling)
    const prefix = this.speaking && reply ? this.connection?.heard?.(reply.id) ?? '' : undefined
    this.reply = undefined
    this.connection?.quiet(id)
    if (reply) this.conversation?.interruptSpeech?.(reply.id, prefix, retire)
    if (this.speaking) {
      this.echo.end()
      this.speaking = false
      this.holdUntil = 0
      this.publish()
    }
  }
  stopJob() {
    if (!this.conversation) return false
    this.conversation.stop(true)
    return true
  }

  private release() {
    this.generation++
    clearInterval(this.tick)
    clearTimeout(this.deadline)
    clearTimeout(this.retry)
    clearTimeout(this.settling)
    this.conversation?.dispose()
    this.conversation = undefined
    this.reply = undefined
    this.partial = ''
    this.echo = new EchoGuard()
    this.clearPause()
    if (this.since) this.o.usage(this.since, Date.now())
    this.since = 0
    this.capturing = false
    this.hearing = this.speaking = false
    if (!this.owner) this.muted = false
    const conn = this.connection
    this.connection = undefined
    if (conn) this.released = conn.close()
    this.publish()
    return this.released
  }

  off(notice?: string) {
    this.o.cancelWarm?.()
    this.owner = undefined
    this.notice = notice
    return this.release()
  }
}
