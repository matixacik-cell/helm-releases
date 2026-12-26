import { expect, it } from 'vitest'
import { LiveInput } from './live-input'

it('packs clipped signed PCM across audio render quanta without losing a sample', () => {
  const input = new LiveInput()
  const heard: number[] = []
  const send = (bytes: Uint8Array) => {
    expect(bytes.length).toBe(1280)
    heard.push(...new Int16Array(bytes.buffer))
  }
  input.process(Float32Array.of(-2, -0.5, 0.5, 2), send)
  for (let i = 0; i < 10; i++) input.process(new Float32Array(128).fill(i / 16), send)
  expect(heard).toHaveLength(1280)
  expect(heard.slice(0, 4)).toEqual([-32768, -16384, 16384, 32767])
  expect(heard.slice(4)).toEqual(Array.from({ length: 1276 }, (_, i) => Math.floor(i / 128) * 2048))
})

it('erases an unfinished frame across mute', () => {
  const input = new LiveInput()
  const frames: Uint8Array[] = []
  input.process(new Float32Array(639).fill(1), b => frames.push(b))
  input.clear()
  input.process(new Float32Array(640), b => frames.push(b))
  expect(frames).toEqual([new Uint8Array(1280)])
})
