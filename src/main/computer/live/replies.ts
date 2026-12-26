import type { LiveTrace } from './timing'

interface Reply {
  number: number
  trace: LiveTrace
  said: string[]
  line: string
  tail?: Promise<string>
  /** Prepared while the user still talks. Not said until the turn confirms it. */
  early?: boolean
}

// Audio has a single owner, independent of the desktop and model jobs.
// The only reason to hold text is a permission question on the microphone.
export class LiveReplies {
  private latest = 0
  private held?: Reply
  private playing?: Reply & { id: number }
  readonly recent: string[] = []

  get busy() { return !!this.held || !!this.playing }

  private advance(number: number) {
    this.latest = Math.max(this.latest, number)
    if (this.held && this.held.number < this.latest) {
      this.drop(this.held)
      this.held = undefined
    }
  }

  offer(turn: Pick<Reply, 'number' | 'trace' | 'said'>, line: string, tail?: Promise<string>, early?: boolean) {
    const reply = { number: turn.number, trace: turn.trace, said: turn.said, line, tail, early }
    if (reply.number < this.latest) return this.drop(reply)
    this.advance(reply.number)
    if (this.held) this.drop(this.held)
    this.held = reply
  }

  flush(say: (line: string, tail?: Promise<string>, early?: boolean) => number) {
    if (!this.held) return
    const reply = this.held
    this.held = undefined
    const { trace, line } = reply
    if (!reply.early) this.queued(trace)
    // say may synchronously report the previous playback cut short.
    const playing = { ...reply, id: 0 }
    const tail = reply.tail?.then(rest => {
      if (!rest || this.playing !== playing) return ''
      const slot = reply.said.indexOf(line)
      playing.line += ' ' + rest
      if (slot >= 0) reply.said[slot] = playing.line
      this.recent[this.recent.length - 1] = playing.line
      return rest
    })
    playing.id = say(line, tail, reply.early)
    this.playing = playing
    this.recent.push(line)
    if (this.recent.length > 10) this.recent.shift()
  }

  queued(trace: LiveTrace) {
    if (!trace.prompted) { trace.prompted = true; trace.mark('first_speech') }
    trace.mark('speech_queued')
  }

  // The user went on before a sound of it. The same turn answers everything.
  reopen(number: number) { this.latest = Math.min(this.latest, number) }

  private drop(reply: Reply, prefix?: string) {
    // Shared with both ongoing and finished turns. Preserve the slot for
    // decision bookkeeping so a cut doesn't make the model retry the line.
    const index = reply.said.indexOf(reply.line)
    if (index < 0) return
    // A late completion must not hide an earlier audible prefix from
    // the next decision, which sees the last entry of each past turn.
    if (prefix === undefined && index > 0) {
      reply.said.splice(index, 1)
      return
    }
    reply.said[index] = prefix === undefined ? '[not spoken]'
      : prefix ? prefix + ' [cut off]' : '[cut off before a confirmed word]'
  }

  interrupt(id: number, prefix: string | undefined, retire: boolean) {
    const reply = this.playing
    if (reply?.id !== id) return
    this.playing = undefined
    this.drop(reply, prefix)
    this.recent.pop()
    if (prefix) this.recent.push(prefix)
    if (retire) this.advance(reply.number + 1)
    return reply.number
  }

  silence(quiet: (id: number) => void, number?: number) {
    if (this.held && (number === undefined || this.held.number === number)) {
      this.drop(this.held)
      this.held = undefined
    }
    const reply = this.playing
    if (reply && (number === undefined || reply.number === number)) {
      quiet(reply.id)
      this.playing = undefined
    }
  }

  audible(id: number) {
    if (this.playing?.id !== id) return
    this.playing.trace.audible()
    return this.playing.number
  }

  ended(id: number) {
    if (this.playing?.id !== id) return
    this.playing.trace.mark('done_spoken')
    this.playing = undefined
  }
}

// Bound a single reply, including any continuation, at a word boundary.
function bounded(text: string) {
  const clean = text.trim().replace(/\s+/g, ' ')
  if (clean.length <= 720) return clean
  const last = clean.lastIndexOf(' ', 720)
  return clean.slice(0, last < 0 ? 720 : last)
}

// A completed say field repeats its streamed prefix. Resolve at most one
// tail, and never leave the player waiting on cancellation or a stream error.
export class SpokenLine {
  private prefix = ''
  private resolve?: (tail: string) => void
  constructor(private readonly speak: (line: string, tail?: Promise<string>) => void) {}

  get started() { return !!this.prefix }

  start(sentence: string) {
    if (this.started) return
    this.prefix = bounded(sentence)
    this.speak(this.prefix, new Promise(resolve => { this.resolve = resolve }))
  }

  read(text: string, finished: boolean) {
    if (!finished) {
      // Raw model streams also split tokens at arbitrary packet boundaries.
      const first = /^(.+?[.!?])\s+\S/.exec(text)?.[1]
      if (first?.includes(' ')) this.start(first)
      return
    }
    const full = bounded(text)
    if (this.started) {
      this.finish(full.startsWith(this.prefix + ' ') ? full.slice(this.prefix.length + 1) : '')
    } else if (full) {
      this.prefix = full
      this.speak(full)
    }
  }

  finish(tail = '') {
    this.resolve?.(tail)
    this.resolve = undefined
  }
}
