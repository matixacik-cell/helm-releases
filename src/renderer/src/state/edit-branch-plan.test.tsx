// @vitest-environment jsdom
/**
 * Edit and resend, Branch from here and plan mode, through the real controller
 * (React provider) with a FakeEngine backend and a recording host. No Electron.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FileChange } from '@shared/engine'
import type { StartChatRequest } from '@shared/ipc'
import { PLAN_APPROVED_MESSAGE, PLAN_INSTRUCTION } from '@shared/plan'
import { localFakeBackend, type ChatBackend } from '../lib/backend'
import { branchItems, mergeUndoPlans, planRewind, turnEndIds } from '../lib/rewind'
import { ControllerProvider, useController, type Controller, type HostBridge } from './controller'
import { INITIAL_STATE, reducer, type AppState } from './store'
import { isPlanMode, resetComposerExtras } from './composer-extras'
import type { Chat } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const file = (path: string, status: FileChange['status'] = 'added'): FileChange => ({ path, name: path, status, adds: 1, dels: 0 })

function chatWith(timeline: Chat['timeline'], extra: Partial<Chat> = {}): Chat {
  return { id: 'c1', projectId: null, dir: '/work', title: 'Words', brain: 'claude', access: 'full', timeline, running: false, needsYou: false, createdAt: 0, updatedAt: 0, sessionId: 'S1', ...extra }
}

const THREE_TURNS = (): Chat['timeline'] => [
  { kind: 'user', id: 'u1', text: 'Remember APPLE', mark: { after: 'a1', before: 'b1' }, epoch: 0 },
  { kind: 'text', id: 't1', text: 'OK', done: true },
  { kind: 'user', id: 'u2', text: 'Write fruit.txt', mark: { after: 'a2', before: 'b2' }, epoch: 0 },
  { kind: 'text', id: 't2', text: 'Done', done: true },
  { kind: 'changes', id: 'turn2', files: [file('fruit.txt')], saved: true },
  { kind: 'user', id: 'u3', text: 'Edit fruit.txt', mark: { after: 'a3', before: 'b3' }, epoch: 0 },
  { kind: 'changes', id: 'turn3', files: [file('fruit.txt', 'modified'), file('notes.md', 'modified')], saved: true }
]

describe('lib/rewind', () => {
  it('editing message 2 drops turns 2-3, undoes their changes newest first, cuts Claude after turn 1', () => {
    const plan = planRewind(chatWith(THREE_TURNS()), 'u2')!
    expect(plan.keep).toBe(1)
    expect(plan.laterTurns).toBe(1)
    expect(plan.undoTurns).toEqual(['turn3', 'turn2'])
    expect(plan.cut).toEqual({ kind: 'cut', at: { after: 'a1' } })
    expect(planRewind(chatWith(THREE_TURNS(), { brain: 'deepseek' }), 'u2')!.cut).toEqual({ kind: 'cut', at: { before: 'b2' } })
  })

  it('a message steered into a turn (⌘Enter) is not a turn: rewind, marks and branch skip it', () => {
    const tl = THREE_TURNS()
    // A steer landed inside turn 1, before its reply.
    tl.splice(1, 0, { kind: 'user', id: 's1', text: 'also say hi', steer: 'landed' })
    const plan = planRewind(chatWith(tl), 'u2')!
    expect(plan.keep).toBe(1)
    expect(plan.cut).toEqual({ kind: 'cut', at: { after: 'a1' } })
    expect(planRewind(chatWith(tl), 's1')).toBeNull()
    expect(branchItems(chatWith(tl), 't1')!.keep).toBe(1)
    // The turn's mark goes on the turn's own message, not on the steer.
    let s: AppState = { ...INITIAL_STATE, chats: { c1: chatWith([{ kind: 'user', id: 'u1', text: 'go' }, { kind: 'user', id: 's9', text: 'steer', steer: 'landed' }], { running: true }) } }
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'turn-mark', chatId: 'c1', mark: { after: 'x1' } } })
    const items = s.chats.c1!.timeline as Extract<Chat['timeline'][number], { kind: 'user' }>[]
    expect(items.map((i) => i.mark?.after)).toEqual(['x1', undefined])
  })

  it('marks from an older epoch are not used (summary fallback)', () => {
    expect(planRewind(chatWith(THREE_TURNS(), { epoch: 1 }), 'u2')!.cut).toEqual({ kind: 'summary' })
  })

  it('merged preview: the newest turn decides per file', () => {
    const merged = mergeUndoPlans([
      { restore: [file('fruit.txt')], skip: [file('notes.md')] },
      { restore: [file('notes.md')], skip: [file('fruit.txt')] }
    ])
    expect(merged.restore.map((f) => f.path)).toEqual(['fruit.txt'])
    expect(merged.kept.map((f) => f.path)).toEqual(['notes.md'])
  })

  it('turn ends and branch items (no changes cards in a branch)', () => {
    const chat = chatWith(THREE_TURNS())
    expect([...turnEndIds(chat)]).toEqual(['t1', 'turn2', 'turn3'])
    expect([...turnEndIds({ ...chat, running: true })]).toEqual(['t1', 'turn2'])
    const b = branchItems(chat, 'turn2')!
    expect(b.keep).toBe(2)
    expect(b.items.map((i) => i.id)).toEqual(['u1', 't1', 'u2', 't2'])
  })
})

describe('store', () => {
  it('rewind with a cut keeps the session and stores the cut; without one it starts a new epoch', () => {
    const s = { ...INITIAL_STATE, chats: { c1: chatWith(THREE_TURNS(), { engine: { brain: 'claude', access: 'full' } }) } }
    const cut = reducer(s, { type: 'chat/rewind', id: 'c1', fromItem: 'u2', restart: { after: 'a1' } }).chats.c1!
    expect(cut.timeline.map((i) => i.id)).toEqual(['u1', 't1'])
    expect(cut).toMatchObject({ sessionId: 'S1', restart: { after: 'a1' } })
    expect(cut.engine).toBeUndefined()
    const fresh = reducer(s, { type: 'chat/rewind', id: 'c1', fromItem: 'u2', note: 'summary' }).chats.c1!
    expect(fresh.sessionId).toBeUndefined()
    expect(fresh.epoch).toBe(1)
    expect(fresh.pendingNote).toBe('summary')
    expect(reducer({ ...s, chats: { c1: cut } }, { type: 'chat/restarted', id: 'c1' }).chats.c1!.restart).toBeUndefined()
  })

  it('switching brain starts a new epoch (old marks are useless)', () => {
    const s = { ...INITIAL_STATE, chats: { c1: chatWith(THREE_TURNS()) } }
    expect(reducer(s, { type: 'chat/set-brain', id: 'c1', brain: 'deepseek' }).chats.c1!.epoch).toBe(1)
  })

  it('turn-mark lands on the last user message; a plan event replaces its text message with the plan card', () => {
    let s: AppState = { ...INITIAL_STATE, chats: { c1: chatWith([{ kind: 'user', id: 'u1', text: 'plan it' }, { kind: 'text', id: 'm1', text: '## Goal\nx', done: true }], { running: true }) } }
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'plan', chatId: 'c1', text: '## Goal\nx', messageId: 'm1' } })
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'turn-mark', chatId: 'c1', mark: { after: 'zz' } } })
    const c = s.chats.c1!
    expect(c.timeline.map((i) => i.kind)).toEqual(['user', 'plan'])
    expect(c.timeline[0]).toMatchObject({ mark: { after: 'zz' }, epoch: 0 })
  })
})

// ---------------------------------------------------------------- the controller, end to end

interface Recorder {
  starts: StartChatRequest[]
  sends: { chatId: string; text: string; plan?: boolean }[]
  /** Brain stopped for the rewind (clear: never dispose, which means the chat is deleted). */
  clears: string[]
  undos: string[]
}

function recording(backend: ChatBackend, rec: Recorder): ChatBackend {
  return {
    ...backend,
    start: (req) => (rec.starts.push(req), backend.start(req)),
    send: (req) => (rec.sends.push({ chatId: req.chatId, text: req.message.text, ...(req.message.plan ? { plan: true } : {}) }), backend.send(req)),
    clear: (id) => (rec.clears.push(id), backend.clear(id))
  }
}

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

async function mount(initial: Chat, host: HostBridge = {}) {
  const rec: Recorder = { starts: [], sends: [], clears: [], undos: [] }
  let ctl!: Controller
  function Grab() {
    ctl = useController()
    return null
  }
  const backend = recording(localFakeBackend({ stepMs: 0 }), rec)
  const fullHost: HostBridge = {
    undoPlan: async (_d, _c, turnId) => (turnId === 'turn3' ? { restore: [file('fruit.txt'), file('notes.md')], skip: [] } : { restore: [file('fruit.txt')], skip: [] }),
    undo: async (_d, _c, turnId) => (rec.undos.push(turnId), { restored: ['fruit.txt'], skipped: [] }),
    ...host
  }
  await act(async () => {
    root.render(
      <ControllerProvider backend={backend} host={fullHost} initialState={{ ...INITIAL_STATE, chats: { [initial.id]: initial }, selectedChatId: initial.id }}>
        <Grab />
      </ControllerProvider>
    )
  })
  return { rec, get: () => ctl, chat: () => ctl.state.chats[initial.id]! }
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)))

describe('controller: edit and resend', () => {
  it('previews, then undoes newest-first, restarts the brain cut after turn 1 and sends the new text', async () => {
    const m = await mount(chatWith(THREE_TURNS()))
    const preview = await m.get().previewEdit(m.chat(), 'u2')
    expect(preview).toEqual({ laterTurns: 1, restore: [file('fruit.txt'), file('notes.md')], kept: [] })

    await act(async () => m.get().editMessage(m.chat(), 'u2', 'Which word did I ask you to remember?'))
    await settle()
    expect(m.rec.undos).toEqual(['turn3', 'turn2'])
    expect(m.rec.clears).toEqual(['c1'])
    expect(m.rec.starts).toHaveLength(1)
    expect(m.rec.starts[0]).toMatchObject({ chatId: 'c1', brain: 'claude', resumeSessionId: 'S1', resumeAt: { after: 'a1' } })
    expect(m.rec.sends.at(-1)).toEqual({ chatId: 'c1', text: 'Which word did I ask you to remember?' })
    const users = m.chat().timeline.filter((i) => i.kind === 'user')
    expect(users.map((u) => (u.kind === 'user' ? u.text : ''))).toEqual(['Remember APPLE', 'Which word did I ask you to remember?'])
    expect(m.chat().restart).toBeUndefined()
    expect(m.chat().running).toBe(false)
  })

  it('without usable marks: fresh session + the kept history as a summary note', async () => {
    const t = THREE_TURNS().map((i) => (i.kind === 'user' ? { ...i, mark: undefined } : i))
    const m = await mount(chatWith(t))
    await act(async () => m.get().editMessage(m.chat(), 'u2', 'Which word?'))
    await settle()
    expect(m.rec.starts[0]!.resumeSessionId).toBeUndefined()
    const sent = m.rec.sends.at(-1)!.text
    expect(sent).toMatch(/^\(Note from Tinihero: The user edited an earlier message/)
    expect(sent).toContain('- User: Remember APPLE')
    expect(sent.endsWith('Which word?')).toBe(true)
  })
})

describe('controller: Branch from here', () => {
  it('makes a new chat in the same folder with history up to that reply; its first send forks the session there', async () => {
    const m = await mount(chatWith(THREE_TURNS(), { brain: 'deepseek' }))
    let id: string | null = null
    await act(async () => {
      id = m.get().branchFrom(m.chat(), 't1')
    })
    const branch = m.get().state.chats[id!]!
    expect(branch).toMatchObject({ dir: '/work', projectId: null, brain: 'deepseek', title: 'Branch · Words', branchedFrom: 'c1', sessionId: 'S1', restart: { before: 'b2' } })
    expect(branch.timeline.map((i) => i.id)).toEqual(['u1', 't1'])
    expect(m.get().state.selectedChatId).toBe(id)
    expect(m.get().state.chats.c1!.timeline).toHaveLength(7) // the first chat is unchanged

    await act(async () => m.get().send('Which word?'))
    await settle()
    expect(m.rec.starts[0]).toMatchObject({ chatId: id, resumeSessionId: 'S1', resumeAt: { before: 'b2' } })
  })
})

describe('controller: plan mode', () => {
  it('a plan message is sent with plan:true; Approve sends the build message without it and turns plan mode off', async () => {
    const m = await mount(chatWith([], { sessionId: undefined }))
    await act(async () => m.get().send('Add a dark mode toggle', undefined, { plan: true }))
    await settle()
    expect(m.rec.sends[0]).toEqual({ chatId: 'c1', text: 'Add a dark mode toggle', plan: true })
    const planItem = m.chat().timeline.find((i) => i.kind === 'plan')
    expect(planItem).toMatchObject({ kind: 'plan', state: 'open' })
    expect(m.chat().timeline.find((i) => i.kind === 'user')).toMatchObject({ plan: true })

    await act(async () => m.get().revisePlan(m.chat(), planItem!.id))
    expect(isPlanMode('c1')).toBe(true)
    await act(async () => m.get().approvePlan(m.chat(), planItem!.id))
    await settle()
    expect(isPlanMode('c1')).toBe(false)
    expect(m.rec.sends.at(-1)).toEqual({ chatId: 'c1', text: PLAN_APPROVED_MESSAGE })
    expect(m.chat().timeline.find((i) => i.kind === 'plan')).toMatchObject({ state: 'approved' })
  })

  it('Save writes through the host and shows the path on the card', async () => {
    let saved: [string, string, string] | null = null
    const m = await mount(chatWith([{ kind: 'user', id: 'u1', text: 'x' }, { kind: 'plan', id: 'p1', text: '# Dark mode toggle\n\n## Goal\nA toggle.', state: 'open' }]), {
      savePlan: async (dir, title, text) => ((saved = [dir, title, text]), 'docs/plans/dark-mode-toggle.md')
    })
    await act(async () => m.get().savePlan(m.chat(), 'p1'))
    expect(saved).toEqual(['/work', 'Dark mode toggle', '# Dark mode toggle\n\n## Goal\nA toggle.'])
    expect(m.chat().timeline[1]).toMatchObject({ savedPath: 'docs/plans/dark-mode-toggle.md' })
  })

  it('the plan instruction is the engine’s job, not the UI’s (the UI sends the user\'s words)', () => {
    expect(PLAN_INSTRUCTION.startsWith('(Plan mode')).toBe(true)
  })
})
