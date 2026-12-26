import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { makeScrubber, makeTextScrubber } from './errors'
import { PiEventMapper } from './mapper'

const SECRET = 'sk-test-AbCdEfGhIjKl0123456789'

function run(deltas: readonly string[], end: 'message' | 'settle' | 'empty' = 'message') {
  const events: EngineEvent[] = []
  const m = new PiEventMapper({
    chatId: 'c',
    emit: (e) => events.push(e),
    scrub: makeScrubber(() => SECRET),
    textScrub: makeTextScrubber(() => [SECRET]),
    newMessageId: () => 'm'
  })
  m.handle({ type: 'message_start', message: { role: 'assistant' } })
  for (const delta of deltas) m.handle({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } })
  if (end === 'message') m.handle({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: deltas.join('') }] } })
  if (end === 'empty') m.handle({ type: 'message_end', message: { role: 'assistant', content: [] } })
  m.handle({ type: 'agent_settled' })
  const shown = events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('')
  const done = events.find((e) => e.type === 'message-done') as Extract<EngineEvent, { type: 'message-done' }> | undefined
  return { shown, done: done?.text, events }
}

/** Every way of cutting the text in two. */
const cuts = (s: string) => Array.from({ length: s.length + 1 }, (_, i) => [s.slice(0, i), s.slice(i)])

describe('streamed answers never show a secret', () => {
  const text = `the key is ${SECRET} ok`
  const safe = 'the key is [hidden] ok'

  it('whole, in one delta', () => {
    expect(run([text])).toMatchObject({ shown: safe, done: safe })
  })
  it('split at every position', () => {
    for (const parts of cuts(text)) {
      const r = run(parts)
      expect(r.shown).toBe(safe)
      expect(r.done).toBe(safe)
      for (const e of r.events) expect(JSON.stringify(e)).not.toContain(SECRET)
    }
  })
  it('one character at a time: no delta ever carries a piece long enough to rebuild it', () => {
    const r = run([...text])
    expect(r.shown).toBe(safe)
    const chars = r.events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : []))
    expect(chars.join('')).not.toContain('sk-test')
  })
  it('a secret at the very end still goes out hidden, when the message or the turn ends', () => {
    expect(run(['end ', SECRET]).shown).toBe('end [hidden]')
    expect(run(['end ', SECRET.slice(0, 10)], 'settle').shown).toBe(`end ${SECRET.slice(0, 10)}`)
    expect(run(['end ', SECRET], 'settle').shown).toBe('end [hidden]')
    expect(run(['end ', SECRET], 'empty').shown).toBe('end [hidden]')
  })
  it('text that merely starts like the secret comes through whole', () => {
    expect(run(['sk-', 'te', 'a is hot']).shown).toBe('sk-tea is hot')
    expect(run(['sk-', 'te', 'a is hot']).done).toBe('sk-tea is hot')
  })
  it('a real bearer value is hidden, split or not', () => {
    const line = 'curl -H "Authorization: Bearer abcdefghijklmnop0123456789" x'
    const safeLine = 'curl -H "Authorization: Bearer [hidden]" x'
    for (const parts of cuts(line)) expect(run(parts).shown).toBe(safeLine)
  })
  it('prose and code about bearer tokens stay readable', () => {
    for (const line of ['Send a Bearer token in the header.', 'headers: { Authorization: `Bearer ${key}` }', 'B', 'Be careful']) {
      for (const parts of cuts(line)) {
        const r = run(parts)
        expect(r.shown).toBe(line)
        expect(r.done).toBe(line)
      }
    }
  })
  it('the leading blank text Pi sends before tools is still dropped', () => {
    const r = run(['\n\n'], 'empty')
    expect(r.shown).toBe('')
    expect(r.events.some((e) => e.type === 'text-delta')).toBe(false)
  })
})
