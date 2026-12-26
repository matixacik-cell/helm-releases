import { expect, it } from 'vitest'
import type { EngineEvent, TurnActivity } from '@shared/engine'
import { TurnTiming } from './turn-timing'

function clock() {
  const rows: string[] = []
  let now = 1_000
  const timing = new TurnTiming((line) => rows.push(line), () => now)
  const at = (ms: number, e: EngineEvent) => { now = 1_000 + ms; timing.event(e) }
  const act = (ms: number, activity: TurnActivity) => at(ms, { type: 'activity', chatId: 'c', activity })
  const word = (ms: number) => at(ms, { type: 'text-delta', chatId: 'c', messageId: 'm', text: 'SECRET words' })
  const end = (ms: number, reason: 'complete' | 'error' | 'cancelled' = 'complete') => { now = 1_000 + ms; return timing.end('c', reason) }
  /** event -> value */
  const values = () => Object.fromEntries(rows.map((r) => { const [, , , event, , value] = r.split(' '); return [event, Number(value)] }))
  timing.begin('c', 1_000, 'openrouter/openrouter/free', 'medium')
  return { rows, at, act, word, end, values, timing }
}

it('writes each step once, as numbers, with the model that really answered and the level really sent', () => {
  const c = clock()
  c.act(40, { kind: 'timing', mark: 'request', level: 'low' })
  c.act(900, { kind: 'timing', mark: 'first-sign' })
  c.act(1_000, { kind: 'thinking', open: true })
  c.word(15_000)
  c.word(15_400)
  c.at(15_410, { type: 'message-done', chatId: 'c', messageId: 'm', text: 'SECRET words', servedBy: 'fakelab/huge:free' })
  c.act(15_410, { kind: 'timing', mark: 'tokens', reply: 'a', output: 900, thinking: 880 })
  expect(c.end(15_500)).toEqual({ on: 'thinking', ms: 14_000 })
  expect(c.values()).toEqual({
    message_sent: 0, chat_level_low: 40, chat_request_left: 40, chat_first_sign: 900, chat_first_thinking: 1_000, chat_first_word: 15_000,
    chat_last_word: 15_400, chat_served: 15_500, chat_thinking_tokens: 880, chat_answer_tokens: 20, chat_done: 15_500
  })
  expect(c.rows.join('\n')).not.toContain('SECRET')
  for (const row of c.rows) expect(row).toMatch(/^[0-9a-f-]{36} chat [\w./:-]+ [a-z_]+ \d+ \d+$/)
  expect(c.rows.find((r) => r.includes('chat_served'))).toContain(' fakelab/huge:free ')
})

it('says the model was slow to start; stays quiet under 5 s, after steps, after Stop', () => {
  const late = clock()
  late.act(100, { kind: 'timing', mark: 'request' })
  late.act(200, { kind: 'keepalive' })
  late.word(12_100)
  expect(late.end(12_200)).toEqual({ on: 'model', ms: 12_000 })

  const quick = clock()
  quick.act(100, { kind: 'timing', mark: 'request' })
  quick.word(5_000)
  expect(quick.end(5_100)).toBeUndefined()

  const worked = clock()
  worked.act(100, { kind: 'timing', mark: 'request' })
  worked.at(9_000, { type: 'tool-start', chatId: 'c', id: 't', kind: 'bash', title: 'x' })
  worked.word(20_000)
  expect(worked.end(20_100)).toBeUndefined()

  const stopped = clock()
  stopped.act(100, { kind: 'timing', mark: 'request' })
  expect(stopped.end(20_100, 'cancelled')).toBeUndefined()
  expect(stopped.values()).toMatchObject({ chat_stopped: 20_100 })
})

it('never guesses: an unsplit token count stays one number, a later count of one reply replaces the first', () => {
  const c = clock()
  c.act(1, { kind: 'timing', mark: 'tokens', reply: 'a', output: 10 })
  c.act(2, { kind: 'timing', mark: 'tokens', reply: 'a', output: 50 })
  c.act(3, { kind: 'retry', attempt: 2 })
  c.end(10, 'error')
  expect(c.values()).toMatchObject({ chat_output_tokens: 50, chat_retries: 1, chat_failed: 10 })
  expect(c.values()).not.toHaveProperty('chat_thinking_tokens')
})

it('a chat nobody typed in writes nothing', () => {
  const rows: string[] = []
  const t = new TurnTiming((l) => rows.push(l))
  t.event({ type: 'text-delta', chatId: 'x', messageId: 'm', text: 'a' })
  expect(t.end('x', 'complete')).toBeUndefined()
  expect(rows).toEqual([])
})
