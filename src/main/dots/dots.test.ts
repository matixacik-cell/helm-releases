import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '@shared/automations'
import { DOTS_IPC, dotChatId, type DotTurn } from '@shared/dots'
import { AVATAR_WEAR } from '@shared/avatar'
import { DotService, matchConnector, type DotAutomations } from './service'
import { checkEmail, checkGithub, checkSite, mailQuery, parseMail } from './watchers'
import { pickSearchTool } from './index'
import { dotNote } from './note'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-dots-test-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function fakeAutomations(): DotAutomations & { list: Automation[] } {
  const list: Automation[] = []
  return {
    list,
    state: () => ({ automations: list, runs: [] }),
    save: (raw) => {
      const a = { ...(raw as Automation), id: `a${list.length + 1}`, enabled: true, createdAt: 0, updatedAt: 0 }
      list.push(a)
      return a
    },
    remove: async (id) => {
      list.splice(list.findIndex((a) => a.id === id), 1)
    }
  }
}

function service(over: Partial<ConstructorParameters<typeof DotService>[0]> = {}) {
  const pushed: [string, unknown][] = []
  const auto = fakeAutomations()
  const s = new DotService({
    dataDir: join(dir, 'userData'),
    root: () => join(dir, 'Helm', 'Dots'),
    push: (c, p) => pushed.push([c, p]),
    automations: () => auto,
    connectorNames: async () => ['claude_ai_Gmail', 'github'],
    watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' },
    now: () => 1_000_000,
    startTimeoutMs: 200,
    ...over
  })
  return { s, pushed, auto }
}

describe('dots: the list and each dot’s folder', () => {
  it('creates a dot with its own folder, keeps it across restarts, and never shares a folder', () => {
    const { s } = service()
    const a = s.create({ name: 'Penny', look: { color: 'amber', shape: 'hexagon' }, brain: 'deepseek', model: 'fake-coder' })
    const b = s.create({ name: 'Penny', look: { color: 'teal', shape: 'circle' } })
    expect(a.dir).toBe(join(dir, 'Helm', 'Dots', 'penny'))
    expect(b.dir).toBe(join(dir, 'Helm', 'Dots', 'penny-2'))
    expect(a.brain).toBe('deepseek')
    expect(a.setupDone).toBe(false)
    const again = service().s
    expect(again.state().dots.map((d) => d.name)).toEqual(['Penny', 'Penny'])
  })

  it('saves each confirmed card at once: job, app, schedule, watch, ai, done', async () => {
    const { s, auto } = service()
    const d = s.create({ name: 'Penny', look: { color: 'amber', shape: 'hexagon' } })
    const job = await s.apply({ dotId: d.id, card: { kind: 'job', role: 'Chases late invoices', text: 'Every Monday, find unpaid invoices and draft a polite reminder.' } })
    expect(job.dot.role).toBe('Chases late invoices')
    expect(readFileSync(join(d.dir, 'instructions.md'), 'utf8')).toContain('draft a polite reminder')
    const app = await s.apply({ dotId: d.id, card: { kind: 'app', app: 'gmail', why: '' } })
    expect(app.dot.connectors).toEqual(['claude_ai_Gmail'])
    expect(app.note).toBe('claude_ai_Gmail added')
    const missing = await s.apply({ dotId: d.id, card: { kind: 'app', app: 'stripe', why: '' } })
    expect(missing.missing).toBe('stripe')
    const sched = await s.apply({ dotId: d.id, card: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '9:00' }, task: 'Chase late invoices', why: '' } })
    expect(auto.list[0]).toMatchObject({ dot: d.id, prompt: 'Chase late invoices', workspace: d.dir, access: 'full' })
    expect(sched.dot.schedules[0]?.task).toBe('Chase late invoices')
    const watch = await s.apply({ dotId: d.id, card: { kind: 'watch', watch: 'site', target: 'site.example.com', task: 'Find out why', why: '' } })
    expect(watch.dot.watches[0]).toMatchObject({ kind: 'site', target: 'site.example.com', enabled: true })
    const ai = await s.apply({ dotId: d.id, card: { kind: 'ai', brain: 'claude', model: 'sonnet', why: '' } })
    expect(ai.dot).toMatchObject({ brain: 'claude', model: 'sonnet', aiChosen: true })
    // What real haiku wrote on its AI card: saved as Helm's id, so it shows and runs as Haiku.
    const real = await s.apply({ dotId: d.id, card: { kind: 'ai', brain: 'claude', model: 'claude-haiku-5-5', why: '' } })
    expect(real.dot).toMatchObject({ brain: 'claude', model: 'haiku', aiChosen: true })
    expect((await s.apply({ dotId: d.id, card: { kind: 'done', summary: 'Ready' } })).dot.setupDone).toBe(true)
    s.stop()
  })

  it('setup is over once it has its job and its AI, even if the done card was never pressed (the real run)', async () => {
    const { s } = service()
    const d = s.create({ name: 'Testy', look: { color: 'brown', shape: 'circle' } })
    const ai = await s.apply({ dotId: d.id, card: { kind: 'ai', brain: 'claude', model: 'haiku', why: '' } })
    expect(ai.dot.setupDone).toBe(false)
    const job = await s.apply({ dotId: d.id, card: { kind: 'job', role: 'Uptime watcher', text: 'Watch example.com.' } })
    expect(job.dot).toMatchObject({ setupDone: true, aiChosen: true, model: 'haiku' })
    s.stop()
  })

  it('a watcher checks on its own clock: every N minutes from its card, changed later', async () => {
    let now = 1_000_000
    const checks: string[] = []
    const { s } = service({ now: () => now, pollMs: undefined, watch: { get: async (url: string) => (checks.push(url), 200), gh: async () => '[]', searchMail: async () => '[]' } })
    const d = s.create({ name: 'Testy', look: { color: 'brown', shape: 'circle' } })
    const r = await s.apply({ dotId: d.id, card: { kind: 'watch', watch: 'site', target: 'https://example.com', task: 'Say so', why: '', every: 15 } })
    const w = r.dot.watches[0]!
    expect(w.every).toBe(15)
    expect(r.note).toBe('example.com goes down, checked every 15 minutes')
    await s.tick()
    expect(checks).toHaveLength(1)
    now += 5 * 60_000
    await s.tick()
    expect(checks).toHaveLength(1)
    now += 10 * 60_000
    await s.tick()
    expect(checks).toHaveLength(2)
    expect(s.setWatch(d.id, w.id, { every: 1 }).watches[0]!.every).toBe(1)
    now += 60_000
    await s.tick()
    expect(checks).toHaveLength(3)
    expect(() => s.setWatch(d.id, w.id, { every: 0 })).toThrow(/minutes/)
    expect(s.setWatch(d.id, w.id, { enabled: false }).watches[0]).toMatchObject({ enabled: false, every: 1 })
    expect((await s.apply({ dotId: d.id, card: { kind: 'watch', watch: 'site', target: 'b.ca', task: 'x', why: '' } })).dot.watches[1]!.every).toBe(5)
    s.stop()
  })

  it('keeps post-question text out of the Dot’s remembered answer', () => {
    const { s } = service()
    const dot = s.create({ name: 'Scout', look: { color: 'blue', shape: 'circle' } })
    const chatId = dotChatId(dot.id)
    s.onTurnStart(chatId, 'Check the schedule.')
    s.record({ type: 'message-done', chatId, messageId: 'intro', text: 'Two slots are free.' })
    s.record({ type: 'dot-setup', chatId, id: 'q', proposal: {
      cards: [{ kind: 'question', question: 'Which day?', options: ['Monday', 'Tuesday'] }]
    } })
    s.record({ type: 'message-done', chatId, messageId: 'tail', text: 'Pick either slot.' })
    s.record({ type: 'turn-done', chatId, reason: 'complete' })
    expect(s.memoryOf(dot).list('', 'work').map((item) => item.text)).toEqual(['Two slots are free.'])
  })

  it('memory: lists the job and notes, saves edits, refuses paths outside', () => {
    const { s } = service()
    const d = s.create({ name: 'Scout', look: { color: 'blue', shape: 'circle' } })
    s.saveNote(d.id, 'notes/clients.md', '# Clients\n- Jess at Oak & Ember')
    const notes = s.saveNote(d.id, 'instructions.md', 'Watch the site.')
    expect(notes.map((n) => [n.file, n.title])).toEqual([
      ['instructions.md', 'Job'],
      ['notes/clients.md', 'clients']
    ])
    expect(() => s.saveNote(d.id, '../escape.md', 'x')).toThrow()
    expect(() => s.saveNote(d.id, 'notes/../../x.md', 'x')).toThrow()
  })

  it('launch: its note, its own connectors only, and a key that changes when its setup does', async () => {
    const { s } = service()
    const d = s.create({ name: 'Penny', look: { color: 'amber', shape: 'hexagon' } })
    const before = s.launch(dotChatId(d.id), 'pi')!
    expect(before.note).toContain('You are Penny')
    expect(before.note).toContain('helm-browser help')
    expect(before.selection).toEqual({ helm: [], user: [], project: [] })
    await s.apply({ dotId: d.id, card: { kind: 'app', app: 'github', why: '' } })
    const after = s.launch(dotChatId(d.id), 'claude', { computer: true, terminal: true, apps: ['github'] })!
    expect(after.selection.helm).toEqual(['github'])
    expect(after.note).toContain('Connected apps: github')
    expect(after.note).toContain('Linux commands')
    expect(after.note).toContain('Use dot_setup')
    expect(after.key).not.toBe(before.key)
    expect(s.launch('chat-1')).toBeUndefined()
    expect(s.isDot(dotChatId(d.id))).toBe(true)
  })

  it('refreshes the identity and capabilities without including another profile or stale apps', () => {
    const { s } = service({ owner: () => 'Morgan' })
    const d = s.create({ name: 'Beacon', look: { color: 'blue', shape: 'circle', character: 'owl' } })
    const id = dotChatId(d.id)
    s.update({ id: d.id, setupDone: true, connectors: ['Gmail', 'Old App'] })
    s.saveNote(d.id, 'instructions.md', 'Check public websites.')
    s.saveNote(d.id, 'notes/results.md', 'Yesterday was fine.')
    const before = s.launch(id, 'claude', { computer: true, terminal: true, apps: ['Gmail'] })!
    expect(before.note).toContain('Beacon, Morgan’s Hero in Tinihero (Hoot)')
    expect(before.note).toContain('Check public websites.')
    expect(before.note).toContain('notes/results.md')
    expect(before.note).toContain('Connected apps: Gmail')
    expect(before.note).not.toContain('Old App')
    s.update({ id: d.id, name: 'Signal' })
    const after = s.launch(id, 'claude', { computer: false, terminal: false, apps: [] })!
    expect(after.key).not.toBe(before.key)
    expect(after.note).toContain('Signal, Morgan’s Hero')
    expect(after.note).toContain('Connected apps: none')
    expect(after.note).not.toContain('browser_screenshot')
  })

  it('a trigger asks the window for the turn and resolves when that chat’s turn ends; one at a time', async () => {
    const { s, pushed } = service()
    const d = s.create({ name: 'Scout', look: { color: 'blue', shape: 'circle' } })
    const chat = dotChatId(d.id)
    const first = s.fire(d.id, { label: 'one', text: 'do one' })
    const second = s.fire(d.id, { label: 'two', text: 'do two' })
    await vi.waitFor(() => expect(pushed.filter(([c]) => c === DOTS_IPC.turn)).toHaveLength(1))
    s.onTurnStart(chat)
    s.record({ type: 'turn-done', chatId: chat, reason: 'complete' })
    expect(await first).toEqual({ reason: 'complete' })
    await vi.waitFor(() => expect(pushed.filter(([c]) => c === DOTS_IPC.turn)).toHaveLength(2))
    expect((pushed.filter(([c]) => c === DOTS_IPC.turn)[1]![1] as DotTurn).label).toBe('two')
    // Nobody starts it (the window is gone): an honest error, never a hang.
    expect(await second).toMatchObject({ reason: 'error' })
  })

  it('a schedule run is a turn in the dot’s chat', async () => {
    const { s, pushed } = service()
    const d = s.create({ name: 'Penny', look: { color: 'amber', shape: 'hexagon' } })
    const a = { id: 'a1', dot: d.id, prompt: 'Chase late invoices', schedule: { kind: 'weekly', days: [1], time: '9:00' } } as unknown as Automation
    const run = s.runDot(a, 'schedule')
    await vi.waitFor(() => expect(pushed.some(([c]) => c === DOTS_IPC.turn)).toBe(true))
    const turn = pushed.find(([c]) => c === DOTS_IPC.turn)![1] as DotTurn
    expect(turn.text).toContain('(Hero trigger: your schedule')
    expect(turn.text).toContain('Your task: Chase late invoices')
    s.onTurnStart(turn.chatId)
    s.record({ type: 'turn-done', chatId: turn.chatId, reason: 'complete' })
    expect(await run).toEqual({ reason: 'complete' })
  })

  it('releases both trigger waiters when a turn never starts', async () => {
    vi.useFakeTimers()
    try {
      const { s } = service()
      const dot = s.create({ name: 'Scout', look: { color: 'blue', shape: 'circle' } })
      const run = s.fire(dot.id, { label: 'No window', text: 'check it' })
      await vi.advanceTimersByTimeAsync(201)
      expect(await run).toMatchObject({ reason: 'error' })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('removing a dot removes its schedules and keeps its folder', async () => {
    const { s, auto } = service()
    const d = s.create({ name: 'Penny', look: { color: 'amber', shape: 'hexagon' } })
    await s.apply({ dotId: d.id, card: { kind: 'schedule', schedule: { kind: 'daily', time: '9:00' }, task: 'x', why: '' } })
    await s.remove(d.id)
    expect(auto.list).toEqual([])
    expect(readFileSync(join(d.dir, 'instructions.md'), 'utf8')).toBe('')
  })
})

describe('dots: watchers (code checks, the AI wakes only on a hit)', () => {
  const deps = (o: Partial<{ get: () => Promise<number | null>; gh: () => Promise<string>; searchMail: () => Promise<string> }> = {}) => ({
    get: o.get ?? (async () => 200),
    gh: o.gh ?? (async () => '[]'),
    searchMail: o.searchMail ?? (async () => '[]'),
    now: () => 5
  })
  const site = { id: 'w', kind: 'site' as const, target: 'site.example.com', task: 'Find the cause', enabled: true }

  it('site: one failure never wakes it, two in a row do, once per outage', async () => {
    const down = deps({ get: async () => null })
    const r1 = await checkSite(site, {}, down)
    expect(r1.hit).toBeUndefined()
    const r2 = await checkSite(site, r1.state, down)
    expect(r2.hit?.label).toBe('site.example.com stopped answering')
    expect(r2.hit?.text).toContain('Your task: Find the cause')
    expect((await checkSite(site, r2.state, down)).hit).toBeUndefined()
    const up = await checkSite(site, r2.state, deps())
    expect(up.state).toMatchObject({ fails: 0, down: false })
    expect((await checkSite(site, { fails: 1 }, deps({ get: async () => 503 }))).hit).toBeDefined()
    expect((await checkSite(site, { fails: 1 }, deps({ get: async () => 404 }))).hit).toBeUndefined()
  })

  it('github: the first check is only a baseline; later ones fire for new numbers', async () => {
    const w = { id: 'g', kind: 'github' as const, target: 'o/r', task: 'Triage it', enabled: true, github: { issues: true, prs: true } }
    const page = (n: number[]) => JSON.stringify(n.map((x) => ({ number: x, title: `t${x}`, html_url: `u${x}`, user: { login: 'jess' }, ...(x === 13 ? { pull_request: {} } : {}) })))
    const base = await checkGithub(w, {}, deps({ gh: async () => page([10, 11]) }))
    expect(base).toEqual({ state: { seen: 11, lastCheck: 5 } })
    const hit = await checkGithub(w, base.state, deps({ gh: async () => page([10, 11, 12, 13]) }))
    expect(hit.hit?.label).toBe('2 new issues and pull requests in o/r')
    expect(hit.hit?.text).toContain('pull request #13 "t13" by jess')
    expect(hit.state.seen).toBe(13)
    const one = await checkGithub({ ...w, github: { issues: false, prs: true } }, base.state, deps({ gh: async () => page([12, 13]) }))
    expect(one.hit?.label).toBe('New pull request #13 in o/r: t13')
    const broken = await checkGithub(w, base.state, deps({ gh: async () => Promise.reject(new Error('gh is signed out: run gh auth login.')) }))
    expect(broken.state.problem).toBe('gh is signed out: run gh auth login.')
  })

  it('email: a Gmail search by senders; baseline first, then new message ids', async () => {
    expect(mailQuery('jess@oakandember.example, @site.example.com')).toBe('from:(jess@oakandember.example OR @site.example.com) newer_than:2d')
    const w = { id: 'e', kind: 'email' as const, target: 'jess@oakandember.example', task: 'Draft a reply', enabled: true }
    const mails = (ids: string[]) => JSON.stringify({ threads: ids.map((id) => ({ id, from: 'Jess <jess@oakandember.example>', subject: `Re ${id}` })) })
    const base = await checkEmail(w, {}, deps({ searchMail: async () => mails(['m1']) }), ['gmail'])
    expect(base.hit).toBeUndefined()
    const hit = await checkEmail(w, base.state, deps({ searchMail: async () => mails(['m2', 'm1']) }), ['gmail'])
    expect(hit.hit?.label).toBe('New email from Jess: Re m2')
    expect(hit.hit?.text).toContain('message id m2')
    expect(parseMail('id: abcdef123 something')).toEqual([{ id: 'abcdef123', from: '', subject: '' }])
  })

  it('finds the connector and the search tool by their usual names', () => {
    expect(matchConnector('gmail', ['github', 'claude_ai_Gmail'])).toBe('claude_ai_Gmail')
    expect(matchConnector('email', ['outlook-mail'])).toBe('outlook-mail')
    expect(matchConnector('figma', ['github'])).toBeNull()
    expect(pickSearchTool([{ name: 'send_message' }, { name: 'search_threads' }])).toBe('search_threads')
    expect(pickSearchTool([{ name: 'list_messages' }])).toBe('list_messages')
    expect(pickSearchTool([{ name: 'send_message' }])).toBeNull()
  })

  it('the note says what a trigger is and the send rule, and asks for the interview only while new', () => {
    const d = { id: 'x', name: 'Penny', look: { color: 'a', shape: 'b' }, role: '', brain: 'claude' as const, model: '', effort: '', aiChosen: false, connectors: [], watches: [], dir: '/d', setupDone: false, createdAt: 0, updatedAt: 0 }
    const n = dotNote(d, { job: '', notes: [], schedules: [], brain: 'claude' })
    expect(n).toContain('## Setup')
    expect(n).toContain('Hero trigger message')
    expect(n).toContain('get the owner’s approval')
    expect(n).toContain('Your private browser is unavailable')
    expect(n).not.toContain('call browser_needs_you')
    expect(dotNote({ ...d, setupDone: true }, { job: 'Chase invoices', notes: ['notes/a.md'], schedules: ['Mondays at 9:00: Chase'], brain: 'claude' })).not.toContain('## Setup')
  })
})

describe('what a dot wears', () => {
  it('nothing: a bot is a body and two eyes (the wear is still kept in the data)', () => {
    const blob = readFileSync(join(__dirname, '../../renderer/src/components/dots/Blob.tsx'), 'utf8')
    for (const w of AVATAR_WEAR) expect(blob, w).not.toContain(`'${w}'`)
  })
})
