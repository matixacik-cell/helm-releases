// @vitest-environment jsdom
/**
 * Goal mode through the real controller and store (FakeEngine): the hidden line,
 * the quiet turns, the verdict never showing, reached / limit / loop guard, Pause,
 * Stop, Esc-style cancel, edit, resume, and an approval card holding the loop.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainId } from '@shared/engine'
import { goalElapsed, GOAL_KEEP_GOING_TURNS, goalLine, startGoal as newGoal } from '@shared/goal'
import { localFakeBackend, type ChatBackend } from '../lib/backend'
import { ControllerProvider, notificationFor, useController, type Controller } from './controller'
import { INITIAL_STATE, loadState, reducer, saveState } from './store'
import { resetComposerExtras } from './composer-extras'
import type { Chat, TimelineItem } from '../types'
import { buildMonitor } from '../features/monitor/model'
import { islandSnapshot } from '../features/island/snapshot'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const blank = (brain: BrainId = 'claude', access: Chat['access'] = 'full'): Chat => ({ id: 'c1', projectId: null, dir: '/work', title: 'New', brain, access, timeline: [], running: false, needsYou: false, createdAt: 0, updatedAt: 0 })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  resetComposerExtras()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function mount(initial: Chat = blank()) {
  const sends: string[] = []
  const notes: string[] = []
  const base = localFakeBackend({ stepMs: 1 })
  const starts: { model?: string; effort?: string }[] = []
  const backend: ChatBackend = { ...base, start: (req) => (starts.push(req), base.start(req)), send: (req) => (sends.push(req.message.text), base.send(req)) }
  let ctl!: Controller
  function Grab() {
    ctl = useController()
    return null
  }
  const host = { notify: async (n: { body: string }) => (notes.push(n.body), true) }
  await act(async () => {
    root.render(
      <ControllerProvider backend={backend} host={host} initialState={{ ...INITIAL_STATE, chats: { [initial.id]: initial }, selectedChatId: initial.id }}>
        <Grab />
      </ControllerProvider>
    )
  })
  return { sends, notes, starts, get: () => ctl, chat: () => ctl.state.chats[initial.id]! }
}
const settle = (ms = 60) => act(async () => new Promise((r) => setTimeout(r, ms)))
/** Wait until the chat matches (the fake loop runs on timers). */
async function until(m: Awaited<ReturnType<typeof mount>>, ok: (c: Chat) => boolean) {
  for (let i = 0; i < 200; i++) {
    if (ok(m.chat())) return
    await settle(10)
  }
  throw new Error(`never happened: ${JSON.stringify(m.chat().goal)}`)
}
const kinds = (c: Chat, k: TimelineItem['kind']) => c.timeline.filter((i) => i.kind === k)
const allText = (c: Chat) => c.timeline.flatMap((i) => (i.kind === 'text' ? [i.text] : [])).join('\n')
/** Not awaited on purpose: send() resolves when the whole turn ends, and these tests act mid-turn. */
const startGoal = (m: Awaited<ReturnType<typeof mount>>, text: string, limit = 20) =>
  act(async () => {
    void m.get().send(text, undefined, { goal: { limit } })
  })

describe('goal mode: the loop', () => {
  for (const brain of ['claude', 'deepseek'] as const) {
    it(`${brain}: the hidden line goes first; finishes at turn 3`, async () => {
      const m = await mount(blank(brain))
      await startGoal(m, 'Build it, finish at turn 3')
      await until(m, (c) => c.goal?.status === 'reached')
      expect(m.sends[0]).toBe(`${goalLine(20)}\n\nBuild it, finish at turn 3`)
      expect(m.sends.slice(1)).toEqual(['Continue toward the goal (turn 2 of 20). End with the <goal-verdict> block.', 'Continue toward the goal (turn 3 of 20). End with the <goal-verdict> block.'])
      const c = m.chat()
      expect(c.goal).toMatchObject({ status: 'reached', turn: 3 })
      // One real bubble, two dividers.
      const users = kinds(c, 'user') as Extract<TimelineItem, { kind: 'user' }>[]
      expect(users.map((u) => u.goalTurn?.turn ?? 'bubble')).toEqual(['bubble', 2, 3])
      expect(users[0]).toMatchObject({ text: 'Build it, finish at turn 3', goalStart: { limit: 20 } })
      // The block is never on screen, and the card has the brain's summary.
      expect(allText(c)).not.toContain('goal-verdict')
      expect(allText(c)).not.toContain('status:')
      const card = kinds(c, 'goal-reached')[0] as Extract<TimelineItem, { kind: 'goal-reached' }>
      expect(card).toMatchObject({ summary: 'Every page is built and the checks pass.', turns: 3 })
      expect(m.notes).toEqual(['Goal reached: Every page is built and the checks pass.'])
      expect(c.running).toBe(false)
    })
  }

  it('on a monthly plan, at the effort the user picked: the goal runs to its end and every turn runs at that level', async () => {
    const model = 'moonshotai-plan/k3.1-pro'
    const m = await mount({ ...blank('deepseek'), model, keyModel: model, effort: 'low' } as Chat)
    act(() => m.get().dispatch({ type: 'chat/set-effort', id: 'c1', effort: 'high' }))
    await startGoal(m, 'goal demo: polish the page')
    await until(m, (c) => c.goal?.status === 'reached')
    expect(m.starts.map((s) => [s.model, s.effort])).toEqual(m.starts.map(() => [model, 'high']))
    expect(m.starts.length).toBeGreaterThan(0)
    expect(m.sends.length).toBeGreaterThan(1)
    expect(m.chat().effort).toBe('high')
  })

  it('never finishes: pauses at the limit, then Keep going gives 20 more', async () => {
    const m = await mount()
    await startGoal(m, 'Polish it, never finish', 3)
    await until(m, (c) => c.goal?.status === 'paused')
    expect(m.chat().goal).toMatchObject({ reason: 'limit', turn: 3 })
    expect(m.sends).toHaveLength(3)
    expect(m.notes).toEqual(['Paused after 3 rounds to save your usage'])
    await act(async () => m.get().dispatch({ type: 'goal/resume', id: 'c1', add: GOAL_KEEP_GOING_TURNS }))
    await until(m, (c) => c.goal?.status === 'paused' && c.goal.turn === 23)
    expect(m.chat().goal).toMatchObject({ reason: 'limit', limit: 23 })
    expect(m.sends).toHaveLength(23)
    expect(m.sends[3]).toContain('turn 4 of 23')
  })

  it('loops: the guard pauses after 3 identical turns and says why', async () => {
    const m = await mount()
    await startGoal(m, 'Fix it, loop forever')
    await until(m, (c) => c.goal?.status === 'paused')
    expect(m.chat().goal).toMatchObject({ reason: 'loop', turn: 3 })
    const marker = kinds(m.chat(), 'marker').at(-1) as Extract<TimelineItem, { kind: 'marker' }>
    expect(marker.label).toContain('said the same thing')
    expect(m.notes[0]).toContain('said the same thing')
  })

  it('a missing verdict counts as not done, and the same text still trips the guard', async () => {
    const m = await mount()
    await startGoal(m, 'Do it, no verdict', 2)
    await until(m, (c) => c.goal?.status === 'paused')
    expect(m.chat().goal).toMatchObject({ reason: 'limit', turn: 2 })
  })
})

describe('goal mode: control', () => {
  it('Pause mid-turn finishes the turn, then holds; Resume carries on', async () => {
    const m = await mount()
    await startGoal(m, 'Build it, finish at turn 3')
    await act(async () => m.get().dispatch({ type: 'goal/pause', id: 'c1' }))
    expect(m.chat().goal?.pauseAfterTurn).toBe(true)
    await until(m, (c) => c.goal?.status === 'paused')
    expect(m.chat().goal).toMatchObject({ reason: 'user', turn: 1 })
    await settle()
    expect(m.sends).toHaveLength(1)
    expect(m.notes).toEqual([])
    await act(async () => m.get().dispatch({ type: 'goal/resume', id: 'c1' }))
    await until(m, (c) => c.goal?.status === 'reached')
    expect(m.chat().goal?.turn).toBe(3)
  })

  it('Esc (Stop on the turn) keeps the goal, paused', async () => {
    const m = await mount()
    await startGoal(m, 'Build it slowly, finish at turn 3')
    // The first backend send waits for the optimistic chat to paint.
    await until(m, () => m.sends.length === 1)
    await act(async () => m.get().stop())
    await until(m, (c) => c.goal?.status === 'paused')
    expect(m.chat().goal).toMatchObject({ reason: 'turn-stopped', turn: 1 })
    await settle()
    expect(m.sends).toHaveLength(1)
  })

  it('Stop mid-turn ends the goal and the turn', async () => {
    const m = await mount()
    await startGoal(m, 'Build it slowly, never finish')
    // The first backend send waits for the optimistic chat to paint.
    await until(m, () => m.sends.length === 1)
    await act(async () => m.get().stopGoal('c1'))
    await until(m, (c) => !c.running)
    expect(m.chat().goal?.status).toBe('stopped')
    expect(m.chat().pendingNote).toContain('the goal is over')
    await settle()
    expect(m.sends).toHaveLength(1)
  })

  it('editing mid-run applies from the next turn', async () => {
    const m = await mount()
    await startGoal(m, 'Build it, finish at turn 5')
    await act(async () => m.get().dispatch({ type: 'goal/edit', id: 'c1', text: 'Ship the shop, finish at turn 2' }))
    await until(m, (c) => c.goal?.status === 'reached')
    const said = m.sends.find((s) => s.includes('The goal is now'))!
    expect(said).toContain('Ship the shop, finish at turn 2')
    expect(m.chat().goal).toMatchObject({ limit: 20, text: 'Ship the shop, finish at turn 2' })
    expect(m.chat().goal?.edited).toBeUndefined()
    // Told once, not every turn.
    expect(m.sends.filter((s) => s.includes('The goal is now'))).toHaveLength(1)
  })

  it('an approval card holds the loop until the user answers', async () => {
    const m = await mount(blank('claude', 'ask'))
    await startGoal(m, 'Build it, finish at turn 2, ask before you run')
    await until(m, (c) => c.timeline.some((i) => i.kind === 'approval' && i.state === 'waiting'))
    await settle()
    expect(m.sends).toHaveLength(1)
    expect(m.chat().running).toBe(true)
    const ask = () => m.chat().timeline.find((i) => i.kind === 'approval' && i.state === 'waiting')!
    await act(async () => m.get().respond('c1', ask().id, true))
    await until(m, (c) => m.sends.length === 2 && c.timeline.some((i) => i.kind === 'approval' && i.state === 'waiting'))
    await act(async () => m.get().respond('c1', ask().id, true))
    await until(m, (c) => c.goal?.status === 'reached')
  })

  it('a message the user queued goes first and counts as a turn', async () => {
    const m = await mount()
    await startGoal(m, 'Build it, finish at turn 3')
    await act(async () => m.get().queueMessage('Also make it blue'))
    await until(m, (c) => c.goal?.status === 'reached')
    expect(m.sends[1]).toBe('Also make it blue')
    // Goal turn 1, the user's message, then two quiet turns: the fake brain counts only the goal's own (3).
    expect(m.chat().goal?.turn).toBe(4)
  })

  it('a fresh conversation hears the goal again', async () => {
    const m = await mount()
    await startGoal(m, 'Build it, never finish', 2)
    await until(m, (c) => c.goal?.status === 'paused')
    await act(async () => m.get().dispatch({ type: 'chat/set-brain', id: 'c1', brain: 'deepseek' }))
    await act(async () => m.get().dispatch({ type: 'goal/resume', id: 'c1', add: 1 }))
    await until(m, (c) => m.sends.length === 3 && !c.running)
    expect(m.sends[2]).toContain('The goal: Build it, never finish')
    expect(m.sends[2]).toContain('<goal-verdict>')
  })

  it('/clear ends the goal: no bar, and no quiet turn goes out', async () => {
    const m = await mount()
    await startGoal(m, 'Build it, never finish', 2)
    await until(m, (c) => c.goal?.status === 'paused')
    const before = m.sends.length
    await act(async () => m.get().clearChat())
    expect(m.chat().goal).toBeUndefined()
    await act(async () => new Promise((r) => setTimeout(r, 30)))
    expect(m.sends).toHaveLength(before)
  })

  it('edit and resend of the first message starts the goal again', async () => {
    const m = await mount()
    await startGoal(m, 'Build it, finish at turn 2')
    await until(m, (c) => c.goal?.status === 'reached')
    const first = m.chat().timeline.find((i) => i.kind === 'user')!
    await act(async () => m.get().editMessage(m.chat(), first.id, 'Rewrite it, finish at turn 2'))
    await until(m, (c) => c.goal?.status === 'reached' && c.goal.text.startsWith('Rewrite'))
    expect(kinds(m.chat(), 'goal-reached')).toHaveLength(1)
    expect(m.sends.at(-2)).toContain('Rewrite it, finish at turn 2')
  })

  it('an archived chat never auto-continues; Archive pauses a goal, and it waits after Restore', async () => {
    const m = await mount()
    await startGoal(m, 'Polish it, never finish', 20)
    await act(async () => m.get().dispatch({ type: 'goal/pause', id: 'c1' }))
    await until(m, (c) => c.goal?.status === 'paused' && !c.running)
    const before = m.sends.length
    // Even a goal set running on an archived chat sends nothing.
    await act(async () => m.get().dispatch({ type: 'chat/archive', id: 'c1', at: 5 }))
    expect(m.chat().archivedAt).toBe(5)
    await act(async () => m.get().dispatch({ type: 'goal/resume', id: 'c1' }))
    expect(m.chat().goal?.status).toBe('running')
    await settle(80)
    expect(m.sends).toHaveLength(before)
    expect(m.chat().running).toBe(false)
    // Restored: a paused goal stays paused until the user presses Resume.
    await act(async () => m.get().dispatch({ type: 'goal/pause', id: 'c1' }))
    await act(async () => m.get().dispatch({ type: 'chat/restore', id: 'c1' }))
    await settle(80)
    expect(m.sends).toHaveLength(before)
    expect(m.chat().goal?.status).toBe('paused')
  })

  it('archiving between quiet turns pauses the goal', () => {
    const c = { ...blank(), goal: { text: 'x', limit: 20, turn: 2, status: 'running', recent: [], startedAt: 0, startItem: 'u', toldEpoch: 0 } } as Chat
    const after = reducer({ ...INITIAL_STATE, chats: { c1: c } }, { type: 'chat/archive', id: 'c1', at: 9 })
    expect(after.chats.c1!.goal).toMatchObject({ status: 'paused', reason: 'user' })
  })

  it('a restart keeps the clock: it stops at the last thing that happened, closed time never counts', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) })
    try {
      // Started at 1s, last event at 8s, Helm reopened much later, mid-turn.
      const c: Chat = { ...blank(), running: true, updatedAt: 8000, timeline: [{ kind: 'user', id: 'u', text: 'x', at: 1000 }], goal: newGoal('x', 20, 1000, 'u', 0) }
      saveState({ ...INITIAL_STATE, chats: { c1: c } })
      const goal = loadState().chats.c1!.goal!
      expect(goal).toMatchObject({ status: 'paused', reason: 'restart', activeMs: 7000 })
      expect(goal.activeSince).toBeUndefined()
      expect(goalElapsed(goal, 99_000_000)).toBe(7000)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a failed send pauses instead of retrying forever', async () => {
    const m = await mount()
    await startGoal(m, 'Build it, never finish', 5)
    await until(m, (c) => (c.goal?.turn ?? 0) >= 2)
    await act(async () => m.get().dispatch({ type: 'chat/failed', id: 'c1', message: 'no' }))
    expect(m.chat().goal?.status === 'paused' || m.chat().goal?.status === 'running').toBe(true)
    await until(m, (c) => c.goal?.status === 'paused')
  })
})

describe('goal mode: other surfaces', () => {
  const withGoal = (goal: Partial<NonNullable<Chat['goal']>>, running = false): Chat =>
    ({ ...blank(), running, title: 'T', timeline: [{ kind: 'user', id: 'u', text: 'First message', at: 1 }], updatedAt: Date.now(), goal: { text: 'The real goal', limit: 20, turn: 3, status: 'running', recent: [], startedAt: 0, startItem: 'u', toldEpoch: 0, ...goal } }) as Chat

  it('the task monitor shows the real goal, with no count while it runs', () => {
    expect(buildMonitor(withGoal({}, true))).toMatchObject({ goal: 'The real goal', goalProgress: 'Goal running' })
    expect(buildMonitor(withGoal({ status: 'paused', reason: 'limit', turn: 20 }))).toMatchObject({ goalProgress: 'Paused after 20 rounds to save your usage' })
    // No goal: the user's first message, as before.
    const { goal: _g, ...plain } = withGoal({})
    const m = buildMonitor(plain as Chat)
    expect(m.goal).toBe('First message')
    expect(m.goalProgress).toBeUndefined()
  })

  it('the island shows goal progress, and no "Done" flash between turns', () => {
    const row = (c: Chat) => islandSnapshot({ ...INITIAL_STATE, chats: { c1: c } }).rows[0]!
    expect(row(withGoal({}, true))).toMatchObject({ status: 'working', step: 'Goal running · Reading your message' })
    expect(row(withGoal({}, false))).toMatchObject({ status: 'working', step: 'Goal running · Continuing' })
    expect(row(withGoal({ status: 'paused', reason: 'limit', turn: 20 }))).toMatchObject({ status: 'stopped', step: 'Paused after 20 rounds to save your usage' })
    expect(row(withGoal({ status: 'reached' }))).toMatchObject({ status: 'done', step: 'Goal reached in 3 turns' })
  })
})

describe('goal mode: notifications', () => {
  it('a running goal has no per-turn "Done"', () => {
    const chat = { ...blank(), goal: { text: 'x', limit: 20, turn: 1, status: 'running', recent: [], startedAt: 0, startItem: 'u', toldEpoch: 0 } } as Chat
    const state = { ...INITIAL_STATE, chats: { c1: chat } }
    expect(notificationFor(state, { type: 'turn-done', chatId: 'c1', reason: 'complete' }, new Map())).toBeNull()
  })
})
