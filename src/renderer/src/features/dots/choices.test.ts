import { describe, expect, it } from 'vitest'
import { applyBrainSetup } from '@shared/models'
import type { SetupCard } from '@shared/dots'
import { approvalChoice, joinPicks, pickedOf, setupChoice, setupSummaryLine, type Choice } from './choices'
import { hasOpenCard, pendingSummary, type SetupItem } from './setup-summary'
import { toDot } from './real'
import type { DotView } from '@shared/dots'
import type { Chat, TimelineItem } from '../../types'

describe('dots: every card is one question with lettered choices', () => {
  it('a multi question says so, and several picks go as one answer', () => {
    const c = setupChoice({ kind: 'question', question: 'Where?', options: ['LinkedIn', 'Facebook', 'X'], multi: true }, 'Testy')
    expect(c.multi).toBe(true)
    expect(setupChoice({ kind: 'question', question: 'Where?', options: ['a', 'b'] }, 'Testy').multi).toBeUndefined()
    expect(joinPicks(['LinkedIn', ' X ', ''])).toBe('LinkedIn, X')
  })

  it('a watch card asks how often to check, the AI’s choice picked first', () => {
    const c = setupChoice({ kind: 'watch', watch: 'site', target: 'https://example.com', task: 'Tell me', why: '', every: 5 }, 'Testy')
    expect(c.title).toBe('Start when example.com goes down?')
    expect(c.options.map((o) => o.label)).toEqual(['Yes, check every minute', 'Yes, check every 5 minutes', 'Yes, check every 15 minutes', 'Yes, check every 30 minutes', 'Not now'])
    expect(c.options[c.preselect!]!.act).toEqual({ do: 'yes', card: expect.objectContaining({ every: 5 }) })
    expect(c.other).toBe(true)
    const hourly = setupChoice({ kind: 'watch', watch: 'site', target: 'a.ca', task: 'x', why: '', every: 60 }, 'Testy')
    expect(hourly.options[hourly.preselect!]!.label).toBe('Yes, check every hour')
  })

  it('the other cards: a question, the job, an app, the AI (with Choose another), done', () => {
    expect(setupChoice({ kind: 'question', question: 'What should I do?', options: ['Watch a site', 'Chase invoices'] }, 'Testy').options.map((o) => o.act)).toEqual([
      { do: 'say', text: 'Watch a site' },
      { do: 'say', text: 'Chase invoices' }
    ])
    const job = setupChoice({ kind: 'job', role: 'Uptime watcher', text: 'Watch example.com.' }, 'Testy')
    expect([job.title, job.preview, job.options.map((o) => o.label)]).toEqual(['Save this as my job?', 'Uptime watcher\n\nWatch example.com.', ['Save it', 'Not now']])
    expect(setupChoice({ kind: 'app', app: 'gmail', why: 'To read client email' }, 'Testy').title).toBe('Use Gmail?')
    const ai = setupChoice({ kind: 'ai', brain: 'claude', model: 'haiku', why: 'Cheap' }, 'Testy')
    expect([ai.title, ai.options.map((o) => o.label)]).toEqual(['Which AI should Testy run on?', ['Claude Haiku 5.5', 'Choose another AI', 'Not now']])
    expect(setupChoice({ kind: 'done', summary: 'Watching' }, 'Testy').options[0]!.label).toBe('Start working')
    applyBrainSetup({ claude: { path: '/claude', loggedIn: true, auth: 'login' }, keys: ['deepseek'], keyTails: { deepseek: '1234' }, apiKeys: [{ provider: 'deepseek', tail: '1234', models: [{ id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', hint: '' }] }], gate: false, custom: null, pi: true, gitBash: true } as never)
    // A suggestion on the user's API key says so; a model nobody knows is only a pick from the list.
    expect(setupChoice({ kind: 'ai', brain: 'deepseek', model: 'deepseek/deepseek-v4.1-flash', why: '' }, 'Testy', true).options[0]!.hint).toBe('Suggested. Bills your API key')
    expect(setupChoice({ kind: 'ai', brain: 'deepseek', model: 'zz-made-up', why: '' }, 'Testy').options.map((o) => o.label)).toEqual(['Choose an AI', 'Not now'])
  })

  it('an email ask: Send it / Make changes / Don’t send, with the email as the preview', () => {
    const c = approvalChoice({ title: 'Send an email to test@example.com?', detail: 'To: test@example.com\n\nhi' })
    expect(c.options.map((o) => [o.label, o.act.do])).toEqual([
      ['Send it', 'allow'],
      ['Make changes', 'change'],
      ['Don’t send', 'deny']
    ])
    expect(c.preview).toContain('To: test@example.com')
    expect(approvalChoice({ title: 'Post on GitHub (an issue, a comment or a review)?' }).options.map((o) => o.label)).toEqual(['Post it', 'Make changes', 'Don’t post'])
  })

  it('answered cards fold to one line; the user\'s own words are kept and told to the dot', () => {
    const watch: SetupCard = { kind: 'watch', watch: 'site', target: 'https://example.com', task: 'x', why: '', every: 15 }
    expect(setupSummaryLine(watch, 'yes')).toBe('Starts when example.com goes down, checked every 15 minutes')
    expect(setupSummaryLine(watch, 'say:only on weekdays')).toBe('You said: only on weekdays')
    const set = { kind: 'dot-setup', id: 's', proposal: { cards: [watch] }, answers: { 0: 'say:only on weekdays' } } as SetupItem
    expect(pendingSummary([set])!.text).toContain('the user wrote: "only on weekdays"')
    expect(hasOpenCard([{ ...set, answers: {} }])).toBe(true)
    expect(hasOpenCard([set])).toBe(false)
    expect(hasOpenCard([{ kind: 'approval', id: 'a', toolKind: 'bash', title: 'Send an email?', state: 'waiting' } as TimelineItem])).toBe(true)
  })
})

describe('dots: the side panel follows main’s dot', () => {
  const view = (o: Partial<DotView>): DotView => ({ id: 'd', name: 'Testy', look: { color: 'brown', shape: 'circle' }, role: 'Uptime watcher', brain: 'claude', model: 'haiku', effort: 'low', aiChosen: true, connectors: [], watches: [], dir: '/d', setupDone: false, createdAt: 0, updatedAt: 0, schedules: [], watchState: {}, ...o }) as DotView
  it('setup done (the rerun): no longer Setting up, its AI shows, it is Watching, how often it checks', () => {
    const d = toDot(view({ setupDone: true, watches: [{ id: 'w', kind: 'site', target: 'https://example.com', task: 'Say so', enabled: true, every: 5 }] }), undefined, [])
    expect(d.status).toBe('idle')
    expect(d.doing).toBe('Watching')
    expect(d.real?.setupDone).toBe(true)
    expect(d.modelLabel).toBe('Claude Haiku 5.5')
    expect(d.triggers[0]).toMatchObject({ every: 5, detail: 'Checked every 5 minutes' })
    expect(toDot(view({}), undefined, []).status).toBe('setup')
    expect(toDot(view({ setupDone: true }), { running: true, timeline: [] } as unknown as Chat, []).status).toBe('working')
  })
})

describe('pickedOf', () => {
  const q = { title: 'What first?', options: [{ label: 'Strategy', act: { do: 'say', text: 'Strategy' } }, { label: 'Ops', act: { do: 'say', text: 'Ops' } }], other: true } as Choice
  const yn = { title: 'Save it?', options: [{ label: 'Save it', act: { do: 'yes' } }, { label: 'Not now', act: { do: 'no' } }], other: true } as Choice
  it('finds the row that was picked', () => {
    expect(pickedOf(q, 'Ops')).toEqual({ index: 1, label: 'Ops' })
    expect(pickedOf(yn, 'yes')).toEqual({ index: 0, label: 'Save it' })
    expect(pickedOf(yn, 'missing')).toEqual({ index: 0, label: 'Save it' })
    expect(pickedOf(yn, 'no')).toEqual({ index: 1, label: 'Not now' })
  })
  it('shows the user\'s own words on the Something else letter', () => {
    expect(pickedOf(q, 'Hiring first')).toEqual({ index: 2, label: 'Hiring first' })
    expect(pickedOf(yn, 'say:Only on Fridays')).toEqual({ index: 2, label: 'Only on Fridays' })
  })
})

it.each(['Something else — I will describe it', 'Something else, I will describe it', 'Other', "I'll describe it", 'I will describe it'])('uses a single writable row for %s', (other) => {
  const c = setupChoice({ kind: 'question', question: 'Which?', options: ['Other accounts', other, 'Gmail'], multi: true }, 'Scout')
  expect(c.options.map((o) => o.label)).toEqual(['Other accounts', 'Gmail'])
  expect(c).toMatchObject({ other: true, otherLabel: other, multi: true })
})
