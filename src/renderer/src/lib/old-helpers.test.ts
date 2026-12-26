// @vitest-environment jsdom
/** Chats an older version saved while Helm Helpers existed: nothing of them is lost. */
import { beforeEach, describe, expect, it } from 'vitest'
import { chatDir, inUseByAnother, INITIAL_STATE, loadState, needsYouChats, recentChats, reducer, saveState } from '../state/store'
import type { Chat, TimelineItem } from '../types'
import type { OldHelper } from './old-helpers'

const COPY = '/Users/you/Helm/worktrees/site-1a2b3c4d/h1'
const said = (id: string, text: string) => [{ kind: 'user', id: `u-${id}`, text: 'Do it', at: 1 }, { kind: 'text', id: `t-${id}`, text, done: true }]
const chat = (id: string, more: object = {}) => ({ id, projectId: null, title: id, brain: 'deepseek', access: 'full', timeline: said(id, `Report of ${id}`), running: false, needsYou: false, createdAt: 1, updatedAt: 1, ...more })
const helper = (id: string, more: Partial<OldHelper> = {}): OldHelper => ({ id, name: 'Fix the footer', status: 'done', canEdit: true, dir: COPY, ...more })
const files = (n: number, state: string) => ({ files: Array.from({ length: n }, (_, i) => ({ path: `${i}` })), state })

/** What an older version left on disk, opened by this one. */
const opened = (chats: object[], helpers: OldHelper[], more: object = {}) => {
  localStorage.setItem('helm.state.v1', JSON.stringify({ projects: [], chats: Object.fromEntries(chats.map((c) => [(c as Chat).id, c])), helpers: Object.fromEntries(helpers.map((h) => [h.id, h])), ...more }))
  return loadState()
}
const words = (c: Chat | undefined) => c!.timeline.map((i) => (i as { text?: string; message?: string }).text ?? (i as { message?: string }).message ?? i.kind)
const rows = (...kinds: string[]) => [...said('p', 'Started a helper'), ...kinds.map((kind) => ({ kind, id: 'h1' }))]

beforeEach(() => localStorage.clear())

describe('an old helper chat', () => {
  it('is a normal chat now: listed by itself, every message still there', () => {
    const s = opened([chat('p', { dir: '/chats/p' }), chat('h1', { parentId: 'p', dir: '/chats/p' })], [helper('h1', { canEdit: false, dir: '/chats/p' })])
    expect(recentChats(s).map((c) => c.id).sort()).toEqual(['h1', 'p'])
    expect(s.chats.h1).not.toHaveProperty('parentId')
    expect(words(s.chats.h1)).toEqual(['Do it', 'Report of h1'])
    expect(needsYouChats(s)).toEqual([])
  })

  it.each([['pending', 3, '3 files'], ['conflict', 1, '1 file']])('changes never applied (%s): both chats say where they still are', (state, n, count) => {
    const s = opened([chat('p', { timeline: rows('helper', 'helper-changes') }), chat('h1', { parentId: 'p', dir: COPY })], [helper('h1', { changes: files(n, state) })])
    const place = `They are still in ${COPY} (git branch helm/helper/h1).`
    expect(words(s.chats.h1).at(-1)).toBe(`This was a helper. It worked in its own copy of the project, and its changes to ${count} were never applied. ${place}`)
    expect(words(s.chats.p)).toEqual(['Do it', 'Started a helper', `Helper “Fix the footer” changed ${count}. The changes were never applied. ${place}`])
    expect(chatDir(s, s.chats.h1!)).toBe(COPY)
  })

  it('cut off in the middle: its chat says where the copy is', () => {
    const s = opened([chat('p', { timeline: rows('helper') }), chat('h1', { parentId: 'p', dir: COPY, running: true })], [helper('h1', { status: 'running' })])
    expect(words(s.chats.h1).at(-1)).toBe(`This was a helper. It worked in its own copy of the project and did not finish. The copy is still in ${COPY} (git branch helm/helper/h1).`)
    expect(s.chats.h1!.running).toBe(false)
  })

  it.each(['applied', 'discarded'])('changes already %s: no line, and it goes on in the task’s folder (its copy is gone)', (state) => {
    const s = opened([chat('p', { dir: '/chats/p', timeline: rows('helper', 'helper-changes') }), chat('h1', { parentId: 'p', dir: COPY })], [helper('h1', { changes: files(2, state) })])
    expect(words(s.chats.h1)).toEqual(['Do it', 'Report of h1'])
    expect(words(s.chats.p)).toEqual(['Do it', 'Started a helper'])
    expect(chatDir(s, s.chats.h1!)).toBe('/chats/p')
  })

  it('stays where its task is: archived, in the same sidebar project, out of the AI’s search', () => {
    const s = opened([chat('p', { archivedAt: 5, groupId: 'g', chatSearch: false }), chat('h1', { parentId: 'p' })], [helper('h1', { canEdit: false })])
    expect(s.chats.h1).toMatchObject({ archivedAt: 5, groupId: 'g', chatSearch: false })
    expect(recentChats(s)).toEqual([])
  })

  it('a chat without its task or its record still opens', () => {
    const s = opened([chat('h1', { parentId: 'gone' }), chat('p', { timeline: rows('helper', 'helper-changes') })], [])
    expect(words(s.chats.h1)).toEqual(['Do it', 'Report of h1'])
    expect(words(s.chats.p)).toEqual(['Do it', 'Started a helper'])
  })

  it('is read once: after a save nothing is said twice', () => {
    const first = opened([chat('p', { timeline: rows('helper', 'helper-changes') }), chat('h1', { parentId: 'p', dir: COPY })], [helper('h1', { changes: files(3, 'pending') })])
    saveState(first)
    const again = loadState()
    expect(again.chats).toEqual(first.chats)
    expect(localStorage.getItem('helm.state.v1')).not.toContain('parentId')
  })

  it('a chat that never had helpers is the very same object', () => {
    const plain = chat('a') as unknown as Chat
    const s = opened([plain], [])
    expect(s.chats.a!.timeline as TimelineItem[]).toEqual(plain.timeline)
  })
})

it('a folder two chats work in is not taken by deleting one of them', () => {
  const s = opened([chat('p', { dir: '/chats/p' }), chat('h1', { parentId: 'p', dir: '/chats/p' }), chat('x', { dir: '/chats/x' })], [helper('h1', { canEdit: false, dir: '/chats/p' })])
  expect([inUseByAnother(s, 'p', '/chats/p'), inUseByAnother(s, 'h1', '/chats/p'), inUseByAnother(s, 'x', '/chats/x')]).toEqual([true, true, false])
  const gone = reducer(s, { type: 'chat/delete', id: 'p' })
  expect(Object.keys(gone.chats).sort()).toEqual(['h1', 'x'])
  expect(inUseByAnother(gone, 'h1', '/chats/p')).toBe(false)
  expect(INITIAL_STATE).not.toHaveProperty('helpers')
})
