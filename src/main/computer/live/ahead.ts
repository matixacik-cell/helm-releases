import type { FastModel, RequestLimit } from './decision'
import type { LiveState } from './session'
import type { LiveTrace } from './timing'

// The caller compares the words separately. Keep the clock in the key because
// an early choice can depend on the date or time that the request showed.
const key = (input: string) => {
  const { words: _words, ...rest } = JSON.parse(input)
  return JSON.stringify(rest)
}

/** The request for the user's whole words, sent when the user has just gone quiet instead
 *  of when the recogniser says so. Nothing in its answer is read before the user's
 *  words are final and the same. If the user goes on it is thrown away. */
export class Ahead {
  readonly at = Date.now()
  private readonly stop = new AbortController()
  private readonly key: string
  private readonly parts: string[] = []
  private ended = false
  private failed = false
  private heard = false
  private used: [number, number | undefined] | undefined
  private wake?: () => void

  constructor(model: FastModel, readonly words: string, input: string, private readonly limit: RequestLimit, trace: LiveTrace,
    /** The window in front as this request showed it. */
    readonly saw?: LiveState) {
    this.key = key(input)
    void this.load(model, input, trace)
  }

  private async load(model: FastModel, input: string, trace: LiveTrace) {
    let release: (() => void) | undefined
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(6000)])
    try {
      model.cancelWarm?.()
      release = await this.limit.acquire(signal)
      trace.mark('ahead_request', 'pilot')
      let size = 0
      const heard = () => {
        if (this.heard) return
        this.heard = true
        trace.mark('ahead_first_token', 'pilot')
        this.wake?.()
      }
      for await (const part of model.stream(input, signal, undefined, heard,
        (prompt, cached) => { this.used = [prompt, cached] })) {
        signal.throwIfAborted()
        size += part.length
        if (size > 16_384 || this.parts.length >= 512) throw Error('Oversized early Live decision')
        if (part.trim()) heard()
        this.parts.push(part)
        this.wake?.()
      }
      if (this.heard) trace.mark('ahead_ready', 'pilot')
    } catch { this.failed = true } finally {
      release?.()
      this.ended = true
      this.wake?.()
    }
  }

  cancel() { this.stop.abort() }

  /** Is this the request for `input`, and has it not failed? */
  fits(input: string) { return !this.failed && key(input) === this.key }

  /** The model, with this answer in place of the one request it belongs to.
   *  It already holds its place in the limit. */
  model(model: FastModel): FastModel {
    const read = this.read.bind(this)
    return Object.assign(Object.create(model) as FastModel, {
      stream: (...args: Parameters<FastModel['stream']>) => {
        return read(model, args)
      }
    })
  }

  private async *read(model: FastModel, args: Parameters<FastModel['stream']>): AsyncGenerator<string> {
    const [, signal, , first, usage] = args
    const stop = () => { this.cancel(); this.wake?.() }
    signal.addEventListener('abort', stop, { once: true })
    let next = 0
    try {
      for (;;) {
        signal.throwIfAborted()
        if (this.heard) first?.()
        while (next < this.parts.length) yield this.parts[next++]!
        if (this.ended) break
        await new Promise<void>(resolve => { this.wake = resolve })
        this.wake = undefined
      }
      // It broke before saying anything. Ask again, now with the real words.
      if (this.failed && !next) {
        const release = await this.limit.acquire(signal)
        try { return yield* model.stream(...args) } finally { release() }
      }
      if (this.failed) throw Error('Live answer broke off')
      if (this.used) usage?.(...this.used)
    } finally {
      signal.removeEventListener('abort', stop)
      this.cancel()
    }
  }
}
