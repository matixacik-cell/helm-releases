import { REPLY_SAMPLE_RATE } from '@shared/live-voice'

interface Alignment {
  characters: string[]
  character_end_times_seconds: number[]
}

// Keep the text in main. Only the device clock comes back from the page.
// Without alignment, report an unknown cutoff rather than guessing a word.
export class SpeechStream {
  private duration = 0
  private decoded = ''
  private ends: number[] = []
  private continuation?: SpeechStream
  private pending = ''
  private decoder = new TextDecoder()

  constructor(private readonly text: string) {}

  // Fetch both parts as soon as their text is available. The second reader
  // waits on the first so the renderer gets one contiguous stream in order.
  async play(tail: Promise<string> | undefined, signal: AbortSignal, send: (bytes: Uint8Array) => void,
    synthesize: (text: string, previousText?: string) => Promise<ReadableStream<Uint8Array>>) {
    const pump = async (part: SpeechStream, previous?: Promise<void>) => {
      const audio = await synthesize(part.text, previous ? this.text : undefined)
      const reader = audio.getReader()
      try {
        if (previous) await previous
        while (!signal.aborted) {
          const { value, done } = await reader.read()
          if (signal.aborted) break
          part.read(value, send)
          if (done) break
        }
      } finally { await reader.cancel().catch(() => undefined) }
    }
    const first = pump(this)
    await Promise.all([first, tail?.then(rest => {
      if (!rest || signal.aborted) return
      this.continuation = new SpeechStream(rest)
      return pump(this.continuation, first)
    })])
  }

  heard(seconds: number): string {
    if (this.continuation && this.duration > 0 && seconds >= this.duration) {
      const rest = this.continuation.heard(seconds - this.duration)
      if (rest) return this.text + ' ' + rest
    }
    let count = 0
    for (const word of this.text.matchAll(/\S+/g)) {
      const end = word.index + word[0].length
      if (!(this.ends[end - 1]! <= seconds)) break
      count = end
    }
    return this.text.slice(0, count)
  }

  read(chunk: Uint8Array | undefined, send: (bytes: Uint8Array) => void) {
    this.pending += this.decoder.decode(chunk, { stream: !!chunk })
    const lines = this.pending.split('\n')
    this.pending = chunk ? lines.pop()! : ''
    if (this.pending.length > 4_000_000) throw Error('Oversized voice packet')
    for (const line of lines) {
      if (!line.trim()) continue
      const packet = JSON.parse(line) as { audio_base64: string; alignment?: Alignment }
      const bytes = Buffer.from(packet.audio_base64, 'base64')
      const a = packet.alignment
      if (a?.characters && a.character_end_times_seconds) {
        const times = a.character_end_times_seconds
        const base = (times[0] ?? 0) < this.duration ? this.duration : 0
        for (const [i, c] of a.characters.entries()) {
          if (!this.text.startsWith(c, this.decoded.length)) break
          const end = times[i]
          if (end === undefined || !Number.isFinite(end) || end < 0) break
          this.decoded += c
          while (this.ends.length < this.decoded.length) this.ends.push(base + end)
        }
      }
      this.duration += bytes.length / (2 * REPLY_SAMPLE_RATE)
      if (bytes.length) send(bytes)
    }
  }
}
