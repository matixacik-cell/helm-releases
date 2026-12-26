import { describe, expect, it } from 'vitest'
import { beginRun, caretAfterWrite, onUserEdit, writeRun } from './dictation-merge'

describe('dictation text in the composer', () => {
  it('partials replace the same region and the final text replaces them cleanly', () => {
    let s = writeRun('Hello ', beginRun(6, 6), 'wor')
    expect(s.text).toBe('Hello wor')
    s = writeRun(s.text, s.run, 'world and more')
    expect(s.text).toBe('Hello world and more')
    s = writeRun(s.text, s.run, 'world.')
    expect(s.text).toBe('Hello world.')
  })
  it('merges into the middle of text with sane spaces and case', () => {
    const s = writeRun('Fix bug', beginRun(3, 3), 'The login')
    expect(s.text).toBe('Fix the login bug')
  })
  it('replaces a selection', () => {
    expect(writeRun('Hello there friend', beginRun(6, 11), 'dear').text).toBe('Hello dear friend')
  })
  it('keeps a new sentence capitalised', () => expect(writeRun('Done. ', beginRun(6, 6), 'Next item').text).toBe('Done. Next item'))
  it('typing before the words moves the region', () => {
    const a = writeRun('ab', beginRun(2, 2), 'cd')
    expect(a.text).toBe('ab cd')
    const e = onUserEdit(a.run, a.text, 'xab cd', 1)
    expect(e).toMatchObject({ frozen: false, run: { start: 3, end: 6 } })
    expect(writeRun('xab cd', e.run, 'cd ef').text).toBe('xab cd ef')
  })
  it('typing after the words leaves the region', () => {
    const a = writeRun('', beginRun(0, 0), 'hello')
    expect(onUserEdit(a.run, 'hello', 'hello!', 6)).toMatchObject({ frozen: false, run: { start: 0, end: 5 } })
  })
  it('typing inside freezes them and carries on after', () => {
    const a = writeRun('', beginRun(0, 0), 'hello world')
    const e = onUserEdit(a.run, 'hello world', 'help world', 3)
    expect(e.frozen).toBe(true)
    const b = writeRun('help world', e.run, 'again')
    expect(b.text).toBe('help world again')
  })
  it('the caret follows only when it was at the end of the words', () => {
    const a = writeRun('', beginRun(0, 0), 'hello')
    const b = writeRun(a.text, a.run, 'hello there')
    expect(caretAfterWrite({ run: a.run, caret: 5 }, b)).toBe(11)
    expect(caretAfterWrite({ run: a.run, caret: 0 }, b)).toBe(0)
  })
})
