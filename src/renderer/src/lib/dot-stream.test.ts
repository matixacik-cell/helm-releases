/**
 * Dots answers land the way the do: whole, never word by word; Helm shows each
 * finished sentence at once so the first lands sooner. The status line's glow uses the measured timing.
 */
import { describe, expect, it } from 'vitest'
import type { TimelineItem } from '../types'
import { dotReplyShown } from './dot-working'
import { SENTENCE_SETTLE_MS, SENTENCE_WAIT_CHARS, shownBySentence } from './markdown-blocks'

describe('a dot answer streams a sentence at a time', () => {
  it('nothing until the first sentence ends; then each finished sentence, never a half one', () => {
    expect(shownBySentence('Sure')).toBe('')
    expect(shownBySentence('Sure. I check')).toBe('Sure. ')
    expect(shownBySentence('Sure. I checked the page on a phone. The map loa')).toBe('Sure. I checked the page on a phone. ')
    expect(shownBySentence('Done! Want me to send it?')).toBe('Done! ')
    expect(shownBySentence('Two things:\n- the hours\n- the map loa')).toBe('Two things:\n- the hours\n')
    expect(shownBySentence('He said "go." Then he left')).toBe('He said "go." ')
  })
  it('a very long first sentence shows by whole words instead of waiting', () => {
    const long = 'word '.repeat(SENTENCE_WAIT_CHARS / 5 + 2) + 'half'
    expect(shownBySentence(long).length).toBeGreaterThanOrEqual(SENTENCE_WAIT_CHARS)
    expect(shownBySentence(long).endsWith('half')).toBe(false)
  })
  it('the reply row and the "Typing…" line agree: no bubble before the first sentence', () => {
    const writing = (text: string): TimelineItem => ({ kind: 'text', id: 'a', done: false, text })
    expect(dotReplyShown(writing('Sure, I can'))).toBe(false)
    expect(dotReplyShown(writing('Sure, I can do that. Now'))).toBe(true)
    expect(dotReplyShown({ kind: 'text', id: 'a', done: true, text: 'Sure' })).toBe(true)
  })
})

// No late pops. A dot's answer that stands still for SENTENCE_SETTLE_MS shows its final sentence
// with the rest (no space after the last "." is needed), instead of at the turn's end.
describe('the last sentence lands with the rest', () => {
  it('a settled text ending a sentence shows whole; still moving, the last one waits', () => {
    expect(shownBySentence('Sure. I checked the page.')).toBe('Sure. ')
    expect(shownBySentence('Sure. I checked the page.', true)).toBe('Sure. I checked the page.')
    expect(shownBySentence('Done! All set?”', true)).toBe('Done! All set?”')
    // Settled mid-sentence: the unfinished one still waits.
    expect(shownBySentence('Sure. I checked the pa', true)).toBe('Sure. ')
    expect(SENTENCE_SETTLE_MS).toBeGreaterThanOrEqual(200)
    expect(SENTENCE_SETTLE_MS).toBeLessThanOrEqual(300)
  })
})

describe('Dot markdown arrives in its final format', () => {
  it.each(['| Day | Task |\n| --- | --- |\n', 'Day | Task\n:--- | ---:\n'])('waits for the delimiter row, then adds complete rows (%s)', (header) => {
    const intro = 'The plan.\n\n'
    const row = 'Mon | Send the report. Today.\n'
    for (let n = 1; n < header.length; n++) expect(shownBySentence(intro + header.slice(0, n))).toBe(intro)
    expect(shownBySentence(intro + header)).toBe(intro + header)
    for (let n = 1; n < row.length; n++) expect(shownBySentence(intro + header + row.slice(0, n))).toBe(intro + header)
    expect(shownBySentence(intro + header + row)).toBe(intro + header + row)
  })

  it('never draws an empty list marker or unfinished formatting, even after a pause', () => {
    const start = 'The plan.\n\n'
    for (const fragment of ['1.', '1. Read ', '- **Read. More', '1. Read. More', '* One. ']) {
      expect(shownBySentence(start + fragment, true)).toBe(start)
    }
    expect(shownBySentence(start + '1. **Read**.\n2. Share')).toBe(start + '1. **Read**.\n')
    expect(shownBySentence('First. **Next bit. More')).toBe('First. ')
    expect(shownBySentence('First. **Next bit. More** words')).toBe('First. ')
    expect(shownBySentence('First. **Next bit. More** words. ')).toBe('First. **Next bit. More** words. ')
  })
})
