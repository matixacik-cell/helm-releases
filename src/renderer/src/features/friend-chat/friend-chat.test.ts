/**
 * Shared chats in the window, without a window: what of a chat travels (and what never does),
 * how a watcher's copy follows a running chat through pages and small updates, and the owner's
 * side end to end against the watcher's store through a fake sealed line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { isFriendMsg, PAGE_MAX_ITEMS, type FriendLink, type FriendMsg, type MessageAuthor, type WireItem } from '@shared/together-chats'
import { applyEvent } from '../../lib/timeline'
import type { Chat, TimelineItem } from '../../types'
import { setFriendChatsApi } from './api'
import { applyOps, chatInfo, diffTimeline, pageStart, projectTimeline, toTimelineItem, watchedChat } from './project'
import { projectsOfShared, sharedOfRow } from './people'
import { Publisher, type PublisherHost } from './publisher'
import { friendChatsState, handleFriendEvent, listKey, loadEarlier, openFriendChat, resetFriendChats, typeToFriend } from './store'

const W = '/Users/parker/Helm/Projects/rescue-animals'
const PARKER: MessageAuthor = { id: 'u-parker', name: 'Parker' }

function chat(over: Partial<Chat> = {}): Chat {
  return { id: 'c1', projectId: 'p1', title: 'Fix the cat page', brain: 'claude', access: 'full', timeline: [], running: false, needsYou: false, createdAt: 1, updatedAt: 2, ...over }
}

type EventBody = EngineEvent extends infer E ? (E extends EngineEvent ? Omit<E, 'chatId'> : never) : never
const ev = (c: Chat, e: EventBody): Chat => applyEvent(c, { ...e, chatId: c.id } as EngineEvent, 1000)

describe('what a friend gets of a chat', () => {
  it('names instead of paths, no local cards, no hidden text, and the same masking the screen has', () => {
    const timeline: TimelineItem[] = [
      { kind: 'user', id: 'u1', text: 'look at this', at: 5, attachments: ['/Users/parker/Desktop/secret plans/shot.png'], mark: { kind: 'claude', uuid: 'x' } as never, epoch: 3 },
      { kind: 'text', id: 't1', text: 'Done.', done: true, raw: 'Done.<goal-verdict>met</goal-verdict>' },
      {
        kind: 'tools',
        id: 'g1',
        steps: [
          { id: 's1', kind: 'write', title: 'Wrote .env', status: 'ok', code: { file: '.env', adds: 2, dels: 0, secret: true } },
          { id: 's2', kind: 'bash', title: 'Ran a command', detail: 'x'.repeat(9000), status: 'ok' }
        ]
      },
      { kind: 'approval', id: 'a1', toolKind: 'bash', title: 'Run npm install', state: 'waiting' },
      { kind: 'approval', id: 'a2', toolKind: 'bash', title: 'Run rm', state: 'denied' },
      { kind: 'screen', id: 'sc1', shot: { id: 'shot-1' } as never },
      { kind: 'roblox-shot', id: 'r1', path: '/Users/parker/Library/shots/1.png', at: 1 },
      { kind: 'plan', id: 'pl1', text: '1. Do it', state: 'open' },
      { kind: 'changes', id: 'turn1', saved: true, files: [{ path: 'app/page.tsx', name: 'page.tsx', status: 'modified', adds: 3, dels: 1 }] }
    ]
    const wire = projectTimeline(chat({ timeline }))
    const text = JSON.stringify(wire)
    expect(wire.map((w) => w.kind)).toEqual(['user', 'text', 'tools', 'marker', 'text', 'changes'])
    expect(wire[0]).toEqual({ kind: 'user', id: 'u1', text: 'look at this', at: 5, attachments: ['shot.png'] })
    expect(text).not.toContain('secret plans')
    expect(text).not.toContain('/Users/parker')
    expect(text).not.toContain('goal-verdict')
    // A secret file's step keeps its name and counts; its lines never were in the window to begin with.
    expect(wire[2]).toMatchObject({ steps: [{ code: { file: '.env', secret: true } }, { detail: `${'x'.repeat(4000)}…` }] })
    expect((wire[2] as Extract<WireItem, { kind: 'tools' }>).steps[0]!.code!.hunks).toBeUndefined()
    expect(wire[3]).toEqual({ kind: 'marker', id: 'a1', label: 'Waiting for an OK: Run npm install' })
    // Everything that travels passes main's own check of the wire format.
    expect(isFriendMsg({ k: 'page', chat: 'c1', head: { id: 'c1' }, from: 0, total: wire.length, items: wire, rev: 1, tail: true })).toBe(true)
  })

  it('only what comes after a /clear travels', () => {
    const timeline: TimelineItem[] = [
      { kind: 'user', id: 'u1', text: 'old talk' },
      { kind: 'marker', id: 'm1', label: 'Started a fresh conversation.' },
      { kind: 'user', id: 'u2', text: 'new talk' }
    ]
    expect(projectTimeline(chat({ timeline, hiddenThrough: 'm1' })).map((w) => w.id)).toEqual(['u2'])
  })

  it('the list row is a title and its state, nothing of the conversation', () => {
    const c = chat({ running: true, pinned: true, timeline: [{ kind: 'user', id: 'u1', text: 'the secret recipe' }] })
    expect(chatInfo({ ...c, updatedAt: 1_700_000_123_456 })).toEqual({ id: 'c1', title: 'Fix the cat page', running: true, pinned: true, createdAt: 1, updatedAt: 1_700_000_100_000 })
  })

  it('a page never grows past its size, and always holds at least one item', () => {
    const big: WireItem[] = Array.from({ length: 300 }, (_, i) => ({ kind: 'text', id: `t${i}`, text: 'y'.repeat(4000), done: true }))
    const start = pageStart(big, big.length)
    expect(big.length - start).toBeLessThanOrEqual(PAGE_MAX_ITEMS)
    expect(JSON.stringify(big.slice(start)).length).toBeLessThan(140_000)
    expect(pageStart([{ kind: 'text', id: 'huge', text: 'z'.repeat(900_000), done: true }], 1)).toBe(0)
    expect(pageStart(big, 0)).toBe(0)
  })
})

describe('following a running chat', () => {
  const follow = (steps: ((c: Chat) => Chat)[]) => {
    let c = chat({ timeline: [{ kind: 'user', id: 'u1', text: 'go' }], running: true })
    let prev = projectTimeline(c)
    let view = { from: 0, items: prev.map((w) => toTimelineItem(w, PARKER, 'u-morgan')) }
    const sizes: number[] = []
    for (const step of steps) {
      c = step(c)
      const next = projectTimeline(c)
      const ops = diffTimeline(prev, next)
      sizes.push(JSON.stringify(ops).length)
      const applied = applyOps(view, ops, next.length, PARKER, 'u-morgan')
      expect(applied).not.toBeNull()
      view = applied!
      prev = next
      expect(view.items).toEqual(next.map((w) => toTimelineItem(w, PARKER, 'u-morgan')))
    }
    return { sizes, view, chat: c }
  }

  it('streamed text travels as just the new characters; steps as just the new or changed step', () => {
    const long = 'word '.repeat(4000)
    const { sizes, view } = follow([
      (c) => ev(c, { type: 'text-delta', messageId: 'm1', text: long }),
      (c) => ev(c, { type: 'text-delta', messageId: 'm1', text: ' and more' }),
      (c) => ev(c, { type: 'message-done', messageId: 'm1', text: `${long} and more` }),
      (c) => ev(c, { type: 'tool-start', id: 's1', kind: 'bash', title: 'Ran npm test', detail: 'npm test' }),
      (c) => ev(c, { type: 'tool-start', id: 's2', kind: 'edit', title: 'Edited page.tsx', code: { file: 'page.tsx', adds: 1, dels: 0, hunks: [{ lines: [{ kind: 'add', text: 'x'.repeat(3000) }] }] } }),
      (c) => ev(c, { type: 'tool-end', id: 's1', ok: true, summary: 'passed' }),
      (c) => ev(c, { type: 'tool-end', id: 's2', ok: true }),
      (c) => ev(c, { type: 'text-delta', messageId: 'm2', text: 'All green.' }),
      (c) => ev(c, { type: 'turn-done', reason: 'complete' })
    ])
    expect(sizes[0]).toBeGreaterThan(long.length)
    // The second token batch does not resend the 20 KB before it.
    expect(sizes[1]).toBeLessThan(120)
    expect(sizes[2]).toBeLessThan(120)
    // Finishing the first step resends both steps (the second follows it) but nothing else.
    expect(sizes[6]).toBeLessThan(sizes[4]! + 400)
    expect(view.items.at(-1)!.kind === 'worked' || view.items.some((i) => i.kind === 'text' && i.text === 'All green.')).toBe(true)
  })

  it('an edit and resend (items cut away) and a note slipped in mid-answer are followed too', () => {
    follow([
      (c) => ev(c, { type: 'text-delta', messageId: 'm1', text: 'Hello' }),
      (c) => ({ ...c, timeline: [...c.timeline.slice(0, 1), { kind: 'together-note', id: 'n1', text: 'Morgan changed x' }, ...c.timeline.slice(1)] }),
      (c) => ev(c, { type: 'text-delta', messageId: 'm1', text: ' there' }),
      (c) => ({ ...c, timeline: c.timeline.slice(0, 1) }),
      (c) => ({ ...c, timeline: [] })
    ])
  })

  it('an update that reaches back before what this copy holds, or leaves a gap, is refused (the chat is asked for again)', () => {
    const items = [{ kind: 'text' as const, id: 't9', text: 'tail', done: true }]
    expect(applyOps({ from: 5, items }, [{ op: 'splice', at: 2, items: [] }], 2, PARKER, 'u-morgan')).toBeNull()
    expect(applyOps({ from: 5, items }, [{ op: 'text', id: 'nope', add: 'x' }], 6, PARKER, 'u-morgan')).toBeNull()
    expect(applyOps({ from: 5, items }, [{ op: 'text', id: 't9', add: 'x' }], 9, PARKER, 'u-morgan')).toBeNull()
    expect(applyOps({ from: 5, items }, [{ op: 'text', id: 't9', add: '!' }], 6, PARKER, 'u-morgan')).toEqual({ from: 5, items: [{ kind: 'text', id: 't9', text: 'tail!', done: true }] })
  })

  it('names: the owner on their messages, nobody on mine, a third friend by name', () => {
    const own = toTimelineItem({ kind: 'user', id: 'u1', text: 'hi' }, PARKER, 'u-morgan')
    const mine = toTimelineItem({ kind: 'user', id: 'u2', text: 'hi', from: { id: 'u-morgan', name: 'Morgan' } }, PARKER, 'u-morgan')
    const third = toTimelineItem({ kind: 'user', id: 'u3', text: 'hi', from: { id: 'u-zoe', name: 'Zoe' } }, PARKER, 'u-morgan')
    expect(own).toMatchObject({ from: PARKER })
    expect('from' in mine).toBe(false)
    expect(third).toMatchObject({ from: { id: 'u-zoe', name: 'Zoe' } })
    // A friend's chat never collides with one of mine, and never claims a save point of this Mac.
    expect(watchedChat({ friend: 'u-parker', head: { id: 'c1', title: 't', brain: 'claude', access: 'full', running: false, createdAt: 1, updatedAt: 2 }, items: [] })).toMatchObject({ id: 'friend:u-parker:c1', projectId: null })
    expect(toTimelineItem({ kind: 'changes', id: 'x', files: [] }, PARKER, 'u-morgan')).toMatchObject({ saved: false })
  })
})

describe('owner and watcher, through a line', () => {
  const ready: FriendLink = { workspace: W, id: 'u-morgan', name: 'Morgan', online: true, state: 'ready' }
  let chats: Chat[]
  let canType: boolean
  let prompts: { chat: string; text: string; steer: boolean; from: MessageAuthor }[]
  let toMorgan: FriendMsg[]
  let fromMorgan: FriendMsg[]
  let pub: Publisher
  /** Drop what the owner sends (a lossy room). */
  let lose: (m: FriendMsg) => boolean

  beforeEach(() => {
    vi.useFakeTimers()
    chats = [chat({ timeline: Array.from({ length: 200 }, (_, i) => ({ kind: 'text' as const, id: `t${i}`, text: `line ${i} ${'pad '.repeat(500)}`, done: true })) }), chat({ id: 'c2', title: 'Second' })]
    canType = true
    prompts = []
    toMorgan = []
    fromMorgan = []
    lose = () => false
    const host: PublisherHost = {
      // Parker's Helm -> Morgan's window.
      send: async (workspace, to, msg) => {
        expect(workspace).toBe(W)
        expect(to).toBe('u-morgan')
        toMorgan.push(msg)
        if (!lose(msg)) handleFriendEvent({ type: 'msg', workspace: W, from: 'u-parker', msg: JSON.parse(JSON.stringify(msg)) as FriendMsg })
        return { ok: true }
      },
      chatsIn: (workspace) => (workspace === W ? chats : []),
      canType: () => canType,
      modelOf: () => 'opus',
      prompt: (c, text, steer, from) => prompts.push({ chat: c.id, text, steer, from })
    }
    pub = new Publisher(host)
    pub.setLinks([ready])
    // Morgan's window -> Parker's Helm.
    setFriendChatsApi({
      links: async () => [],
      friends: async () => [],
      send: async ({ workspace, to, msg }) => {
        expect(to).toBe('u-parker')
        fromMorgan.push(msg)
        pub.onMessage(workspace, 'u-morgan', JSON.parse(JSON.stringify(msg)) as FriendMsg)
        return { ok: true }
      },
      onEvent: () => () => undefined
    })
    resetFriendChats({ me: 'u-morgan', links: [{ workspace: W, id: 'u-parker', name: 'Parker', online: true, state: 'ready' }] })
  })
  afterEach(() => {
    pub.stop()
    setFriendChatsApi(null)
    resetFriendChats()
    vi.useRealTimers()
  })
  const tick = (ms = 600) => vi.advanceTimersByTimeAsync(ms)
  const view = () => friendChatsState().view!

  it('the list arrives, follows changes, and only holds this workspace', async () => {
    await tick()
    expect(friendChatsState().lists[listKey(W, 'u-parker')]!.chats.map((c) => c.title)).toEqual(['Fix the cat page', 'Second'])
    chats = [...chats, chat({ id: 'c3', title: 'Third' })]
    pub.changed()
    await tick()
    expect(friendChatsState().lists[listKey(W, 'u-parker')]!.chats.map((c) => c.id)).toEqual(['c1', 'c2', 'c3'])
    // Nothing changed: nothing is sent again.
    const n = toMorgan.length
    pub.changed()
    await tick()
    expect(toMorgan.length).toBe(n)
    canType = false
    pub.changed()
    await tick()
    expect(friendChatsState().lists[listKey(W, 'u-parker')]!.canType).toBe(false)
  })

  it('opening a long chat brings its newest page; earlier pages come when asked; then it follows live', async () => {
    openFriendChat({ workspace: W, friend: 'u-parker', chat: 'c1' })
    await tick()
    expect(view().status).toBe('live')
    expect(view().total).toBe(200)
    expect(view().items.length).toBeLessThan(200)
    expect(view().items.at(-1)).toMatchObject({ id: 't199' })
    const first = view().from
    expect(first).toBeGreaterThan(0)
    loadEarlier()
    await tick()
    expect(view().from).toBeLessThan(first)
    expect(view().items[0]).toMatchObject({ id: `t${view().from}` })
    expect(view().items.length).toBe(200 - view().from)
    // Parker's AI writes: Morgan's copy follows without getting the chat again.
    const pages = toMorgan.filter((m) => m.k === 'page').length
    chats = [ev({ ...chats[0]!, running: true }, { type: 'text-delta', messageId: 'live', text: 'Working on it' }), chats[1]!]
    pub.changed()
    await tick()
    chats = [ev(chats[0]!, { type: 'text-delta', messageId: 'live', text: ' now.' }), chats[1]!]
    pub.changed()
    await tick()
    expect(view().items.at(-1)).toMatchObject({ kind: 'text', text: 'Working on it now.' })
    expect(view().head).toMatchObject({ running: true, model: 'opus' })
    expect(toMorgan.filter((m) => m.k === 'page').length).toBe(pages)
    expect(toMorgan.filter((m) => m.k === 'delta').length).toBe(2)
  })

  it('a lost update is noticed and the chat is fetched again', async () => {
    openFriendChat({ workspace: W, friend: 'u-parker', chat: 'c2' })
    await tick()
    expect(view().status).toBe('live')
    lose = (m) => m.k === 'delta'
    chats = [chats[0]!, ev({ ...chats[1]!, running: true }, { type: 'text-delta', messageId: 'a', text: 'one' })]
    pub.changed()
    await tick()
    expect(view().items).toEqual([])
    lose = () => false
    chats = [chats[0]!, ev(chats[1]!, { type: 'text-delta', messageId: 'a', text: ' two' })]
    pub.changed()
    await tick()
    await tick()
    expect(view().items.at(-1)).toMatchObject({ kind: 'text', text: 'one two' })
  })

  it('the last update of a turn is lost, or the owner forgets who watches: the keep-alive brings the chat back', async () => {
    openFriendChat({ workspace: W, friend: 'u-parker', chat: 'c2' })
    await tick()
    lose = (m) => m.k === 'delta'
    chats = [chats[0]!, ev(chats[1]!, { type: 'text-delta', messageId: 'a', text: 'the final words' })]
    pub.changed()
    await tick()
    lose = () => false
    // Nothing else happens in the chat, so no later update shows the gap.
    expect(view().items).toEqual([])
    await tick(11_000)
    expect(view().items.at(-1)).toMatchObject({ kind: 'text', text: 'the final words' })
    // Up to date: the next keep-alives cost one tiny message each and no answer.
    const n = toMorgan.length
    await tick(21_000)
    expect(toMorgan.length).toBe(n)
    // The owner's window restarts: a new publisher that knows no watcher.
    pub.stop()
    pub = new Publisher({ send: async (_w, _to, msg) => (toMorgan.push(msg), handleFriendEvent({ type: 'msg', workspace: W, from: 'u-parker', msg }), { ok: true }), chatsIn: () => chats, canType: () => true, modelOf: () => 'opus', prompt: () => undefined })
    pub.setLinks([ready])
    chats = [chats[0]!, ev(chats[1]!, { type: 'text-delta', messageId: 'a', text: ' and more' })]
    pub.changed()
    await tick(11_000)
    expect(view().items.at(-1)).toMatchObject({ kind: 'text', text: 'the final words and more' })
    chats = [chats[0]!, ev(chats[1]!, { type: 'text-delta', messageId: 'a', text: '!' })]
    pub.changed()
    await tick()
    expect(view().items.at(-1)).toMatchObject({ kind: 'text', text: 'the final words and more!' })
  })

  it('typing runs once on the owner, even when the answer is lost and it is sent again', async () => {
    openFriendChat({ workspace: W, friend: 'u-parker', chat: 'c2' })
    await tick()
    lose = (m) => m.k === 'ack'
    typeToFriend('add a footer', false)
    await tick(6000)
    expect(fromMorgan.filter((m) => m.k === 'prompt').length).toBe(2)
    expect(prompts).toEqual([{ chat: 'c2', text: 'add a footer', steer: false, from: { id: 'u-morgan', name: 'Morgan' } }])
    expect(view().pending).toMatchObject([{ state: 'sending' }])
    lose = () => false
    await tick(6000)
    expect(prompts).toHaveLength(1)
    expect(view().pending).toEqual([])
  })

  it('typing is refused with a plain reason when the owner turned it off, and for a chat outside the workspace', async () => {
    openFriendChat({ workspace: W, friend: 'u-parker', chat: 'c2' })
    await tick()
    canType = false
    typeToFriend('add a footer', true)
    await tick()
    expect(prompts).toEqual([])
    expect(view().pending[0]).toMatchObject({ state: 'failed', why: 'Parker turned off typing into their chats.' })
    canType = true
    pub.onMessage(W, 'u-morgan', { k: 'prompt', id: 'x1', chat: 'a-private-chat', text: 'hello' })
    pub.onMessage('/Users/parker/private', 'u-morgan', { k: 'prompt', id: 'x2', chat: 'c2', text: 'hello' })
    pub.onMessage('/Users/parker/private', 'u-morgan', { k: 'open', chat: 'c2' })
    await tick()
    expect(prompts).toEqual([])
    expect(toMorgan.at(-1)).toEqual({ k: 'ack', id: 'x1', ok: false, why: 'no-chat' })
  })

  it('a chat that is deleted while watched says so; a friend who is not ready gets nothing', async () => {
    openFriendChat({ workspace: W, friend: 'u-parker', chat: 'c2' })
    await tick()
    chats = [chats[0]!]
    pub.changed()
    await tick()
    expect(view().status).toBe('gone')
    const n = toMorgan.length
    pub.setLinks([{ ...ready, state: 'connecting' }])
    pub.onMessage(W, 'u-morgan', { k: 'ask' })
    pub.onMessage(W, 'u-morgan', { k: 'open', chat: 'c1' })
    chats = [chat({ title: 'Renamed' })]
    pub.changed()
    await tick()
    expect(toMorgan.length).toBe(n)
  })
})

describe('only the shared workspace itself', () => {
  const W = '/Users/you/Projects/shared'
  const shared = { workspace: W } as unknown as import('@shared/together').SharedProject
  const proj = (id: string, path: string) => ({ id, name: id, path }) as unknown as import('../../types').Project
  const projects = [proj('shared', W), proj('inside', `${W}/SignalProMax test copy`), proj('other', '/Users/you/Projects/KKTKOVIA')]

  it('a workspace inside the shared folder is not shared: no friend rows, its chats never go out', () => {
    expect(projectsOfShared(projects, W).map((p) => p.id)).toEqual(['shared'])
    expect(sharedOfRow([shared], projects, projects[0]!)).toBe(shared)
    expect(sharedOfRow([shared], projects, projects[1]!)).toBeNull()
    expect(sharedOfRow([shared], projects, projects[2]!)).toBeNull()
  })

  it('a friend typing into (or opening) a chat of that inside workspace by its id is refused: nothing runs', async () => {
    const sent: FriendMsg[] = []
    const ran: string[] = []
    const byProject: Record<string, Chat[]> = { shared: [{ id: 'c-shared' } as Chat], inside: [{ id: 'c-private', title: 'private' } as Chat] }
    const pub = new Publisher({
      send: async (_w, _to, msg) => (sent.push(msg), { ok: true }),
      chatsIn: (w) => projectsOfShared(projects, w).flatMap((p) => byProject[p.id] ?? []),
      canType: () => true,
      modelOf: () => 'opus',
      prompt: (chat) => void ran.push(chat.id)
    })
    pub.setLinks([{ workspace: W, id: 'u-parker', name: 'Parker', online: true, state: 'ready' }])
    pub.onMessage(W, 'u-parker', { k: 'prompt', id: 'p1', chat: 'c-private', text: 'fuck off' })
    pub.onMessage(W, 'u-parker', { k: 'open', chat: 'c-private' })
    await Promise.resolve()
    expect(ran).toEqual([])
    expect(sent).toContainEqual({ k: 'ack', id: 'p1', ok: false, why: 'no-chat' })
    expect(sent).toContainEqual({ k: 'gone', chat: 'c-private' })
    pub.stop()
  })
})
