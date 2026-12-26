import { describe, expect, it } from 'vitest'
import { chatDir, chatsOf, groupChats, INITIAL_STATE, loadState, needsYouChats, newChat, pinnedChats, reducer, saveState, type AppState } from './store'

const withProject = (): AppState =>
  reducer(INITIAL_STATE, { type: 'project/add', project: { id: 'p1', name: 'site', path: '/x/site', color: '#fff' } })

describe('store', () => {
  it('only authorizes the picked key model in this chat and clears billing on a subscription pick', () => {
    const chat = newChat(null, INITIAL_STATE.draft, 'ZZ-TEST')
    const state = reducer(INITIAL_STATE, { type: 'chat/create', chat })
    const model = 'openai/ZZ-TEST'
    const pick = { type: 'chat/set-model', id: chat.id, brain: 'deepseek', model } as const
    expect(reducer(state, pick).chats[chat.id]?.keyModel).toBeUndefined()
    const paid = reducer(state, { ...pick, billKey: true })
    expect(paid.chats[chat.id]).toMatchObject({ model, keyModel: model })
    const effort = reducer(paid, { type: 'chat/set-effort', id: chat.id, effort: 'high' })
    expect(effort.chats[chat.id]?.keyModel).toBe(model)
    expect(effort.settings.models).toEqual(state.settings.models)
    const subscription = reducer(effort, { ...pick, brain: 'claude', model: 'sonnet' })
    expect(subscription.chats[chat.id]?.keyModel).toBeUndefined()
  })

  it('repairs repeated local row ids in saved Code chats without dropping rows', () => {
    const chat = newChat(null, INITIAL_STATE.draft, 'First message')
    chat.timeline = [
      { kind: 'tools', id: 'tools_1', startedAt: 1, endedAt: 2, steps: [] },
      { kind: 'marker', id: 'clear-marker', label: 'Chat cleared' },
      { kind: 'tools', id: 'tools_1', startedAt: 3, endedAt: 4, steps: [] }
    ]
    chat.hiddenThrough = 'clear-marker'
    ;(globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (key: string) => key === 'helm.state.v1' ? JSON.stringify({ chats: { [chat.id]: chat } }) : null
    }
    try {
      const restored = loadState().chats[chat.id]!
      expect(restored.timeline).toHaveLength(3)
      expect(restored.timeline[0]).toEqual(chat.timeline[0])
      expect(restored.timeline[2]).toMatchObject({ kind: 'tools', startedAt: 3, endedAt: 4 })
      expect(new Set(restored.timeline.map((item) => item.id)).size).toBe(3)
      expect(restored.hiddenThrough).toBe('clear-marker')
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })

  it('creates a project chat with the first bubble in the same update', () => {
    const state = withProject()
    const chat = newChat('p1', state.draft, 'First message')
    const next = reducer(state, {
      type: 'chat/first-message',
      chat,
      message: { type: 'chat/user-message', id: chat.id, text: 'First message' },
      quiet: false
    })
    expect(next.selectedChatId).toBe(chat.id)
    expect(next.chats[chat.id]).toMatchObject({ running: true, timeline: [{ kind: 'user', text: 'First message' }] })
  })

  it('creates a quiet first message without changing the open chat', () => {
    const state = withProject()
    const open = newChat('p1', state.draft, 'Opened')
    const chat = newChat(null, state.draft, 'First Dot message')
    const next = reducer(reducer(state, { type: 'chat/create', chat: open }), {
      type: 'chat/first-message',
      chat,
      message: { type: 'chat/user-message', id: chat.id, text: 'First Dot message' },
      quiet: true
    })
    expect(next.selectedChatId).toBe(open.id)
    expect(next.chats[chat.id]?.timeline).toMatchObject([{ kind: 'user', text: 'First Dot message' }])
  })

  it("ChatGPT's Fast switch: per chat, and a new task keeps the draft's choice", () => {
    let s = reducer(withProject(), { type: 'chat/set-fast', fast: true })
    expect(s.draft.fast).toBe(true)
    const a = newChat('p1', s.draft, 'quick one')
    expect(a.fast).toBe(true)
    s = reducer(s, { type: 'chat/create', chat: a })
    s = reducer(s, { type: 'chat/set-fast', fast: false })
    expect(s.draft.fast).toBeUndefined()
    expect(s.chats[a.id]!.fast).toBe(true)
    s = reducer(s, { type: 'chat/set-fast', id: a.id, fast: false })
    expect('fast' in s.chats[a.id]!).toBe(false)
    expect(newChat('p1', s.draft, 'normal').fast).toBeUndefined()
  })

  it('sidebar projects group chats, never move where they run; deleting one puts its chats back', () => {
    let s = withProject()
    const a = newChat('p1', s.draft, 'folder chat')
    s = reducer(s, { type: 'chat/create', chat: a })
    s = reducer(s, { type: 'group/add', group: { id: 'g1', name: 'Clients', color: '#a98bf2' } })
    const dir = chatDir(s, s.chats[a.id]!)
    s = reducer(s, { type: 'chat/move-group', id: a.id, groupId: 'g1' })
    expect(groupChats(s, 'g1').map((c) => c.id)).toEqual([a.id])
    expect(chatDir(s, s.chats[a.id]!)).toBe(dir)
    expect(s.chats[a.id]!.projectId).toBe('p1')
    // A project that is not there: nothing changes.
    expect(reducer(s, { type: 'chat/move-group', id: a.id, groupId: 'nope' })).toBe(s)
    s = reducer(s, { type: 'group/rename', id: 'g1', name: '  Client sites ' })
    s = reducer(s, { type: 'group/set-color', id: 'g1', color: '#e7a74e' })
    s = reducer(s, { type: 'group/toggle', id: 'g1' })
    expect(s.groups).toEqual([{ id: 'g1', name: 'Client sites', color: '#e7a74e', collapsed: true }])
    s = reducer(s, { type: 'group/remove', id: 'g1' })
    expect(s.groups).toEqual([])
    expect('groupId' in s.chats[a.id]!).toBe(false)
    expect(chatsOf(s, 'p1').map((c) => c.id)).toEqual([a.id])
  })

  it('the Pinned section lists every pinned chat (folder, project or none); its fold survives a restart', () => {
    let s = withProject()
    const a = newChat('p1', s.draft, 'folder chat')
    const b = newChat(null, s.draft, 'loose chat')
    const c = newChat(null, s.draft, 'not pinned')
    for (const chat of [a, b, c]) s = reducer(s, { type: 'chat/create', chat })
    s = reducer(s, { type: 'group/add', group: { id: 'g1', name: 'Clients', color: '#a98bf2' } })
    s = reducer(s, { type: 'chat/move-group', id: b.id, groupId: 'g1' })
    expect(pinnedChats(s)).toEqual([])
    s = reducer(s, { type: 'chat/pin', id: a.id, pinned: true })
    s = reducer(s, { type: 'chat/pin', id: b.id, pinned: true })
    expect(pinnedChats(s).map((x) => x.id).sort()).toEqual([a.id, b.id].sort())
    // Pinning never moves where a chat runs or which project it belongs to: unpinned, it is back.
    expect(s.chats[b.id]!.groupId).toBe('g1')
    s = reducer(s, { type: 'chat/pin', id: b.id, pinned: false })
    expect(pinnedChats(s).map((x) => x.id)).toEqual([a.id])
    expect(s.pinnedCollapsed).toBe(false)
    s = reducer(s, { type: 'pinned/toggle' })
    expect(s.pinnedCollapsed).toBe(true)
    const mem = new Map<string, string>()
    ;(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v) }
    try {
      saveState(s)
      const back = loadState()
      expect(back.pinnedCollapsed).toBe(true)
      expect(pinnedChats(back).map((x) => x.id)).toEqual([a.id])
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })

  it('adding a project opens its new-task screen; adding the same folder twice does not duplicate', () => {
    let s = withProject()
    expect(s.activeProjectId).toBe('p1')
    expect(s.selectedChatId).toBeNull()
    s = reducer(s, { type: 'project/add', project: { id: 'p2', name: 'site', path: '/x/site', color: '#fff' } })
    expect(s.projects).toHaveLength(1)
  })

  it('a chat that finishes while the user looks elsewhere lands in Needs you; opening it clears that', () => {
    let s = withProject()
    const a = newChat('p1', s.draft, 'first')
    const b = newChat('p1', s.draft, 'second')
    s = reducer(s, { type: 'chat/create', chat: a })
    s = reducer(s, { type: 'chat/user-message', id: a.id, text: 'first' })
    s = reducer(s, { type: 'chat/create', chat: b }) // now looking at b
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'turn-done', chatId: a.id, reason: 'complete' } })
    expect(needsYouChats(s).map((c) => c.id)).toEqual([a.id])
    expect(s.chats[a.id]?.running).toBe(false)
    s = reducer(s, { type: 'chat/select', id: a.id })
    expect(needsYouChats(s)).toHaveLength(0)
  })

  it('an open approval card keeps the chat in Needs you, even while the user looks at it, until answered', () => {
    let s = withProject()
    const a = newChat('p1', s.draft, 'x')
    s = reducer(s, { type: 'chat/create', chat: a })
    s = reducer(s, { type: 'chat/user-message', id: a.id, text: 'x' })
    s = reducer(s, {
      type: 'chat/engine-event',
      event: { type: 'approval-request', chatId: a.id, requestId: 'r1', kind: 'bash', title: 'Run ls' }
    })
    expect(needsYouChats(s).map((c) => c.id)).toEqual([a.id])
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'approval-done', chatId: a.id, requestId: 'r1', allowed: true } })
    expect(needsYouChats(s)).toHaveLength(0)
  })

  it('sidebar plus buttons: Recent tasks starts a no-folder task, a workspace row starts one in that workspace', () => {
    let s = withProject()
    const a = newChat('p1', s.draft, 'x')
    s = reducer(s, { type: 'chat/create', chat: a })
    s = reducer(s, { type: 'project/toggle', id: 'p1' })
    s = reducer(s, { type: 'task/new', projectId: null })
    expect(s.selectedChatId).toBeNull()
    expect(s.activeProjectId).toBeNull()
    s = reducer(s, { type: 'task/new', projectId: 'p1' })
    expect(s.activeProjectId).toBe('p1')
    expect(s.projects[0]?.collapsed).toBe(false)
  })

  it('a stopped chat does not ask for attention', () => {
    let s = withProject()
    const a = newChat('p1', s.draft, 'x')
    s = reducer(s, { type: 'chat/create', chat: a })
    s = reducer(s, { type: 'task/new' })
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'turn-done', chatId: a.id, reason: 'cancelled' } })
    expect(needsYouChats(s)).toHaveLength(0)
  })

  it('switching brain drops the old session (it cannot be resumed by the other brain)', () => {
    let s = withProject()
    const a = { ...newChat('p1', s.draft, 'x'), sessionId: 'sess1' }
    s = reducer(s, { type: 'chat/create', chat: a })
    s = reducer(s, { type: 'chat/set-brain', id: a.id, brain: 'claude' })
    expect(s.chats[a.id]?.sessionId).toBe('sess1')
    s = reducer(s, { type: 'chat/set-brain', id: a.id, brain: 'deepseek' })
    expect(s.chats[a.id]?.sessionId).toBeUndefined()
    expect(s.chats[a.id]?.brain).toBe('deepseek')
  })

  it('draft settings apply to the next new chat; new chats default to Bypass permissions', () => {
    let s = withProject()
    expect(s.draft.access).toBe('full')
    s = reducer(s, { type: 'chat/set-access', id: null, access: 'ask' })
    expect(newChat('p1', s.draft, 'x').access).toBe('ask')
  })

  it('deleting the open chat returns to that project and back/forward skips it', () => {
    let s = withProject()
    const a = newChat('p1', s.draft, 'a')
    const b = newChat('p1', s.draft, 'b')
    s = reducer(reducer(s, { type: 'chat/create', chat: a }), { type: 'chat/create', chat: b })
    s = reducer(s, { type: 'chat/delete', id: b.id })
    expect(s.chats[b.id]).toBeUndefined()
    expect(s.selectedChatId).toBeNull()
    expect(s.activeProjectId).toBe('p1')
    expect(s.history.stack).toEqual([a.id])
  })

  it('a failed send stops the spinner and shows the reason', () => {
    let s = withProject()
    const a = newChat('p1', s.draft, 'a')
    s = reducer(s, { type: 'chat/create', chat: a })
    s = reducer(s, { type: 'chat/user-message', id: a.id, text: 'a' })
    s = reducer(s, { type: 'chat/failed', id: a.id, message: 'Claude could not answer: boom' })
    expect(s.chats[a.id]?.running).toBe(false)
    expect(s.chats[a.id]?.timeline.at(-1)).toMatchObject({ kind: 'error', message: 'Claude could not answer: boom' })
  })
})

it('keeps declined Live steering out of the typed queue even when the turn ends first', () => {
  const chat = newChat(null, INITIAL_STATE.draft, 'First message')
  const id = chat.id
  const created = reducer(INITIAL_STATE, { type: 'chat/create', chat })
  const pending = reducer(created, { type: 'chat/steer-message', id, steerId: 'voice', text: 'Open Finder.', liveSpeech: true })
  for (const reason of ['complete', 'cancelled', 'error'] as const) {
    const ended = reducer(pending, { type: 'chat/engine-event', event: { type: 'turn-done', chatId: id, reason } })
    const after = reducer(ended, { type: 'chat/steer-failed', id, steerId: 'voice', extras: { liveId: 'voice' } })
    expect(after.chats[id]?.timeline.filter(item => item.id === 'voice')).toMatchObject([{ text: 'Open Finder.', steer: undefined }])
    expect(after.chats[id]?.queue ?? []).toEqual([])
  }
})
