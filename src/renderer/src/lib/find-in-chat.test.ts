import { describe, expect, it } from 'vitest'
import { findMatches, foldCase, itemSegments, nearestMatch, plainMarkdown, timelineHas } from './find-in-chat'
import { windowStart } from './chat-window'
import type { TimelineItem } from '../types'

const user = (id: string, text: string): TimelineItem => ({ kind: 'user', id, text })
const reply = (id: string, text: string): TimelineItem => ({ kind: 'text', id, text, done: true })
const long = (n: number): TimelineItem[] => Array.from({ length: n }, (_, i) => (i % 2 ? reply(`r${i}`, `answer ${i}`) : user(`u${i}`, `question ${i}`)))

describe('plainMarkdown', () => {
  it('reads like the screen: no syntax marks', () => {
    expect(plainMarkdown('# Title\n\n**bold** and *soft* and `co*de`\n- [a link](https://x.dev)')).toBe('Title\n\nbold and soft and co*de\na link')
  })
  it('keeps code blocks exactly, without their fences', () => {
    expect(plainMarkdown('before\n```ts\nconst a = **b**\n```\nafter')).toBe('before\nconst a = **b**\nafter')
  })
  it('leaves snake_case and stars inside words alone', () => {
    expect(plainMarkdown('use snake_case_name and 2*3*4')).toBe('use snake_case_name and 2*3*4')
  })
  it('splits table rows into cells, drops the rule line', () => {
    expect(plainMarkdown('| a | b |\n|---|---|\n| one | two |')).toBe('a\nb\none\ntwo')
  })
  it('keeps a code span with stars next to emphasis', () => {
    expect(plainMarkdown('**a** `*b*` **c**')).toBe('a *b* c')
  })
  it('never joins two lines of text', () => {
    expect(plainMarkdown('one\ntwo')).toBe('one\ntwo')
  })
})

describe('foldCase', () => {
  it('never changes the length', () => {
    expect(foldCase('İstanbul').length).toBe('İstanbul'.length)
    expect(foldCase('HeLLo')).toBe('hello')
  })
})

describe('the find index', () => {
  it('finds hits in the old, not-drawn part of a long chat', () => {
    const timeline = long(2000)
    timeline[3] = reply('r3', 'the Purple elephant is here, purple again')
    expect(windowStart(timeline)).toBeGreaterThan(3) // item 3 is not drawn at first
    const hits = findMatches(timeline, 'purple')
    expect(hits).toEqual([
      { item: 3, itemId: 'r3', ordinal: 0 },
      { item: 3, itemId: 'r3', ordinal: 1 }
    ])
  })
  it('searches message text, step titles and code blocks', () => {
    const timeline: TimelineItem[] = [
      user('u', 'where is needle'),
      { kind: 'tools', id: 't', steps: [{ id: 's1', kind: 'read', title: 'Read needle.ts', status: 'ok' }, { id: 's2', kind: 'read', title: 'Other needle needle', status: 'ok' }] },
      reply('r', 'text\n```js\nconst needle = 1\n```')
    ]
    expect(findMatches(timeline, 'NEEDLE')).toEqual([
      { item: 0, itemId: 'u', ordinal: 0 },
      { item: 1, itemId: 't', ordinal: 0, stepId: 's1' },
      { item: 1, itemId: 't', ordinal: 0, stepId: 's2' },
      { item: 1, itemId: 't', ordinal: 1, stepId: 's2' },
      { item: 2, itemId: 'r', ordinal: 0 }
    ])
  })
  it('a search over the markup finds the words as shown', () => {
    expect(findMatches([reply('r', 'it was **really** good')], 'really good')).toHaveLength(1)
  })
  it('an empty search finds nothing; hits never overlap', () => {
    expect(findMatches([user('u', 'aaaa')], '   ')).toEqual([])
    expect(findMatches([user('u', 'aaaa')], 'aa')).toHaveLength(2)
  })
  it('works an item out once (typing stays fast)', () => {
    const item = reply('r', 'same')
    expect(itemSegments(item)).toBe(itemSegments(item))
  })
  it('is fast on a 2,000-message chat', () => {
    const timeline = Array.from({ length: 2000 }, (_, i) => reply(`r${i}`, `## Step ${i}\n\n${'Some **words** of a real reply with `code` in it. '.repeat(60)}\n\`\`\`ts\nconst x = ${i}\n\`\`\``))
    const cold = performance.now()
    findMatches(timeline, 'words')
    const coldMs = performance.now() - cold
    const warm = performance.now()
    findMatches(timeline, 'real reply')
    const warmMs = performance.now() - warm
    console.log(`find index, 2000 messages of ~3 KB: first search ${coldMs.toFixed(1)} ms, next search ${warmMs.toFixed(1)} ms`)
    expect(coldMs).toBeLessThan(400)
    expect(warmMs).toBeLessThan(60)
  })
  it('timelineHas answers for the Archive page', () => {
    expect(timelineHas([user('u', 'Bakery menu')], 'bakery')).toBe(true)
    expect(timelineHas([user('u', 'Bakery menu')], 'plumber')).toBe(false)
  })
})

describe('where a search starts', () => {
  const m = (item: number) => ({ item, itemId: `i${item}`, ordinal: 0 })
  it('is the last hit at or above where the user is reading', () => {
    expect(nearestMatch([m(2), m(9), m(30)], 10)).toBe(1)
  })
  it('is the first hit when none is above', () => {
    expect(nearestMatch([m(20), m(30)], 10)).toBe(0)
  })
  it('is -1 with no hits', () => {
    expect(nearestMatch([], 10)).toBe(-1)
  })
})
