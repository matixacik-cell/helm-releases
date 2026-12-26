import { app, BrowserWindow, powerMonitor, session, systemPreferences } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { REPLY_SAMPLE_RATE, VOICE, VOICE_MODELS, type VoiceCommand, type VoiceEvent } from '@shared/live-voice'
import type { BrainId, EngineEvent } from '@shared/engine'
import type { ComputerService } from '../service'
import { listen, SCRIBE } from './scribe'
import { SpeechStream } from './speech-stream'
import { LiveTrace } from './timing'
import { appKeyterms, type VoiceApps } from './spoken-target'
import { terminals } from './terminal'
import type { FastModel } from './decision'
import { Conversation } from './conversation'
import { VoiceCall, type Connection } from './call'
import type { Thinker } from './second-head'

interface Options {
  service: ComputerService
  models(chatId: string, apps: string[]): FastModel[]
  warmPilot(): void
  endLive(id: string): void
  working(chatId: string): boolean
  connected(picked: { brain?: BrainId; model?: string }): boolean
  thinker(chatId: string, picked: { brain?: BrainId; model?: string }): Thinker | undefined
  cancel(chatId: string): void
  watchEscape(on: boolean): void
  available(): boolean
  idleSeconds(): number
  voiceId(): string
  releaseDictation(): Promise<void>
  data: string
  page: string
  preload: string
  hidden: boolean
  keys: { speechKey: string }
  emit(e: EngineEvent): void
  push(channel: string, value: unknown): void
}

export const callWindows = new WeakSet<BrowserWindow>()

function dailyUsage(dir: string) {
  const file = join(dir, 'live-minutes.json')
  let day = ''
  let ms = 0
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    if (Number.isFinite(saved.ms)) { day = saved.day; ms = saved.ms }
  } catch { /* first use */ }
  return (start: number, end: number) => {
    const now = new Date(end)
    if (day !== now.toDateString()) { day = now.toDateString(); ms = 0 }
    if (start) {
      ms += Math.max(0, end - Math.max(start, now.setHours(0, 0, 0, 0)))
      try { writeFileSync(file, JSON.stringify({ day, ms }), { mode: 0o600 }) } catch { /* still count in memory */ }
    }
    return ms / 60000
  }
}

// Match the existing helper's launch directories. Read bundle names only,
// once while connecting. A test never asks the real Mac about its apps.
export async function installedApps(hidden: boolean): Promise<VoiceApps> {
  if (hidden && process.env.HELM_LIVE_TEST_APPS) return { names: process.env.HELM_LIVE_TEST_APPS.split(',') }
  if (hidden) return { names: (process.env.HELM_COMPUTER_FAKE_APPS ?? '').split(','), browser: 'Google Chrome' }
  const dirs = ['/Applications', '/System/Applications', '/System/Applications/Utilities',
    '/Applications/Utilities', join(homedir(), 'Applications'), '/System/Library/CoreServices']
  const entries = await Promise.all(dirs.map(dir => readdir(dir).catch(() => [])))
  const bundles = dirs.flatMap((dir, i) => entries[i]!.filter(name => name.endsWith('.app')).map(name => join(dir, name)))
  const names = bundles.map(path => basename(path, '.app'))
  const browser = app.getApplicationNameForProtocol('https://example.com').replace(/\.app$/i, '')
  return { names, browser, terminals: await terminals(bundles) }
}

export function startVoice(o: Options) {
  let apps: VoiceApps = { names: [] }
  const fake = o.hidden && process.env.HELM_FAKE_VOICE === '1'
  const fixture = o.hidden ? process.env.HELM_VOICE_FIXTURE : undefined
  const maxSeconds = o.hidden ? 45 : 1800
  const events: { at: number; event: VoiceEvent | { type: 'say'; text: string } }[] = []
  let inject: ((e: VoiceEvent) => void) | undefined
  let calls = 0
  const usage = dailyUsage(o.data)
  // The first request should not wait to learn which terminal the user uses.
  if (!o.hidden) void installedApps(false).catch(() => {})
  type Receiver = (e: VoiceEvent) => void
  let standby: ReturnType<typeof openPage> | undefined
  let expires: ReturnType<typeof setTimeout> | undefined
  let nextWarm = 0
  let snapshot: Promise<VoiceApps> | undefined
  let permissionOwner: BrowserWindow | undefined

  function cancelWarm() {
    clearTimeout(expires)
    const page = standby
    standby = undefined
    snapshot = undefined
    void page?.close()
  }

  // Hover loads local resources only. No microphone, network or billable setup.
  function warm() {
    if (standby || fake || call.chatId || !o.available() || Date.now() < nextWarm) return
    if (o.hidden ? !fixture || calls > 0 || process.env.HELM_FAKE_VOICE_DENIED === '1' : systemPreferences.getMediaAccessStatus('microphone') !== 'granted') return
    nextWarm = Date.now() + 30_000
    try {
      snapshot = installedApps(o.hidden).catch(() => ({ names: [] }))
      standby = openPage()
      expires = setTimeout(cancelWarm, 15_000)
    } catch { cancelWarm() }
  }

  function connect(receive: (e: VoiceEvent) => void): Connection {
    o.service.prepareVoice()
    o.warmPilot()
    if (fake) {
      inject = receive
      queueMicrotask(() => { receive({ type: 'capturing' }); receive({ type: 'connected' }) })
      return {
        close: async () => { inject = undefined }, quiet: () => {}, mute: () => {},
        say(id, text) {
          events.push({ at: Date.now(), event: { type: 'say', text } })
          queueMicrotask(() => receive({ type: 'playing', id }))
          setTimeout(() => receive({ type: 'played', id }), 50)
        }
      }
    }
    const page = standby ?? openPage()
    clearTimeout(expires)
    standby = undefined
    snapshot = undefined
    page.activate(receive)
    return page
  }

  function openPage(): Connection & { activate(cb: Receiver): void } {
    let receive: Receiver | undefined
    let initialized = false
    let muted = false
    let generation = 0
    let scribe: ReturnType<typeof listen> | undefined
    let ready = false
    let capturing = false
    let connected = false
    const join = () => {
      if (!ready || !capturing || connected) return
      connected = true
      receive?.({ type: 'connected' })
    }
    const startHearing = () => {
      scribe = listen(o.keys.speechKey, appKeyterms(apps.names), event => {
        if (event.type === 'connected') {
          ready = true
          join()
          if (muted) { scribe?.close(); scribe = undefined }
        } else if (event.type === 'failed' || !muted) receive?.(event)
      }, (name, value) => connectionTrace?.mark(name, 'direct', Date.now(), value))
    }
    if (o.hidden && (!fixture || calls++)) throw Error('A hidden run needs one recording per call.')
    const bytes = fixture ? new Uint8Array(readFileSync(fixture)) : undefined
    const partition = session.fromPartition('helm-live-voice', { cache: false })
    const win = new BrowserWindow({
      show: false, focusable: false, skipTaskbar: true,
      webPreferences: {
        session: partition, preload: o.preload, contextIsolation: true, sandbox: true, nodeIntegration: false,
        backgroundThrottling: false, offscreen: o.hidden, autoplayPolicy: 'no-user-gesture-required'
      }
    })
    callWindows.add(win)
    const wc = win.webContents
    wc.setAudioMuted(o.hidden)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', e => e.preventDefault())
    permissionOwner = win
    partition.setPermissionRequestHandler((sender, permission, cb, details) => {
      const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined
      cb(!!receive && !o.hidden && sender === wc && permission === 'media' && mediaTypes?.join() === 'audio')
    })
    partition.setPermissionCheckHandler((sender, p, _, details) =>
      !!receive && !o.hidden && sender === wc && p === 'media' && details.mediaType !== 'video')
    wc.ipc.handleOnce(VOICE.init, async () => {
      initialized = true
      return { active: !!receive, muted, generation, fixture: bytes }
    })
    const send = (command: VoiceCommand) => { if (!wc.isDestroyed()) wc.send(VOICE.command, command) }
    // held: the sound that has arrived for a reply that may not start yet.
    let playing: { id: number; controller: AbortController; stream: SpeechStream; seconds: number; held?: Uint8Array[]; whole?: boolean } | undefined
    const quiet = (id?: number) => {
      if (id !== undefined && id !== playing?.id) return
      playing?.controller.abort()
      playing = undefined
      send({ type: 'quiet' })
    }
    let finish: (() => void) | undefined
    let ended = false
    const closed = () => {
      if (ended) return
      ended = true
      scribe?.close()
      finish?.()
      if (receive) receive({ type: 'closed' })
      else if (standby === page) cancelWarm()
    }
    wc.ipc.on(VOICE.input, (_, bytes: Uint8Array, at: number, version: number) => {
      if (capturing && !ended && !muted && generation === version && bytes instanceof Uint8Array && Number.isSafeInteger(at))
        scribe?.input(bytes, at)
    })
    wc.ipc.on(VOICE.event, (_, e: VoiceEvent) => {
      if (e.type === 'closed') closed()
      else if (!ended && receive) {
        // The isolated page owns only audio. It cannot supply words or
        // approve anything by fabricating a transcript.
        if (e.type === 'capturing') {
          capturing = true
          receive(e)
          join()
        } else if (e.type === 'position') {
          if (playing && playing.id === e.id && Number.isFinite(e.seconds)) playing.seconds = e.seconds
        } else if (e.type === 'played' || e.type === 'playing' || e.type === 'voiced') {
          if (playing?.id !== e.id) return
          if (e.type === 'played') playing = undefined
          receive(e)
        } else if (['failed', 'level', 'measurement'].includes(e.type)) receive(e)
      } else if (!receive && e.type === 'failed' && standby === page) cancelWarm()
    })
    wc.on('render-process-gone', closed)
    win.once('closed', closed)
    void win.loadFile(o.page).catch(closed)
    const destroy = () => {
      if (!win.isDestroyed()) win.destroy()
      if (permissionOwner === win) {
        permissionOwner = undefined
        partition.setPermissionRequestHandler(null)
        partition.setPermissionCheckHandler(null)
      }
    }
    const page: ReturnType<typeof openPage> = {
      activate(cb) {
        receive = cb
        startHearing()
        if (initialized) send({ type: 'activate' })
      },
      quiet, mute(value) {
        muted = value
        generation++
        if (muted) {
          scribe?.close()
          scribe = undefined
          if (!ready) startHearing()
        } else if (!scribe) {
          ready = false
          startHearing()
        }
        if (initialized) send({ type: 'mute', muted, generation })
      },
      close: async () => {
        scribe?.close()
        quiet()
        if (!ended) await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 1200)
          finish = () => { clearTimeout(timer); resolve() }
          send({ type: 'close' })
        })
        destroy()
      },
      hold(id) { if (playing?.id === id) playing.held ??= [] },
      release(id) {
        if (playing?.id !== id || !playing.held) return
        for (const bytes of playing.held) send({ type: 'audio', id, bytes })
        playing.held = undefined
        if (playing.whole) send({ type: 'finished', id })
      },
      voicing: (packets, pauseId) => send({ type: 'voicing', packets, pauseId }),
      heard: id => playing?.id === id ? playing.stream.heard(playing.seconds) : '',
      say(id, text, language, tail, held) {
        if (playing) quiet()
        const controller = new AbortController()
        const stream = new SpeechStream(text)
        const own: NonNullable<typeof playing> = playing = { id, controller, stream, seconds: 0, held: held ? [] : undefined }
        if (o.hidden) {
          // A paid replay gets a single short reply. Never run on after an unexpected ask.
          if (events.some(e => e.event.type === 'say') || text.length > 140) return
          events.push({ at: Date.now(), event: { type: 'say', text } })
        }
        const voice = o.voiceId() || VOICE_MODELS.voice.voiceId
        void stream.play(o.hidden ? undefined : tail, controller.signal,
          chunk => { if (own.held) own.held.push(chunk); else send({ type: 'audio', id, bytes: chunk }) },
          (part, previous) => speak(o.keys.speechKey, voice, part, language, controller.signal, cost => {
            if (o.hidden) events.push({ at: Date.now(), event: { type: 'measurement', name: 'credits', value: cost } })
          }, previous)
        ).then(() => {
          own.whole = true
          if (!controller.signal.aborted && !own.held) send({ type: 'finished', id })
        }).catch((error: unknown) => {
          if (!controller.signal.aborted && o.hidden) {
            const status = (error as { statusCode?: number }).statusCode
            events.push({ at: Date.now(), event: { type: 'measurement', name: 'speech-error', value: status ?? 'stream failed' } })
          }
          if (!controller.signal.aborted) {
            call.quiet(id)
            o.push(VOICE.changed, { ...call.status, notice: 'I couldn’t speak. My answer is in the chat.' })
          }
        })
      }
    }
    return page
  }

  let connectionTrace: LiveTrace | undefined
  let owner: string | undefined
  const call: VoiceCall = new VoiceCall({
    maxSeconds, attempts: o.hidden && !fake ? 0 : 2,
    available: () => o.available() && (!o.hidden || !!fake || !!fixture),
    idleSeconds: o.idleSeconds,
    permission: async () => {
      const [installed] = await Promise.all([snapshot ?? installedApps(o.hidden), o.releaseDictation()])
      apps = installed
      if (o.hidden) return process.env.HELM_FAKE_VOICE_DENIED !== '1'
      const status = systemPreferences.getMediaAccessStatus('microphone')
      return status === 'granted' || (status === 'not-determined' && await systemPreferences.askForMediaAccess('microphone'))
    },
    connect, usage, cancelWarm,
    timing(phase, pressedAt, readyAt) {
      if (connectionTrace?.start !== pressedAt) {
        connectionTrace = new LiveTrace(randomUUID(), SCRIBE, line => o.service.logPhase(line), false, pressedAt)
      }
      connectionTrace.mark(phase, 'direct', readyAt)
    },
    conversation: (chatId, access, output, jobs) => new Conversation(o.service, chatId, access, { ...output, emit: o.emit }, apps, o, jobs),
    status: s => {
      if (owner && owner !== s?.chatId) o.endLive(owner)
      owner = s?.chatId
      o.watchEscape(call.driving)
      o.push(VOICE.changed, s)
    },
    level: v => o.push(VOICE.level, v),
    measure: o.hidden ? event => { if (event.type !== 'level') events.push({ at: Date.now(), event }) } : undefined
  })
  const off = () => void call.off()
  powerMonitor.on('suspend', off)
  powerMonitor.on('lock-screen', off)
  powerMonitor.on('shutdown', off)
  return Object.assign(call, { warm }, o.hidden ? { events, inject: (e: VoiceEvent) => inject?.(e) } : {})
}

async function speak(apiKey: string, voiceId: string, text: string, language: 'en' | 'sk' | undefined,
  abortSignal: AbortSignal, cost: (amount: number) => void, previousText?: string) {
  // The full SDK takes seconds to load on the first reply. Stream the same
  // PCM with word timing directly. No retries or redirects with a provider key.
  const { model } = VOICE_MODELS.voice
  const rawResponse = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + voiceId + '/stream/with-timestamps?output_format=pcm_' + REPLY_SAMPLE_RATE, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([abortSignal, AbortSignal.timeout(8000)]),
    headers: { 'xi-api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ text, model_id: model, language_code: language, previous_text: previousText })
  })
  const audio = rawResponse.body
  if (!rawResponse.ok || !audio) {
    await audio?.cancel()
    throw Object.assign(new Error('Speech unavailable'), { statusCode: rawResponse.status })
  }
  cost(Number(rawResponse.headers.get('character-cost') ?? rawResponse.headers.get('x-character-count')) || text.length)
  return audio
}
