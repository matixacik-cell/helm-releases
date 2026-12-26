/** The isolated call page. The only speech played here is PCM from main. */
import workletUrl from './live-input.worklet?worker&url'
import { LivePlayback } from './live-playback'
import type { VoiceBridge, VoiceInit } from '@shared/live-voice'

const bridge = (window as unknown as { voice: VoiceBridge }).voice
const emit = bridge.event
let generation = 0
let stream: MediaStream | undefined
let closing = false
let active = false
let activate: (() => void) | undefined
let buffer: AudioWorkletNode | undefined
let input: AudioContext
let playback: AudioContext
let player: LivePlayback | undefined
let muted: boolean | undefined
let interval: ReturnType<typeof setInterval> | undefined

// Keep both analysers here so raw audio never crosses into the UI.
function measure(fixture: boolean) {
  const mic = input.createAnalyser()
  const output = playback.createAnalyser()
  player = new LivePlayback(playback, output, emit)
  mic.fftSize = output.fftSize = 256
  input.createMediaStreamSource(stream!).connect(mic)
  if (!fixture) output.connect(playback.destination)
  const bins = new Uint8Array(mic.frequencyBinCount)
  const bin = (hz: number) => Math.min(bins.length - 1, Math.round(hz * 256 / input.sampleRate))
  const mean = (from: number, to: number) => {
    let n = 0
    for (let i = from; i <= to; i++) n += bins[i]!
    return n / (to - from + 1) / 255
  }
  interval = setInterval(() => {
    player?.position()
    if (muted || closing) return
    mic.getByteFrequencyData(bins)
    emit({ type: 'level', value: [mean(0, bins.length - 1), mean(0, bin(200)),
      mean(bin(200), bin(2000)), mean(bin(2000), bin(20000))] })
  }, 35)
}

async function close() {
  if (closing) return
  closing = true
  clearInterval(interval)
  player?.quiet()
  stream?.getTracks().forEach(t => t.stop())
  buffer?.port.close()
  await Promise.allSettled([input?.close(), playback?.close()])
  emit({ type: 'closed' })
}

bridge.listen(command => {
  if (command.type === 'activate') {
    active = true
    activate?.()
  } else if (command.type === 'close') void close()
  else if (command.type === 'quiet') player?.quiet()
  else if (command.type === 'finished') player?.finish(command.id)
  else if (command.type === 'voicing') player?.voicing(command.packets, command.pauseId)
  else if (command.type === 'mute') {
    muted = command.muted
    generation = command.generation
    buffer?.port.postMessage(generation)
    if (stream) for (const track of stream.getAudioTracks()) track.enabled = !muted
  } else if (!closing && command.type === 'audio') player?.play(command.id, command.bytes)
})

// Hidden tests pass a recording from main. No permission request and no speaker connection.
async function fileCapture(bytes: Uint8Array) {
  const src = input.createBufferSource()
  src.buffer = await input.decodeAudioData(bytes.slice().buffer)
  const dest = input.createMediaStreamDestination()
  src.connect(dest)
  const samples = src.buffer.getChannelData(0)
  const loud = (v: number) => Math.abs(v) > 520 / 32768
  const first = samples.findIndex(loud)
  let last = samples.length - 1
  while (last > first && !loud(samples[last]!)) last--
  if (first < 0) throw Error('Empty fixture')
  return { stream: dest.stream, start() {
    // Use the fixture's own first and last voiced samples, including any
    // intervening silence. Do not use the transcriber's speech events as t0.
    const start = Date.now()
    src.start()
    for (const [name, sample] of [['speech-start', first], ['speech-end', last]] as const) {
      const ms = Math.round(1000 * sample / input.sampleRate)
      setTimeout(() => emit({ type: 'measurement', name, value: start + ms }), ms)
    }
  } }
}

async function start({ active: initiallyActive, muted: initiallyMuted, generation: initialGeneration, fixture }: VoiceInit) {
  if (muted === undefined) { muted = initiallyMuted; generation = initialGeneration }
  // Scribe requires 16 kHz. Let the output device choose its native rate
  // so Web Audio never downsamples the voice through the microphone graph.
  input = new AudioContext({ sampleRate: 16000 })
  playback = new AudioContext({ latencyHint: 'interactive' })
  await Promise.all([input.resume(), playback.resume()])
  if (fixture) document.addEventListener('securitypolicyviolation', e => {
    let host = 'local'
    try { host = new URL(e.blockedURI).hostname } catch { /* no URL */ }
    emit({ type: 'measurement', name: 'policy', value: e.violatedDirective + ' ' + host })
  })
  if (closing) return
  const loaded = input.audioWorklet.addModule(workletUrl).then(() => true, () => false)
  async function capture() {
    if (closing) return
    const fake = fixture && await fileCapture(fixture)
    stream = fake ? fake.stream : await navigator.mediaDevices.getUserMedia({
      video: false, audio: { echoCancellation: true, noiseSuppression: true }
    })
    if (closing) return stream.getTracks().forEach(t => t.stop())
    for (const t of stream.getAudioTracks()) {
      t.enabled = !muted
      t.onended = () => emit({ type: 'failed' })
    }
    if (!await loaded) throw Error('Live input unavailable')
    if (closing) return
    buffer = new AudioWorkletNode(input, 'live-input', { channelCount: 1, channelCountMode: 'explicit', numberOfOutputs: 0 })
    buffer.onprocessorerror = () => emit({ type: 'failed' })
    buffer.port.onmessage = ({ data }) => {
      if (!closing && !muted && data.generation === generation) {
        bridge.input(data.bytes, Date.now(), generation)
        player?.microphone(data.bytes)
      }
    }
    if (generation) buffer.port.postMessage(generation)
    input.createMediaStreamSource(stream).connect(buffer)
    measure(!!fixture)
    emit({ type: 'capturing' })
    fake?.start()
  }
  activate = () => {
    activate = undefined
    void capture().catch(() => emit({ type: 'failed' }))
  }
  if (active || initiallyActive) activate()
}
void bridge.init().then(start).catch(() => emit({ type: 'failed' }))
