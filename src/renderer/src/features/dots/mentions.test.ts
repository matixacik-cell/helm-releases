import { describe, expect, it } from 'vitest'
import { splitMentions } from './mentions'

describe('splitMentions', () => {
  const dots = [{ id: 'o', name: 'Harbor Research' }, { id: 'p', name: 'Pip' }, { id: 'pp', name: 'Pip Two' }]
  it('marks whole dot names, longest first', () => {
    expect(splitMentions('Ask Harbor Research and Pip Two, then Pip.', dots)).toEqual([
      'Ask ', { id: 'o', name: 'Harbor Research' }, ' and ', { id: 'pp', name: 'Pip Two' }, ', then ', { id: 'p', name: 'Pip' }, '.'
    ])
  })
  it('leaves names inside other words alone', () => {
    expect(splitMentions('Pipeline and pipes', dots)).toEqual(['Pipeline and pipes'])
  })
  it('is the text itself when nobody is named', () => {
    expect(splitMentions('Hello there', dots)).toEqual(['Hello there'])
  })
  it('any case, with or without "bot": the chip says the dot’s real name', () => {
    const ceo = [{ id: 'c', name: 'Ceo' }, ...dots]
    expect(splitMentions('Messaged CEO bot and ceo, not CEOs.', ceo)).toEqual([
      'Messaged ', { id: 'c', name: 'Ceo' }, ' and ', { id: 'c', name: 'Ceo' }, ', not CEOs.'
    ])
  })
})
