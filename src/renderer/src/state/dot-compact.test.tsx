// @vitest-environment jsdom
/**
 * A dot's conversation compacts by itself, invisibly: right after a turn that leaves its
 * context at half its model's window or more; no divider, no status, no error shown; never mid-turn or after Stop.
 * Code chats keep their own setting. Through the real controller and store on the fake engine (no model).
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localFakeBackend, type ChatBackend } from '../lib/backend'
import { autoCompactDue, DOT_COMPACT_SHARE, dotCompactDue, visiblyRunning } from '../lib/auto-compact'
import { dotWorking } from '../lib/dot-working'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE, reducer, type AppState } from './store'
import type { Chat, TimelineItem } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const LONG = 'The cold email plan: twenty bakery owners a day, three openers, replies tracked in the sheet. '.repeat(40)
const history: TimelineItem[] = Array.from({ length: 12 }, (_, i): TimelineItem[] => [
  { kind: 'user', id: `u${i}`, at: i, text: `Question ${i}: ${LONG}` },
  { kind: 'text', id: `a${i}`, done: true, text: `Answer ${i}: ${LONG}` }
]).flat()
const dot = (over: Partial<Chat> = {}): Chat => ({ id: 'dot_jeff', projectId: null, dir: '/w', title: 'Jeff', brain: 'claude', access: 'full', timeline: history, running: false, needsYou: false, createdAt: 0, updatedAt: 0, sessionId: 's1', usage: { usedTokens: 120_000, limitTokens: 200_000 }, ...over })

describe('dotCompactDue', () => {
  it('half of the model window, not a fixed count', () => {
    expect(DOT_COMPACT_SHARE).toBe(0.5)
    expect(dotCompactDue(dot({ usage: { usedTokens: 99_000, limitTokens: 200_000 } }))).toBe(false)
    expect(dotCompactDue(dot({ usage: { usedTokens: 100_000, limitTokens: 200_000 } }))).toBe(true)
    expect(dotCompactDue(dot({ usage: { usedTokens: 300_000, limitTokens: 1_000_000 } }))).toBe(false)
    expect(dotCompactDue(dot({ usage: { usedTokens: 500_000, limitTokens: 1_000_000 } }))).toBe(true)
  })
  it('never mid-turn, never a remote chat here, never a Code chat; Code chats keep their own setting', () => {
    expect(dotCompactDue(dot({ running: true }))).toBe(false)
    expect(dotCompactDue(dot({ remote: true }))).toBe(false)
    expect(dotCompactDue(dot({ id: 'c1' }))).toBe(false)
    expect(autoCompactDue(dot(), 50_000)).toBe(false)
    expect(autoCompactDue(dot({ id: 'c1' }), 50_000)).toBe(true)
  })
  it('quiet: no divider, no working line, not "working"; done = back to rest', () => {
    let s: AppState = { ...INITIAL_STATE, chats: { dot_jeff: dot() } }
    s = reducer(s, { type: 'chat/compact-start', id: 'dot_jeff', auto: true, quiet: true })
    const c = s.chats.dot_jeff!
    expect(c.quietCompact).toBe(true)
    expect(visiblyRunning(c)).toBe(false)
    expect(dotWorking(c)).toBeNull()
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'compacted', chatId: 'dot_jeff', tokensBefore: 120_000, tokensAfter: 6_000 } })
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'turn-done', chatId: 'dot_jeff', reason: 'complete' } })
    const after = s.chats.dot_jeff!
    expect(after.timeline).toHaveLength(history.length)
    expect(after.quietCompact).toBeUndefined()
    expect(after.running).toBe(false)
    expect(after.usage?.usedTokens).toBe(6_000)
    // It could not run: back to rest, nothing in the chat.
    let f: AppState = reducer({ ...INITIAL_STATE, chats: { dot_jeff: dot() } }, { type: 'chat/compact-start', id: 'dot_jeff', auto: true, quiet: true })
    f = reducer(f, { type: 'chat/compact-quiet-failed', id: 'dot_jeff' })
    expect(f.chats.dot_jeff).toMatchObject({ running: false, compacting: false })
    expect(f.chats.dot_jeff!.timeline).toHaveLength(history.length)
  })
})

describe('the window: a dot compacts after its turn, silently', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })
  const settle = (ms = 60) => act(async () => new Promise((r) => setTimeout(r, ms)))

  it('the turn ends at half the window: compacted in the background, no line in its chat', async () => {
    const compacts: string[] = []
    const base = localFakeBackend({ stepMs: 1 })
    const backend: ChatBackend = { ...base, compact: (id) => (compacts.push(id), base.compact(id)) }
    let ctl!: Controller
    function Grab() {
      ctl = useController()
      return null
    }
    await act(async () => root.render(
      <ControllerProvider backend={backend} host={{}} initialState={{ ...INITIAL_STATE, chats: { dot_jeff: dot({ running: true, usage: { usedTokens: 40_000, limitTokens: 200_000 } }) } }}>
        <Grab />
      </ControllerProvider>
    ))
    await act(async () => ctl.dispatch({ type: 'chat/engine-event', event: { type: 'usage', chatId: 'dot_jeff', usedTokens: 120_000, limitTokens: 200_000 } }))
    await act(async () => ctl.dispatch({ type: 'chat/engine-event', event: { type: 'turn-done', chatId: 'dot_jeff', reason: 'complete' } }))
    for (let i = 0; i < 100 && !compacts.length; i++) await settle(10)
    expect(compacts).toEqual(['dot_jeff'])
    for (let i = 0; i < 200 && ctl.state.chats.dot_jeff!.compacting; i++) await settle(10)
    const c = ctl.state.chats.dot_jeff!
    expect(c.compacting).toBeFalsy()
    expect(c.timeline.filter((i) => i.kind === 'marker' || i.kind === 'error')).toEqual([])
  })

  it('below half: nothing happens', async () => {
    const compacts: string[] = []
    const base = localFakeBackend({ stepMs: 1 })
    let ctl!: Controller
    function Grab() {
      ctl = useController()
      return null
    }
    await act(async () => root.render(
      <ControllerProvider backend={{ ...base, compact: (id) => (compacts.push(id), base.compact(id)) }} host={{}} initialState={{ ...INITIAL_STATE, chats: { dot_jeff: dot({ running: true }) } }}>
        <Grab />
      </ControllerProvider>
    ))
    await act(async () => ctl.dispatch({ type: 'chat/engine-event', event: { type: 'usage', chatId: 'dot_jeff', usedTokens: 60_000, limitTokens: 200_000 } }))
    await act(async () => ctl.dispatch({ type: 'chat/engine-event', event: { type: 'turn-done', chatId: 'dot_jeff', reason: 'complete' } }))
    await settle(150)
    expect(compacts).toEqual([])
  })
})
