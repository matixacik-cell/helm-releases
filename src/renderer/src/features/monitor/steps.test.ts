/** The task monitor on a longer job: when it opens by itself, and the few rows its simple view shows. */
import { describe, expect, it } from 'vitest'
import { normalizeSettings } from '@shared/settings'
import type { EngineEvent } from '@shared/engine'
import { INITIAL_STATE, newChat, reducer } from '../../state/store'
import { applyEvent } from '../../lib/timeline'
import type { Chat, ToolStep } from '../../types'
import { jobOf, opensAt, planProgressOf, stepsRows } from './steps'
import { openedByItself } from './auto-open'
import { monitorOpen } from './Panel'

const T0 = 1_700_000_000_000
const chatOf = (over: Partial<Chat> = {}): Chat => ({
  ...newChat(null, { brain: 'claude', access: 'full' }, 'Add a menu page', T0),
  running: true,
  timeline: [{ kind: 'user', id: 'u1', text: 'Add a menu page', at: T0 }],
  ...over
})
let n = 0
const step = (kind: ToolStep['kind'], title: string, over: Partial<ToolStep> = {}): ToolStep => ({ id: `s${++n}`, kind, title, status: 'ok', ...over })
const withSteps = (steps: ToolStep[], over: Partial<Chat> = {}): Chat => {
  const c = chatOf(over)
  return { ...c, timeline: [...c.timeline, { kind: 'tools', id: 't1', steps, startedAt: T0 }] }
}
const plan = (...status: ('done' | 'in_progress' | 'pending')[]): EngineEvent => ({ type: 'todos', mode: 'replace', items: status.map((s, i) => ({ id: `${i + 1}`, text: `Part ${i + 1}`, status: s })) }) as EngineEvent
const show = (c: Chat, now = T0) => stepsRows(jobOf(c)!, now).map((r) => `${r.state}: ${r.title}`)

describe('when it opens by itself', () => {
  it('needs a plan of three, or five steps and twenty seconds', () => {
    expect(opensAt(jobOf(chatOf())!)).toBeUndefined()
    expect(opensAt(jobOf(applyEvent(chatOf(), plan('in_progress', 'pending'), T0))!)).toBeUndefined()
    expect(opensAt(jobOf(applyEvent(chatOf(), plan('in_progress', 'pending', 'pending'), T0))!)).toBe(0)
    const four = Array.from({ length: 4 }, () => step('read', 'Read a.ts'))
    expect(opensAt(jobOf(withSteps(four))!)).toBeUndefined()
    expect(opensAt(jobOf(withSteps([...four, step('bash', 'Ran the tests')]))!)).toBe(T0 + 20_000)
    expect(opensAt(jobOf(withSteps([...four, step('bash', 'Ran the tests')], { running: false }))!)).toBeUndefined()
  })

  it('belongs to one job, goes away with the next one, and the user\'s own choice stays', () => {
    const chat = chatOf()
    let s = reducer({ ...INITIAL_STATE, chats: { [chat.id]: chat } }, { type: 'monitor/open-for-job', id: chat.id, job: 'u1' })
    const auto = (width = 1440) => openedByItself(s.chats[chat.id]!, width)
    expect([auto(), auto(1099)]).toEqual([true, false])
    const next = (c: Chat): Chat => ({ ...c, timeline: [...c.timeline, { kind: 'user', id: 'u2', text: 'Now the footer', at: T0 + 1 }] })
    s = { ...s, chats: { [chat.id]: next(s.chats[chat.id]!) } }
    expect(auto()).toBe(false)
    // The user closed it: a later long job does not bring it back. The user opened it: today's full view, not the simple one.
    const tm = normalizeSettings({}).taskMonitor
    for (const open of [false, true]) {
      s = reducer(reducer(s, { type: 'monitor/open', id: chat.id, open }), { type: 'monitor/open-for-job', id: chat.id, job: 'u2' })
      expect([auto(), monitorOpen(s.chats[chat.id], tm)]).toEqual([false, open])
    }
  })

  it('is on by default and can be turned off', () => {
    expect(normalizeSettings({}).taskMonitor.openOnLongJobs).toBe(true)
    expect(normalizeSettings({ taskMonitor: { openOnLongJobs: false } }).taskMonitor.openOnLongJobs).toBe(false)
  })
})

describe('the rows of a plan', () => {
  it('shows up to three finished steps, the current one and the next, six rows at most', () => {
    const c = applyEvent(chatOf(), plan('done', 'done', 'in_progress', 'pending', 'pending', 'pending', 'pending', 'pending'), T0)
    expect(show(c)).toEqual(['done: Part 1', 'done: Part 2', 'running: Part 3', 'pending: Part 4', 'pending: Part 5', 'pending: 3 more steps'])
  })

  it('folds more than three finished steps into one line', () => {
    expect(show(applyEvent(chatOf(), plan('done', 'done', 'done', 'done', 'in_progress', 'pending'), T0))).toEqual(['done: 4 steps done', 'running: Part 5', 'pending: Part 6'])
  })

  it('ticks the last step when the job ends well, not when the user stops it', () => {
    const c = applyEvent(chatOf(), plan('done', 'done', 'in_progress'), T0)
    const ended = applyEvent(c, { type: 'turn-done', reason: 'complete' } as EngineEvent, T0 + 9)
    expect(show(ended)).toEqual(['done: Part 1', 'done: Part 2', 'done: Part 3'])
    expect(planProgressOf(jobOf(ended)!)).toEqual({ done: 3, total: 3 })
    expect(show(applyEvent(c, { type: 'turn-done', reason: 'cancelled' } as EngineEvent, T0 + 9))[2]).toBe('started: Part 3')
  })

  it('a finished long plan keeps its last steps', () => {
    const c = applyEvent(chatOf({ running: false }), plan('done', 'done', 'done', 'done', 'done', 'done', 'done', 'done'), T0)
    expect(show(c)).toEqual(['done: 3 steps done', ...[4, 5, 6, 7, 8].map((i) => `done: Part ${i}`)])
  })

  it('never shows the plan of an earlier job', () => {
    const c = applyEvent(chatOf(), plan('done', 'done', 'pending'), T0)
    const next: Chat = { ...c, timeline: [...c.timeline, { kind: 'user', id: 'u2', text: 'Thanks. What is the time?', at: T0 + 5 }] }
    expect(jobOf(next)!.plan).toEqual([])
    // A goal's quiet turn carries the same job on.
    expect(jobOf({ ...c, timeline: [...c.timeline, { kind: 'user', id: 'g1', text: 'Continue', at: T0 + 5, goalTurn: { turn: 2, limit: 5 } }] })!.id).toBe('u1')
  })
})

describe('the rows without a plan', () => {
  it('groups neighbours that do the same thing and stays on the latest group', () => {
    const c = withSteps([step('read', 'Read a.ts'), step('search', 'Searched for menu'), step('read', 'Read b.ts'), step('edit', 'Edited a.ts'), step('bash', 'Ran the tests')])
    expect(show(c)).toEqual(['done: Read 2 files, searched 1 time', 'done: Edited a.ts', 'done: Ran the tests', 'running: Thinking'])
  })

  it('always says what runs right now and since when, also under the plan', () => {
    const long = step('bash', 'Ran the tests', { status: 'running', startedAt: T0 + 5 })
    expect(stepsRows(jobOf(withSteps([step('read', 'Read a.ts'), long]))!).at(-1)).toMatchObject({ state: 'running', title: 'Running the tests', startedAt: T0 + 5 })
    const planned = applyEvent(withSteps([long]), plan('done', 'in_progress', 'pending'), T0)
    expect(stepsRows(jobOf(planned)!)[1]).toMatchObject({ title: 'Part 2', doing: { title: 'Running the tests', since: T0 + 5 } })
    // A plan nobody marked as begun still shows it.
    expect(show(applyEvent(withSteps([long]), plan('done', 'pending', 'pending'), T0))).toEqual(['done: Part 1', 'running: Running the tests', 'pending: Part 2', 'pending: Part 3'])
    // A quiet AI service is said, with the time since its last word.
    expect(stepsRows(jobOf({ ...withSteps([step('read', 'Read a.ts')]), waiting: { on: 'model', since: T0 + 9 } })!).at(-1)).toMatchObject({ title: 'No word from Claude', startedAt: T0 + 9 })
  })

  it('never calls a step done while it still runs beside others', () => {
    const c = withSteps([step('bash', 'Ran the long one', { status: 'running' }), step('read', 'Read a.ts'), step('edit', 'Edited a.ts'), step('read', 'Read b.ts'), step('edit', 'Edited b.ts'), step('read', 'Read c.ts')])
    expect(show(c)).toEqual(['done: 2 steps done', 'done: Read b.ts', 'done: Edited b.ts', 'done: Read c.ts', 'running: Running the long one'])
  })

  it('stays on a step that just ended for a moment, then says it is thinking', () => {
    const c = withSteps([step('bash', 'Ran the tests', { startedAt: T0, endedAt: T0 + 1000 })])
    expect(show(c, T0 + 1500)).toEqual(['running: Running the tests'])
    expect(show(c, T0 + 4000)).toEqual(['done: Ran the tests', 'running: Thinking'])
  })

  it('folds the older groups and counts their steps', () => {
    const c = withSteps([step('read', 'Read a.ts'), step('read', 'Read b.ts'), step('bash', 'Ran one'), step('edit', 'Edited a.ts'), step('bash', 'Ran two'), step('edit', 'Edited b.ts'), step('bash', 'Ran three', { status: 'running' })])
    expect(show(c)).toEqual(['done: 3 steps done', 'done: Edited a.ts', 'done: Ran two', 'done: Edited b.ts', 'running: Running three'])
  })

  it('says it writes the answer, and ticks everything when done', () => {
    const c = applyEvent(withSteps([step('bash', 'Ran the tests')]), { type: 'text-delta', messageId: 'm1', text: 'All good' } as EngineEvent, T0)
    expect(show(c)).toEqual(['done: Ran the tests', 'running: Writing the answer'])
    expect(show(applyEvent(c, { type: 'turn-done', reason: 'complete' } as EngineEvent, T0 + 9))).toEqual(['done: Ran the tests'])
  })
})
