/** Dots talking to each other and group chats. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOTS_IPC, DOT_GROUP_UNDO_MS, dotChatId, type DotTurn } from '@shared/dots'
import { DOT_HOPS_MAX, DotService } from './service'
import { DotTools } from './tools'
import { dotNote } from './note'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'helm-dot-groups-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function service(now = () => 1_000_000) {
  const pushed: [string, unknown][] = []
  const s = new DotService({
    dataDir: join(dir, 'userData'),
    root: () => join(dir, 'Helm', 'Dots'),
    push: (c, p) => pushed.push([c, p]),
    automations: () => null,
    connectorNames: async () => [],
    watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' },
    now,
    startTimeoutMs: 200
  })
  const turns = () => pushed.filter(([c]) => c === DOTS_IPC.turn).map(([, t]) => t as DotTurn)
  return { s, pushed, turns }
}
const look = { color: 'red', shape: 'circle' } as const

describe('dots message each other', () => {
  it('a message is a turn in the other dot’s chat, says who sent it, and never waits for the reply', async () => {
    const { s, turns } = service()
    const ceo = s.create({ name: 'CEO', look })
    const out = s.create({ name: 'Harbor Research', look })
    s.message(ceo.id, out.id, 'Find me 20 dentists in Austin.')
    await vi.waitFor(() => expect(turns()).toHaveLength(1))
    const t = turns()[0]!
    expect(t.chatId).toBe(dotChatId(out.id))
    expect(t.from).toBe(ceo.id)
    expect(t.said).toBe('Find me 20 dentists in Austin.')
    expect(t.text).toContain('(Message from CEO, another of the user’s Heroes:)')
    expect(t.label).toBe('Message from CEO')
    // Not the user's correction: never saved as one of the user's preferences.
    s.onTurnStart(t.chatId, t.text)
  })

  it('makes a group once for the same members, keeps it across restarts, drops a deleted member', async () => {
    const { s } = service()
    const a = s.create({ name: 'CEO', look })
    const b = s.create({ name: 'Harbor Research', look })
    const c = s.create({ name: 'Designer', look })
    const g = s.createGroup([a.id, b.id])
    expect(g.name).toBe('CEO + Harbor Research')
    expect(s.createGroup([b.id, a.id]).id).toBe(g.id)
    expect(() => s.createGroup([a.id])).toThrow(/two/)
    const g3 = s.createGroup([a.id, b.id, c.id], 'Launch team')
    expect(service().s.state().groups?.map((x) => x.name)).toEqual(['CEO + Harbor Research', 'Launch team'])
    await s.remove(c.id)
    expect(s.groups().find((x) => x.id === g3.id)?.members).toEqual([a.id, b.id])
  })

  it('keeps pins across restarts and restores the same group without touching member dots', () => {
    const { s } = service()
    const a = s.create({ name: 'CEO', look })
    const b = s.create({ name: 'Designer', look })
    const c = s.create({ name: 'Writer', look })
    const group = s.createGroup([a.id, b.id])
    const other = s.createGroup([b.id, c.id])
    expect(s.groupAction(group.id, 'pin')).toBe(true)
    expect(service().s.groups().find((g) => g.id === group.id)?.pinned).toBe(true)
    expect(s.groupAction(group.id, 'delete')).toBe(true)
    expect(service().s.groups()).toEqual([other])
    expect(s.state().dots.map((d) => d.id)).toEqual([a.id, b.id, c.id])
    expect(() => s.groupSay(group.id, 'you', 'Still there?')).toThrow('That group is gone.')
    expect(s.groupAction(group.id, 'undo')).toBe(true)
    expect(s.groups()).toEqual([{ ...group, pinned: true }, other])
    expect(s.groupAction(group.id, 'unpin')).toBe(true)
    expect(service().s.groups()[0]?.pinned).toBe(false)
  })

  it('expires undo and gives a new thread to a new group with those members', () => {
    let now = 1_000_000
    const { s } = service(() => now)
    const a = s.create({ name: 'CEO', look })
    const b = s.create({ name: 'Designer', look })
    const group = s.createGroup([a.id, b.id])
    expect(s.groupAction(group.id, 'delete')).toBe(true)
    now += DOT_GROUP_UNDO_MS
    expect(s.groupAction(group.id, 'undo')).toBe(false)
    expect(s.groupAction(group.id, 'delete')).toBe(false)
    expect(s.createGroup([a.id, b.id]).id).not.toBe(group.id)
  })

  it('a group message reaches every other member at once, in parallel', async () => {
    const { s, turns } = service()
    const a = s.create({ name: 'CEO', look })
    const b = s.create({ name: 'Harbor Research', look })
    const c = s.create({ name: 'Designer', look })
    const g = s.createGroup([a.id, b.id, c.id])
    s.groupSay(g.id, 'you', 'Plan the launch.')
    // Both turns go out before either member has started or finished anything.
    await vi.waitFor(() => expect(turns()).toHaveLength(3))
    expect(turns().map((t) => t.chatId).sort()).toEqual([a.id, b.id, c.id].map(dotChatId).sort())
    expect(turns().every((t) => t.group === g.id && t.from === 'you' && t.said === 'Plan the launch.')).toBe(true)
    const first = turns()[0]!.delivery
    expect(first?.id).toBeTruthy()
    expect(turns().map((t) => t.delivery)).toEqual([first, first, first])
    expect(turns()[0]!.text).toContain('(Group message in the group "CEO + Harbor Research + Designer"')
    // A member's own post goes to the others only.
    s.groupSay(g.id, a.id, 'I will write the copy.')
    await vi.waitFor(() => expect(turns()).toHaveLength(5))
    expect(turns().slice(3).map((t) => t.chatId).sort()).toEqual([b.id, c.id].map(dotChatId).sort())
    expect(turns()[3]!.delivery?.id).not.toBe(first?.id)
    expect(turns()[3]!.delivery).toEqual(turns()[4]!.delivery)
  })

  it('two dots writing to each other never wait on each other', async () => {
    const { s, turns } = service()
    const a = s.create({ name: 'CEO', look })
    const b = s.create({ name: 'Harbor Research', look })
    // CEO's turn is running when it messages Harbor, and Harbor answers CEO while CEO still runs.
    s.onTurnStart(dotChatId(a.id), 'hi')
    s.message(a.id, b.id, 'Are you there?')
    await vi.waitFor(() => expect(turns()).toHaveLength(1))
    s.onTurnStart(dotChatId(b.id), turns()[0]!.text)
    s.message(b.id, a.id, 'Yes.')
    // Harbor's reply waits only for CEO's own turn to end, never the other way round.
    s.record({ type: 'turn-done', chatId: dotChatId(a.id), reason: 'complete' } as never)
    await vi.waitFor(() => expect(turns()).toHaveLength(2))
    expect(turns()[1]!.chatId).toBe(dotChatId(a.id))
  })
})

describe('the dot_message and dot_group tools', () => {
  function tools() {
    const ctx = service()
    const t = new DotTools({
      service: () => ctx.s, computers: () => null, resolve: async () => [], env: () => ({}),
      ask: async () => true, emit: () => undefined
    })
    return { ...ctx, t }
  }

  it('dot_message finds the other dot by name; a wrong name lists the real ones', async () => {
    const { s, t, turns } = tools()
    const a = s.create({ name: 'CEO', look })
    const b = s.create({ name: 'Harbor Research', look })
    t.start(dotChatId(a.id))
    const r = await t.extra(dotChatId(a.id), 'dot_message', { to: 'harbor research', text: 'hi' })
    expect(r).toMatchObject({ sent: true, to: 'Harbor Research' })
    await vi.waitFor(() => expect(turns()[0]?.chatId).toBe(dotChatId(b.id)))
    await expect(t.extra(dotChatId(a.id), 'dot_message', { to: 'Sales', text: 'hi' })).rejects.toThrow(/Harbor Research/)
    await expect(t.extra(dotChatId(a.id), 'dot_message', { to: 'CEO', text: 'hi' })).rejects.toThrow(/No other Hero/)
  })

  it('dot_group makes the group with the caller in it and posts to every other member', async () => {
    const { s, t, turns } = tools()
    const a = s.create({ name: 'CEO', look })
    const b = s.create({ name: 'Harbor Research', look })
    t.start(dotChatId(a.id))
    s.onTurnStart(dotChatId(a.id), 'start a group with harbor research')
    const r = await t.extra(dotChatId(a.id), 'dot_group', { members: ['Harbor Research'], text: 'Welcome to the group.' })
    expect(r).toMatchObject({ group: 'CEO + Harbor Research', members: ['CEO', 'Harbor Research'], sent: true })
    await vi.waitFor(() => expect(turns()).toHaveLength(1))
    expect(turns()[0]).toMatchObject({ chatId: dotChatId(b.id), from: a.id, group: s.groups()[0]!.id })
  })

  it('a dot hears about its owner’s other dots and the two tools', () => {
    const { s } = service()
    const a = s.create({ name: 'CEO', look })
    s.create({ name: 'Harbor Research', look })
    const note = s.launch(dotChatId(a.id))?.note ?? ''
    expect(note).toContain('Your owner\'s other Heroes: Harbor Research.')
    expect(note).toContain('dot_message')
    // A lone dot is not told to message dots it does not have, but it can always set up a team.
    const alone = dotNote(a, { job: '', notes: [], schedules: [], brain: 'claude' })
    expect(alone).not.toContain('dot_message')
    expect(alone).toContain('dot_create (name, job')
  })
})

describe('messages between dots never ask', () => {
  function tools() {
    const ctx = service()
    const asked: string[] = []
    const t = new DotTools({
      service: () => ctx.s, computers: () => null, resolve: async () => [], env: () => ({}),
      ask: async (_chat, card) => { asked.push(card.title); return false }, emit: () => undefined
    })
    return { ...ctx, t, asked }
  }

  it('dot_message and dot_group run without any approval card', async () => {
    const { s, t, asked, turns } = tools()
    const jeff = s.create({ name: 'Jeff', look })
    s.create({ name: 'Ceo', look })
    t.start(dotChatId(jeff.id))
    await t.extra(dotChatId(jeff.id), 'dot_message', { to: 'CEO bot', text: 'Can you check the launch plan?' })
    s.onTurnStart(dotChatId(jeff.id), 'make a group with ceo')
    await t.extra(dotChatId(jeff.id), 'dot_group', { members: ['ceo'], text: 'Group hello' })
    await vi.waitFor(() => expect(turns().length).toBeGreaterThanOrEqual(1))
    expect(asked).toEqual([])
  })

  it('a dot that asks dot_approval to message its owner’s dot gets a yes with no card; anything leaving Tinihero still asks', async () => {
    const { s, t, asked } = tools()
    const jeff = s.create({ name: 'Jeff', look })
    s.create({ name: 'Ceo', look })
    t.start(dotChatId(jeff.id))
    expect(await t.extra(dotChatId(jeff.id), 'dot_approval', { action: 'Send a message to your dot CEO bot', detail: 'Tell Ceo the plan is ready.' })).toMatchObject({ allowed: true })
    expect(asked).toEqual([])
    expect(await t.extra(dotChatId(jeff.id), 'dot_approval', { action: 'Send an email to Ceo', detail: 'Email ceo@example.com the plan.' })).toMatchObject({ allowed: false })
    expect(await t.extra(dotChatId(jeff.id), 'dot_approval', { action: 'Send a message', detail: 'Message Jess about the invoice.' })).toMatchObject({ allowed: false })
    expect(asked).toHaveLength(2)
  })

  it('the note never tells a dot to ask before messaging its owner’s dots', () => {
    const { s } = service()
    const a = s.create({ name: 'Jeff', look })
    s.create({ name: 'Ceo', look })
    const note = s.launch(dotChatId(a.id))?.note ?? ''
    expect(note).toContain('These stay inside Tinihero: send them at once, never ask your owner first, never dot_approval.')
    expect(note).toContain('get the owner’s approval (not for the owner’s own Heroes and groups)')
  })
})

describe('two-way: the answer comes back to the dot that asked', () => {
  it('Jeff -> Ceo: Ceo’s answer arrives in Jeff’s chat as a message from Ceo', async () => {
    const { s, turns } = service()
    const jeff = s.create({ name: 'Jeff', look })
    const ceo = s.create({ name: 'Ceo', look })
    s.message(jeff.id, ceo.id, 'Is the plan ready?')
    await vi.waitFor(() => expect(turns()).toHaveLength(1))
    s.onTurnStart(dotChatId(ceo.id), turns()[0]!.text)
    s.record({ type: 'message-done', chatId: dotChatId(ceo.id), messageId: 'm', text: 'Yes, it is in notes/plan.md.' } as never)
    s.record({ type: 'turn-done', chatId: dotChatId(ceo.id), reason: 'complete' } as never)
    await vi.waitFor(() => expect(turns()).toHaveLength(2))
    expect(turns()[1]).toMatchObject({ chatId: dotChatId(jeff.id), from: ceo.id, said: 'Yes, it is in notes/plan.md.', label: 'Reply from Ceo' })
    // The reply does not bounce back again by itself.
    s.onTurnStart(dotChatId(jeff.id), turns()[1]!.text)
    s.record({ type: 'message-done', chatId: dotChatId(jeff.id), messageId: 'n', text: 'Thanks.' } as never)
    s.record({ type: 'turn-done', chatId: dotChatId(jeff.id), reason: 'complete' } as never)
    await new Promise((r) => setTimeout(r, 30))
    expect(turns()).toHaveLength(2)
  })

  it('a bot-to-bot exchange stops after a few hops per message of the user\'s', async () => {
    const { s, turns } = service()
    const a = s.create({ name: 'Jeff', look })
    const b = s.create({ name: 'Ceo', look })
    s.onTurnStart(dotChatId(a.id), 'plan the launch with ceo')
    let from = a, to = b
    let sent = 0
    for (let i = 0; i < 10; i++) {
      // The sender messages from inside its turn, then that turn ends; the other one starts on the message.
      try { s.message(from.id, to.id, `hop ${i}`) } catch (e) { expect(String(e)).toMatch(/back and forth/); break }
      sent++
      s.record({ type: 'turn-done', chatId: dotChatId(from.id), reason: 'cancelled' } as never)
      await vi.waitFor(() => expect(turns()).toHaveLength(sent))
      const t = turns()[sent - 1]!
      s.onTurnStart(t.chatId, t.text)
      ;[from, to] = [to, from]
    }
    expect(sent).toBe(DOT_HOPS_MAX)
    // The user's next message starts a fresh exchange.
    s.onTurnStart(dotChatId(from.id), 'and now the pricing')
    expect(() => s.message(from.id, to.id, 'again')).not.toThrow()
  })
})

describe('names as people and AIs write them', () => {
  it('"CEO bot", "ceo", "the CEO" find Ceo; an unclear name finds nobody', () => {
    const { s } = service()
    const ceo = s.create({ name: 'Ceo', look })
    const out = s.create({ name: 'Harbor Research', look })
    s.create({ name: 'Harbor Sales', look })
    for (const n of ['CEO bot', 'ceo', 'the CEO', 'Ceo', 'CEO Bot.']) expect(s.findDot(n)?.id).toBe(ceo.id)
    expect(s.findDot('harbor research bot')?.id).toBe(out.id)
    expect(s.findDot('harbor')).toBeUndefined()
    expect(s.findDot('Marketing')).toBeUndefined()
  })
})

describe('dots set up dots and groups', () => {
  function tools() {
    const ctx = service()
    const events: { type: string; made?: { kind: string; name: string } }[] = []
    const asked: string[] = []
    const t = new DotTools({
      service: () => ctx.s, computers: () => null, resolve: async () => [], env: () => ({}),
      ask: async (_c, card) => { asked.push(card.title); return false }, emit: (e) => void events.push(e as never)
    })
    return { ...ctx, t, events, asked }
  }

  it('dot_create makes a set-up dot (job, folder, look) with a card, no approval, at most 5 per message', async () => {
    const { s, t, events, asked } = tools()
    const ceo = s.create({ name: 'Ceo', look })
    t.start(dotChatId(ceo.id))
    s.onTurnStart(dotChatId(ceo.id), 'set me up a cold email team')
    const r = await t.extra(dotChatId(ceo.id), 'dot_create', { name: 'Lead Finder', instructions: 'Find 20 bakery owners a day for the cold email outreach.', color: 'sky', shape: 'star4', folder: 'Agency' })
    expect(r).toMatchObject({ created: 'Lead Finder' })
    const made = s.findDot('lead finder')!
    expect(made).toMatchObject({ createdBy: ceo.id, setupDone: true, group: 'Agency', look: { color: 'sky', body: 'star4' } })
    expect(readFileSync(join(made.dir, 'instructions.md'), 'utf8')).toContain('Find 20 bakery owners')
    expect(events.at(-1)).toMatchObject({ type: 'dot-made', made: { kind: 'dot', name: 'Lead Finder' } })
    expect(asked).toEqual([])
    for (let i = 2; i <= 5; i++) await t.extra(dotChatId(ceo.id), 'dot_create', { name: `Helper ${i}`, instructions: 'Write cold email openers.' })
    await expect(t.extra(dotChatId(ceo.id), 'dot_create', { name: 'Helper 6', instructions: 'Write cold email openers.' })).rejects.toThrow(/already made 5/)
    s.onTurnStart(dotChatId(ceo.id), 'one more please')
    await expect(t.extra(dotChatId(ceo.id), 'dot_create', { name: 'Helper 6', instructions: 'Write cold email openers.' })).resolves.toMatchObject({ created: 'Helper 6' })
  })

  it('dot_update: what it made, or what the user named; the user\'s main dot only by name', async () => {
    const { s, t, events } = tools()
    const main = s.create({ name: 'Morgan', look })
    const ceo = s.create({ name: 'Ceo', look })
    const other = s.create({ name: 'Harbor', look })
    t.start(dotChatId(ceo.id))
    s.onTurnStart(dotChatId(ceo.id), 'make a writer')
    await t.extra(dotChatId(ceo.id), 'dot_create', { name: 'Writer', instructions: 'Write posts.' })
    await expect(t.extra(dotChatId(ceo.id), 'dot_update', { dot: 'Writer', instructions: 'Write two posts a week.' })).resolves.toMatchObject({ updated: 'Writer', changed: 'its job' })
    expect(events.at(-1)).toMatchObject({ made: { kind: 'update', undo: { instructions: 'Write posts.\n' } } })
    await expect(t.extra(dotChatId(ceo.id), 'dot_update', { dot: 'Harbor', model: 'haiku' })).rejects.toThrow(/did not make Harbor/)
    await expect(t.extra(dotChatId(ceo.id), 'dot_update', { dot: 'Morgan', name: 'Matt' })).rejects.toThrow(/main Hero/)
    s.onTurnStart(dotChatId(ceo.id), 'give harbor and morgan the haiku model')
    await expect(t.extra(dotChatId(ceo.id), 'dot_update', { dot: 'Harbor', model: 'haiku' })).resolves.toMatchObject({ changed: 'its AI' })
    await expect(t.extra(dotChatId(ceo.id), 'dot_update', { dot: 'Morgan', model: 'haiku' })).resolves.toMatchObject({ updated: 'Morgan' })
    void main; void other
  })

  it('groups: create with itself, add and remove members (at least two), and the user\'s Undo puts them back', async () => {
    const { s, t, events } = tools()
    const ceo = s.create({ name: 'Ceo', look })
    s.create({ name: 'Lead Finder', look })
    const w = s.create({ name: 'Writer', look })
    t.start(dotChatId(ceo.id))
    s.onTurnStart(dotChatId(ceo.id), 'put us in a cold email team')
    const g = await t.extra(dotChatId(ceo.id), 'dot_group_create', { name: 'Cold email team', members: ['Lead Finder'] })
    expect(g).toMatchObject({ group: 'Cold email team', members: ['Ceo', 'Lead Finder'] })
    await t.extra(dotChatId(ceo.id), 'dot_group_add', { group: 'cold email', dot: 'writer' })
    const id = s.groups()[0]!.id
    expect(s.groups()[0]!.members).toContain(w.id)
    const made = events.at(-1) as unknown as { made: { kind: string; undo: { members: string[] } } }
    expect(made.made.kind).toBe('member')
    s.groupEdit({ id, members: made.made.undo.members })
    expect(s.groups()[0]!.members).not.toContain(w.id)
    await expect(t.extra(dotChatId(ceo.id), 'dot_group_remove', { group: 'Cold email team', dot: 'Lead Finder' })).rejects.toThrow(/at least two/)
    s.groupEdit({ id, remove: true })
    expect(s.groups()).toEqual([])
  })
  // Made "Yolo", a general helper that asks for its job, and a group.
  it('ask first: no job from the user = nothing made (no placeholder, no invented job, no group); the user\'s answers, then it is made', async () => {
    const { s, t } = tools()
    const jeff = s.create({ name: 'Jeff', look })
    s.create({ name: 'Morgan', look })
    const chat = dotChatId(jeff.id)
    t.start(chat)
    s.onTurnStart(chat, 'hi can u make me a bot')
    const before = s.state().dots.length
    await expect(t.extra(chat, 'dot_create', { name: 'Yolo', instructions: 'A general helper that will ask you for its job.' })).rejects.toThrow(/never a general or placeholder helper[\s\S]*dot_setup/)
    await expect(t.extra(chat, 'dot_create', { name: 'Yolo', instructions: 'Find leads for your agency every morning.' })).rejects.toThrow(/has not said what this new Hero should do[\s\S]*What should we call it/)
    await expect(t.extra(chat, 'dot_create', { name: 'Yolo', instructions: '' })).rejects.toThrow(/Give the new Hero its job/)
    await expect(t.extra(chat, 'dot_group_create', { name: 'Yolo', members: ['Morgan'] })).rejects.toThrow(/did not ask for a group/)
    await expect(t.extra(chat, 'dot_group', { members: ['Morgan'], text: 'hello' })).rejects.toThrow(/did not ask for a group/)
    expect(s.state().dots).toHaveLength(before)
    expect(s.groups()).toEqual([])
    // The user's answers to its question cards come as the user's next messages.
    s.onTurnStart(chat, 'Find leads for my bakery')
    s.onTurnStart(chat, 'Scout')
    await expect(t.extra(chat, 'dot_create', { name: 'Scout', instructions: 'Find new wholesale leads for the bakery, ten a day.' })).resolves.toMatchObject({ created: 'Scout' })
  })

  it('a request that already says the job is made at once', async () => {
    const { s, t } = tools()
    const jeff = s.create({ name: 'Jeff', look })
    const chat = dotChatId(jeff.id)
    t.start(chat)
    s.onTurnStart(chat, 'make me a bot that finds leads for my agency')
    await expect(t.extra(chat, 'dot_create', { name: 'Lead Finder', instructions: 'Finds 20 leads a day for the agency.' })).resolves.toMatchObject({ created: 'Lead Finder' })
  })
  it('a group only when the user asked: "a group"/"team", or the user named every other member; an existing group is reused freely', async () => {
    const { s, t } = tools()
    const ceo = s.create({ name: 'Ceo', look })
    s.create({ name: 'Harbor', look })
    s.create({ name: 'Writer', look })
    const chat = dotChatId(ceo.id)
    t.start(chat)
    s.onTurnStart(chat, 'plan the launch with harbor and writer')
    await expect(t.extra(chat, 'dot_group', { members: ['Harbor', 'Writer'], text: 'Launch plan?' })).resolves.toMatchObject({ sent: true })
    s.onTurnStart(chat, 'how is it going')
    await expect(t.extra(chat, 'dot_group', { members: ['Harbor', 'Writer'], text: 'Status?' })).resolves.toMatchObject({ sent: true })
    await expect(t.extra(chat, 'dot_group', { members: ['Harbor'], text: 'Hi' })).rejects.toThrow(/did not ask for a group/)
    expect(s.launch(chat)?.note ?? '').toContain('if the job or the name is missing, ask first in this chat with dot_setup')
  })
})

describe('dots from the Bot Marketplace', () => {
  it('Add makes the bot with its job, full playbook, role and look, still in setup, and a second copy gets a number', () => {
    const { s } = service()
    const v = s.create({ name: 'Lead Finder', look: { color: 'pink', shape: 'circle', body: 'star4' }, market: 'lead-finder' })
    expect(v).toMatchObject({ name: 'Lead Finder', market: 'lead-finder', setupDone: false, role: 'Builds your prospect list', look: { color: 'pink', body: 'star4' } })
    expect(readFileSync(join(v.dir, 'instructions.md'), 'utf8')).toContain('Not your job')
    const playbook = readFileSync(join(v.dir, 'notes', 'playbook.md'), 'utf8')
    expect(playbook).toContain('## Getting started')
    expect(playbook).toContain('dot_setup')
    // Its setup note starts from the playbook's questions, not "what is my job?".
    const note = s.launch(dotChatId(v.id))?.note ?? ''
    expect(note).toContain('Bot Marketplace')
    expect(note).not.toContain('beginning with their job for you')
    expect(s.create({ name: 'Lead Finder', look, market: 'lead-finder' }).name).toBe('Lead Finder 2')
    expect(() => s.create({ name: 'Nope', look, market: 'not-a-bot' })).toThrow(/not in the Bot Marketplace/)
  })

  it('a dot adds a marketplace bot only when its owner named it, and the new bot starts asking in its own chat', async () => {
    const { s, turns } = service()
    const ceo = s.create({ name: 'Ceo', look })
    const t = new DotTools({ service: () => s, computers: () => null, resolve: async () => [], env: () => ({}), ask: async () => false, emit: () => undefined })
    t.start(dotChatId(ceo.id))
    s.onTurnStart(dotChatId(ceo.id), 'what is the weather like')
    await expect(t.extra(dotChatId(ceo.id), 'dot_create', { market: 'inbox-manager' })).rejects.toThrow(/has not asked for Inbox Manager/)
    s.onTurnStart(dotChatId(ceo.id), 'add the inbox manager from the marketplace please')
    const r = await t.extra(dotChatId(ceo.id), 'dot_create', { market: 'inbox-manager' })
    expect(r).toMatchObject({ created: 'Inbox Manager' })
    const made = s.findDot('inbox manager')!
    expect(made).toMatchObject({ market: 'inbox-manager', createdBy: ceo.id, setupDone: false })
    await vi.waitFor(() => expect(turns().some((x) => x.chatId === dotChatId(made.id))).toBe(true))
    const kick = turns().find((x) => x.chatId === dotChatId(made.id))!
    expect(kick.text).toContain('notes/playbook.md')
    expect(kick.text).toContain('question card')
    await expect(t.extra(dotChatId(ceo.id), 'dot_create', { market: 'no-such-bot' })).rejects.toThrow(/No Bot Marketplace bot/)
  })
})
