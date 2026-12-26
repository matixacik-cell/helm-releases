import { describe, expect, it, vi } from 'vitest'
import { CALL_LEASE_MS, readDotCall, type CallCheckpoint } from '@shared/dot-call'
import { isPhoneIn, type PhoneDotInfo, type PhoneOut } from '@shared/phone-link'
import { INITIAL_STATE, reducer } from '../../state/store'
import type { Chat, TimelineItem } from '../../types'
import { PhonePublisher, type PhoneHost } from './publisher'
import { droppedCallNotice, phoneCalls } from './calls'

const chat = (id: string, timeline: TimelineItem[], extra: Partial<Chat> = {}): Chat =>
  ({
    id,
    projectId: 'p1',
    title: `Chat ${id}`,
    brain: 'claude',
    access: 'ask',
    model: 'opus',
    timeline,
    running: false,
    needsYou: false,
    createdAt: 1,
    updatedAt: 120_000,
    ...extra
  }) as Chat

const DOT: PhoneDotInfo = {
  id: 'iris',
  name: 'Iris',
  look: { color: 'orange', shape: 'flower' },
  role: 'Answers client emails',
  status: 'waiting',
  doing: 'Send an email?',
  model: 'Opus 5.5',
  chat: 'dot_iris',
  setupDone: true,
  apps: [],
  triggers: [],
  runs: [],
  asks: []
}

function setup(chats: Chat[], dotChats: Chat[] = [], overrides?: Partial<Pick<PhoneHost, 'callCheckpoint' | 'sendCallTurn' | 'dotMenu'>>) {
  const sent: { device: string; msg: PhoneOut }[] = []
  const calls: string[] = []
  const images: { chat: string; item: string; path: string }[] = []
  const state = { chats, dotChats, dots: [DOT] }
  const host: PhoneHost = {
    send: async (device, msg) => {
      sent.push({ device, msg })
      return true
    },
    chats: () => state.chats,
    workspaceOf: () => 'fernhill-site',
    choiceOf: (c) => ({ model: c.model, effort: 'medium' }),
    hasDir: () => true,
    prompt: (c, text, steer) => calls.push(`prompt ${c.id} ${text} ${steer}`),
    respond: (c, request, allow) => {
      calls.push(`respond ${c.id} ${request} ${allow}`)
      return c.timeline.some((i) => i.kind === 'approval' && i.id === request && i.state === 'waiting')
    },
    setModel: (c, brain, model) => (model === 'bogus' ? 'unknown' : (calls.push(`model ${c.id} ${brain} ${model}`), null)),
    setEffort: () => null,
    stop: (c) => calls.push(`stop ${c.id}`),
    diff: async () => '+one line',
    preview: async () => ({ url: 'http://100.1.2.3:5173/' }),
    workspaces: () => [{ id: 'p1', name: 'fernhill-site' }],
    newChat: (req) => {
      calls.push(`new ${req.workspace ?? '-'} ${req.brain} ${req.model} ${req.text}`)
      if (req.model === 'bogus') return { why: 'Tinihero on this Mac does not know that model.' }
      state.chats = [chat('n1', [{ kind: 'user', id: 'nu', text: req.text }]), ...state.chats]
      return { chat: 'n1' }
    },
    allowImages: (refs) => images.push(...refs),
    dots: () => state.dots,
    dotChats: () => state.dotChats,
    dotName: (id) => (id.startsWith('dot_') ? 'Iris' : undefined),
    setAccess: (c, access) => (calls.push(`access ${c.id} ${access}`), null),
    dotSay: (dot, text) => (dot === 'iris' ? (calls.push(`say ${dot} ${text}`), null) : 'gone'),
    newDot: async (name, look) => (calls.push(`newdot ${name} ${look.shape}`), name === 'Nope' ? { why: 'no' } : { dot: 'penny' }),
    dotLook: async (dot, look, name) => (dot === 'iris' ? (calls.push(`look ${dot} ${JSON.stringify(look)} ${name ?? '-'}`), null) : 'gone'),
    dotMenu: async (dot, action) => (dot === 'iris' ? (calls.push(`dot menu ${action.kind}`), null) : 'gone'),
    dotPin: async (dot, pinned) => (dot === 'iris' ? (calls.push(`pin ${dot} ${pinned}`), null) : 'gone'),
    pick: async (c, item, card, answer) => (calls.push(`pick ${c.id} ${item} ${card} ${JSON.stringify(answer)}`), card === 9 ? 'That card is already answered.' : null),
    change: (c, request, text) => (calls.push(`change ${c.id} ${request} ${text}`), true),
    notes: async (dot) => (dot === 'iris' ? [{ file: 'instructions.md', title: 'Its job', text: 'Answer emails', updatedAt: 5 }] : null),
    saveNote: async (dot, file, text) => (calls.push(`note ${dot} ${file} ${text}`), { notes: [{ file, title: 'Its job', text, updatedAt: 6 }] }),
    chatMenu: (c, act) => (calls.push(`menu ${c.id} ${JSON.stringify(act)}`), c.running && 'archive' in act ? 'busy' : null),
    folders: async (path) =>
      path === '~/nope'
        ? { why: 'That folder is not on this Mac.' }
        : { path, up: '', folders: [{ name: 'site', path: '~/Developer/site', git: true, project: 'p1' }, { name: 'notes', path: '~/Developer/notes', git: false }] },
    addProject: async (path) => (calls.push(`add ${path}`), path === '~/nope' ? { why: 'That folder is not on this Mac.' } : { workspace: 'p2' }),
    newProject: async (name) => (calls.push(`newproj ${name}`), { workspace: 'p3' }),
    ...overrides
  }
  const pub = new PhonePublisher(host)
  const wait = () => new Promise((r) => setTimeout(r, 400))
  return { pub, sent, calls, state, wait, images }
}

describe('dot sidebar and message actions', () => {
  it('streams only the phone’s newest opened chat', async () => {
    vi.useFakeTimers()
    const first = chat('dot_iris', [])
    const second = chat('dot_penny', [])
    const { pub, sent } = setup([], [first, second])
    try {
      pub.setOnline(['phone', 'other'])
      pub.onMessage('other', { k: 'open', chat: first.id })
      pub.onMessage('phone', { k: 'open', chat: first.id })
      pub.onMessage('phone', { k: 'open', chat: second.id })
      await vi.advanceTimersByTimeAsync(1)
      sent.length = 0
      first.timeline.push({ kind: 'text', id: 'reply', text: 'Hello', done: true })
      pub.changed()
      await vi.advanceTimersByTimeAsync(300)
      const recipients = sent.filter(({ msg }) => msg.k === 'delta').map(({ device }) => device)
      expect(recipients).toEqual(['other'])
    } finally {
      pub.stop()
      vi.useRealTimers()
    }
  })

  it('acknowledges local changes and sends the saved fields and reaction to both phones', async () => {
    const c = chat('dot_iris', [{ kind: 'text', id: 'reply', text: 'Ready to send.', done: true }])
    const rig = setup([], [c], {
      dotMenu: async (dot, action) => {
        if (dot !== DOT.id) return 'gone'
        if (action.kind === 'group') rig.state.dots = [{ ...DOT, group: action.group, hidden: true, unread: true }]
        if (action.kind === 'react') {
          const state = reducer({ ...INITIAL_STATE, chats: { [c.id]: c } },
            { type: 'chat/dot-react', id: c.id, item: action.item, emoji: action.emoji })
          c.dotReactions = state.chats[c.id]?.dotReactions
        }
        return null
      }
    })
    const { pub, sent, wait } = rig
    try {
      pub.setOnline(['ph1', 'ph2'])
      for (const phone of ['ph1', 'ph2']) pub.onMessage(phone, { k: 'open', chat: c.id })
      await wait()

      pub.onMessage('ph1', { k: 'dot-menu', id: 'move', dot: DOT.id, action: { kind: 'group', group: 'Agency' } })
      pub.onMessage('ph1', { k: 'dot-menu', id: 'react', dot: DOT.id, action: { kind: 'react', item: 'reply', emoji: '👍' } })
      pub.onMessage('ph2', { k: 'dot-menu', id: 'gone', dot: 'gone', action: { kind: 'remove' } })
      await wait()

      expect(sent).toContainEqual({ device: 'ph1', msg: { k: 'ack', id: 'move', ok: true } })
      expect(sent).toContainEqual({ device: 'ph2', msg: { k: 'ack', id: 'gone', ok: false, why: 'gone' } })
      for (const device of ['ph1', 'ph2']) {
        expect(sent).toContainEqual({ device, msg: { k: 'dots', dots: [{ ...DOT, group: 'Agency', hidden: true, unread: true }] } })
        expect(sent).toContainEqual({ device, msg: expect.objectContaining({ k: 'delta', ops: [], head: expect.objectContaining({ reactions: { reply: '👍' } }) }) })
      }
      pub.onMessage('ph2', { k: 'dot-menu', id: 'clear', dot: DOT.id, action: { kind: 'react', item: 'reply', emoji: null } })
      await wait()
      expect(sent.at(-1)?.msg).toMatchObject({ k: 'delta', head: { reactions: {} } })
    } finally {
      pub.stop()
    }
  })
})

describe('dot voice calls', () => {
  const call = '9B66982D-FBB2-4A19-9CBC-7219557119A9'
  const line = { id: 'B8CFCD09-E4FC-4133-85BB-F62388867DAB', speaker: 'you' as const, text: 'Check the site and send Jess the draft.' }
  const started: CallCheckpoint = { call, revision: 1, state: 'live', lines: [line], partial: '' }

  function callRig() {
    let c = chat('dot_iris', [])
    const prompts: string[] = []
    const rig = setup([], [c], {
      callCheckpoint: (_dot, device, checkpoint, at) => {
        const next = reducer({ ...INITIAL_STATE, chats: { [c.id]: c } }, { type: 'chat/dot-call', id: c.id, device, checkpoint, at })
        Object.assign(c, next.chats[c.id])
        return null
      },
      sendCallTurn: async (_chat, text) => {
        prompts.push(text)
        const turn = readDotCall(text)!
        c.timeline.push({ kind: 'user', id: `u${prompts.length}`, ...turn })
        c.running = true
      }
    })
    const checkpoint = (value: CallCheckpoint, device = 'phone') => {
      const request = { k: 'dot-call' as const, dot: 'iris', id: String(value.revision), checkpoint: value }
      expect(isPhoneIn(request)).toBe(true)
      rig.pub.onMessage(device, request)
      rig.pub.changed()
    }
    return { ...rig, c, checkpoint, prompts }
  }

  it('starts on a spoken request, waits at the approval, and publishes one real recap', async () => {
    vi.useFakeTimers()
    const r = callRig()
    try {
      r.checkpoint(started)
      await vi.advanceTimersByTimeAsync(1)
      expect(r.prompts).toHaveLength(1)
      expect(r.c.running).toBe(true)
      expect(r.prompts[0]).toContain(line.text)

      r.c.timeline.push({ kind: 'approval', id: 'send', title: 'Send the draft to Jess?', toolKind: 'bash', state: 'waiting' })
      const ended = { ...started, revision: 2, state: 'ended' as const }
      r.checkpoint(ended, 'other-phone')
      expect(r.sent.at(-1)?.msg).toMatchObject({ k: 'ack', ok: false })
      r.checkpoint(ended)
      await vi.advanceTimersByTimeAsync(500)
      expect(r.prompts).toHaveLength(1)
      expect(r.c.timeline.at(-1)).toMatchObject({ id: 'send', state: 'waiting' })

      r.c.timeline.pop()
      r.c.timeline.push({ kind: 'text', id: 'result', text: 'The site is up. The draft is still open.', done: true })
      r.c.running = false
      r.pub.changed()
      await vi.advanceTimersByTimeAsync(1)
      expect(r.prompts[1]).toContain('From our call:')
      expect(r.prompts[1]).toContain(line.text)
      r.c.timeline.push({ kind: 'text', id: 'recap', text: 'From our call: The site is up. The draft is still open.', done: true })
      r.c.running = false
      r.checkpoint(ended)
      await vi.advanceTimersByTimeAsync(500)
      expect(r.prompts).toHaveLength(2)
      expect(phoneCalls(r.c)[0]).toMatchObject({ summary: 'From our call: The site is up. The draft is still open.', dropped: false, lines: [line] })
    } finally {
      r.pub.stop()
      vi.useRealTimers()
    }
  })

  it('recovers an expired call with unfinished words and a localized question in chat', async () => {
    vi.useFakeTimers()
    const r = callRig()
    try {
      const partial = 'Potrebujem poslať Jess…'
      r.checkpoint({ ...started, lines: [], partial })
      await vi.advanceTimersByTimeAsync(CALL_LEASE_MS + 5)
      expect(r.prompts).toHaveLength(1)
      expect(r.prompts[0]).toContain('Leave any new or unfinished request')
      expect(r.prompts[0]).toContain(partial)
      const text = 'Prerušilo nás, keď si spomenul Jess. Čo si potreboval?'
      r.c.timeline.push({ kind: 'text', id: 'question', text, done: true })
      r.c.running = false
      expect(phoneCalls(r.c)[0]).toMatchObject({ summary: text, dropped: true, lines: [{ text: partial }] })
      expect(droppedCallNotice(r.c)).toMatchObject({ id: call, text })
    } finally {
      r.pub.stop()
      vi.useRealTimers()
    }
  })
})

describe('phone publisher', () => {
  it('sends the list to a connected phone, once per change', async () => {
    const { pub, sent, wait } = setup([chat('a', [], { running: true }), chat('b', [], { needsYou: true })])
    pub.setOnline(['ph1'])
    await wait()
    const lists = sent.filter((s) => s.msg.k === 'list')
    expect(lists).toHaveLength(1)
    const msg = lists[0]!.msg as Extract<PhoneOut, { k: 'list' }>
    expect(msg.chats.map((c) => [c.id, c.workspace, c.running, c.unread ?? false])).toEqual([
      ['a', 'fernhill-site', true, false],
      ['b', 'fernhill-site', false, true]
    ])
    pub.changed()
    await wait()
    expect(sent.filter((s) => s.msg.k === 'list')).toHaveLength(1)
    pub.stop()
  })

  it('opens a chat with real approval cards and streams words as small updates', async () => {
    const items: TimelineItem[] = [
      { kind: 'user', id: 'u1', text: 'Push it' },
      {
        kind: 'approval',
        id: 'ap1',
        toolKind: 'bash',
        title: 'Run git push',
        detail: 'git push -u origin x',
        state: 'waiting'
      },
      { kind: 'text', id: 't1', text: 'Pushing', done: false }
    ]
    const c = chat('a', items)
    const { pub, sent, state, wait, calls } = setup([c])
    pub.setOnline(['ph1'])
    pub.onMessage('ph1', { k: 'open', chat: 'a' })
    await wait()
    const page = sent.find((s) => s.msg.k === 'page')!.msg as Extract<PhoneOut, { k: 'page' }>
    expect(page.items.map((i) => i.kind)).toEqual(['user', 'approval', 'text'])
    expect(page.items[1]).toMatchObject({
      kind: 'approval',
      id: 'ap1',
      title: 'Run git push',
      detail: 'git push -u origin x',
      state: 'waiting'
    })
    expect(page.head).toMatchObject({
      id: 'a',
      model: 'opus',
      effort: 'medium',
      hasDir: true
    })

    state.chats = [
      {
        ...c,
        timeline: [items[0]!, items[1]!, { kind: 'text', id: 't1', text: 'Pushing now', done: false }]
      }
    ]
    pub.changed()
    await wait()
    const delta = sent.find((s) => s.msg.k === 'delta')!.msg as Extract<PhoneOut, { k: 'delta' }>
    expect(delta.ops).toEqual([{ op: 'text', id: 't1', add: ' now' }])

    // Allow: answered once, a repeat of the same request is not run twice.
    pub.onMessage('ph1', {
      k: 'respond',
      id: 'r1',
      chat: 'a',
      request: 'ap1',
      allow: true
    })
    pub.onMessage('ph1', {
      k: 'respond',
      id: 'r1',
      chat: 'a',
      request: 'ap1',
      allow: true
    })
    pub.onMessage('ph1', {
      k: 'respond',
      id: 'r2',
      chat: 'a',
      request: 'nope',
      allow: false
    })
    await wait()
    expect(calls.filter((x) => x.startsWith('respond'))).toEqual(['respond a ap1 true', 'respond a nope false'])
    const acks = sent.filter((s) => s.msg.k === 'ack').map((s) => s.msg)
    expect(acks).toEqual([
      { k: 'ack', id: 'r1', ok: true },
      { k: 'ack', id: 'r1', ok: true },
      { k: 'ack', id: 'r2', ok: false, why: 'not-waiting' }
    ])
    pub.stop()
  })

  it('does what the phone asks, and only for chats that exist', async () => {
    const { pub, sent, calls, wait } = setup([chat('a', [], { running: true })])
    pub.setOnline(['ph1'])
    pub.onMessage('ph1', {
      k: 'prompt',
      id: 'p1',
      chat: 'a',
      text: 'also the footer',
      steer: true
    })
    pub.onMessage('ph1', {
      k: 'model',
      id: 'm1',
      chat: 'a',
      brain: 'cli',
      model: 'chatgpt/gpt-6.2-sol'
    })
    pub.onMessage('ph1', {
      k: 'model',
      id: 'm2',
      chat: 'a',
      brain: 'claude',
      model: 'bogus'
    })
    pub.onMessage('ph1', { k: 'stop', id: 's1', chat: 'a' })
    pub.onMessage('ph1', { k: 'prompt', id: 'p2', chat: 'zzz', text: 'hi' })
    pub.onMessage('ph1', { k: 'diff', chat: 'a', turn: 't1' })
    pub.onMessage('ph1', { k: 'preview', chat: 'a' })
    await wait()
    expect(calls).toEqual(['prompt a also the footer true', 'model a cli chatgpt/gpt-6.2-sol', 'stop a'])
    const out = sent.filter((s) => s.msg.k !== 'list').map((s) => s.msg)
    expect(out).toContainEqual({
      k: 'ack',
      id: 'm2',
      ok: false,
      why: 'unknown'
    })
    expect(out).toContainEqual({
      k: 'ack',
      id: 'p2',
      ok: false,
      why: 'no-chat'
    })
    expect(out).toContainEqual({
      k: 'diff',
      chat: 'a',
      turn: 't1',
      text: '+one line'
    })
    expect(out).toContainEqual({
      k: 'preview',
      chat: 'a',
      url: 'http://100.1.2.3:5173/'
    })
    pub.stop()
  })

  it('sends pictures as image items, never a path, and tells main which file each is', async () => {
    const { pub, sent, wait, images } = setup([
      chat('a', [
        { kind: 'user', id: 'u1', text: 'Draw a boat' },
        { kind: 'generated-image', id: 'g1', path: '/Users/x/.codex/generated_images/boat.png' },
        { kind: 'generated-image', id: 'g2', path: '/Users/x/notes.txt' }
      ])
    ])
    pub.setOnline(['ph1'])
    pub.onMessage('ph1', { k: 'open', chat: 'a' })
    await wait()
    const page = sent.find((s) => s.msg.k === 'page')!.msg as Extract<PhoneOut, { k: 'page' }>
    expect(page.items.map((i) => i.kind)).toEqual(['user', 'image'])
    expect(page.items[1]).toEqual({ kind: 'image', id: 'g1', name: 'boat.png' })
    expect(JSON.stringify(sent)).not.toContain('/Users/x')
    expect(images).toEqual([{ chat: 'a', item: 'g1', path: '/Users/x/.codex/generated_images/boat.png' }])
    pub.changed()
    await wait()
    expect(images).toHaveLength(1)
    pub.stop()
  })

  it('lists the folders and starts a new chat once, even when the phone asks twice', async () => {
    const { pub, sent, calls, wait } = setup([chat('a', [])])
    pub.setOnline(['ph1'])
    await wait()
    const list = sent.find((s) => s.msg.k === 'list')!.msg as Extract<PhoneOut, { k: 'list' }>
    expect(list.workspaces).toEqual([{ id: 'p1', name: 'fernhill-site' }])
    pub.onMessage('ph1', { k: 'new', id: 'n-1', workspace: 'p1', brain: 'claude', model: 'opus', text: 'Make a footer' })
    pub.onMessage('ph1', { k: 'new', id: 'n-1', workspace: 'p1', brain: 'claude', model: 'opus', text: 'Make a footer' })
    pub.onMessage('ph1', { k: 'new', id: 'n-2', brain: 'claude', model: 'bogus', text: 'x' })
    await wait()
    expect(calls.filter((c) => c.startsWith('new '))).toEqual(['new p1 claude opus Make a footer', 'new - claude bogus x'])
    const acks = sent.filter((s) => s.msg.k === 'ack').map((s) => s.msg)
    expect(acks).toEqual([
      { k: 'ack', id: 'n-1', ok: true, chat: 'n1' },
      { k: 'ack', id: 'n-1', ok: true, chat: 'n1' },
      { k: 'ack', id: 'n-2', ok: false, why: 'Tinihero on this Mac does not know that model.' }
    ])
    const lists = sent.filter((s) => s.msg.k === 'list').map((s) => (s.msg as Extract<PhoneOut, { k: 'list' }>).chats.map((c) => c.id))
    expect(lists.at(-1)).toEqual(['n1', 'a'])
    pub.stop()
  })

  it("does the chat menu (pin, rename, archive) and makes projects from the user's Mac's folders, once each", async () => {
    const { pub, sent, calls, wait } = setup([chat('a', []), chat('b', [], { running: true })])
    pub.setOnline(['ph1'])
    await wait()
    const ack = (id: string) => sent.find((s) => s.msg.k === 'ack' && s.msg.id === id)?.msg as Extract<PhoneOut, { k: 'ack' }> | undefined
    pub.onMessage('ph1', { k: 'chat-pin', id: 'm1', chat: 'a', pinned: true })
    pub.onMessage('ph1', { k: 'chat-rename', id: 'm2', chat: 'a', title: '  Bakery hours  ' })
    pub.onMessage('ph1', { k: 'chat-archive', id: 'm3', chat: 'b' })
    pub.onMessage('ph1', { k: 'chat-archive', id: 'm4', chat: 'zzz' })
    await wait()
    expect(calls.filter((c) => c.startsWith('menu'))).toEqual(['menu a {"pin":true}', 'menu a {"rename":"Bakery hours"}', 'menu b {"archive":true}'])
    expect([ack('m1')?.ok, ack('m2')?.ok, ack('m3')?.why, ack('m4')?.why]).toEqual([true, true, 'busy', 'no-chat'])

    pub.onMessage('ph1', { k: 'folders', path: '~/Developer' })
    pub.onMessage('ph1', { k: 'folders', path: '~/nope' })
    await wait()
    const lists = sent.filter((s) => s.msg.k === 'folders').map((s) => s.msg as Extract<PhoneOut, { k: 'folders' }>)
    expect(lists[0]).toEqual({ k: 'folders', path: '~/Developer', up: '', folders: [{ name: 'site', path: '~/Developer/site', git: true, project: 'p1' }, { name: 'notes', path: '~/Developer/notes', git: false }] })
    expect(lists[1]).toEqual({ k: 'folders', path: '~/nope', folders: [], why: 'That folder is not on this Mac.' })

    pub.onMessage('ph1', { k: 'project-add', id: 'pa', path: '~/Developer/notes' })
    pub.onMessage('ph1', { k: 'project-new', id: 'pn', name: 'Bakery' })
    await wait()
    pub.onMessage('ph1', { k: 'project-add', id: 'pa', path: '~/Developer/notes' })
    await wait()
    expect(calls.filter((c) => c.startsWith('add') || c.startsWith('newproj'))).toEqual(['add ~/Developer/notes', 'newproj Bakery'])
    expect(sent.filter((s) => s.msg.k === 'ack' && s.msg.id === 'pa').map((s) => (s.msg as Extract<PhoneOut, { k: 'ack' }>).workspace)).toEqual(['p2', 'p2'])
    expect(ack('pn')?.workspace).toBe('p3')
    pub.stop()
  })

  it('sends the user\'s dots, opens a dot chat with its setup cards, and does what the phone asks of a dot', async () => {
    const setupItem: TimelineItem = {
      kind: 'dot-setup',
      id: 's1',
      proposal: {
        cards: [
          { kind: 'job', role: 'Answers client emails', text: 'Read the inbox.' },
          { kind: 'ai', brain: 'claude', model: 'opus', why: 'Good at email' }
        ]
      },
      answers: { 0: 'yes' }
    }
    const dotChat = chat('dot_iris', [{ kind: 'user', id: 't1', text: '(Dot trigger: Weekdays at 8:00) Read the inbox', trigger: 'Weekdays at 8:00', at: 10 }, setupItem], { projectId: null })
    const { pub, sent, calls, wait } = setup([chat('a', [])], [dotChat])
    pub.setOnline(['ph1'])
    await wait()
    const dots = sent.find((s) => s.msg.k === 'dots')?.msg as Extract<PhoneOut, { k: 'dots' }>
    expect(dots.dots.map((d) => d.id)).toEqual(['iris'])
    // The chat list never has a dot's chat; the phone still opens it like a chat.
    const list = sent.find((s) => s.msg.k === 'list')?.msg as Extract<PhoneOut, { k: 'list' }>
    expect(list.chats.map((c) => c.id)).toEqual(['a'])
    pub.onMessage('ph1', { k: 'open', chat: 'dot_iris' })
    await wait()
    const page = sent.find((s) => s.msg.k === 'page')?.msg as Extract<PhoneOut, { k: 'page' }>
    // The trigger turn is a quiet line, never the words the AI was told; the cards are lettered questions.
    expect(page.items[0]).toEqual({ kind: 'marker', id: 't1', label: 'Weekdays at 8:00' })
    const cards = page.items[1] as Extract<(typeof page.items)[number], { kind: 'setup' }>
    expect(cards.kind).toBe('setup')
    expect(cards.current).toBe(1)
    expect(cards.cards[0]!.answered).toBe('Job saved · Answers client emails')
    expect(cards.cards[1]!.title).toBe('Which AI should Iris run on?')
    // "Choose another AI" stays on the Mac.
    expect(cards.cards[1]!.options).toEqual(['Claude Opus 5.6', 'Not now'])

    pub.onMessage('ph1', { k: 'pick', id: 'r1', chat: 'dot_iris', item: 's1', card: 1, option: 0 })
    pub.onMessage('ph1', { k: 'pick', id: 'r2', chat: 'dot_iris', item: 's1', card: 9, text: 'Something cheaper' })
    pub.onMessage('ph1', { k: 'change', id: 'r3', chat: 'dot_iris', request: 'ap1', text: 'Shorter please' })
    pub.onMessage('ph1', { k: 'access', id: 'r4', chat: 'a', access: 'full' })
    pub.onMessage('ph1', { k: 'dot-say', id: 'r5', dot: 'iris', text: 'Hi' })
    pub.onMessage('ph1', { k: 'dot-say', id: 'r6', dot: 'pip', text: 'Hi' })
    pub.onMessage('ph1', { k: 'note', id: 'r7', dot: 'iris', file: 'instructions.md', text: 'Answer every email' })
    pub.onMessage('ph1', { k: 'notes', dot: 'iris' })
    pub.onMessage('ph1', { k: 'dot-look', id: 'r8', dot: 'iris', look: { color: 'amber', shape: 'triangle', extra: 'glasses+bowtie' }, name: 'Penny' })
    pub.onMessage('ph1', { k: 'dot-look', id: 'r8', dot: 'iris', look: { color: 'amber', shape: 'triangle', extra: 'glasses+bowtie' }, name: 'Penny' })
    pub.onMessage('ph1', { k: 'dot-new', id: 'n9', name: 'Penny', look: { color: 'teal', shape: 'cloud' } })
    pub.onMessage('ph1', { k: 'dot-new', id: 'n9', name: 'Penny', look: { color: 'teal', shape: 'cloud' } })
    pub.onMessage('ph1', { k: 'dot-look', id: 'r9', dot: 'pip', look: { color: 'teal', shape: 'circle' } })
    pub.onMessage('ph1', { k: 'dot-pin', id: 'p1', dot: 'iris', pinned: true })
    pub.onMessage('ph1', { k: 'dot-pin', id: 'p1', dot: 'iris', pinned: true })
    pub.onMessage('ph1', { k: 'dot-pin', id: 'p2', dot: 'pip', pinned: false })
    await wait()
    expect(calls).toEqual([
      'pick dot_iris s1 1 {"option":0}',
      'pick dot_iris s1 9 {"text":"Something cheaper"}',
      'change dot_iris ap1 Shorter please',
      'access a full',
      'say iris Hi',
      'note iris instructions.md Answer every email',
      'look iris {"color":"amber","shape":"triangle","extra":"glasses+bowtie"} Penny',
      'newdot Penny cloud',
      'pin iris true'
    ])
    const acks = sent.filter((s) => s.msg.k === 'ack').map((s) => s.msg as Extract<PhoneOut, { k: 'ack' }>)
    const ack = (id: string) => acks.find((a) => a.id === id)
    expect(ack('r1')?.ok).toBe(true)
    expect(ack('r2')).toMatchObject({ ok: false, why: 'That card is already answered.' })
    expect(ack('r3')?.ok).toBe(true)
    expect(ack('r4')?.ok).toBe(true)
    expect(ack('r5')?.ok).toBe(true)
    expect(ack('r6')).toMatchObject({ ok: false, why: 'gone' })
    expect(ack('r7')?.ok).toBe(true)
    expect(acks.filter((a) => a.id === 'r8').every((a) => a.ok)).toBe(true)
    expect(ack('r9')).toMatchObject({ ok: false, why: 'gone' })
    // A pin: done once (a repeat is not a second change), a gone dot says why.
    expect(acks.filter((a) => a.id === 'p1').every((a) => a.ok)).toBe(true)
    expect(ack('p2')).toMatchObject({ ok: false, why: 'gone' })
    // Made once (the repeat while it was being made is not a second dot); a later repeat gets the same dot back.
    expect(acks.filter((a) => a.id === 'n9').map((a) => a.dot)).toEqual(['penny'])
    pub.onMessage('ph1', { k: 'dot-new', id: 'n9', name: 'Penny', look: { color: 'teal', shape: 'cloud' } })
    await wait()
    expect(sent.filter((s) => s.msg.k === 'ack' && s.msg.id === 'n9').map((s) => (s.msg as { dot?: string }).dot)).toEqual(['penny', 'penny'])
    expect(calls.filter((c) => c.startsWith('newdot'))).toHaveLength(1)
    const notes = sent.filter((s) => s.msg.k === 'notes').map((s) => s.msg as Extract<PhoneOut, { k: 'notes' }>)
    expect(notes.map((n) => n.notes[0]!.text).sort()).toEqual(['Answer emails', 'Answer every email'])
    pub.stop()
  })
})
