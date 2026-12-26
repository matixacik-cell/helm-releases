import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VoiceEvent } from '@shared/live-voice'
import { LivePlayback } from './live-playback'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function setup(onVoiced?: (id: number) => void) {
  const events: VoiceEvent[] = []
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended?: () => void }[] = []
  const ramp = vi.fn()
  const buffers: Float32Array[] = []
  const ctx = {
    currentTime: 0, baseLatency: 0.01, outputLatency: 0.01, state: 'running',
    createGain: () => ({ connect() {}, gain: { cancelAndHoldAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime: ramp } }),
    createBuffer: (_channels: number, count: number, rate: number) => ({
      duration: count / rate, getChannelData() { const data = new Float32Array(count); buffers.push(data); return data }
    }),
    createBufferSource() {
      const source = { start: vi.fn(), stop: vi.fn(), connect() {} }
      sources.push(source)
      return source
    }
  }
  const player = new LivePlayback(ctx as unknown as AudioContext, {} as AudioNode, e => {
    events.push(e)
    if (e.type !== 'voiced') return
    if (onVoiced) onVoiced(e.id)
    else player.quiet()
  })
  const advance = (ms: number) => { ctx.currentTime += ms / 1000; vi.advanceTimersByTime(ms) }
  return { player, sources, ramp, events, ctx, advance, buffers }
}

function tone(hz: number, rate = 48000, duration = 1, start = 0) {
  return new Uint8Array(Int16Array.from({ length: rate * duration },
    (_, i) => 6000 * Math.sin(2 * Math.PI * hz * (start + i / rate))).buffer)
}

it('fades all scheduled sources together and rejects late audio, completion and onset callbacks', () => {
  const { player, events, ramp, sources, advance } = setup()
  player.play(1, tone(140))
  player.play(1, tone(200))
  player.finish(1)
  expect(sources[1]!.start).toHaveBeenCalledWith(1)
  advance(50)
  player.quiet()
  expect(ramp).toHaveBeenCalledWith(0, 0.062)
  for (const source of sources) expect(source.stop).toHaveBeenCalledWith(0.062)
  player.play(1, tone(250))
  player.finish(1)
  player.play(2, tone(140))
  player.quiet()
  advance(3000)
  expect(sources).toHaveLength(3)
  expect(events).toEqual([{ type: 'playing', id: 1 }])
})

it('counts device time without counting an underrun as heard words', () => {
  const { player, events, sources, advance } = setup()
  player.play(4, tone(120, 48000, 0.1))
  advance(400)
  sources[0]!.onended!()
  player.play(4, tone(140))
  advance(70)
  player.position()
  expect(events.at(-1)).toMatchObject({ type: 'position', seconds: expect.closeTo(0.15) })
  player.finish(4)
  sources[1]!.onended!()
  expect(events.at(-1)).toEqual({ type: 'played', id: 4 })
})

it('rejects a click, a short voiced burst, unvoiced noise and delayed speaker leakage, then stops at 212 ms', () => {
  const { player, events, advance, ramp, ctx } = setup()
  player.play(9, tone(210, 48000, 3))
  advance(100)
  function packet(bytes: Uint8Array) { advance(40); player.microphone(bytes) }
  const click = new Uint8Array(1280)
  click[17] = 127
  packet(click)
  for (let i = 0; i < 3; i++) packet(tone(150, 16000, 0.04))
  let seed = 127
  for (let i = 0; i < 8; i++) {
    packet(Uint8Array.from({ length: 1280 }, () => (seed = seed * 16807 % 2147483647) % 256))
  }
  for (let i = 0; i < 10; i++) packet(tone(210, 16000, 0.04, ctx.currentTime - 0.075))
  const start = ctx.currentTime
  for (let i = 0; i < 4; i++) packet(tone(145, 16000, 0.04))
  expect(ramp).not.toHaveBeenCalled()
  packet(tone(145, 16000, 0.04))
  expect(events.at(-1)).toEqual({ type: 'voiced', id: 9 })
  expect(ramp.mock.calls[0]![1] - start).toBeCloseTo(0.212)
})

it('resumes at the fade boundary, including packets received while paused, and finishes once', () => {
  const { player, sources, ramp, events, advance, buffers } = setup()
  player.play(1, tone(180))
  player.play(1, tone(200))
  advance(200)
  player.voicing(5, 1)
  expect(ramp).toHaveBeenLastCalledWith(0, expect.closeTo(0.212))
  player.play(1, tone(220))
  player.finish(1)
  advance(1100)
  expect(sources).toHaveLength(2)
  expect(events.at(-1)).toMatchObject({ type: 'position', seconds: expect.closeTo(0.212) })
  player.voicing(7)
  expect(sources).toHaveLength(5)
  expect(buffers[2]!.length).toBe(48000 - 10176)
  expect(buffers[2]![0]).toBe(buffers[0]![10176])
  expect(buffers[3]![0]).toBe(buffers[1]![0])
  expect(ramp).toHaveBeenLastCalledWith(1, expect.closeTo(1.312))
  advance(120)
  player.position()
  expect(events.at(-1)).toMatchObject({ type: 'position', seconds: expect.closeTo(0.312) })
  for (const source of sources) source.onended?.()
  expect(events.filter(e => e.type === 'playing' || e.type === 'played')).toEqual([
    { type: 'playing', id: 1 }, { type: 'played', id: 1 }
  ])
})

it('requires seven packets after a false stop, then disables acoustic stops and discards confirmed cuts', () => {
  const { player, advance, events, sources } = setup(id => player.voicing(7, id))
  player.play(1, tone(210, 48000, 3))
  advance(100)
  function voiced(n: number) {
    for (let i = 0; i < n; i++) { advance(40); player.microphone(tone(145, 16000, 0.04)) }
    return events.filter(e => e.type === 'voiced').length
  }
  expect(voiced(5)).toBe(1)
  advance(1100)
  player.voicing(7)
  expect(voiced(6)).toBe(1)
  expect(voiced(1)).toBe(2)
  advance(1100)
  player.voicing(0)
  expect(voiced(20)).toBe(2)
  player.voicing(5, 1)
  player.quiet()
  player.voicing(7)
  player.play(1, tone(210))
  expect(sources).toHaveLength(3)
})
