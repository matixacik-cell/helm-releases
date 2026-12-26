import { describe, expect, it, vi } from 'vitest'
import { applyWordFixes, applyCorrections, applyLists, applySpokenPunctuation, capitalise, formatStage1, joinPieces, stripFiller, takeSendCommand } from './dictation-text'

describe('filler', () => {
  it('removes sounds and accidental repeats, keeps meaning', () => {
    expect(stripFiller('um so yeah I was uh wondering about the the meeting').replace(/\s+/g, ' ').trim()).toBe('so yeah I was wondering about the meeting')
    expect(stripFiller('it just it just works')).toBe('it just works')
    expect(stripFiller('she was very very happy')).toBe('she was very very happy')
    expect(stripFiller('we like it, you know')).toBe('we like it, you know')
    expect(stripFiller('Erik and Parker were here')).toBe('Erik and Parker were here')
  })
})

describe('self-corrections', () => {
  it('replaces the corrected bit', () => {
    expect(applyCorrections('meet at three no wait four')).toBe('meet at four')
    expect(applyCorrections('send it to Parker I mean Anna tomorrow')).toBe('send it to Anna tomorrow')
    expect(applyCorrections('the blue one, no wait, the red one please')).toBe('the red one please')
    expect(applyCorrections('book a table for Friday actually make it Saturday')).toBe('book a table for Saturday')
    expect(applyCorrections('two hundred no wait three hundred')).toBe('three hundred')
    expect(applyCorrections('Tell John. Fly to New York no wait Boston')).toBe('Tell John. Fly to Boston')
  })
  it('scratch that removes the sentence before', () => {
    expect(applyCorrections('Buy the flight. Scratch that. Cancel the hotel.')).toBe('Cancel the hotel.')
    expect(applyCorrections('tell the team we are late scratch that say nothing')).toBe('say nothing')
  })
  it('leaves ordinary speech alone', () => {
    expect(applyCorrections('there is no wait at the restaurant')).toBe('there is no wait at the restaurant')
    expect(applyCorrections('I mean it is fine really')).toBe('I mean it is fine really')
    expect(applyCorrections('you know what I mean when you say that')).toBe('you know what I mean when you say that')
    expect(applyCorrections('the design is fine I mean it is generic')).toBe('the design is fine I mean it is generic')
    expect(applyCorrections('no wait')).toBe('no wait')
  })
})

describe('spoken punctuation', () => {
  it('turns words into marks', () => {
    expect(applySpokenPunctuation('dear Anna comma thanks for the note')).toBe('dear Anna, thanks for the note')
    expect(applySpokenPunctuation('are you there question mark')).toBe('are you there?')
    expect(applySpokenPunctuation('the plan colon ship it')).toBe('the plan: ship it')
  })
  it('makes breaks', () => {
    expect(applySpokenPunctuation('first line new line second line')).toBe('first line\nsecond line')
    expect(applySpokenPunctuation('intro new paragraph body')).toBe('intro\n\nbody')
    expect(applySpokenPunctuation('hello new line')).toBe('hello\n')
  })
  it('keeps the words when they are nouns', () => {
    expect(applySpokenPunctuation('add a new line of business')).toBe('add a new line of business')
    expect(applySpokenPunctuation('we need a colon here')).toBe('we need a colon here')
    expect(applySpokenPunctuation('put the comma somewhere')).toBe('put the comma somewhere')
  })
})

describe('lists', () => {
  it('ordinals become a numbered list', () => {
    expect(formatStage1('first buy milk, second call Parker, third fix the login bug')).toBe('1. Buy milk\n2. Call Parker\n3. Fix the login bug')
  })
  it('an item may end on a word like page', () => {
    expect(formatStage1('first write it second update the pricing page third tell the team')).toBe('1. Write it\n2. Update the pricing page\n3. Tell the team')
  })
  it('reads the digits real speech gives (2nd, 3rd)', () => {
    expect(formatStage1('First buy milk, 2nd call Parker, 3rd fix the login bug.')).toBe('1. Buy milk\n2. Call Parker\n3. Fix the login bug')
  })
  it('keeps the speakers lead-in and what follows', () => {
    expect(formatStage1('For tomorrow first buy milk second call Parker third fix the login bug. That is all.')).toBe('For tomorrow:\n\n1. Buy milk\n2. Call Parker\n3. Fix the login bug\n\nThat is all.')
  })
  it('one two three, number one, bullets, next point', () => {
    expect(formatStage1('one buy some milk two call the bank three fix the bug')).toBe('1. Buy some milk\n2. Call the bank\n3. Fix the bug')
    expect(formatStage1('number one ship it number two tell Anna')).toBe('1. Ship it\n2. Tell Anna')
    expect(formatStage1('bullet milk bullet eggs bullet bread')).toBe('- Milk\n- Eggs\n- Bread')
    expect(formatStage1('call the bank next point pay rent next point fix the door')).toBe('- Call the bank\n- Pay rent\n- Fix the door')
  })
  it('plain sentences stay plain', () => {
    for (const s of [
      'The first time I went there it was closed.',
      'He came second in the race and third in the next one.',
      'Give me a second to think, first I need coffee.',
      'I have one dog and two cats and three fish.',
      'One day two friends went out for three hours.',
      'At first it was fine, the second part was harder, the third was easy.',
      'Can you call me back when you get a chance?'
    ]) {
      expect(applyLists(s)).toBe(s)
    }
  })
  it('fewer than three ordinals is not a list', () => {
    expect(formatStage1('first do this second do that')).toBe('First do this second do that')
  })
})

describe('capitals + pipeline', () => {
  it('capitalises sentences and I', () => {
    expect(capitalise('hello. how are you? i am fine')).toBe('Hello. How are you? I am fine')
  })
  it('runs fast', () => {
    const long = 'first buy milk um second call Parker no wait Anna third fix the login bug new paragraph '.repeat(40)
    // Work done, not time passed: a busy Mac may pause this test for longer than any limit.
    const steps = vi.spyOn(RegExp.prototype, 'exec')
    formatStage1(long)
    const count = steps.mock.calls.length
    steps.mockRestore()
    expect(count).toBeLessThan(12_000) // 8,575 today
    // And under 5 ms of this thread's own computing time in the best of 20 goes (a rule that backtracks fails all 20).
    const { process } = globalThis as unknown as { process: { threadCpuUsage(since?: object): { user: number; system: number } } }
    let best = Infinity
    for (let i = 0; i < 20 && best >= 5; i++) {
      const before = process.threadCpuUsage()
      formatStage1(long)
      const used = process.threadCpuUsage(before)
      best = Math.min(best, (used.user + used.system) / 1000)
    }
    expect(best).toBeLessThan(5)
  })
  it('joins pieces', () => expect(joinPieces(['Hello there.', ' How are you'], ' doing')).toBe('Hello there. How are you doing'))
})

describe('send it', () => {
  it('only at the very end', () => {
    expect(takeSendCommand(['Fix the bug, send it.'])).toEqual({ segments: ['Fix the bug'], send: true })
    expect(takeSendCommand(['Please send it to Bob.'])).toEqual({ segments: ['Please send it to Bob.'], send: false })
  })
  it('while still listening it must be spoken on its own', () => {
    expect(takeSendCommand(['Fix the bug.', 'Send it.'], true)).toEqual({ segments: ['Fix the bug.'], send: true })
    expect(takeSendCommand(['Fix the bug and send it.'], true).send).toBe(false)
  })
})

describe('common word corrections', () => {
  const list = [
    { heard: 'helm', write: 'Helm' },
    { heard: 'coder', write: 'Kedara' },
    { heard: 'code is a', write: 'Codiza' },
    { heard: 'first base', write: 'firstbase' }
  ]
  it('fixes whole words, any case, multi-word too', () => {
    expect(applyWordFixes('open helm and ask CODER about code is a', list)).toBe('open Helm and ask Kedara about Codiza')
  })
  it('never touches part of a word', () => {
    expect(applyWordFixes('overwhelming helmet decoders coder-style', list)).toBe('overwhelming helmet decoders coder-style')
  })
  it('longer phrases win over their first word', () => {
    expect(applyWordFixes('my first base said hi', [...list, { heard: 'first', write: 'NOPE' }])).toBe('my firstbase said hi')
  })
  it('runs in the instant stage, before the rest', () => {
    expect(formatStage1('ask coder no wait helm', list)).toBe('Ask Helm')
  })
  it('an empty list changes nothing', () => expect(applyWordFixes('helm', [])).toBe('helm'))
  it('ignores regex characters in what the user typed', () => expect(applyWordFixes('a c++ b', [{ heard: 'c++', write: 'C plus' }])).toBe('a C plus b'))
})
