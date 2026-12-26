import { describe, expect, it } from 'vitest'
import { chipLabel, cleanQuote, MAX_QUOTE, quoteBlock, trimQuote, withQuotes } from './quote'

describe('select-and-ask quotes', () => {
  it('cleans a selection: outer blank lines, trailing spaces, runs of empty lines, nbsp, CRLF', () => {
    expect(cleanQuote('\n\n  Press ⌘J on your keyboard.  \r\n\r\n\r\n\r\nThen type ls. \n\n')).toBe('Press ⌘J on your keyboard.\n\nThen type ls.')
    expect(cleanQuote('   \n ')).toBe('')
  })

  it('writes every line as a "> " block, empty lines as ">"', () => {
    expect(quoteBlock('one\n\ntwo')).toBe('> one\n>\n> two')
  })

  it('puts each quote before the user\'s message, in order', () => {
    expect(withQuotes('why?', ['first bit', 'second\nbit'])).toBe('> first bit\n\n> second\n> bit\n\nwhy?')
    expect(withQuotes('plain', [])).toBe('plain')
    expect(withQuotes('plain', undefined)).toBe('plain')
  })

  it('sends up to MAX_QUOTE characters in full', () => {
    const q = 'a'.repeat(MAX_QUOTE)
    expect(trimQuote(q)).toBe(q)
    expect(withQuotes('x', [q])).toContain(`> ${q}\n\nx`)
  })

  it('trims a longer quote at a word end, with a note of how much was cut', () => {
    const words = Array.from({ length: 1500 }, (_, i) => `w${i}`).join(' ')
    const t = trimQuote(words)
    const [body, note] = [t.slice(0, t.lastIndexOf('\n')), t.slice(t.lastIndexOf('\n') + 1)]
    expect(body.length).toBeLessThanOrEqual(MAX_QUOTE)
    expect(body.endsWith(' ')).toBe(false)
    expect(words.startsWith(body)).toBe(true)
    expect(note).toBe(`[... ${(words.length - body.length).toLocaleString('en-US')} more characters trimmed]`)
    // The note is part of the quote the brain reads.
    expect(withQuotes('?', [words]).split('\n\n?')[0]?.split('\n').at(-1)).toBe(`> ${note}`)
  })

  it('one unbroken run is cut hard at MAX_QUOTE', () => {
    const t = trimQuote('b'.repeat(MAX_QUOTE + 10))
    expect(t).toBe(`${'b'.repeat(MAX_QUOTE)}\n[... 10 more characters trimmed]`)
  })

  it('chip label: one line, clipped with "..."', () => {
    expect(chipLabel('short\n  text')).toBe('short text')
    const long = chipLabel('x'.repeat(200), 20)
    expect(long).toHaveLength(22)
    expect(long.endsWith('...')).toBe(true)
  })
})
