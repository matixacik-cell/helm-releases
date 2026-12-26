/**
 * Renderer side of: queue + steer, the live status capsule, step-row
 * timing, the reply action row, the Needs you inbox and notifications.
 */
import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { applyEvent, lastTurnStart } from './lib/timeline'
import { reducer, INITIAL_STATE, type AppState } from './state/store'
import { notificationFor } from './state/controller'
import { groupLabel } from './components/ToolGroup'
import { turnEndIds, turnText } from './lib/rewind'
import { lastResult } from './components/NeedsYouView'
import { fileUrl } from './components/ArtifactCard'
import { artifactFiles } from './lib/chat-artifacts'
import { pastedName } from './components/composer/attachments'
import type { Chat } from './types'

const chat = (over: Partial<Chat> = {}): Chat => ({
  id: 'c1',
  projectId: null,
  title: 'Fix the footer',
  brain: 'deepseek',
  access: 'full',
  timeline: [{ kind: 'user', id: 'u1', text: 'fix it', at: 1000 }],
  running: true,
  needsYou: false,
  createdAt: 0,
  updatedAt: 0,
  ...over
})
const state = (c: Chat): AppState => ({ ...INITIAL_STATE, chats: { [c.id]: c }, selectedChatId: c.id })
type NoChat<T> = T extends unknown ? Omit<T, 'chatId'> : never
const ev = (e: NoChat<EngineEvent>): EngineEvent => ({ chatId: 'c1', ...e }) as EngineEvent

describe('steer in the timeline', () => {
  it('a steered message shows at once, then moves to where the brain read it', () => {
    let s = state(chat())
    s = reducer(s, { type: 'chat/engine-event', event: ev({ type: 'tool-start', id: 't1', kind: 'bash', title: 'Ran npm test' }) })
    s = reducer(s, { type: 'chat/steer-message', id: 'c1', steerId: 'st1', text: 'also the header' })
    s = reducer(s, { type: 'chat/engine-event', event: ev({ type: 'tool-end', id: 't1', ok: true }) })
    s = reducer(s, { type: 'chat/engine-event', event: ev({ type: 'text-delta', messageId: 'm1', text: 'Tests pass.' }) })
    expect(s.chats.c1!.timeline.map((i) => i.kind)).toEqual(['user', 'tools', 'user', 'text'])
    s = reducer(s, { type: 'chat/engine-event', event: ev({ type: 'steered', steerId: 'st1' }) })
    const tl = s.chats.c1!.timeline
    expect(tl.map((i) => i.kind)).toEqual(['user', 'tools', 'text', 'user'])
    expect(tl[3]).toMatchObject({ id: 'st1', steer: 'landed' })
    // A steered message never starts a turn: "Worked for" still counts from the first message.
    expect(lastTurnStart(s.chats.c1!)?.id).toBe('u1')
  })

  it('Stop puts unread steers back in the queue and pauses it', () => {
    let c = chat()
    c = { ...c, timeline: [...c.timeline, { kind: 'user', id: 'st9', text: 'make it blue', steer: 'pending' }] }
    c = applyEvent(c, { type: 'turn-done', chatId: 'c1', reason: 'cancelled' })
    expect(c.timeline.some((i) => i.id === 'st9')).toBe(false)
    expect(c.queue).toEqual([{ id: 'st9', text: 'make it blue' }])
    expect(c.queuePaused).toBe(true)
  })

  it('a steer the engine could not take goes to the front of the queue', () => {
    let s = state(chat({ queue: [{ id: 'q1', text: 'later' }] }))
    s = reducer(s, { type: 'chat/steer-message', id: 'c1', steerId: 'st2', text: 'now please' })
    s = reducer(s, { type: 'chat/steer-failed', id: 'c1', steerId: 'st2' })
    expect(s.chats.c1!.queue!.map((q) => q.text)).toEqual(['now please', 'later'])
    expect(s.chats.c1!.timeline).toHaveLength(1)
  })

  it('queues a declined steer even if the turn finished before the engine replied', () => {
    let s = state(chat())
    s = reducer(s, { type: 'chat/steer-message', id: 'c1', steerId: 'st3', text: 'check this too', at: 2 })
    s = reducer(s, { type: 'chat/engine-event', event: ev({ type: 'turn-done', reason: 'complete' }) })
    s = reducer(s, { type: 'chat/steer-failed', id: 'c1', steerId: 'st3', extras: { intent: 'instructions' } })
    expect(s.chats.c1!.timeline.some((i) => i.id === 'st3')).toBe(false)
    expect(s.chats.c1!.queue).toEqual([{ id: 'st3', text: 'check this too', at: 2, intent: 'instructions' }])
    expect(s.chats.c1!.running).toBe(false)
  })
})

describe('queue', () => {
  it('add, remove; sending a message clears the pause', () => {
    let s = state(chat({ queuePaused: true }))
    s = reducer(s, { type: 'queue/add', id: 'c1', item: { id: 'q1', text: 'one' } })
    s = reducer(s, { type: 'queue/add', id: 'c1', item: { id: 'q2', text: 'two', attachments: ['/a.png'] } })
    expect(s.chats.c1!.queue!.map((q) => q.id)).toEqual(['q1', 'q2'])
    s = reducer(s, { type: 'queue/remove', id: 'c1', itemId: 'q1' })
    expect(s.chats.c1!.queue).toEqual([{ id: 'q2', text: 'two', attachments: ['/a.png'] }])
    s = reducer(s, { type: 'queue/remove', id: 'c1', itemId: 'q2' })
    expect(s.chats.c1!.queue).toBeUndefined()
    expect(s.chats.c1!.queuePaused).toBeUndefined()
    s = reducer({ ...s, chats: { c1: { ...s.chats.c1!, queuePaused: true, running: false } } }, { type: 'chat/user-message', id: 'c1', text: 'go' })
    expect(s.chats.c1!.queuePaused).toBeUndefined()
  })
})

describe('step timing + status capsule', () => {
  it('tool steps carry start/end times; the group is "Running for" then "Processed for"', () => {
    let c = chat()
    c = applyEvent(c, ev({ type: 'tool-start', id: 'a', kind: 'read', title: 'Read x' }), 10_000)
    c = applyEvent(c, ev({ type: 'tool-end', id: 'a', ok: true }), 12_000)
    c = applyEvent(c, ev({ type: 'tool-start', id: 'b', kind: 'bash', title: 'Ran y' }), 12_500)
    let g = c.timeline[1]!
    if (g.kind !== 'tools') throw new Error('no group')
    expect(g.startedAt).toBe(10_000)
    expect(g.endedAt).toBeUndefined()
    expect(groupLabel(g.steps, true, g.startedAt, g.endedAt, 22_300).text).toBe('Running · 12s')
    c = applyEvent(c, ev({ type: 'tool-end', id: 'b', ok: true }), 23_400)
    g = c.timeline[1]!
    if (g.kind !== 'tools') throw new Error('no group')
    expect(g.endedAt).toBe(23_400)
    expect(groupLabel(g.steps, false, g.startedAt, g.endedAt, 99_999)).toEqual({ text: 'Ran 2 tools', title: 'Ran 2 tools. Took 13.4s' })
    expect(groupLabel(g.steps, false, undefined, undefined, 0).text).toBe('Ran 2 tools')
  })

  it('changes-live feeds the capsule and is cleared when the turn ends', () => {
    let c = applyEvent(chat(), ev({ type: 'changes-live', files: 2, adds: 109, dels: 1 }))
    expect(c.live).toEqual({ files: 2, adds: 109, dels: 1 })
    c = applyEvent(c, ev({ type: 'turn-done', reason: 'complete' }))
    expect(c.live).toBeUndefined()
  })
})

describe('reply action row', () => {
  it('one row per finished turn with text, carrying that turn’s reply', () => {
    const c = chat({
      running: false,
      timeline: [
        { kind: 'user', id: 'u1', text: 'a' },
        { kind: 'text', id: 'm1', text: 'First.', done: true },
        { kind: 'tools', id: 't', steps: [] },
        { kind: 'text', id: 'm2', text: 'Second.', done: true },
        { kind: 'user', id: 's', text: 'steer', steer: 'landed' },
        { kind: 'worked', id: 'w', ms: 3000 },
        { kind: 'user', id: 'u2', text: 'b' },
        { kind: 'text', id: 'm3', text: 'Third.', done: true }
      ]
    })
    // A steered message is part of its turn: the turn still ends at 'w' and Copy takes both texts.
    expect([...turnEndIds(c)]).toEqual(['w', 'm3'])
    expect(turnText(c, 'w')).toBe('First.\n\nSecond.')
    expect(turnText(c, 'm3')).toBe('Third.')
    expect(turnEndIds({ ...c, running: true }).has('m3')).toBe(false)
  })
})

describe('Needs you + notifications', () => {
  it('lastResult reads the latest turn’s "Worked for" and file changes', () => {
    const c = chat({
      running: false,
      timeline: [
        { kind: 'user', id: 'u1', text: 'a' },
        { kind: 'worked', id: 'w', ms: 180_000 },
        { kind: 'changes', id: 't1', saved: true, files: [{ path: 'a', name: 'a', status: 'modified', adds: 5, dels: 1 }, { path: 'b', name: 'b', status: 'added', adds: 3, dels: 0 }] }
      ]
    })
    expect(lastResult(c)).toEqual({ workedMs: 180_000, files: 2, adds: 8, dels: 1 })
  })

  it('notifies on finish (with time + files) and approval; never on Stop', () => {
    const s = state(chat())
    expect(notificationFor(s, ev({ type: 'turn-done', reason: 'complete' }), new Map([['c1', 2]]), 1000 + 125_000)).toEqual({
      chatId: 'c1',
      title: 'Fix the footer',
      body: 'Done · Worked for 2m 5s · 2 files changed'
    })
    expect(notificationFor(s, ev({ type: 'approval-request', requestId: 'r', kind: 'bash', title: 'Run npm install' }), new Map())).toMatchObject({ body: 'Needs your OK: Run npm install' })
    expect(notificationFor(s, ev({ type: 'turn-done', reason: 'cancelled' }), new Map())).toBeNull()
    expect(notificationFor(s, ev({ type: 'text-delta', messageId: 'm', text: 'x' }), new Map())).toBeNull()
  })

  it('mark done clears needsYou', () => {
    const s = reducer(state(chat({ needsYou: true, running: false })), { type: 'chat/mark-done', id: 'c1' })
    expect(s.chats.c1!.needsYou).toBe(false)
  })
})

describe('artifact card + paste names', () => {
  it('shows only deliverables from this turn', () => {
    const f = (name: string, status: 'added' | 'modified' | 'deleted' = 'added') => ({ path: name, name, status, adds: 1, dels: 0 })
    const names = (files: ReturnType<typeof f>[], prompt = '', reply = '') =>
      artifactFiles(files, { dir: '/Users/you/Project', prompt, reply }).map((file) => file.name)

    expect(names([f('notes/life.md'), f('life.md'), f('.Claude/report.pdf'), f('memory.json'), f('tmp/scratch.xlsx')],
      'Make me a report file.', 'I saved life.md.')).toEqual([])
    expect(names([f('src/app.ts', 'modified'), f('README.md', 'modified'), f('index.html', 'modified'), f('old.txt', 'deleted')],
      'Fix the navigation.', 'Fixed the navigation in index.html. Wrote app.ts.')).toEqual([])
    expect(names([f('Budget.xlsx'), f('src/build.ts')], 'Make me an Excel.')).toEqual(['Budget.xlsx'])
    expect(names([f('report.md'), f('data.json'), f('src/build.ts')], 'Write me a Markdown report.')).toEqual(['report.md'])
    expect(names([f('logo.png', 'modified'), f('report.pdf'), f('data.csv')])).toEqual(['logo.png', 'report.pdf', 'data.csv'])
    expect(names([f('fixture.xlsx'), f('report.md')], 'Write a report file.',
      'I saved report.md. I created fixture.xlsx as temporary input.')).toEqual(['report.md'])
    expect(names([f('results.json'), f('report.md'), f('results.py')],
      'Tell me what you found.', 'I saved the full results in `results.json`. Results also mentioned report.md during the search.')).toEqual(['results.json'])
    expect(artifactFiles([f('report.pdf')], { dir: '/Users/you/Helm/Dots/Finder', prompt: 'Make me a PDF.', reply: '' })).toEqual([])
    expect(fileUrl('/Users/you/My Site/index.html')).toBe('file:///Users/you/My%20Site/index.html')
  })

  it('pasted screenshots get a readable name', () => {
    const file = { name: 'image.png', type: 'image/png' } as File
    expect(pastedName(file, new Date(2026, 10, 6, 23, 41, 7))).toBe('Pasted image 23.41.07.png')
    expect(pastedName({ name: 'Screenshot 2026.png', type: 'image/png' } as File)).toBe('Screenshot 2026.png')
  })
})
