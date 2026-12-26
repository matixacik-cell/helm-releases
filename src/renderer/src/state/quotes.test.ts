import { beforeEach, describe, expect, it } from 'vitest'
import { addQuote, clearQuotes, quotesOf, removeQuote, resetQuotes } from './quotes'

describe('composer quotes store', () => {
  beforeEach(() => resetQuotes())

  it('several Asks stack in order, per chat', () => {
    addQuote('c1', 'first')
    addQuote('c1', '  second \n')
    addQuote('c2', 'other chat')
    expect(quotesOf('c1').map((q) => q.text)).toEqual(['first', 'second'])
    expect(quotesOf('c2').map((q) => q.text)).toEqual(['other chat'])
  })

  it('ignores empty text and the same text twice in a row', () => {
    expect(addQuote('c1', '   ')).toBeNull()
    expect(addQuote('c1', 'same')).not.toBeNull()
    expect(addQuote('c1', 'same ')).toBeNull()
    expect(quotesOf('c1')).toHaveLength(1)
  })

  it('x removes only that quote; the last one leaves an empty list', () => {
    const a = addQuote('c1', 'a')!
    const b = addQuote('c1', 'b')!
    removeQuote('c1', a)
    expect(quotesOf('c1').map((q) => q.text)).toEqual(['b'])
    removeQuote('c1', 'nope')
    removeQuote('c1', b)
    expect(quotesOf('c1')).toEqual([])
  })

  it('send clears the chat\'s quotes only', () => {
    addQuote('c1', 'a')
    addQuote('c2', 'b')
    clearQuotes('c1')
    expect(quotesOf('c1')).toEqual([])
    expect(quotesOf('c2')).toHaveLength(1)
  })
})
