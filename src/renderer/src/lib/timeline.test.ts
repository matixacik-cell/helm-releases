import { describe, expect, it, vi } from 'vitest'
import { collectTurn, FakeEngine } from '@shared/fake-engine'
import type { EngineEvent } from '@shared/engine'
import { applyEvent, titleFromText, toolGroupBusy, toolGroupLabel, waitingApproval } from './timeline'
import type { Chat } from '../types'
import { titleJob } from './chat-title'

const base = (): Chat => ({
  id: 'c1',
  projectId: 'p1',
  title: 't',
  brain: 'claude',
  access: 'full',
  timeline: [{ kind: 'user', id: 'u1', text: 'hi' }],
  running: true,
  needsYou: false,
  createdAt: 0,
  updatedAt: 0
})

const fold = (events: EngineEvent[], chat = base()) => events.reduce((c, e) => applyEvent(c, e, 1), chat)

it('drops only spoken follow-ups from the stopped call', () => {
  const typed = { id: 'typed', text: 'Keep me' }
  const voice = { id: 'spoken', liveId: 'v', text: 'Drop me' }
  const chat = fold([{ type: 'live-discard', chatId: 'c1', ids: ['v'] }], { ...base(), queue: [typed, voice] })
  expect(chat.queue).toEqual([typed])
  expect(chat.running).toBe(true)
})

it('titles a completed Live turn from the final utterance, not its partial', () => {
  const chat = fold([
    { type: 'live-speech', chatId: 'c1', id: 'voice', text: 'Open' },
    { type: 'tool-start', chatId: 'c1', id: 'step', title: 'Opened Notes', kind: 'computer', tool: 'computer' },
    { type: 'live-speech', chatId: 'c1', id: 'voice', text: 'Open Notes' },
    { type: 'tool-end', chatId: 'c1', id: 'step', title: 'Opened Notes', ok: true },
    { type: 'message-done', chatId: 'c1', messageId: 'done', text: 'Notes is open.' },
    { type: 'turn-done', chatId: 'c1', reason: 'complete' }
  ], { ...base(), titleProgress: 0, timeline: [] })
  expect(chat.timeline.map(i => i.kind)).toEqual(['user', 'tools', 'text', 'worked'])
  expect(chat.timeline[0]).toMatchObject({ text: 'Open Notes' })
  expect(chat.running).toBe(false)
  expect(titleJob(chat)?.fallback).toBe('Open Notes')
  expect(titleJob(chat)?.request).toMatchObject({ brain: 'deepseek', model: 'DeepSeek-V4.1-Flash' })
})

describe('applyEvent: the default FakeEngine turn', () => {
  it('folds 6 tool calls into two "Ran 3 tools" rows between three messages', async () => {
    const events = await collectTurn(new FakeEngine({ stepMs: 0 }), { chatId: 'c1', projectDir: '/x', access: 'full' }, { text: 'hi' })
    const chat = fold(events)
    expect(chat.timeline.map((i) => i.kind)).toEqual(['user', 'text', 'tools', 'text', 'tools', 'text'])
    const groups = chat.timeline.filter((i) => i.kind === 'tools')
    expect(groups.map((g) => (g.kind === 'tools' ? toolGroupLabel(g.steps) : ''))).toEqual(['Ran 3 tools', 'Ran 3 tools'])
    expect(chat.running).toBe(false)
    expect(chat.sessionId).toMatch(/^fake_session/)
    expect(chat.usage).toMatchObject({ usedTokens: 12_300, limitTokens: 200_000, fixedBrain: chat.brain })
    expect(chat.usage?.fixed).toBeGreaterThan(0)
    const last = chat.timeline.at(-1)
    expect(last?.kind === 'text' && last.done && last.text.startsWith('Done.')).toBe(true)
  })
})

describe('applyEvent: tool folding', () => {
  const start = (id: string): EngineEvent => ({ type: 'tool-start', chatId: 'c1', id, kind: 'read', title: `Read ${id}` })
  const end = (id: string, ok = true): EngineEvent => ({ type: 'tool-end', chatId: 'c1', id, ok, summary: 's' })
  const text = (messageId: string, t: string): EngineEvent => ({ type: 'text-delta', chatId: 'c1', messageId, text: t })

  it('consecutive tools share one row; text in between starts a new row', () => {
    const chat = fold([start('a'), end('a'), start('b'), text('m1', 'hm'), start('c')])
    expect(chat.timeline.map((i) => i.kind)).toEqual(['user', 'tools', 'text', 'tools'])
    const first = chat.timeline[1]
    expect(first?.kind === 'tools' && first.steps.map((s) => [s.id, s.status])).toEqual([
      ['a', 'ok'],
      ['b', 'running']
    ])
  })

  it('tool-end finds its step in an earlier row and records failure', () => {
    const chat = fold([start('a'), text('m1', 'x'), start('b'), end('a', false)])
    const first = chat.timeline[1]
    expect(first?.kind === 'tools' && first.steps[0]?.status).toBe('failed')
    expect(first?.kind === 'tools' && toolGroupLabel(first.steps)).toBe('Ran 1 tool, 1 failed')
  })

  it('updates the newest tool row when a reopened process reuses the call id', () => {
    const chat = fold([start('a'), end('a'), text('m1', 'done'), start('a'), end('a', false)])
    const groups = chat.timeline.filter((item) => item.kind === 'tools')
    expect(groups.map((group) => group.steps[0]?.status)).toEqual(['ok', 'failed'])
  })

  it('new tool rows do not reuse saved row ids when the renderer reloads', async () => {
    vi.resetModules()
    const first = await import('./timeline')
    const saved = first.applyEvent(base(), start('first'))
    const reopened = { ...saved, timeline: [...saved.timeline, { kind: 'user' as const, id: 'u2', text: 'again' }] }

    vi.resetModules()
    const second = await import('./timeline')
    const next = second.applyEvent(reopened, start('second'))
    const ids = next.timeline.filter((item) => item.kind === 'tools').map((item) => item.id)
    expect(new Set(ids).size).toBe(2)
  })

  it('labels a running row and knows when to spin', () => {
    const chat = fold([start('a'), start('b')])
    const row = chat.timeline[1]
    if (row?.kind !== 'tools') throw new Error('expected tools')
    expect(toolGroupLabel(row.steps)).toBe('Running 2 tools')
    expect(toolGroupBusy(row.steps, false, false)).toBe(true)
    const done = fold([end('a'), end('b')], chat).timeline[1]
    if (done?.kind !== 'tools') throw new Error('expected tools')
    expect(toolGroupBusy(done.steps, true, true)).toBe(true) // still the latest thing in a running turn
    expect(toolGroupBusy(done.steps, false, true)).toBe(false)
    expect(toolGroupBusy(done.steps, true, false)).toBe(false)
  })

  it('cancel marks running steps stopped and adds a Stopped line', () => {
    const chat = fold([start('a'), text('m1', 'half'), { type: 'turn-done', chatId: 'c1', reason: 'cancelled' }])
    expect(chat.running).toBe(false)
    const row = chat.timeline[1]
    expect(row?.kind === 'tools' && row.steps[0]?.status).toBe('stopped')
    const msg = chat.timeline[2]
    expect(msg?.kind === 'text' && msg.done).toBe(true)
    expect(chat.timeline.at(-1)?.kind).toBe('stopped')
  })
})

describe('applyEvent: text', () => {
  it('appends deltas and lets message-done fix the final text', () => {
    const chat = fold([
      { type: 'text-delta', chatId: 'c1', messageId: 'm', text: 'Hel' },
      { type: 'text-delta', chatId: 'c1', messageId: 'm', text: 'lo' },
      { type: 'message-done', chatId: 'c1', messageId: 'm', text: 'Hello!' }
    ])
    expect(chat.timeline.at(-1)).toEqual({ kind: 'text', id: 'm', text: 'Hello!', done: true })
  })

  it('ignores an empty message-done with no deltas', () => {
    const c = base()
    expect(applyEvent(c, { type: 'message-done', chatId: 'c1', messageId: 'z', text: '' })).toBe(c)
  })

  it('records errors as their own item', () => {
    const chat = fold([{ type: 'error', chatId: 'c1', message: 'Tailscale is off', fatal: true }])
    expect(chat.timeline.at(-1)).toMatchObject({ kind: 'error', message: 'Tailscale is off', fatal: true })
  })
})

describe('titleFromText', () => {
  it('uses the first line, trimmed and shortened', () => {
    expect(titleFromText('  Fix   the form\nmore')).toBe('Fix the form')
    expect(titleFromText('')).toBe('New task')
    expect(titleFromText('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`)
  })
})

describe('applyEvent: "Ask for approval" approvals', () => {
  const req: EngineEvent = { type: 'approval-request', chatId: 'c1', requestId: 'r1', kind: 'write', title: 'Create or overwrite a.txt', detail: '/p/a.txt', toolId: 't1' }

  it('adds a waiting card, then marks it allowed', () => {
    const waiting = fold([{ type: 'tool-start', chatId: 'c1', id: 't1', kind: 'write', title: 'Wrote a.txt' }, req])
    expect(waiting.timeline.at(-1)).toEqual({ kind: 'approval', id: 'r1', toolKind: 'write', title: 'Create or overwrite a.txt', detail: '/p/a.txt', state: 'waiting' })
    expect(waitingApproval(waiting)).toBe(true)
    const done = fold([{ type: 'approval-done', chatId: 'c1', requestId: 'r1', allowed: true }], waiting)
    expect(done.timeline.at(-1)).toMatchObject({ kind: 'approval', state: 'allowed' })
    expect(waitingApproval(done)).toBe(false)
  })

  it('a card still waiting when the turn ends becomes denied; duplicates are ignored', () => {
    const chat = fold([req, req, { type: 'turn-done', chatId: 'c1', reason: 'cancelled' }])
    expect(chat.timeline.filter((i) => i.kind === 'approval')).toEqual([expect.objectContaining({ state: 'denied' })])
  })
})

describe('computer use events', () => {
  it('a screenshot becomes a screen card; a finished computer step takes its real title', () => {
    const chat = fold([
      { type: 'tool-start', chatId: 'c1', id: 't1', kind: 'computer', title: 'Clicked in Finder', tool: 'mcp__helm-computer__computer' },
      { type: 'tool-end', chatId: 'c1', id: 't1', ok: true, summary: 'Done: 1 of 1 step.', title: 'Clicked Save in Finder' },
      { type: 'computer-shot', chatId: 'c1', shot: { id: 's1', app: 'Finder', label: 'Finder · Downloads', width: 1280, height: 800, at: 5 } },
      { type: 'computer-shot', chatId: 'c1', shot: { id: 's1', app: 'Finder', label: 'Finder · Downloads', width: 1280, height: 800, at: 5 } }
    ])
    const tools = chat.timeline.find((i) => i.kind === 'tools')
    expect(tools?.kind === 'tools' && tools.steps[0]).toMatchObject({ title: 'Clicked Save in Finder', kind: 'computer', status: 'ok' })
    expect(chat.timeline.filter((i) => i.kind === 'screen')).toHaveLength(1)
  })

  it('a generated image is one picture (a replay never doubles it)', () => {
    const chat = fold([
      { type: 'generated-image', chatId: 'c1', id: 'g', path: '/tmp/whale.png' },
      { type: 'generated-image', chatId: 'c1', id: 'g', path: '/tmp/whale.png' }
    ])
    expect(chat.timeline.filter((i) => i.kind === 'generated-image')).toEqual([expect.objectContaining({ id: 'g', path: '/tmp/whale.png' })])
  })

  it("Tinihero's own approval card keeps its heading and button words", () => {
    const chat = fold([{ type: 'approval-request', chatId: 'c1', requestId: 'computer:1', kind: 'computer', title: 'Let Tinihero use Finder?', heading: 'Tinihero wants to use your computer', allowLabel: 'Allow for this chat' }])
    expect(chat.timeline.at(-1)).toMatchObject({ kind: 'approval', heading: 'Tinihero wants to use your computer', allowLabel: 'Allow for this chat', state: 'waiting' })
    expect(waitingApproval(chat)).toBe(true)
  })
})

it('a second turn on the same Codex subagent updates one row and replaces its old report', () => {
  const start = { type: 'tool-start', chatId: 'c1', id: 'spawn', kind: 'other', tool: 'spawn_agent', title: 'Running a subagent' } as const
  const end = { type: 'tool-end', chatId: 'c1', id: 'spawn', ok: true, title: 'Ran a subagent' } as const
  const resumed = fold([start, { ...end, detail: 'Old' }, start])
  expect(resumed.timeline).toHaveLength(2)
  expect(resumed.timeline[1]).toMatchObject({ steps: [{ status: 'running' }] })
  expect(resumed.timeline[1]).not.toHaveProperty('steps.0.detail')
  const done = fold([{ ...end, detail: 'New' }], resumed)
  expect(done.timeline[1]).toMatchObject({ steps: [{ title: 'Ran a subagent', detail: 'New' }] })
})

it('keeps the computer note separate from the assistant reply and the running step', () => {
  const chat = fold([
    { type: 'tool-start', chatId: 'c1', id: 'step', title: 'Opened Chrome', kind: 'computer' },
    { type: 'computer-note', chatId: 'c1', message: 'Chrome is refusing text reading.' },
    { type: 'tool-end', chatId: 'c1', id: 'step', ok: true },
    { type: 'message-done', chatId: 'c1', messageId: 'reply', text: 'Opened the page.' }
  ])
  expect(chat.timeline[1]).toMatchObject({ kind: 'tools', steps: [{ status: 'ok' }] })
  expect(chat.timeline[2]).toMatchObject({ kind: 'computer-note', message: 'Chrome is refusing text reading.' })
  expect(chat.timeline[3]).toMatchObject({ kind: 'text', text: 'Opened the page.' })
})

it('keeps the refusal notice beside a single group of computer steps', () => {
  const chat = fold([
    { type: 'tool-start', chatId: 'c1', id: 'one', title: 'Opened Chrome', kind: 'computer', tool: 'computer' },
    { type: 'tool-end', chatId: 'c1', id: 'one', ok: true },
    { type: 'computer-note', chatId: 'c1', message: 'Chrome is refusing text reading.' },
    { type: 'tool-start', chatId: 'c1', id: 'two', title: 'Clicked in Chrome', kind: 'computer', tool: 'computer' }
  ])
  expect(chat.timeline.map(i => i.kind)).toEqual(['user', 'tools', 'computer-note'])
  expect(chat.timeline[1]).toMatchObject({ steps: [{ id: 'one' }, { id: 'two' }] })
})

it('takes back a Live line that was never heard, and nothing else', () => {
  const chat = fold([
    { type: 'live-speech', chatId: 'c1', id: 'voice', text: 'Hi Tinihero.' },
    { type: 'message-done', chatId: 'c1', messageId: 'a', text: 'Four.' },
    { type: 'message-done', chatId: 'c1', messageId: 'b', text: 'Hi there!' },
    { type: 'live-discard', chatId: 'c1', ids: ['b', 'voice'] }
  ], { ...base(), timeline: [] })
  expect(chat.timeline.map(i => 'text' in i && i.text)).toEqual(['Hi Tinihero.', 'Four.'])
})
