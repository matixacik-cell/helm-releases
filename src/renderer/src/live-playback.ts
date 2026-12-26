import { REPLY_SAMPLE_RATE, type VoiceEvent } from '@shared/live-voice'
import { Voicing } from './live-voicing'

const fade = 0.012

export class LivePlayback {
  private gain?: GainNode
  private next = 0
  private id = 0
  private audible = false
  private finished = false
  private tail?: number
  private retired = 0
  private sources = new Set<AudioBufferSourceNode>()
  private chunks: { at: number; samples: Float32Array; offset: number }[] = []
  private offset = 0
  private detector = new Voicing()
  private held?: Float32Array[]

  constructor(private readonly context: AudioContext, private readonly output: AudioNode,
    private readonly emit: (e: VoiceEvent) => void) {}

  private fadeOut() {
    const now = this.context.currentTime
    this.gain?.gain.cancelAndHoldAtTime(now)
    this.gain?.gain.linearRampToValueAtTime(0, now + fade)
    for (const source of this.sources) {
      source.onended = null
      source.stop(now + fade)
    }
    this.sources.clear()
    this.gain = undefined
    return now + fade
  }

  quiet() {
    this.fadeOut()
    this.reset()
  }

  voicing(packets: number, pauseId?: number) {
    this.detector.packets = packets
    this.detector.reset()
    if (pauseId !== undefined) {
      if (pauseId !== this.id || this.held || !this.audible) return
      const cut = this.fadeOut()
      // Keep exactly the unsounded samples, including audio scheduled in
      // advance. New packets join this same reply until confirmation.
      this.held = []
      for (const { at, samples } of this.chunks) {
        const first = Math.max(0, Math.round((cut - at) * REPLY_SAMPLE_RATE))
        if (first < samples.length) {
          this.held.push(samples.subarray(first))
          this.offset -= (samples.length - first) / REPLY_SAMPLE_RATE
        }
      }
      this.chunks = []
      this.next = 0
      this.emit({ type: 'position', id: this.id, seconds: this.offset })
    } else if (this.held) {
      const remaining = this.held
      this.held = undefined
      for (const samples of remaining) this.schedule(samples)
      if (this.finished) this.finish(this.id)
    }
  }

  private reset() {
    this.retired = Math.max(this.retired, this.id)
    this.held = this.gain = undefined
    this.id = this.next = this.offset = 0
    this.tail = undefined
    this.finished = this.audible = false
    this.chunks = []
    this.detector.reset()
  }

  finish(id: number) {
    if (id <= this.retired || this.id && this.id !== id) return
    this.id = id
    this.finished = true
    if (!this.held && !this.sources.size) {
      this.emit({ type: 'played', id })
      this.reset()
    }
  }

  microphone(bytes: Uint8Array) {
    if (!this.audible || this.held || !this.detector.packets) return
    const now = this.context.currentTime
    if (this.detector.detect(bytes, () => this.chunks, now)) this.emit({ type: 'voiced', id: this.id })
  }

  position() {
    const ctx = this.context
    const now = ctx.currentTime - ctx.baseLatency - (ctx.outputLatency || 0)
    while (this.chunks.length > 1 && this.chunks[1]!.at < now - 0.32) this.chunks.shift()
    if (!this.audible) return
    // Device time can lag a scheduled source. Exclude network underruns.
    const chunk = this.chunks.findLast(c => c.at <= now)
    if (chunk) this.emit({ type: 'position', id: this.id,
      seconds: chunk.offset + Math.min(now - chunk.at, chunk.samples.length / REPLY_SAMPLE_RATE) })
  }

  play(id: number, bytes: Uint8Array) {
    if (id <= this.retired || id < this.id) return
    if (this.id && this.id !== id) this.quiet()
    this.id = id
    const data = this.tail === undefined ? bytes : new Uint8Array([this.tail, ...bytes])
    this.tail = data.length % 2 ? data.at(-1) : undefined
    const samples = new Int16Array(data.buffer, data.byteOffset, Math.floor(data.length / 2))
    if (!samples.length) return
    const floats = new Float32Array(samples.length)
    for (let i = 0; i < samples.length; i++) floats[i] = samples[i]! / 32768
    if (this.held) this.held.push(floats)
    else this.schedule(floats)
  }

  private schedule(samples: Float32Array) {
    const id = this.id
    const ctx = this.context
    if (!this.gain) {
      this.gain = ctx.createGain()
      this.gain.connect(this.output)
      if (this.audible) {
        this.gain.gain.setValueAtTime(0, ctx.currentTime)
        this.gain.gain.linearRampToValueAtTime(1, ctx.currentTime + fade)
      }
    }
    const buffer = ctx.createBuffer(1, samples.length, REPLY_SAMPLE_RATE)
    buffer.getChannelData(0).set(samples)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(this.gain)
    source.onended = () => {
      if (this.sources.delete(source) && this.finished) this.finish(id)
    }
    this.sources.add(source)
    const at = Math.max(ctx.currentTime, this.next)
    this.chunks.push({ at, samples, offset: this.offset })
    this.offset += buffer.duration
    source.start(at)
    this.next = at + buffer.duration
    if (!this.audible) {
      const first = samples.findIndex(v => Math.abs(v) > 160 / 32768)
      if (first < 0) return
      const onset = at + first / REPLY_SAMPLE_RATE
      setTimeout(() => {
        if (this.id === id && !this.audible && ctx.state === 'running') {
          this.audible = true
          this.emit({ type: 'playing', id })
        }
      }, Math.ceil(1000 * (onset - ctx.currentTime + ctx.baseLatency)))
    }
  }
}
