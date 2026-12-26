import { describe, expect, it } from 'vitest'
import type { DotView } from '@shared/dots'
import type { Chat, TimelineItem } from '../../types'
import { askKind, phoneDot } from './dots'
import { projectPhoneTimeline } from './project'
import { setupReply } from '@shared/dots'

const view = (extra: Partial<DotView> = {}): DotView => ({
  id: 'iris',
  name: 'Iris',
  look: { color: 'orange', shape: 'flower' },
  role: 'Answers client emails',
  brain: 'claude',
  model: 'opus',
  effort: 'medium',
  aiChosen: true,
  connectors: ['claude_ai_Gmail'],
  watches: [{ id: 'w1', kind: 'site', target: 'https://example.com/', task: 'Find the cause and fix it', enabled: true }],
  dir: '/tmp/dots/iris',
  setupDone: true,
  createdAt: 1,
  updatedAt: 1,
  schedules: [{ automationId: 'a1', schedule: { kind: 'daily', time: '8:00' }, task: 'Read the inbox', enabled: true, next: 5_000 }],
  watchState: { w1: { lastHit: 900, problem: 'timed out' } },
  ...extra
})

const chat = (timeline: TimelineItem[], extra: Partial<Chat> = {}): Chat =>
  ({ id: 'dot_iris', projectId: null, title: 'Iris', brain: 'claude', access: 'full', model: 'opus', timeline, running: false, needsYou: false, createdAt: 1, updatedAt: 2_000, ...extra }) as Chat

describe('a dot on the phone', () => {
  it('says what it waits on, its schedule and watchers, its runs and its asks', () => {
    const d = phoneDot(
      view(),
      chat([
        { kind: 'user', id: 'u1', text: '(Dot trigger: example.com stopped answering) Look', trigger: 'example.com stopped answering', at: 1_000 },
        { kind: 'text', id: 'x1', text: '**Fixed** the DNS record.\nMore detail', done: true },
        { kind: 'user', id: 'u2', text: 'Tell Jess', at: 1_500 },
        { kind: 'approval', id: 'ap1', toolKind: 'other', title: 'Send an email to jess@example.com?', detail: 'To: jess@example.com', state: 'waiting' }
      ])
    )
    expect(d.status).toBe('waiting')
    expect(d.doing).toBe('Send an email to jess@example.com?')
    expect(d.model).toBe('Claude Opus 5.6')
    expect(d.apps).toEqual(['gmail'])
    expect(d.triggers.map((t) => [t.kind, t.title, t.on, t.next ?? null, t.detail ?? null])).toEqual([
      ['schedule', 'Read the inbox', true, 5_000, null],
      ['site', 'Find the cause and fix it', true, null, 'Last check: timed out']
    ])
    expect(d.runs).toEqual([{ id: 'u1', at: 1_000, kind: 'site', trigger: 'example.com stopped answering', result: 'Fixed the DNS record.', ok: true }])
    expect(d.asks).toEqual([{ id: 'ap1', kind: 'email', title: 'Send an email to jess@example.com?', detail: 'To: jess@example.com', at: 1_500, state: 'waiting' }])
  })

  it('is setting up before its interview is done, and working while its chat runs', () => {
    expect(phoneDot(view({ setupDone: false, role: '' }), undefined).status).toBe('setup')
    expect(phoneDot(view(), chat([], { running: true })).status).toBe('working')
  })

  it('publishes the Mac group, pin, hidden flag and unread state', () => {
    expect(phoneDot(view({ group: 'Agency', pinned: true, hidden: true }), chat([], { needsYou: true })))
      .toMatchObject({ group: 'Agency', pinned: true, hidden: true, unread: true })
    expect(phoneDot(view(), chat([]))).not.toHaveProperty('unread')
  })

  it('reads what an ask is about from its words', () => {
    expect(['Send an email?', 'Send a message to #team on slack?', 'Post publicly on github?', 'Spend money with stripe?', 'Run rm -rf?'].map(askKind)).toEqual(['email', 'message', 'post', 'spend', 'other'])
  })
})

describe('a dot chat on the phone (and the dots computer)', () => {
  const marker = setupReply({ cards: [{ kind: 'question', question: 'Which days?', options: ['Mon', 'Fri'] }] }).split('\n')[1]!
  const timeline: TimelineItem[] = [
    { kind: 'user', id: 'u1', text: 'Help me post' },
    { kind: 'text', id: 't1', text: `Let me ask you one thing.\n${marker}`, done: true },
    { kind: 'text', id: 't2', text: marker, done: true },
    { kind: 'text', id: 't3', text: 'Got it [helm-dot', done: false }
  ]

  it('never gets [helm-dot-*] markup or the cards JSON in its words; a reply of only markup is left out', () => {
    const items = projectPhoneTimeline(chat(timeline), 'Iris')
    const words = items.filter((i) => i.kind === 'text')
    expect(words.map((w) => w.kind === 'text' && w.text)).toEqual(['Let me ask you one thing.'])
    const done = timeline.map((item) => item.kind === 'text' ? { ...item, done: true } : item)
    expect(projectPhoneTimeline(chat(done), 'Iris').at(-1)).toMatchObject({ id: 't1', text: 'Let me ask you one thing.\n\nGot it' })
    expect(JSON.stringify(items)).not.toContain('helm-dot')
  })

  it('a normal chat (not a dot) is sent as it is', () => {
    const items = projectPhoneTimeline(chat(timeline))
    expect(items.filter((i) => i.kind === 'text')).toHaveLength(3)
  })
})

it('sends a complete question once, never a waiting bubble or an unformatted table header', () => {
  const question: TimelineItem = { kind: 'dot-setup', id: 'q', proposal: { cards: [{ kind: 'question', question: 'Which one?', options: ['A', 'B'] }] } }
  const intro: TimelineItem = { kind: 'text', id: 'intro', text: 'Hello.', done: true }
  for (const done of [false, true]) {
    const timeline = [intro, question, { kind: 'text', id: 'filler', text: done ? 'Let me know.' : 'Let me', done } as const]
    expect(projectPhoneTimeline(chat(timeline), 'Iris').map((item) => item.id)).toEqual(['intro', 'q'])
    expect(phoneDot(view(), chat(timeline)).last?.question).toBe(true)
  }
  const header = 'Day | Task\n--- | ---\n'
  for (let n = 1; n <= header.length; n++) {
    const rows = projectPhoneTimeline(chat([{ kind: 'text', id: 'a', text: header.slice(0, n), done: false }]), 'Iris')
    if (n < header.length) expect(rows).toEqual([])
    else expect(rows[0]).toMatchObject({ text: header.trimEnd() })
  }
})
