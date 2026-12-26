import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeEngine } from '@shared/fake-engine'
import { dotCallWireText } from '@shared/dot-call'
import { applyMirrorOps, isDesktopIn, mirrorOps } from '@shared/dots-link'
import type { EngineEvent } from '@shared/engine'
import type { Dot, DotView } from '@shared/dots'
import { ChatManager } from '../main/chat-manager'
import { DotService } from '../main/dots/service'
import { HeadlessHelm } from './headless'
import { RunnerDots, chatFor } from './dots'
import { GuardAsks } from '../main/dots/asks'
import { importBundle } from './import'

const dirs: string[] = []
const helms: HeadlessHelm[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'helm-runner-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const h of helms.splice(0)) h.stop()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

// Only backstops: a busy Mac may answer late, an idle one answers in milliseconds.
vi.setConfig({ testTimeout: 30_000 })
const until = async (ok: () => boolean, ms = 20_000) => {
  const t0 = Date.now()
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

function rig(script?: ConstructorParameters<typeof FakeEngine>[0]) {
  const dir = tmp()
  const fake = new FakeEngine({ stepMs: 0, ...script })
  let helm: HeadlessHelm
  const asks = new GuardAsks((e) => helm.onEvent(e))
  const chats = new ChatManager(() => fake, (e: EngineEvent) => helm.onEvent(e))
  let changes = 0
  helm = new HeadlessHelm({
    chats,
    file: join(dir, 'chats.json'),
    respondOwn: (_c, r, a) => asks.respond(r, a),
    denyOwn: (c) => void asks.denyChat(c),
    changed: () => void changes++,
    saveMs: 5
  })
  helms.push(helm)
  return { dir, helm, chats, asks, changes: () => changes }
}

const dotView = (dir: string): DotView => ({ id: 'd1', name: 'Penny', look: { color: 'blue', shape: 'circle' }, role: '', brain: 'claude', model: 'sonnet', effort: '', aiChosen: false, connectors: [], watches: [], dir, setupDone: false, createdAt: 1, updatedAt: 1, schedules: [], watchState: {} })

describe('dots link wire', () => {
  it('mirrors a timeline with one splice and rebuilds it', () => {
    const a = [{ id: 1 }, { id: 2, t: 'he' }].map((x) => JSON.stringify(x))
    const b = [{ id: 1 }, { id: 2, t: 'hello' }, { id: 3 }].map((x) => JSON.stringify(x))
    const ops = mirrorOps(a, b)!
    expect(ops).toEqual([{ at: 1, del: 1, items: [{ id: 2, t: 'hello' }, { id: 3 }] }])
    expect(applyMirrorOps(a.map((s) => JSON.parse(s)), ops)).toEqual(b.map((s) => JSON.parse(s)))
    expect(mirrorOps(b, b)).toBeNull()
    expect(applyMirrorOps([{ id: 1 }, { id: 2 }, { id: 3 }], mirrorOps(['1', '2', '3'], ['1', '3'])!)).toEqual([{ id: 1 }, { id: 3 }])
  })

  it('takes only the desktop messages it knows', () => {
    expect(isDesktopIn({ k: 'dots-sub' })).toBe(true)
    expect(isDesktopIn({ k: 'dots-call', id: '1', method: 'create', args: [{}] })).toBe(true)
    expect(isDesktopIn({ k: 'dots-call', id: '1', method: 'rm -rf', args: [] })).toBe(false)
    expect(isDesktopIn({ k: 'dots-import', id: '1', bundle: null })).toBe(false)
    expect(isDesktopIn({ k: 'prompt' })).toBe(false)
  })
})

describe('HeadlessHelm (the window, without a window)', () => {
  it('stops a send while the dot’s engine is still opening', async () => {
    const r = rig()
    const chat = chatFor(dotView(r.dir))
    const realStart = r.chats.start.bind(r.chats)
    let open!: () => void
    const gate = new Promise<void>((done) => { open = done })
    vi.spyOn(r.chats, 'start').mockImplementation(async (request) => {
      await gate
      return realStart(request)
    })
    const model = vi.spyOn(r.chats, 'send')
    const turn = r.helm.send(chat.id, 'Do not run this', { create: chat })
    r.helm.cancel(chat.id)
    open()
    await turn
    expect(model).not.toHaveBeenCalled()
    expect(r.helm.chat(chat.id)?.timeline.at(-1)).toMatchObject({ kind: 'stopped' })
    await r.helm.send(chat.id, 'Try again')
    expect(model).toHaveBeenCalledTimes(1)
    r.helm.stop()
  })

  it('runs a turn in a new chat and saves it', async () => {
    const r = rig()
    const chat = { ...chatFor(dotView(r.dir)), dir: r.dir }
    await r.helm.send(chat.id, 'hello', { create: chat, trigger: 'Every day at 9:00' })
    await until(() => !r.helm.chat(chat.id)!.running && r.helm.chat(chat.id)!.timeline.some((i) => i.kind === 'text'))
    const c = r.helm.chat(chat.id)!
    expect(c.timeline[0]).toMatchObject({ kind: 'user', text: 'hello', trigger: 'Every day at 9:00' })
    expect(c.engine?.brain).toBe('claude')
    r.helm.saveNow()
    const reloaded = new HeadlessHelm({ chats: r.chats, file: join(r.dir, 'chats.json'), changed: () => undefined })
    helms.push(reloaded)
    expect(reloaded.chat(chat.id)?.timeline).toEqual(c.timeline)
  })

  it('imports the legacy chat once and preserves its deletion across reloads', () => {
    const dir = tmp()
    const file = join(dir, 'chats.json')
    const chat = chatFor(dotView(dir))
    const legacy = JSON.stringify({ chats: { [chat.id]: chat } })
    writeFileSync(file, legacy)
    const open = () => {
      const helm = new HeadlessHelm({
        chats: new ChatManager(() => new FakeEngine(), () => undefined),
        file, changed: () => undefined
      })
      helms.push(helm)
      return helm
    }
    const imported = open()
    expect(imported.chat(chat.id)).toEqual(chat)
    imported.dispatch({ type: 'chat/delete', id: chat.id })
    imported.stop()
    expect(open().chat(chat.id)).toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe(legacy)
  })

  it('queues a message while the chat works and sends it after', async () => {
    const r = rig({ stepMs: 5 })
    const chat = { ...chatFor(dotView(r.dir)), dir: r.dir }
    void r.helm.send(chat.id, 'first', { create: chat })
    await until(() => r.helm.chat(chat.id)!.running)
    r.helm.say(chat.id, 'second')
    expect(r.helm.chat(chat.id)!.queue?.length).toBe(1)
    await until(() => r.helm.chat(chat.id)!.timeline.filter((i) => i.kind === 'user').length === 2 && !r.helm.chat(chat.id)!.running)
    expect(r.helm.chat(chat.id)!.queue ?? []).toEqual([])
  })

  it('answers a brain card on Ask for approval', async () => {
    const r = rig({ stepMs: 2 })
    const chat = { ...chatFor(dotView(r.dir)), dir: r.dir, access: 'ask' as const }
    void r.helm.send(chat.id, 'please ask before you run the tests', { create: chat })
    await until(() => r.helm.chat(chat.id)!.timeline.some((i) => i.kind === 'approval' && i.state === 'waiting'))
    const card = r.helm.chat(chat.id)!.timeline.find((i) => i.kind === 'approval')!
    expect(r.helm.respond(chat.id, card.id, true)).toBe(true)
    await until(() => !r.helm.chat(chat.id)!.running)
    expect(r.helm.chat(chat.id)!.timeline.find((i) => i.id === card.id)).toMatchObject({ state: 'allowed' })
    expect(r.helm.respond(chat.id, card.id, true)).toBe(false)
  })

  it('uses a question card for a spoken request even when the dot normally has Bypass permissions', async () => {
    const r = rig({
      script: [
        { do: 'text', text: 'On it.' },
        { do: 'approval-tool', kind: 'bash', title: 'Send an email to Jess?', summary: 'Sent' },
        { do: 'text', text: 'The email was sent.' }
      ]
    })
    const chat = chatFor(dotView(r.dir))
    const words = dotCallWireText('80CD27C5-8CA2-45CD-96D5-73A86DB86329', 'Send the draft to Jess.')
    void r.helm.send(chat.id, words, { create: chat })
    await until(() => r.helm.chat(chat.id)!.timeline.some((i) => i.kind === 'approval' && i.state === 'waiting'))
    const waiting = r.helm.chat(chat.id)!
    const card = waiting.timeline.find((i) => i.kind === 'approval')!
    expect(waiting.access).toBe('full')
    expect(waiting.engine?.access).toBe('ask')
    expect(waiting.running).toBe(true)
    expect(waiting.timeline.some((i) => i.kind === 'text' && i.text.includes('On it.'))).toBe(true)
    expect(waiting.timeline.some((i) => i.kind === 'text' && i.text.includes('was sent'))).toBe(false)
    expect(r.helm.respond(chat.id, card.id, true)).toBe(true)
    await until(() => !r.helm.chat(chat.id)!.running)
    expect(r.helm.chat(chat.id)!.timeline.some((i) => i.kind === 'text' && i.text.includes('was sent'))).toBe(true)
  })

  it('shows the guard’s own cards and answers them', async () => {
    const r = rig()
    const chat = { ...chatFor(dotView(r.dir)), dir: r.dir }
    r.helm.dispatch({ type: 'chat/create', chat, quiet: true })
    const answer = r.asks.ask(chat.id, { title: 'Send an email to a client', detail: 'gmail send' })
    const card = r.helm.chat(chat.id)!.timeline.find((i) => i.kind === 'approval')!
    expect(card).toMatchObject({ state: 'waiting', title: 'Send an email to a client' })
    expect(r.helm.respond(chat.id, card.id, false)).toBe(true)
    expect(await answer).toBe(false)
    expect(r.helm.chat(chat.id)!.timeline.find((i) => i.id === card.id)).toMatchObject({ state: 'denied' })
  })
})

describe('moving dots in', () => {
  it('gives each dot a folder here, its files, its chat (no old session) and its schedules', () => {
    const r = rig()
    const root = join(r.dir, 'Dots')
    const service = new DotService({
      dataDir: join(r.dir, 'state'),
      root: () => root,
      push: () => undefined,
      automations: () => null,
      connectorNames: async () => [],
      watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' }
    })
    const dot: Dot = { id: 'abc', name: 'Iris', look: { color: 'pink', shape: 'star4' }, role: 'Inbox', brain: 'claude', model: 'sonnet', effort: '', aiChosen: true, connectors: [], watches: [], dir: '/Users/someone/Helm/Dots/iris', setupDone: true, createdAt: 1, updatedAt: 1 }
    const chat = { ...chatFor({ ...dotView('/Users/someone/Helm/Dots/iris'), id: 'abc' }), sessionId: 'old-session', timeline: [{ kind: 'user', id: 'u1', text: 'hi', at: 5 }] } as never
    const saved: unknown[] = []
    const bundle = {
      v: 1,
      dots: [dot],
      files: { abc: [{ file: 'instructions.md', text: 'Answer client emails.' }, { file: 'notes/clients.md', text: 'Acme' }, { file: '../escape.md', text: 'no' }] },
      chats: [chat],
      automations: [{ id: 'a1', dot: 'abc', name: 'Iris: check', prompt: 'check', workspace: '/Users/someone/Helm/Dots/iris' }]
    }
    const result = importBundle(bundle, { dataDir: r.dir, dotsRoot: root, helm: r.helm, saveAutomation: (a) => saved.push(a), adopt: (d, w) => service.adopt(d, w) })
    expect(result).toEqual({ moved: 1, skipped: 0 })
    const here = service.get('abc')!
    expect(here.dir).toBe(join(root, 'iris'))
    expect(readFileSync(join(here.dir, 'instructions.md'), 'utf8')).toBe('Answer client emails.')
    expect(readFileSync(join(here.dir, 'notes', 'clients.md'), 'utf8')).toBe('Acme')
    expect(existsSync(join(root, 'escape.md'))).toBe(false)
    const c = r.helm.chat('dot_abc')!
    expect(c.dir).toBe(here.dir)
    expect(c.sessionId).toBeUndefined()
    expect(c.pendingNote).toMatch(/moved/)
    expect(saved).toEqual([{ dot: 'abc', name: 'Iris: check', prompt: 'check', workspace: here.dir }])
    // The same bundle again moves nothing twice.
    expect(importBundle(bundle, { dataDir: r.dir, dotsRoot: root, helm: r.helm, saveAutomation: () => undefined, adopt: (d, w) => service.adopt(d, w) })).toEqual({ moved: 0, skipped: 1 })
    service.stop()
  })
})

describe('RunnerDots', () => {
  it('runs a schedule’s turn in the dot’s chat, after a running one', async () => {
    const r = rig({ stepMs: 3 })
    const d = new RunnerDots(r.helm, () => undefined)
    const v = dotView(r.dir)
    d.push('helm:dots:changed', { dots: [v] })
    expect(d.deliver('d1', 'first')).toBeNull()
    await until(() => r.helm.chat('dot_d1')?.running === true)
    d.push('helm:dots:turn', { dotId: 'd1', chatId: 'dot_d1', label: 'Every day', text: 'do the thing', at: 1 })
    await until(() => {
      d.tick()
      return r.helm.chat('dot_d1')!.timeline.some((i) => i.kind === 'user' && i.trigger === 'Every day')
    })
    expect(d.deliver('nope', 'x')).toMatch(/not on this computer/)
  })
})
