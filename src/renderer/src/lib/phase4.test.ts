import { describe, expect, it } from 'vitest'
import { buildMonitor } from '../features/monitor/model'
import { renderMarkdown } from '../components/Markdown'
import { WINDOW_ALL, recentAnswers } from './chat-window'
import { guessRowHeight } from './row-height'
import type { Chat, TimelineItem } from '../types'

const step = (id: string, url: string) => ({ id, kind: 'other', tool: 'WebFetch', title: `Fetched ${url}`, detail: url, status: 'ok' })
const chatOf = (timeline: unknown[], extra = {}) => ({ id: 'c', running: false, timeline, ...extra }) as unknown as Chat
const text = (id: string, body: string, done = true) => ({ kind: 'text', id, text: body, done })

describe('Monitor, read once per item', () => {
  const links = (c: Chat) => buildMonitor(c, 1).pages.map((p) => p.url)
  it('an answer that changes is read again', () => {
    const a = text('a', 'See https://one.test/x')
    expect(links(chatOf([a]))).toEqual(['https://one.test/x'])
    expect(links(chatOf([{ ...a, text: 'See https://two.test/y' }]))).toEqual(['https://two.test/y'])
  })
  it('a step that changes is read again', () => {
    const s = step('s', 'https://a.test/1')
    const tools = (x: unknown) => ({ kind: 'tools', id: 't', steps: [x] })
    expect(links(chatOf([tools(s)]))).toEqual(['https://a.test/1'])
    expect(links(chatOf([tools({ ...s, detail: 'https://b.test/2', title: 'Fetched https://b.test/2' })]))).toEqual(['https://b.test/2'])
  })
  it('counts are per build, not carried over', () => {
    const s = step('s', 'https://a.test/1')
    const c = chatOf([{ kind: 'tools', id: 't', steps: [s, { ...s, id: 's2' }] }])
    expect(buildMonitor(c, 1).pages[0]!.count).toBe(2)
    expect(buildMonitor(c, 1).pages[0]!.count).toBe(2)
  })
  it('an unfinished answer is not read', () => {
    expect(links(chatOf([text('a', 'See https://one.test/x', false)]))).toEqual([])
  })
  it('the same items give the same pages back (the panel skips redrawing); new items give fresh ones', () => {
    const items = [text('a', 'See https://one.test/x')]
    const c = chatOf(items)
    const first = buildMonitor(c, 1).pages
    // A streamed delta makes a new chat object around the same items: nothing is read again.
    expect(buildMonitor({ ...c, updatedAt: 2 }, 2).pages).toBe(first)
    const more = chatOf([...items, text('b', 'And https://one.test/x again')])
    const next = buildMonitor(more, 3).pages
    expect(next).not.toBe(first)
    expect(next[0]!.count).toBe(1)
    expect(first[0]!.count).toBe(1)
  })
})

describe('markdown cache limits', () => {
  it('keeps a recently used answer when many others arrive', () => {
    const kept = '# kept'
    const tree = renderMarkdown(kept)
    for (let i = 0; i < 300; i++) {
      renderMarkdown(`answer ${i}`)
      renderMarkdown(kept)
    }
    expect(renderMarkdown(kept)).toBe(tree)
  })
  it('the oldest goes when the count limit is passed', () => {
    const first = renderMarkdown('# oldest')
    for (let i = 0; i < 700; i++) renderMarkdown(`filler ${i}`)
    expect(renderMarkdown('# oldest')).not.toBe(first)
  })
  it('the size limit counts too', { timeout: 90_000 }, () => {
    const first = renderMarkdown('# before the big ones')
    const big = 'word '.repeat(400_000)
    for (let i = 0; i < 5; i++) renderMarkdown(`${i} ${big}`)
    expect(renderMarkdown('# before the big ones')).not.toBe(first)
  })
  it('one giant answer is not kept and does not push the others out', { timeout: 90_000 }, () => {
    const small = renderMarkdown('# stays')
    const huge = 'word '.repeat(600_000)
    expect(renderMarkdown(huge)).not.toBe(renderMarkdown(huge))
    expect(renderMarkdown('# stays')).toBe(small)
  })
})

describe('answers worth parsing ahead of time', () => {
  const chat = (id: string, updatedAt: number, texts: string[], extra = {}) => chatOf(texts.map((t, i) => text(`${id}${i}`, t)), { id, updatedAt, ...extra })
  it('newest chats first, finished answers only, never archived ones', () => {
    const chats = { a: chat('a', 1, ['old']), b: chat('b', 2, ['new']), c: chat('c', 3, ['gone'], { archivedAt: 5 }), d: chatOf([text('x', 'streaming', false)], { id: 'd', updatedAt: 4 }) }
    expect(recentAnswers(chats as never)).toEqual(['new', 'old'])
  })
  it('only what the chat window would draw', () => {
    const long = Array.from({ length: WINDOW_ALL + 100 }, (_, i) => ({ kind: i === 0 ? 'user' : 'text', id: `t${i}`, text: `t${i}`, done: true }))
    const got = recentAnswers({ a: chatOf(long, { id: 'a', updatedAt: 1 }) } as never)
    expect(got).toContain(`t${WINDOW_ALL + 99}`)
    expect(got).not.toContain('t1')
  })
  it('stops at a limit', () => {
    const many = Object.fromEntries(Array.from({ length: 8 }, (_, c) => [`c${c}`, chat(`c${c}`, c, Array.from({ length: 149 }, (_, i) => `${c}-${i}`))]))
    expect(recentAnswers(many as never).length).toBe(240)
  })
})

describe('row height guess', () => {
  const item = (x: unknown) => x as TimelineItem
  it('grows with the text, within a limit', () => {
    const short = guessRowHeight(item(text('a', 'hi')))
    const long = guessRowHeight(item(text('b', 'line\n'.repeat(40))))
    expect(long).toBeGreaterThan(short + 500)
    expect(guessRowHeight(item(text('c', 'x\n'.repeat(5000))))).toBe(20000)
  })
  it('counts wrapped lines', () => {
    expect(guessRowHeight(item(text('a', 'x'.repeat(950))))).toBeGreaterThan(guessRowHeight(item(text('b', 'x'.repeat(90)))))
  })
  it('knows the small rows', () => {
    expect(guessRowHeight(item({ kind: 'worked', id: 'w', ms: 1 }))).toBeLessThan(60)
    expect(guessRowHeight(item({ kind: 'changes', id: 'c', files: [{}, {}] }))).toBe(140)
  })
})
