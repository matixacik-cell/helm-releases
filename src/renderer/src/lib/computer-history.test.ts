import { expect, it } from 'vitest'
import type { TimelineItem } from '../types'
import { callHistory } from './computer-history'

it('keeps only a computer clarification as an open request', () => {
  const request = 'Switch my Fernhill Classes account and open Maths.'
  const timeline: TimelineItem[] = [
    { kind: 'user', id: 'old', text: 'Open the article' },
    { kind: 'text', id: 'older', text: 'Would you like to read more?', done: true },
    { kind: 'user', id: 'new', text: 'Yes, the school one.' },
    { kind: 'text', id: 'question', text: 'School West or School East?', done: true, computerQuestion: request }
  ]
  expect(callHistory({ timeline, running: false })).toEqual([
    { id: 'old', words: 'Open the article', reply: 'Would you like to read more?' },
    { id: 'new', words: 'Yes, the school one.', reply: 'School West or School East?', question: request }
  ])
})

it('orders owner turns, spoken and typed, with outcomes and only visible computer titles', () => {
  const timeline: TimelineItem[] = [
    { kind: 'user', id: 'old', text: 'Before clear' },
    { kind: 'user', id: 'one', text: 'Open the museum in my browser' },
    { kind: 'stopped', id: 'cancel' },
    { kind: 'user', id: 'two', text: 'Open their gallery', liveSpeech: true },
    { kind: 'tools', id: 'tools', steps: [
      { id: 'a', kind: 'computer', title: 'Opened Safari', status: 'ok', summary: 'Never forward' },
      { id: 'b', kind: 'computer', title: 'Clicked Gallery', status: 'failed', detail: 'Never forward' }
    ] },
    { kind: 'text', id: 'reply', text: 'The site is down.', done: true },
    { kind: 'error', id: 'err', message: 'Never forward', fatal: false },
    { kind: 'user', id: 'three', text: 'Read this', attachments: ['/secret'] },
    { kind: 'text', id: 'answer', text: 'Read it.', done: true }
  ]
  expect(callHistory({ timeline, hiddenThrough: 'old', running: false })).toEqual([
    { id: 'one', words: 'Open the museum in my browser', outcome: 'stopped' },
    { id: 'two', words: 'Open their gallery', spoken: true, steps: ['ok: Opened Safari', 'failed: Clicked Gallery'],
      reply: 'The site is down.', outcome: 'failed' },
    { id: 'three', words: 'Read this', reply: 'Read it.' }
  ])
})

it('gives a call the whole answer, whatever the message came with, and says what is still running', () => {
  const flats = Array.from({ length: 12 }, (_, i) => `${i + 1}. **Flat ${i + 1}** [see it](https://example.com/${i}) ` + 'light and quiet with a long description '.repeat(6))
  const timeline: TimelineItem[] = [
    { kind: 'user', id: 'one', text: 'Which of these suits us?', attachments: ['/plan.png'] },
    { kind: 'text', id: 'a', text: 'I will look at them all first.', done: true },
    { kind: 'tools', id: 't', steps: [{ id: 's', title: 'Read a page', kind: 'read', status: 'ok' }] },
    { kind: 'text', id: 'b', text: ['Here they are:', ...flats, 'Flat 7 suits you best.'].join('\n'), done: true },
    { kind: 'user', id: 'two', text: 'Now find a mover' }
  ]
  const [one, two] = callHistory({ timeline, running: true })
  expect(one!.reply!.length).toBeLessThanOrEqual(1800)
  expect(one!.reply).not.toContain('look at them all')
  expect(one!.reply).not.toContain('http')
  for (let i = 1; i <= 12; i++) expect(one!.reply).toContain(`Flat ${i}`)
  expect(one!.reply!.endsWith('Flat 7 suits you best.')).toBe(true)
  expect(two).toEqual({ id: 'two', words: 'Now find a mover', outcome: 'working' })
})
