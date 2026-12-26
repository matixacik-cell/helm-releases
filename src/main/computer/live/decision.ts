import { SpokenLine } from './replies'
import { setTimeout as sleep } from 'node:timers/promises'
import type { LiveTrace } from './timing'
import type { LiveFrame } from './frames'

// Shared by listening, follow-up observations and all utterances in a call.
// A cancelled waiter leaves no queued work behind.
export class RequestLimit {
  private starts: number[] = []
  private resumeAt = 0
  private failures = 0

  busy() {
    this.resumeAt = performance.now() + Math.min(8000, 1000 * 2 ** Math.min(this.failures++, 3))
  }

  success() { this.failures = 0 }

  private readonly active = new Set<Promise<void>>()
  async acquire(signal: AbortSignal): Promise<() => void> {
    for (;;) {
      signal.throwIfAborted()
      if (this.active.size >= 2) {
        await Promise.race(this.active)
        continue
      }
      const now = performance.now()
      if (now < this.resumeAt) throw new ModelRejected(429)
      while (this.starts.length && now - this.starts[0]! >= 1000) this.starts.shift()
      if (this.starts.length < 8) {
        this.starts.push(now)
        let release!: () => void
        const slot = new Promise<void>(resolve => { release = resolve })
        this.active.add(slot)
        return () => { this.active.delete(slot); release() }
      }
      await sleep(Math.ceil(this.starts[0]! + 1000 - now), undefined, { signal })
    }
  }
}

// Only a numeric status crosses the model transport boundary. Zero means
// the request failed before an HTTP response arrived.
export class ModelRejected extends Error {
  constructor(readonly status: number) { super('Live model unavailable') }
}

export const GATE_TIMEOUT_MS = 4000

export interface FastModel {
  // Synthetic visual models can exercise the local frame and overlay lane.
  // The text-only gate never advertises this capability.
  images?: boolean
  privateNavigator?: import('./provider').ReflexBrain
  id: string
  /** Write one spoken line about finished background work. It has no tools. */
  report?(input: string, signal: AbortSignal): Promise<string>
  warm?(memory: object): Promise<void>
  /** One short answer about a list. It has no tools. */
  pick?: import('../find').PickRow
  cancelWarm?(): void
  stream(input: string, signal: AbortSignal, frame?: LiveFrame, first?: () => void,
    usage?: (prompt: number, cached?: number) => void, retry?: boolean): AsyncIterable<string>
}

export type ActionDisposition = 'viewport-only' | 'search-input' | 'draft-input' | 'visible-result' | 'dated-choice' | 'open-chooser'

interface Output {
  unavailable?(status: number): void
  tool(line: string): boolean
  speech(sentence: string, tail?: Promise<string>): void
  /** The line is a question: the request lacks something only the user can give. */
  asks?(): void
  /** Work the proposed action leaves to do. */
  remaining?(text: string): void
  disposition?(kind: ActionDisposition): void
}

// A tool needs its whole line. Speech can start on the first sentence, even
// if the stream hasn't reached the next newline or finished generating yet.
async function readDecision(model: FastModel, input: string, frame: LiveFrame | undefined, signal: AbortSignal,
  trace: LiveTrace, out: Output, retry: boolean) {
  const request = new AbortController()
  const active = AbortSignal.any([signal, request.signal])
  // Measure from dispatch. Give a responding gate a separate, bounded
  // window to finish streaming the arguments after the first token.
  const deadline = setTimeout(() => request.abort(new ModelRejected(408)), GATE_TIMEOUT_MS)
  let received = false
  let buffer = ''
  let tool = false
  const speech = new SpokenLine(out.speech)
  let more = false
  let wait = false
  let complete = false
  const flush = (line: string) => {
    if (!line) return
    if (line === 'done') complete = true
    else if (line === 'asks') out.asks?.()
    else if (line === 'remaining' || line.startsWith('remaining ')) out.remaining?.(line.slice(9).trim())
    else if (line === 'viewport-only' || line === 'search-input' || line === 'draft-input' || line === 'visible-result' || line === 'dated-choice' || line === 'open-chooser') out.disposition?.(line)
    else if (line === 'more') more = true
    else if (line === 'wait') wait = true
    else if (line.startsWith('say-start ')) speech.start(line.slice(10))
    else if (line.startsWith('say ')) speech.read(line.slice(4), true)
    else if (!tool && !wait) tool = out.tool(line)
    else if (tool) more = true
  }
  trace.pilot = model.id
  const start = performance.now()
  let decided = false
  trace.mark('model_request')
  if (retry) trace.mark('native_retry')
  let stream: AsyncIterator<string> | undefined
  try {
    const token = () => {
      if (!received && !active.aborted) {
        deadline.refresh()
        trace.mark('first_token')
        trace.mark('first_token_ms', 'pilot', Date.now(), Math.round(performance.now() - start))
        received = true
      }
    }
    stream = model.stream(input, active, frame, token, (prompt, cached) => {
      if (Number.isSafeInteger(prompt) && prompt >= 0) trace.mark('prompt_tokens', 'pilot', Date.now(), prompt)
      if (cached !== undefined && Number.isSafeInteger(cached) && cached >= 0)
        trace.mark('cached_tokens', 'pilot', Date.now(), cached)
    }, retry)[Symbol.asyncIterator]()
    const stopped = new Promise<never>((_, reject) => {
      active.addEventListener('abort', () => reject(active.reason), { once: true })
    })
    let chunks = 0
    for (;;) {
      if (++chunks > 512) throw Error('Oversized model response')
      const { value: chunk, done } = await Promise.race([stream.next(), stopped])
      if (done) break
      active.throwIfAborted()
      if (chunk.trim()) {
        token()
        if (!decided) {
          decided = true
          trace.mark('decision_ms', 'pilot', Date.now(), Math.round(performance.now() - start))
        }
      }
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop()!
      for (const line of lines) flush(line.trim())
      if (buffer.length > 4096) throw Error()
      if (!speech.started && buffer.trimStart().startsWith('say ')) speech.read(buffer.trimStart().slice(4), false)
    }
    active.throwIfAborted()
    flush(buffer.trim())
    if (!tool && !speech.started && !wait && !complete) throw Error()
  } catch (error) {
    if (error instanceof ModelRejected) {
      trace.mark('model_rejected', 'pilot', Date.now(), error.status)
      if (!tool && !speech.started) throw error
    }
    // Keep an already dispatched operation even if the stream drops.
    if (!tool && !speech.started) throw Error('No Live decision')
    more = tool
  } finally {
    speech.finish()
    clearTimeout(deadline)
    // Count interrupted requests only, never normal stream cleanup.
    // 1 = stopped turn, 2 = private input, 3 = gate deadline.
    if (active.aborted) trace.mark('cancelled', 'pilot', Date.now(),
      request.signal.aborted ? 3 : signal.reason === 2 ? 2 : 1)
    request.abort()
    // Abort cancels I/O, but a generator paused at yield still needs
    // return() to release its reader and run accounting in finally.
    void stream?.return?.().catch(() => undefined)
  }
  return { tool, speech: speech.started, more, wait, complete }
}

export async function decide(models: FastModel[], input: string, frame: LiveFrame | undefined,
  signal: AbortSignal, trace: LiveTrace, output: Output, limit?: RequestLimit, retry = false) {
  const model = models[0]
  if (!model) return
  let release: (() => void) | undefined
  try {
    model.cancelWarm?.()
    if (limit) release = await limit.acquire(signal)
    signal.throwIfAborted()
    const result = await readDecision(model, input, frame, signal, trace, output, retry)
    limit?.success()
    return result
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ModelRejected) {
      if (error.status === 429 && release) limit?.busy()
      output.unavailable?.(error.status)
    }
  } finally { release?.() }
}
