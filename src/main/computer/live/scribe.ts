import { WebSocket } from 'ws'
import type { VoiceEvent } from '@shared/live-voice'
import { asksNothing, unfinished } from './utterance'

export const SCRIBE = 'scribe_v3_live'

// Scribe commits after 600 ms of silence whatever the words are. A sentence
// that stops at "for, uh" gets this much silence instead, and whatever the user adds
// in that time joins it.
const MIDWAY = 1800
// Quiet this long after a word: the next one is not on its way.
const STILL = 250

/** Numbers only: what the log needs to tell a word the user said from one the user did not. */
export type Hearing = 'turn_commit_ms' | 'turn_likely' | 'voiced_ms' | 'resume_ms'

export function scribeUrl(terms: string[]) {
  const params = new URLSearchParams({
    model_id: SCRIBE, audio_format: 'pcm_16000', language_code: 'en',
    commit_strategy: 'turn_prediction', end_of_turn_threshold: '0.8',
    vad_silence_threshold_secs: '0.6', enable_logging: 'false'
  })
  for (const term of terms) params.append('keyterms', term)
  return 'wss://api.elevenlabs.io/v1/speech-to-text/realtime?' + params
}

// Only the turn predictor can commit. A timer never promotes a partial.
// Retain uncommitted PCM in memory so a stalled TCP stream can be replaced
// without asking for the same action twice or cutting off its first words.
export function listen(key: string, terms: string[], receive: (event: VoiceEvent) => void,
  timing: (name: Hearing, value: number) => void) {
  let socket: WebSocket
  let ready = false
  let joined = false
  let closed = false
  let partial = ''
  let committed = ''
  let settle: ReturnType<typeof setTimeout>
  let speechStart: number | undefined
  let lastSpeech = 0
  let voiced = 0
  let ended = 0
  let likely: number | undefined
  let lastReply = 0
  let still = false
  let lastPing = 0
  let replaced = false
  let truncated = false
  let deadline: ReturnType<typeof setTimeout>
  const buffer: string[] = []
  const close = () => {
    if (closed) return
    closed = true
    buffer.length = 0
    clearTimeout(deadline)
    clearTimeout(settle)
    socket.terminate()
  }
  const fail = () => {
    if (closed) return
    close()
    receive({ type: 'failed' })
  }
  function finish() {
    if (closed || !committed || partial) return
    const text = committed
    committed = ''
    if (lastSpeech) timing('turn_commit_ms', Math.max(0, Date.now() - lastSpeech))
    timing('voiced_ms', voiced)
    if (likely !== undefined) timing('turn_likely', Math.round(likely * 100))
    ended = lastSpeech || ended
    lastSpeech = voiced = 0
    likely = undefined
    speechStart = undefined
    receive({ type: 'words', role: 'user', text, final: true })
  }
  // The user can be talking again before Scribe has a word for it.
  function ripe() {
    const left = Date.now() - lastSpeech < 600 ? 600 - (Date.now() - lastSpeech) : 0
    if (left) settle = setTimeout(ripe, left)
    else finish()
  }
  function open() {
    ready = false
    const ws = socket = new WebSocket(scribeUrl(terms), {
      headers: { 'xi-api-key': key }, perMessageDeflate: false, maxPayload: 256 * 1024
    })
    deadline = setTimeout(fail, 8000)
    const current = () => !closed && ws === socket
    ws.on('error', () => { if (current()) fail() })
    ws.on('close', () => { if (current()) fail() })
    ws.on('pong', () => { if (current()) lastReply = Date.now() })
    ws.on('message', data => {
      if (!current()) return
      lastReply = Date.now()
      let message
      try { message = JSON.parse(data.toString()) } catch { return fail() }
      const kind = message?.message_type
      if (kind === 'session_started' && !ready) {
        clearTimeout(deadline)
        ready = true
        if (!joined) receive({ type: 'connected' })
        joined = true
        if (current()) for (const packet of buffer) ws.send(packet)
        return
      }
      if (kind === 'warning') return
      if (kind !== 'partial_transcript' && kind !== 'committed_transcript') return fail()
      const text = typeof message.text === 'string' ? message.text.trim() : ''
      const final = kind === 'committed_transcript'
      if (!ready || !text || (!final && text === partial)) return
      clearTimeout(settle)
      still = false
      if (!partial && !committed) {
        const pause = ended ? Math.max(0, (speechStart ?? Date.now()) - ended) : undefined
        if (pause !== undefined) timing('resume_ms', pause)
        receive({ type: 'hearing', speechStart, pause })
      }
      if (typeof message.turn_probability === 'number') likely = message.turn_probability
      partial = final ? '' : text
      const rolling = committed ? committed.replace(/[-.…]+$/, '') + ' ' + text : text
      if (!final) return receive({ type: 'words', role: 'user', text: rolling, final: false })
      truncated = replaced = false
      buffer.length = 0
      committed = rolling
      // A prediction can arrive mid-word. Only delay such early commits.
      // Another partial vetoes delivery until the next server commit.
      // A start that asks for nothing is kept by the call itself.
      const midway = unfinished(rolling) && !asksNothing(rolling)
      const wait = midway ? MIDWAY - (lastReply - lastSpeech) : lastReply - lastSpeech < 320 ? 420 : 0
      if (wait > 0) {
        receive({ type: 'words', role: 'user', text: rolling, final: false })
        settle = setTimeout(midway ? ripe : finish, wait)
      }
      else finish()
    })
  }
  open()
  return {
    close,
    input(bytes: Uint8Array, capturedAt: number) {
      if (closed) return
      if (bytes.length !== 1280) return fail()
      const pcm = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      for (let i = pcm.length - 2; i >= 0; i -= 2) {
        if (Math.abs(pcm.readInt16LE(i)) > 520) {
          speechStart ??= capturedAt - 40
          lastSpeech = capturedAt - Math.floor((pcm.length - i) / 32)
          voiced += 40
          still = false
          break
        }
      }
      if (!still && (partial || committed) && lastSpeech && capturedAt - lastSpeech >= STILL) {
        still = true
        receive({ type: 'still' })
      }
      const packet = JSON.stringify({ message_type: 'input_audio_chunk', sample_rate: 16000, audio_base_64: pcm.toString('base64') })
      buffer.push(packet)
      // Keep at most 30 seconds, or 400 ms of leading silence.
      if (buffer.length > 750) { truncated = true; buffer.shift() }
      if (ready && !lastSpeech && !partial && buffer.length > 10) buffer.shift()
      if (!ready) return
      const now = Date.now()
      // A new socket may have just received the whole replay buffer.
      // Check progress, not the instantaneous size of that initial write.
      if (now - lastReply > 1200 || (socket.bufferedAmount > 64000 && now - lastReply > 800)) {
        if (replaced || truncated) return fail()
        replaced = true
        const stale = socket
        open()
        stale.terminate()
        return
      }
      if (now - lastReply > 400 && now - lastPing > 400) {
        lastPing = now
        socket.ping()
      }
      socket.send(packet)
    }
  }
}
