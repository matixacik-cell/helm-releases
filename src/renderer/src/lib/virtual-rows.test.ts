import { describe, expect, it } from 'vitest'
import { LONG_ANSWER_CHARS, OVERSCAN_PX, answerParts, bandOf, buildOffsets, chatRows, mergeSpans } from './virtual-rows'
import { guessTextHeight } from './row-height'
import { recentAnswers } from './chat-window'
import type { Chat, TimelineItem } from '../types'

const reply = (id: string, text: string, done = true): TimelineItem => ({ kind: 'text', id, text, done })
const user = (id: string): TimelineItem => ({ kind: 'user', id, text: id })
const tall = (n: number, px = 100) => buildOffsets(Array.from({ length: n }, () => px))
const longAnswer = (paragraphs: number) => Array.from({ length: paragraphs }, (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`).join('\n\n')

describe('the rows in the page', () => {
  it('are the ones touching the view plus the overscan', () => {
    const offsets = tall(1000)
    // View 5000-5600, band 4200-6400: rows 42 up to 63.
    expect(bandOf(offsets, 5000, 600)).toEqual({ start: 42, end: 64 })
  })
  it('a row just outside the band is left out', () => {
    const offsets = tall(1000)
    expect(bandOf(offsets, 5000, 600, 0)).toEqual({ start: 50, end: 56 })
    expect(bandOf(offsets, 5001, 600, 0)).toEqual({ start: 50, end: 57 })
  })
  it('stop at the ends of the list', () => {
    const offsets = tall(10)
    expect(bandOf(offsets, 0, 300)).toEqual({ start: 0, end: 10 })
    expect(bandOf(tall(1000), 0, 300)).toEqual({ start: 0, end: 11 })
    expect(bandOf(tall(1000), 99_700, 300)).toEqual({ start: 989, end: 1000 })
  })
  it('one row taller than the whole band is still that one row', () => {
    const offsets = buildOffsets([100, 50_000, 100])
    expect(bandOf(offsets, 20_000, 600)).toEqual({ start: 1, end: 2 })
  })
  it('a scroll past the end (heights that were guessed) still shows the last row', () => {
    expect(bandOf(tall(10), 50_000, 600)).toEqual({ start: 9, end: 10 })
  })
  it('no rows, nothing', () => {
    expect(bandOf(buildOffsets([]), 0, 600)).toEqual({ start: 0, end: 0 })
  })
  it('the overscan is what was asked for', () => {
    expect(OVERSCAN_PX).toBe(800)
  })
})

describe('joining what must stay in the page', () => {
  it('sorts and joins overlapping or touching spans', () => {
    expect(mergeSpans([{ start: 20, end: 30 }, { start: 5, end: 6 }, { start: 28, end: 40 }, { start: 6, end: 8 }])).toEqual([
      { start: 5, end: 8 },
      { start: 20, end: 40 }
    ])
  })
  it('a far kept row stays separate, with a gap for the spacer', () => {
    expect(mergeSpans([{ start: 90, end: 100 }, { start: 3, end: 4 }])).toEqual([
      { start: 3, end: 4 },
      { start: 90, end: 100 }
    ])
  })
  it('drops empty spans and does not change what it was given', () => {
    const given = [{ start: 1, end: 3 }, { start: 3, end: 3 }, { start: 2, end: 9 }]
    expect(mergeSpans(given)).toEqual([{ start: 1, end: 9 }])
    expect(given[0]).toEqual({ start: 1, end: 3 })
  })
})

describe('a very long answer', () => {
  it('a normal answer stays one row', () => {
    expect(answerParts(reply('a', 'short'))).toBeNull()
    expect(answerParts(reply('a', 'x'.repeat(LONG_ANSWER_CHARS)))).toBeNull()
  })
  it('one still being written stays one row', () => {
    expect(answerParts(reply('a', longAnswer(400), false))).toBeNull()
  })
  it('becomes parts that add up to exactly its text', () => {
    const text = longAnswer(400)
    const parts = answerParts(reply('a', text))!
    expect(parts.length).toBeGreaterThan(3)
    expect(parts.join('')).toBe(text)
  })
  it('never cuts inside a code block', () => {
    const fenced = '```\n' + Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n\n') + '\n```'
    const text = `${longAnswer(120)}\n\n${fenced}\n\n${longAnswer(120)}`
    const parts = answerParts(reply('a', text))!
    expect(parts.filter((p) => p.includes('line 2500'))).toHaveLength(1)
    for (const p of parts) expect((p.match(/```/g) ?? []).length % 2).toBe(0)
  })
  it('text that cannot be cut safely stays whole', () => {
    expect(answerParts(reply('a', `${longAnswer(400)}\n\n[ref]: https://x.dev`))).toBeNull()
  })
  it('its parts are rows of the same timeline item; only the last carries the reply row', () => {
    const rows = chatRows([user('u'), reply('a', longAnswer(400)), user('v')], 0)
    const parts = rows.filter((r) => r.item.id === 'a')
    expect(parts[0]!.key).toBe('a')
    expect(parts[1]!.key).toBe('a#1')
    expect(new Set(parts.map((r) => r.index))).toEqual(new Set([1]))
    expect(parts.filter((r) => r.lastPart)).toHaveLength(1)
    expect(parts.at(-1)!.lastPart).toBe(true)
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length)
  })
})

describe('the list of rows', () => {
  it('a long answer written while the user watched stays one row when it is done', () => {
    const timeline = [user('u'), reply('a', longAnswer(400))]
    expect(chatRows(timeline, 0, new Set(['a'])).map((r) => r.key)).toEqual(['u', 'a'])
    expect(chatRows(timeline, 0).length).toBeGreaterThan(2)
  })
  it('starts after what a /clear put away, with timeline indexes', () => {
    const rows = chatRows([user('a'), user('b'), user('c')], 1)
    expect(rows.map((r) => [r.key, r.index])).toEqual([['b', 1], ['c', 2]])
  })
  it('the parse ahead of time matches the parts the list will ask for', () => {
    const item = reply('a', longAnswer(400))
    const chat = { id: 'c', updatedAt: 1, timeline: [item] } as unknown as Chat
    expect(recentAnswers({ c: chat })).toEqual([...answerParts(item)!])
  })
})

describe('the guess before a row is measured', () => {
  it('a huge code block counts only the lines that will show', () => {
    const block = (n: number) => '```\n' + Array.from({ length: n }, () => 'x').join('\n') + '\n```'
    expect(guessTextHeight(block(5000))).toBe(guessTextHeight(block(81)))
    expect(guessTextHeight(block(40))).toBeLessThan(guessTextHeight(block(81)))
  })
  it('code that is still being written counts too', () => {
    expect(guessTextHeight('```\nx\nx\nx')).toBeGreaterThan(guessTextHeight('x'))
  })
  it('long lines of text wrap', () => {
    expect(guessTextHeight('x'.repeat(950))).toBeGreaterThan(guessTextHeight('x'.repeat(90)) + 150)
  })
})
