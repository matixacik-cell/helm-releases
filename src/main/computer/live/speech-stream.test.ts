import { expect, it } from 'vitest'
import { REPLY_SAMPLE_RATE } from '@shared/live-voice'
import { SpeechStream } from './speech-stream'

it('matches only complete words to delivered audio, including a split JSON packet and local chunk times', () => {
  const stream = new SpeechStream('One more thing.')
  const packets = ['One mo', 're thing.'].map(text => JSON.stringify({
    audio_base64: Buffer.alloc(48000).toString('base64'),
    alignment: { characters: [...text], character_end_times_seconds: [...text].map((_, i) => (i + 1) * 0.05) }
  }))
  const data = Buffer.from(packets.join('\n'))
  const chunks: number[] = []
  const send = (bytes: Uint8Array) => chunks.push(bytes.length)
  stream.read(data.subarray(0, 130), send)
  stream.read(data.subarray(130), send)
  expect(chunks).toEqual([48000])
  stream.read(undefined, send)
  expect(chunks).toEqual([48000, 48000])
  expect(stream.heard(0.1)).toBe('')
  expect(stream.heard(0.59)).toBe('One')
  expect(stream.heard(0.61)).toBe('One more')
  expect(stream.heard(1)).toBe('One more thing.')
})

it('never invents a prefix when the provider omits timing', () => {
  const stream = new SpeechStream('Nothing confirmed.')
  stream.read(Buffer.from('{"audio_base64":"AQI=","alignment":null}\n'), () => {})
  expect(stream.heard(10)).toBe('')
})

it('buffers an early continuation in order and aligns both parts to the same clock', async () => {
  const stream = new SpeechStream('One more.')
  const sent: number[] = []
  let finish!: () => void
  const playing = stream.play(Promise.resolve('Two more.'), new AbortController().signal,
    bytes => sent.push(bytes[0]!), async (text, previous) => new ReadableStream({
      start(controller) {
        const deliver = () => {
          controller.enqueue(Buffer.from(JSON.stringify({
            audio_base64: Buffer.alloc(2 * REPLY_SAMPLE_RATE, previous ? 2 : 1).toString('base64'),
            alignment: { characters: [...text], character_end_times_seconds: [...text].map((_, i) => (i + 1) * 0.05) }
          }) + '\n'))
          controller.close()
        }
        if (!previous) finish = deliver
        else {
          expect(previous).toBe('One more.')
          deliver()
        }
      }
    }))
  await new Promise(resolve => setImmediate(resolve))
  expect(sent).toEqual([])
  finish()
  await playing
  expect(sent).toEqual([1, 2])
  expect(stream.heard(0.7)).toBe('One more.')
  expect(stream.heard(1.2)).toBe('One more. Two')
  expect(stream.heard(1.6)).toBe('One more. Two more.')
})

it('never synthesizes a late continuation after an interruption', async () => {
  const controller = new AbortController()
  const sent: string[] = []
  await new SpeechStream('One more.').play(Promise.resolve('Two more.'), controller.signal, () => {}, async text => {
    sent.push(text)
    controller.abort()
    return new ReadableStream()
  })
  expect(sent).toEqual(['One more.'])
})

it('drops remaining audio if interrupted during the second part', async () => {
  const controller = new AbortController()
  const sent: number[] = []
  await new SpeechStream('One more.').play(Promise.resolve('Two more.'), controller.signal, bytes => {
    sent.push(bytes[0]!)
    if (sent.length === 2) controller.abort()
  }, async (_, previous) => new ReadableStream({
    start(reader) {
      for (const n of previous ? [2, 3] : [1]) {
        reader.enqueue(Buffer.from(JSON.stringify({ audio_base64: Buffer.from([n, 0]).toString('base64') }) + '\n'))
      }
      reader.close()
    }
  }))
  expect(sent).toEqual([1, 2])
})
