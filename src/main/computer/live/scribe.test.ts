import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VoiceEvent } from '@shared/live-voice'
import { listen } from './scribe'

const sockets: Socket[] = []
class Socket extends EventEmitter {
  bufferedAmount = 0
  send = vi.fn()
  ping = vi.fn()
  terminate = vi.fn()
  constructor(readonly url: string, readonly options: object) {
    super()
    sockets.push(this)
  }
  message(message_type: string, text?: string) {
    this.emit('message', Buffer.from(JSON.stringify({ message_type, text })))
  }
}
vi.mock('ws', () => ({ get WebSocket() { return Socket } }))

beforeEach(() => {
  vi.useFakeTimers()
  sockets.length = 0
})
afterEach(() => vi.useRealTimers())

function setup() {
  const events: VoiceEvent[] = []
  const timing = vi.fn()
  const call = listen('fixture-only', ['Notes', 'TextEdit'], e => events.push(e), timing)
  const socket = sockets[0]!
  const frames = (n: number, loud = true) => {
    for (let i = 0; i < n; i++) {
      vi.advanceTimersByTime(40)
      call.input(new Uint8Array(1280).fill(loud ? 12 : 0), Date.now())
    }
  }
  // A live connection answers its pings.
  const talk = (n: number, loud = true) => { for (let i = 0; i < n; i++) { socket.emit('pong'); frames(1, loud) } }
  const finals = () => events.filter(e => e.type === 'words' && e.final)
  return { call, socket, frames, talk, events, timing, finals }
}

it('authenticates only by header and buffers audio through the server handshake', () => {
  const { call, socket, frames } = setup()
  const url = new URL(socket.url)
  expect(socket.url).not.toContain('fixture-only')
  expect(socket.options).toMatchObject({ headers: { 'xi-api-key': 'fixture-only' } })
  expect(url.searchParams.get('model_id')).toBe('scribe_v3_live')
  expect(url.searchParams.get('commit_strategy')).toBe('turn_prediction')
  expect(url.searchParams.get('language_code')).toBe('en')
  expect(url.searchParams.getAll('secondary_languages')).toEqual([])
  expect(url.searchParams.getAll('keyterms')).toEqual(['Notes', 'TextEdit'])
  frames(18, false)
  frames(7)
  expect(socket.send).not.toHaveBeenCalled()
  socket.message('session_started')
  frames(1)
  expect(socket.send).toHaveBeenCalledTimes(26)
  const packet = JSON.parse(socket.send.mock.calls[18]![0])
  expect(packet.commit).toBeUndefined()
  expect(Buffer.from(packet.audio_base_64, 'base64')).toEqual(Buffer.alloc(1280, 12))
  call.close()
})

it('joins an early commit with resumed speech and times the last voiced sample', () => {
  const { socket, frames, finals, timing } = setup()
  socket.message('session_started')
  frames(10)
  socket.message('partial_transcript', 'Open')
  socket.message('committed_transcript', 'Open Finder.')
  frames(5)
  socket.message('partial_transcript', 'a nájdi')
  frames(6)
  expect(finals()).toEqual([])
  frames(12, false)
  socket.message('committed_transcript', 'a nájdi fotky.')
  expect(finals()).toMatchObject([{ text: 'Open Finder a nájdi fotky.' }])
  expect(timing).toHaveBeenCalledWith('turn_commit_ms', 480)
})

it('recovers once from stalled reads, ignores old commits and drops already committed audio', () => {
  const { socket, frames, finals, events } = setup()
  socket.message('session_started')
  frames(10)
  frames(10, false)
  socket.message('committed_transcript', 'Undo.')
  frames(5)
  socket.message('partial_transcript', 'Open')
  frames(31)
  expect(socket.terminate).toHaveBeenCalledOnce()
  const fresh = sockets[1]!
  socket.message('committed_transcript', 'Wrong.')
  fresh.message('session_started')
  expect(fresh.send).toHaveBeenCalledTimes(36)
  fresh.bufferedAmount = 180000
  frames(10, false)
  fresh.message('committed_transcript', 'Open Notes.')
  expect(events.filter(e => e.type === 'connected')).toHaveLength(1)
  expect(finals()).toMatchObject([{ text: 'Undo.' }, { text: 'Open Notes.' }])
})

it('never commits a partial after silence, mute or a late socket callback', () => {
  const { call, socket, frames, finals } = setup()
  socket.message('session_started')
  frames(12)
  socket.message('partial_transcript', 'Yes')
  vi.advanceTimersByTime(5000)
  expect(finals()).toEqual([])
  call.close()
  socket.message('committed_transcript', 'Yes')
  vi.advanceTimersByTime(5000)
  expect(finals()).toEqual([])
})

it('gives a sentence that stops in the middle time to go on, and joins what follows', () => {
  const { socket, talk: frames, finals } = setup()
  socket.message('session_started')
  frames(60)
  socket.message('partial_transcript', 'show me on screen the calculation for, uh,')
  frames(15, false)
  socket.message('committed_transcript', 'Show me on screen the calculation for, uh,')
  frames(20, false)
  expect(finals()).toEqual([])
  frames(20)
  socket.message('partial_transcript', '15% of')
  frames(15, false)
  socket.message('committed_transcript', '15% of 2.4 million dollars.')
  expect(finals()).toMatchObject([{ text: 'Show me on screen the calculation for, uh, 15% of 2.4 million dollars.' }])
})

it('still takes an unfinished sentence after a long silence, and a finished one at once', () => {
  const { socket, talk: frames, finals } = setup()
  socket.message('session_started')
  frames(10)
  frames(15, false)
  socket.message('committed_transcript', 'Open Notes.')
  expect(finals()).toHaveLength(1)
  frames(10)
  frames(15, false)
  socket.message('committed_transcript', 'Open the')
  frames(29, false)
  expect(finals()).toHaveLength(1)
  frames(2, false)
  expect(finals()).toMatchObject([{ text: 'Open Notes.' }, { text: 'Open the' }])
})

it('says how long the user was silent, and records how much sound a word had', () => {
  const { socket, talk: frames, events, timing } = setup()
  socket.message('session_started')
  frames(10)
  frames(25, false)
  socket.message('committed_transcript', 'Hi there.')
  frames(5, false)
  socket.message('partial_transcript', 'So')
  socket.message('committed_transcript', 'So.')
  expect(events.filter(e => e.type === 'hearing')).toMatchObject([{ pause: undefined }, { speechStart: undefined, pause: 1200 }])
  expect(timing.mock.calls.filter(c => c[0] === 'voiced_ms').map(c => c[1])).toEqual([400, 0])
})

it('says once when the microphone has gone quiet after a word, and again after the next', () => {
  const { socket, talk, events } = setup()
  const quiet = () => events.filter(e => e.type === 'still').length
  socket.message('session_started')
  talk(10)
  talk(10, false)
  // Quiet without a word yet is nothing to answer.
  expect(quiet()).toBe(0)
  talk(5)
  socket.message('partial_transcript', 'Open Notes')
  talk(5, false)
  expect(quiet()).toBe(0)
  talk(3, false)
  expect(quiet()).toBe(1)
  talk(10, false)
  expect(quiet()).toBe(1)
  // A late word while the user is already quiet.
  socket.message('partial_transcript', 'Open Notes please')
  talk(1, false)
  expect(quiet()).toBe(2)
  talk(5)
  talk(8, false)
  expect(quiet()).toBe(3)
})
