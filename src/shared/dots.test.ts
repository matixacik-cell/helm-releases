import { describe, expect, it } from 'vitest'
import { dotProse, everyWords, watchEvery, claudeModelId, dotIdOfChat, dotChatId, parseSetupReply, setupReply, slugOf, stripDotMarkup, validateCreate, validateSetupCard, validateSetupProposal, watchWords } from './dots'

describe('dots: setup cards (propose_setup)', () => {
  it('round-trips a proposal through the tool answer marker', () => {
    const p = validateSetupProposal({
      cards: [
        { kind: 'app', app: 'Gmail', why: 'To draft reminders' },
        { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '9:00' }, task: 'Chase late invoices', why: 'Once a week' },
        { kind: 'watch', watch: 'github', target: 'acme/acme-site', task: 'Look into it', why: '' },
        { kind: 'ai', brain: 'claude', model: 'sonnet', why: 'Careful' }
      ]
    })
    expect(p.cards[0]).toEqual({ kind: 'app', app: 'gmail', why: 'To draft reminders' })
    const reply = setupReply(p)
    expect(reply).toContain('End this turn with zero text')
    expect(parseSetupReply(`some words\n${reply}`)).toEqual(p)
  })

  it('a question may take several answers (Choose all that apply)', () => {
    const p = validateSetupProposal({ cards: [{ kind: 'question', question: 'Where should I post?', options: ['LinkedIn', 'Facebook'], multi: true }] })
    expect(p.cards[0]).toEqual({ kind: 'question', question: 'Where should I post?', options: ['LinkedIn', 'Facebook'], multi: true })
    const one = validateSetupProposal({ cards: [{ kind: 'question', question: 'What?', options: ['a', 'b'], multi: 'yes' }] })
    expect(one.cards[0]).not.toHaveProperty('multi')
  })

  it('says what to fix', () => {
    expect(() => validateSetupProposal({ cards: [] })).toThrow(/cards/)
    expect(() => validateSetupProposal({ cards: [{ kind: 'question', question: 'What?', options: ['one'] }] })).toThrow(/2 to 6/)
    expect(() => validateSetupProposal({ cards: [{ kind: 'question', question: 'What?', options: ['a', 'b'] }, { kind: 'done', summary: '' }] })).toThrow(/one question/)
    expect(() => validateSetupProposal({ cards: [{ kind: 'watch', watch: 'github', target: 'not a repo', task: 'x' }] })).toThrow(/owner\/repo/)
    expect(() => validateSetupProposal({ cards: [{ kind: 'schedule', schedule: { kind: 'sometimes' }, task: 'x' }] })).toThrow(/schedule/)
    expect(() => validateSetupProposal({ cards: [{ kind: 'nope' }] })).toThrow(/kind/)
    expect(parseSetupReply('[helm-dot-setup] {not json')).toBeUndefined()
  })

  it('an ai card on Claude keeps Tinihero’s model id however the AI wrote it (real haiku wrote "claude-haiku-5-5")', () => {
    for (const m of ['haiku', 'claude-haiku-5-5', 'Claude Haiku 5.5', 'claude-haiku-4-5-20251001']) expect(validateSetupCard({ kind: 'ai', brain: 'claude', model: m, why: '' })).toMatchObject({ model: 'haiku' })
    expect(validateSetupCard({ kind: 'ai', brain: 'claude', model: 'Opus', why: '' })).toMatchObject({ model: 'opus' })
    expect(() => validateSetupCard({ kind: 'ai', brain: 'claude', model: 'gpt-6', why: '' })).toThrow(/haiku, sonnet, opus|fable/)
    expect(validateSetupCard({ kind: 'ai', brain: 'deepseek', model: 'openrouter/x/y', why: '' })).toMatchObject({ model: 'openrouter/x/y' })
    expect(claudeModelId('sonnet-5-5')).toBe('sonnet')
  })

  it('the whole setup fits in one call (10 cards), and a question card tells it to propose everything next', () => {
    const whole = [
      { kind: 'job', role: 'Watches the site', text: 'Watch example.com.' },
      { kind: 'app', app: 'gmail', why: '' },
      { kind: 'schedule', schedule: { kind: 'daily', time: '9:00' }, task: 'Check', why: '' },
      { kind: 'watch', watch: 'site', target: 'https://example.com', task: 'Say so', why: '' },
      { kind: 'ai', brain: 'claude', model: 'haiku', why: '' },
      { kind: 'done', summary: 'Ready' }
    ]
    expect(validateSetupProposal({ cards: [...whole, ...whole.slice(1, 5)] }).cards).toHaveLength(10)
    expect(() => validateSetupProposal({ cards: [...whole, ...whole] })).toThrow(/At most 10/)
    expect(setupReply(validateSetupProposal({ cards: [{ kind: 'question', question: 'What?', options: ['a', 'b'] }] }))).toMatch(/WHOLE setup in ONE call/)
  })

  it('a watch card carries how often it checks (the user said "check every 5 minutes")', () => {
    const card = (every: unknown) => validateSetupCard({ kind: 'watch', watch: 'site', target: 'https://example.com', task: 'Say so', every })
    expect(card(5)).toMatchObject({ every: 5 })
    expect(card('15')).toMatchObject({ every: 15 })
    expect(card(undefined)).not.toHaveProperty('every')
    for (const bad of [0, 2.5, 1441, 'soon']) expect(() => card(bad)).toThrow(/minutes between checks/)
    expect(watchEvery(60)).toBe(60)
    expect([1, 5, 60, 120, 90, undefined].map(everyWords)).toEqual(['every minute', 'every 5 minutes', 'every hour', 'every 2 hours', 'every 90 minutes', 'every 5 minutes'])
  })

  it('names, ids and words', () => {
    expect(slugOf('Penny the Invoice Chaser!')).toBe('penny-the-invoice-chaser')
    expect(slugOf('🙂')).toBe('dot')
    expect(dotIdOfChat(dotChatId('abc'))).toBe('abc')
    expect(dotIdOfChat('chat-1')).toBeNull()
    expect(watchWords({ kind: 'site', target: 'https://site.example.com/' })).toBe('site.example.com goes down')
    expect(() => validateCreate({ name: '  ' })).toThrow(/name/)
    expect(validateCreate({ name: 'Penny', look: { color: 'amber', shape: 'hexagon' } })).toEqual({ name: 'Penny', look: { color: 'amber', shape: 'hexagon' } })
  })
})

describe('dots: a dot\'s words never show Tinihero\'s tool markup', () => {
  const reply = setupReply({ cards: [{ kind: 'question', question: 'Which days should I post?', options: ['Weekdays', 'Weekends'] }] })
  const marker = reply.split('\n')[1]!

  it('drops a quoted setup answer (the line on its own, or written as JSON inside the reply)', () => {
    expect(stripDotMarkup(`Here are the options.\n${marker}\nWhich suits you?`)).toBe('Here are the options.\n\nWhich suits you?')
    const echoed = stripDotMarkup(`DONE. OUTPUTS: ${JSON.stringify([`${reply}\n`])}`)
    expect(echoed).not.toContain('[helm-dot-')
    expect(echoed).not.toContain('"cards"')
    expect(echoed).toContain('Shown to the user as a question card')
    expect(stripDotMarkup(`All set.\n${marker}`)).toBe('All set.')
  })

  it('hides a marker still being written, keeps every other bracket', () => {
    expect(stripDotMarkup('Let me ask you [helm-dot-se')).toBe('Let me ask you')
    expect(stripDotMarkup('Let me ask you [he')).toBe('Let me ask you')
    expect(stripDotMarkup('See [the docs](https://x.y) and note [1], [a-b] or [')).toBe('See [the docs](https://x.y) and note [1], [a-b] or [')
    expect(stripDotMarkup('No markup here.')).toBe('No markup here.')
  })
})

it('cleans spaced pauses in incoming questions without touching code, names or ranges', () => {
  const fence = '~~~js\nconst note = "pause — here"\n~~~'
  expect(dotProse(fence + '\nTry – this')).toBe(fence + '\nTry, this')
  const values = ['No touching – just a summary', '9 – 11', 'Mon – Fri', 'Anne-Marie', 'London – Paris', '`a — b`']
  expect(validateSetupCard({ kind: 'question', question: 'Hi Morgan — I have no job yet. What should I do?', options: values }))
    .toMatchObject({ question: 'Hi Morgan, I have no job yet. What should I do?', options: ['No touching, just a summary', ...values.slice(1)] })
})
