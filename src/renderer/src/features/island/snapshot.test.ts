import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { FAKE_PLAN } from '@shared/fake-engine'
import { INITIAL_STATE, newChat, reducer, type Action, type AppState } from '../../state/store'
import { islandSnapshot, liveStep } from './snapshot'

const base = (): AppState =>
  reducer(INITIAL_STATE, { type: 'project/add', project: { id: 'p1', name: 'site', path: '/x/site', color: '#5ba4f7', icon: { kind: 'emoji', emoji: '🚀' } } })
const ev = (event: EngineEvent): Action => ({ type: 'chat/engine-event', event })

function started(s: AppState, text: string, projectId: string | null = 'p1'): [AppState, string] {
  const c = newChat(projectId, s.draft, text)
  s = reducer(s, { type: 'chat/create', chat: c })
  s = reducer(s, { type: 'chat/user-message', id: c.id, text })
  return [s, c.id]
}

describe('island snapshot', () => {
  it('a running task has a live line, and time passing never changes the snapshot', () => {
    const [s, id] = started(base(), 'Add a dark mode toggle')
    const row = islandSnapshot(s).rows[0]!
    expect(row.live).toMatchObject({ doing: 'Reading your message' })
    expect(row.live!.seed).toContain(id)
    expect(JSON.stringify(islandSnapshot(s, 1_000))).toBe(JSON.stringify(islandSnapshot(s, 9_000)))
  })

  it('a running task: its title, workspace and calm step line', () => {
    let [s, id] = started(base(), 'Add a dark mode toggle')
    expect(islandSnapshot(s).rows[0]).toMatchObject({ id, title: 'Add a dark mode toggle', status: 'working', step: 'Reading your message', project: { name: 'site', icon: { kind: 'emoji' } } })
    s = reducer(s, ev({ type: 'tool-start', chatId: id, id: 't1', kind: 'bash', title: 'Ran npm test', detail: 'npm test' }))
    // The task monitor's plain-English title, never the raw command.
    expect(islandSnapshot(s).rows[0]?.step).toBe(liveStep(s.chats[id]!))
    expect(islandSnapshot(s).rows[0]?.step).not.toBe('Ran npm test')
    s = reducer(s, ev({ type: 'tool-end', chatId: id, id: 't1', ok: true }))
    s = reducer(s, ev({ type: 'text-delta', chatId: id, messageId: 'm', text: 'All good' }))
    expect(islandSnapshot(s).rows[0]?.step).toBe('Writing the answer')
  })

  it('an approval waiting: the row waits, with the request (same id the chat answers)', () => {
    let [s, id] = started(base(), 'Run the tests')
    s = reducer(s, ev({ type: 'approval-request', chatId: id, requestId: 'r1', kind: 'bash', title: 'Run the tests', detail: 'npm test' }))
    const r = islandSnapshot(s).rows[0]!
    expect(r.status).toBe('waiting')
    expect(r.approvals).toEqual([{ chatId: id, requestId: 'r1', kind: 'bash', title: 'Run the tests', detail: 'npm test', brain: 'claude' }])
    s = reducer(s, ev({ type: 'approval-done', chatId: id, requestId: 'r1', allowed: true }))
    expect(islandSnapshot(s).rows[0]).toMatchObject({ status: 'working', approvals: [] })
  })

  it('a plan waiting for Approve: the row waits with the plan headline', () => {
    let [s, id] = started(base(), 'Plan a dark mode')
    s = reducer(s, ev({ type: 'plan', chatId: id, text: FAKE_PLAN }))
    s = reducer(s, ev({ type: 'turn-done', chatId: id, reason: 'complete' }))
    const r = islandSnapshot(s).rows[0]!
    expect(r.status).toBe('waiting')
    expect(r.plan?.headline).toBeTruthy()
    expect(r.plan?.planId).toBe(s.chats[id]!.timeline.find((i) => i.kind === 'plan')!.id)
  })

  it('finished: done / stopped / error, unread while the user looked elsewhere', () => {
    let [s, a] = started(base(), 'First')
    let b: string
    ;[s, b] = started(s, 'Second') // now looking at Second
    s = reducer(s, ev({ type: 'turn-done', chatId: a, reason: 'complete' }))
    s = reducer(s, ev({ type: 'error', chatId: b, message: 'The brain went offline\nmore' }))
    s = reducer(s, ev({ type: 'turn-done', chatId: b, reason: 'error' }))
    const rows = Object.fromEntries(islandSnapshot(s).rows.map((r) => [r.id, r]))
    expect(rows[a]).toMatchObject({ status: 'done', unread: true })
    expect(rows[a]?.step).toMatch(/^Worked for /)
    expect(rows[b]).toMatchObject({ status: 'error', step: 'The brain went offline' })
  })

  it('old, read, finished chats are not sent at all', () => {
    let [s, id] = started(base(), 'Long ago')
    s = reducer(s, ev({ type: 'turn-done', chatId: id, reason: 'complete' }))
    expect(islandSnapshot(s, s.chats[id]!.updatedAt + 60 * 60_000).rows).toEqual([])
  })
})
