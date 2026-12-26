/**
 * Dot memory, the model, through the real DotService + DotTools with SCRIPTED
 * model replays: what a Claude-like brain (labels, one call each) and a DeepSeek-like brain (search first, odd
 * labels, an id to fix) send to dot_memory. No model runs here.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOTS_IPC, dotChatId, type DotTurn } from '@shared/dots'
import { DotMemoryFeed, MEMORY_FILE, memoryReceipt, type DotMemorySaved } from '@shared/dot-memory'
import type { EngineEvent } from '@shared/engine'
import { DotService } from './service'
import { DotTools } from './tools'
import { DotMemory, OwnerMemory } from './memory'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'helm-dot-recall-')) })
afterEach(() => rmSync(root, { force: true, recursive: true }))

const look = { color: 'blue', shape: 'circle' } as const

function world(dataDir = join(root, 'state'), dots = join(root, 'dots')) {
  let now = Date.parse('2026-12-12T09:00:00Z')
  const events: EngineEvent[] = []
  const pushed: [string, unknown][] = []
  const service = new DotService({
    dataDir, root: () => dots, owner: () => 'Morgan', now: () => now,
    push: (c, p) => pushed.push([c, p]), automations: () => null, connectorNames: async () => [],
    watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' },
    emit: (e) => events.push(e), startTimeoutMs: 200
  })
  const tools = new DotTools({
    service: () => service, computers: () => null, resolve: async () => [], env: () => ({}),
    ask: async () => false, emit: (e) => events.push(e)
  })
  const call = (chat: string, args: Record<string, unknown>) => tools.extra(chat, 'dot_memory', args)
  /** The user's message starts a turn: Helm's own capture runs, then the scripted model calls, then the turn ends. */
  const turn = async (chat: string, said: string, model: (chat: string) => unknown = () => undefined) => {
    service.onTurnStart(chat, said)
    tools.start(chat)
    const out = await model(chat)
    service.record({ type: 'message-done', chatId: chat, messageId: String(now), text: 'Done.' })
    service.record({ type: 'turn-done', chatId: chat, reason: 'complete' })
    tools.end(chat)
    now += 60_000
    return out
  }
  const receipts = (chat?: string) => events.filter((e): e is Extract<EngineEvent, { type: 'dot-memory' }> => e.type === 'dot-memory' && (!chat || e.chatId === chat)).map((e) => e.saved)
  const turns = () => pushed.filter(([c]) => c === DOTS_IPC.turn).map(([, t]) => t as DotTurn)
  return { service, tools, call, turn, receipts, turns, events, advance: (ms: number) => { now += ms } }
}

/** Everything a brain is shown from memory for this message. */
function shown(service: DotService, chat: string, message: string): string {
  const ctx = service.launch(chat, 'claude')!.memory!(message)
  return `${ctx.core}\n${ctx.lines.map((l) => l.text).join('\n')}`
}

describe('owner profile shared by all the user\'s Dots', () => {
  it('Claude-like: one Dot learns the user\'s name and time zone, every Dot knows it; per-Dot memory stays private', async () => {
    const w = world()
    const scout = w.service.create({ name: 'Scout', look })
    const penny = w.service.create({ name: 'Penny', look })
    const a = dotChatId(scout.id)
    const b = dotChatId(penny.id)
    await w.turn(a, "I'm Morgan, I'm in Toronto time, and keep my receipts in the Expenses folder.", async (chat) => {
      await w.call(chat, { action: 'write', section: 'about', key: 'Name', text: 'Morgan' })
      await w.call(chat, { action: 'write', section: 'about', key: 'Time zone', text: 'America/Toronto (Eastern)' })
      await w.call(chat, { action: 'write', section: 'preferences', key: 'Receipts', text: 'Receipts go in the Expenses folder.' })
    })
    expect(w.receipts(a).map(memoryReceipt)).toEqual([
      'Saved to memory for all your Heroes · Name', 'Saved to memory for all your Heroes · Time zone', 'Saved to memory · Receipts'
    ])
    w.tools.start(b)
    const pennySees = shown(w.service, b, 'When is my call?')
    expect(pennySees).toContain('About your owner (shared by all their Heroes):')
    expect(pennySees).toContain('Name: Morgan')
    expect(pennySees).toContain('Time zone: America/Toronto (Eastern)')
    expect(pennySees).not.toContain('Expenses')
    expect(await w.call(b, { action: 'search', query: 'receipts expenses' })).toEqual([])
    // Penny reads the profile, never Scout's own memory.
    const read = await w.call(b, { action: 'read' }) as { section: string; text: string }[]
    expect(read.map((e) => e.section)).toEqual(['about', 'about'])
  })

  it('DeepSeek-like: odd labels ("owner\'s timezone", a fact) land on the one shared line, keeping one "previously"', async () => {
    const w = world()
    const scout = w.service.create({ name: 'Scout', look })
    const penny = w.service.create({ name: 'Penny', look })
    await w.turn(dotChatId(scout.id), 'My time zone is Toronto.', async (chat) => {
      await w.call(chat, { action: 'write', section: 'facts', key: "Owner's timezone", text: 'America/Toronto' })
    })
    await w.turn(dotChatId(penny.id), "I moved, I'm on Vancouver time now.", async (chat) => {
      const found = await w.call(chat, { action: 'search', query: 'time zone' }) as { id: string }[]
      await w.call(chat, { action: 'write', id: found[0]!.id, text: 'America/Vancouver' })
    })
    const profile = new OwnerMemory(join(root, 'state')).list()
    expect(profile).toHaveLength(1)
    expect(profile[0]).toMatchObject({ key: 'Time zone', text: 'America/Vancouver', previously: 'America/Toronto (until 2026-12-12)', by: 'Penny' })
    expect(shown(w.service, dotChatId(scout.id), 'hi')).toContain('Time zone: America/Vancouver')
    expect(w.receipts(dotChatId(penny.id)).map(memoryReceipt)).toEqual(['Updated memory for all your Heroes · Time zone'])
  })
})

describe('remember, fix, forget, show in plain chat', () => {
  it('Claude-like: remember, correct, forget, what do you remember, what did you use', async () => {
    const w = world()
    const dot = w.service.create({ name: 'Scout', look })
    const chat = dotChatId(dot.id)
    // "Remember that…": Helm's own capture saves it even before the model does; the model's save merges into it.
    await w.turn(chat, "Remember that I'm out on Fridays.", async (c) => {
      await w.call(c, { action: 'write', section: 'preferences', key: 'Out on Fridays', text: "I'm out on Fridays." })
    })
    let mine = new DotMemory(dot.dir).list('', 'preferences')
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ key: 'Out on Fridays', owner: true })
    // One receipt: the model's save only relabelled the same line.
    expect(w.receipts(chat).map(memoryReceipt)).toEqual(["Saved to memory · I'm out on Fridays."])

    // "That's wrong, it's Thursdays": the same label replaces it, one "previously" line kept.
    await w.turn(chat, "That's wrong, it's Thursdays.", async (c) => {
      const [hit] = await w.call(c, { action: 'search', query: 'out Fridays' }) as { id: string }[]
      await w.call(c, { action: 'write', id: hit!.id, key: 'Day off', text: "I'm out on Thursdays." })
    })
    mine = new DotMemory(dot.dir).list('', 'preferences')
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ key: 'Day off', text: "I'm out on Thursdays.", previously: "I'm out on Fridays. (until 2026-12-12)" })
    expect(shown(w.service, chat, 'Book the team lunch')).toContain("I'm out on Thursdays.")
    expect(shown(w.service, chat, 'Book the team lunch')).not.toContain('Fridays')

    // "Forget that I'm on the launch team."
    await w.turn(chat, "I'm on the launch team.", (c) => w.call(c, { action: 'write', section: 'facts', key: 'Launch team', text: 'Morgan is on the launch team.' }))
    await w.turn(chat, "Forget that I'm on the launch team.", (c) => w.call(c, { action: 'forget', query: 'launch team' }))
    expect(new DotMemory(dot.dir).list('launch')).toEqual([])
    expect(w.receipts(chat).at(-1)).toEqual({ action: 'forgot', label: 'Launch team' })

    // "Forget my old address": it was never kept (addresses are refused), and it says so.
    await expect(w.turn(chat, 'My address is 12 Oak Street.', (c) => w.call(c, { action: 'write', section: 'facts', key: 'Home address', text: '12 Oak Street, Apt 4' })))
      .rejects.toThrow(/Contacts/)
    await expect(w.turn(chat, 'Forget my old address.', (c) => w.call(c, { action: 'forget', query: 'old address' }))).rejects.toThrow(/No single memory entry/)

    // "What do you remember about me?"
    await w.turn(chat, "I'm Morgan.", (c) => w.call(c, { action: 'write', section: 'about', key: 'Name', text: 'Morgan' }))
    const all = await w.turn(chat, 'What do you remember about me?', (c) => w.call(c, { action: 'read' })) as { key: string }[]
    expect(all.map((e) => e.key).slice(0, 2)).toEqual(['Name', 'Day off'])
    expect(JSON.stringify(all)).not.toContain('launch')

    // "What did you use for that?": the lines this turn was given.
    w.service.saveNote(dot.id, 'instructions.md', 'Plan my week.')
    await w.turn(chat, 'Plan lunch with Jess on my day off.', async (c) => {
      w.service.launch(c, 'claude')!.memory!('Plan lunch with Jess on my day off.')
      const used = await w.call(c, { action: 'used' }) as { key: string }[]
      expect(used.map((e) => e.key)).toEqual(expect.arrayContaining(['Name', 'Day off']))
    })
  })

  it('DeepSeek-like: search, then fix by id; a Dot may not change the user\'s own lines on its own, only on the user\'s turn', async () => {
    const w = world()
    const dot = w.service.create({ name: 'Penny', look })
    const chat = dotChatId(dot.id)
    await w.turn(chat, 'Always reply in Slovak.')
    const [rule] = new DotMemory(dot.dir).list('', 'preferences')
    expect(rule).toMatchObject({ owner: true, text: 'Always reply in Slovak.' })
    // A scheduled run (not the user's words) cannot rewrite or forget the user's rule.
    w.service.onTurnStart(chat, '(Dot trigger: your schedule) Your task: tidy memory')
    w.tools.start(chat)
    await expect(w.call(chat, { action: 'write', id: rule!.id, text: 'Reply in English.' })).rejects.toThrow(/owner saved/)
    await expect(w.call(chat, { action: 'forget', id: rule!.id })).rejects.toThrow(/owner/)
    w.service.record({ type: 'turn-done', chatId: chat, reason: 'complete' })
    w.tools.end(chat)
    // The user's own correction: the model searches and fixes that line by id.
    await w.turn(chat, 'Actually, Czech please.', async (c) => {
      const hits = await w.call(c, { action: 'search', query: 'reply language Slovak' }) as { id: string }[]
      await w.call(c, { action: 'write', id: hits[0]!.id, text: 'Always reply in Czech.' })
    })
    const prefs = new DotMemory(dot.dir).list('', 'preferences')
    expect(prefs.map((e) => e.text)).toContain('Always reply in Czech.')
    expect(prefs.find((e) => e.id === rule!.id)?.previously).toBe('Always reply in Slovak. (until 2026-12-12)')
  })

  it('the user sees and deletes entries in the Activity and memory panel (own and shared)', async () => {
    const w = world()
    const dot = w.service.create({ name: 'Scout', look })
    const chat = dotChatId(dot.id)
    await w.turn(chat, 'Note these.', async (c) => {
      await w.call(c, { action: 'write', section: 'about', key: 'Language', text: 'English' })
      await w.call(c, { action: 'write', section: 'facts', key: 'Gym price', text: 'The gym costs $45 a month.' })
    })
    const notes = w.service.notes(dot.id)
    const shared = notes.find((n) => n.file.startsWith('memory/about/'))!
    const price = notes.find((n) => n.title === 'Gym price')!
    expect(shared).toMatchObject({ text: 'English', by: 'Scout' })
    expect(price.changes).toBe(true)
    w.service.saveNote(dot.id, shared.file, '')
    w.service.saveNote(dot.id, price.file, '')
    expect(w.service.notes(dot.id).filter((n) => /^memory\/(about|facts)\//.test(n.file))).toEqual([])
  })
})

describe('group chats', () => {
  it('a Dot uses its private memory in a group, but the other Dots never get it, and it is told to keep it out', async () => {
    const w = world()
    const scout = w.service.create({ name: 'Scout', look })
    const penny = w.service.create({ name: 'Penny', look })
    const a = dotChatId(scout.id)
    const b = dotChatId(penny.id)
    await w.turn(a, 'My budget for the launch is $12,000.', (c) => w.call(c, { action: 'write', section: 'facts', key: 'Launch budget', text: 'Launch budget is $12,000.' }))
    await w.turn(b, 'Penny, the designer is Ana.', (c) => w.call(c, { action: 'write', section: 'facts', key: 'Designer', text: 'The launch designer is Ana.' }))
    const g = w.service.createGroup([scout.id, penny.id])
    w.service.groupSay(g.id, 'you', 'Plan the launch budget and the designer brief.')
    await vi.waitFor(() => expect(w.turns()).toHaveLength(2))
    const toScout = w.turns().find((t) => t.chatId === a)!
    const toPenny = w.turns().find((t) => t.chatId === b)!
    for (const t of [toScout, toPenny]) expect(t.text).toContain('keep what your owner told you privately out of the group')
    // Each sees its own memory for the group message.
    expect(shown(w.service, a, toScout.text)).toContain('$12,000')
    expect(shown(w.service, b, toPenny.text)).toContain('Ana')
    // The leak test: nothing of Scout's memory reaches Penny's brain, tools or group turn, and the other way round.
    w.tools.start(b)
    expect(shown(w.service, b, toPenny.text)).not.toContain('12,000')
    expect(toPenny.text).not.toContain('12,000')
    expect(JSON.stringify(await w.call(b, { action: 'search', query: 'launch budget' }))).not.toContain('12,000')
    expect(JSON.stringify(await w.call(b, { action: 'read' }))).not.toContain('12,000')
    expect(shown(w.service, a, toScout.text)).not.toContain('Ana')
    // Scout's reply in the group is all Penny ever gets from Scout.
    w.service.onTurnStart(a, toScout.text)
    w.service.record({ type: 'message-done', chatId: a, messageId: 'm', text: 'I have the budget covered.' })
    w.service.record({ type: 'turn-done', chatId: a, reason: 'complete' })
  })
})

describe('stale data and privacy', () => {
  it('saves changing values with a date and says to re-check them; rules are never flagged', () => {
    const memory = new DotMemory(root, () => Date.parse('2026-12-01T10:00:00Z'))
    memory.write({ section: 'facts', key: 'Gym price', text: 'The gym costs $45 a month.' })
    memory.write({ section: 'facts', key: 'Bank balance', text: 'Checking balance was 2,300 CAD.' })
    memory.write({ section: 'facts', key: 'Pool hours', text: 'The pool opens at 6:30 am.' })
    memory.write({ section: 'facts', key: 'Followers', text: 'The shop has 340 followers.' })
    memory.write({ section: 'facts', key: 'Dog', text: 'His dog is called Max.' })
    memory.write({ section: 'preferences', key: 'Day off', text: "I'm out every Friday." })
    const lineFor = (message: string) => memory.context(message).lines.map((l) => l.text)[0]
    for (const [key, message] of [['Gym price', 'gym price'], ['Bank balance', 'bank balance'], ['Pool hours', 'pool hours'], ['Followers', 'followers']]) {
      expect(lineFor(message!)).toBe(`${key}: ${memory.list('', 'facts').find((e) => e.key === key)!.text} (as of 2026-12-01; re-check before relying on it)`)
    }
    expect(lineFor('dog')).toBe('Dog: His dog is called Max.')
    expect(memory.context('Friday').core).not.toContain('re-check')
  })

  it('refuses passwords, codes, cards, street addresses and phone numbers, and says where they belong; a city is fine', () => {
    const memory = new DotMemory(root, Date.now, new OwnerMemory(join(root, 'state-dir')))
    mkdirSync(join(root, 'state-dir'), { recursive: true })
    const refuse: [Record<string, string>, RegExp][] = [
      [{ section: 'facts', key: 'Wi-Fi', text: 'password is hunter2' }, /password manager/],
      [{ section: 'facts', key: 'Login', text: 'Verification code 654321' }, /password manager/],
      [{ section: 'facts', key: 'Visa', text: '4111 1111 1111 1111' }, /Card and bank numbers/],
      [{ section: 'facts', key: 'Home', text: '12 Oak Street, Toronto' }, /Contacts/],
      [{ section: 'about', key: 'Location', text: 'Unit 4, King St' }, /Contacts/],
      [{ section: 'facts', key: 'Mom', text: "Mom's phone is (416) 555-0199" }, /Contacts/],
      [{ section: 'facts', key: 'Office', text: 'Call +44 20 7946 0958' }, /Contacts/],
      [{ section: 'facts', key: 'Postcode', text: 'Postal code M5V 2T6' }, /Contacts/]
    ]
    for (const [line, where] of refuse) expect(() => memory.write(line), line.text).toThrow(where)
    memory.write({ section: 'about', key: 'City', text: 'Toronto' })
    memory.write({ section: 'facts', key: 'Standup', text: 'Standup is on 3 Main channels.' })
    expect(memory.list('', 'about')).toMatchObject([{ key: 'Location', text: 'Toronto' }])
    expect(memory.list('', 'facts')).toHaveLength(1)
  })
})

describe('duplicates, merges and corrections', () => {
  it('never grows on repeats: same label, near-same line, or a corrected value stays one entry with one "previously"', () => {
    let now = Date.parse('2026-12-01T10:00:00Z')
    const memory = new DotMemory(root, () => now)
    for (let i = 0; i < 6; i++) {
      memory.write({ section: 'facts', key: i % 2 ? 'The rent' : 'rent', text: `Rent is $${1800 + i * 10} a month.` })
      now += 86_400_000
    }
    memory.write({ section: 'facts', key: 'Favourite cafe', text: 'He likes the Pilot coffee bar on Queen.' })
    memory.write({ section: 'facts', key: 'Coffee place', text: 'He likes the Pilot coffee bar on Queen!' })
    const facts = memory.list('', 'facts')
    expect(facts).toHaveLength(2)
    expect(facts.find((e) => /rent/i.test(e.key))).toMatchObject({ text: 'Rent is $1850 a month.', previously: 'Rent is $1840 a month. (until 2026-12-06)', changes: true })
    expect(facts.find((e) => /cafe|coffee/i.test(e.key))?.previously).toBe('He likes the Pilot coffee bar on Queen. (until 2026-12-07)')
  })
})

describe('migration', () => {
  it('an old memory file keeps working, and its owner facts move into the shared profile once', () => {
    const w = world()
    const dot = w.service.create({ name: 'Scout', look })
    writeFileSync(join(dot.dir, MEMORY_FILE), JSON.stringify({ version: 1, entries: [
      { id: 'a1', section: 'facts', key: "Owner's name", text: 'Morgan', at: 1, owner: true },
      { id: 'a2', section: 'facts', key: 'Time zone', text: 'America/Toronto', at: 2 },
      { id: 'a3', section: 'facts', key: 'Status site', text: 'Example Domain is the status page.', at: 3 },
      { id: 'a4', section: 'open', key: 'Jess', text: 'Waiting for Jess.', at: 4, closed: false },
      { id: 'a5', section: 'work', key: 'Week of 2026-11-02', text: '3 runs · Check: up', at: 5, count: 3 }
    ] }))
    const other = w.service.create({ name: 'Penny', look })
    const sees = shown(w.service, dotChatId(other.id), 'hi')
    expect(sees).toContain('Name: Morgan')
    expect(sees).toContain('Time zone: America/Toronto')
    const own = new DotMemory(dot.dir).list()
    expect(own.map((e) => e.id).sort()).toEqual(['a3', 'a4', 'a5'])
    expect(own.map((e) => e.key)).not.toContain("Owner's name")
    expect(new OwnerMemory(join(root, 'state')).list().find((e) => e.key === 'Name')).toMatchObject({ owner: true })
  })
})

describe('the memory block in front of each message', () => {
  it('tells the core once and again only when it changes, each ranked line once, and never touches the note', () => {
    const w = world()
    const dot = w.service.create({ name: 'Scout', look })
    const chat = dotChatId(dot.id)
    const launch = w.service.launch(chat, 'pi')!
    const feed = new DotMemoryFeed()
    const send = (text: string) => {
      const fed = feed.wrap(text, launch.memory!(text))
      fed.commit()
      return fed.text
    }
    expect(send('hi')).toBe('hi')
    w.service.memoryOf(dot).write({ section: 'about', key: 'Name', text: 'Morgan' })
    w.service.memoryOf(dot).write({ section: 'facts', key: 'Dentist', text: 'Dentist is Dr. Lee, every six months.' })
    const first = send('Book my dentist')
    expect(first).toBe('[Hero memory]\nAbout your owner (shared by all their Heroes):\n- Name: Morgan\nRelevant memory:\n- Dentist is Dr. Lee, every six months.\n[/Hero memory]\n\nBook my dentist')
    expect(send('Book my dentist again')).toBe('Book my dentist again')
    w.service.memoryOf(dot).write({ section: 'preferences', key: 'Mornings', text: 'Only morning appointments.' })
    const changed = send('ok')
    expect(changed).toContain('Rules and preferences:\n- Mornings: Only morning appointments.')
    expect(changed).not.toContain('Dentist')
    expect(w.service.launch(chat, 'pi')!.note).toBe(launch.note)
    expect(w.service.launch(chat, 'pi')!.key).toBe(launch.key)
  })

  it('a subscription brain (no per-message block) gets the core in its note', () => {
    const w = world()
    const dot = w.service.create({ name: 'Scout', look })
    w.service.memoryOf(dot).write({ section: 'about', key: 'Name', text: 'Morgan' })
    const other = w.service.launch(dotChatId(dot.id), 'other')!
    expect(other.memory).toBeUndefined()
    expect(other.note).toContain('## Memory\nAbout your owner (shared by all their Heroes):\n- Name: Morgan')
  })
})

describe('receipt text', () => {
  it('reads plainly', () => {
    const cases: [DotMemorySaved, string][] = [
      [{ action: 'saved', label: 'Out on Fridays' }, 'Saved to memory · Out on Fridays'],
      [{ action: 'updated', label: 'Time zone', shared: true }, 'Updated memory for all your Heroes · Time zone'],
      [{ action: 'forgot', label: 'Launch team' }, 'Removed from memory · Launch team']
    ]
    for (const [saved, text] of cases) expect(memoryReceipt(saved)).toBe(text)
  })
})
