/**
 * The Mac's side (main/dots/remote.ts) against the dots computer's real link (runner/link.ts),
 * in one process on 127.0.0.1: pair, see the dots, create one, talk to it, see its chat mirrored,
 * answer through it, move a Mac dot over. Fake brain, scratch folders.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeEngine, type FakeStep } from '@shared/fake-engine'
import { DOTS_IPC, dotChatId, type Dot, type DotsState } from '@shared/dots'
import { applyMirrorOps, DOTS_REMOTE_IPC, type RemoteChatPush, type DotsRemoteStatus } from '@shared/dots-link'
import type { EngineEvent } from '@shared/engine'
import type { PhoneIn, PhoneOut } from '@shared/phone-link'
import { ChatManager } from '../main/chat-manager'
import { DotService } from '../main/dots/service'
import { RemoteDots } from '../main/dots/remote'
import { HeadlessHelm } from './headless'
import { chatFor, RunnerDots } from './dots'
import { GuardAsks } from '../main/dots/asks'
import { RunnerLink } from './link'
import { setAdopter } from './import'
import { cleanDotTimeline } from '../renderer/src/lib/dot-messages'

const dirs: string[] = []
const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'helm-remote-'))
  dirs.push(d)
  return d
}
const until = async (ok: () => boolean, ms = 8_000) => {
  const t0 = Date.now()
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 15))
  }
}
const noWatch = { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' }

async function runner(script?: readonly FakeStep[]) {
  const dir = tmp()
  const fake = new FakeEngine({ stepMs: 1, ...(script ? { script } : {}) })
  let helm: HeadlessHelm
  const asks = new GuardAsks((e) => helm.onEvent(e))
  const chats = new ChatManager(() => fake, (e: EngineEvent) => helm.onEvent(e))
  let link: RunnerLink | null = null
  helm = new HeadlessHelm({
    chats,
    file: join(dir, 'chats.json'),
    respondOwn: (_c, r, a) => asks.respond(r, a),
    denyOwn: (c) => void asks.denyChat(c),
    changed: () => link?.changed(),
    saveMs: 5
  })
  const dots = new RunnerDots(helm, () => link?.dotsChanged())
  const saved: unknown[] = []
  const service = new DotService({
    dataDir: join(dir, 'state'),
    root: () => join(dir, 'Dots'),
    push: (c, p) => dots.push(c, p),
    automations: () => null,
    connectorNames: async () => [],
    watch: noWatch
  })
  dots.attach(service)
  service.start()
  setAdopter((d, w) => service.adopt(d, w))
  link = new RunnerLink({
    dataDir: dir,
    dotsRoot: join(dir, 'Dots'),
    name: 'test-vm (dots)',
    helm,
    dots,
    runNow: async () => null,
    saveAutomation: (raw) => saved.push(raw),
    log: () => undefined,
    reloadDots: () => service.hello()
  })
  const port = await link.listen('127.0.0.1', 0)
  stops.push(() => helm.stop(), () => link!.close(), () => service.stop())
  return { dir, helm, chats, link, port, service, saved }
}

function mac(dir: string, local: DotService | null = null, WebSocketImpl?: typeof WebSocket, tunnel?: { local(): Promise<number>; why: string | undefined; close(): void }) {
  const pushed: [string, unknown][] = []
  const remote = new RemoteDots({
    file: join(dir, 'dots-remote.json'),
    name: 'Test Mac',
    WebSocketImpl,
    ...(tunnel ? { tunnel } : {}),
    push: (c, p) => pushed.push([c, p]),
    local: {
      state: () => local?.state() ?? { dots: [] },
      exportAll: () => local?.exportAll() ?? { dots: [], watchState: {} },
      automations: () => [],
      remove: async (id) => local?.remove(id),
      hello: () => local?.hello()
    },
    retryMs: [50, 200]
  })
  stops.push(() => remote.stop())
  const last = <T>(ch: string) => [...pushed].reverse().find(([c]) => c === ch)?.[1] as T | undefined
  const chats = () => {
    const m = new Map<string, Extract<RemoteChatPush, { items: unknown[] } | { gone: true }>>()
    for (const [c, p] of pushed) {
      if (c !== DOTS_REMOTE_IPC.chat) continue
      const update = p as RemoteChatPush
      if ('ops' in update) {
        const previous = m.get(update.chat)
        if (previous && 'items' in previous) m.set(update.chat, { chat: update.chat, head: update.head, items: applyMirrorOps(previous.items, update.ops) })
      } else m.set(update.chat, update)
    }
    return m
  }
  return { remote, pushed, last, chats }
}

describe('the Mac and its dots computer', () => {
  it('shares a pending screen list request and permits another after it settles', async () => {
    const dir = tmp()
    const sockets: ScreenSocket[] = []
    class ScreenSocket {
      onmessage?: (e: { data: string }) => void
      constructor(url: string) { if (url.endsWith('/v1/screen')) sockets.push(this) }
      close() {}
      send() {}
    }
    writeFileSync(join(dir, 'dots-remote.json'), JSON.stringify({ home: 'remote', host: '127.0.0.1', token: 'test-token' }))
    const { remote } = mac(dir, null, ScreenSocket as unknown as typeof WebSocket)
    const a = remote.listComputers()
    const b = remote.listComputers()
    expect(sockets).toHaveLength(1)
    const reply = (index: number) => sockets[index]?.onmessage?.({ data: JSON.stringify({ k: 'computers', host: {}, dots: [] }) })
    reply(0)
    await expect(a).resolves.toEqual({ host: {}, dots: [] })
    await expect(b).resolves.toEqual({ host: {}, dots: [] })
    const c = remote.listComputers()
    expect(sockets).toHaveLength(2)
    reply(1)
    await expect(c).resolves.toEqual({ host: {}, dots: [] })
  })

  it('pairs and stays connected through its own SSH tunnel, whatever port that has', async () => {
    const r = await runner()
    const dir = tmp()
    let closed = 0
    const tunnel = { port: r.port, why: undefined as string | undefined, local: async () => { if (tunnel.why) throw new Error(tunnel.why); return tunnel.port }, close: () => { closed++ } }
    const m = mac(dir, null, undefined, tunnel)
    expect(m.remote.pairedThrough('203.0.113.9')).toBe(false)
    await expect(m.remote.pairThrough('203.0.113.9', '000000')).rejects.toThrow('That code did not work')
    await m.remote.pairThrough('203.0.113.9', r.link.devices.newCode().code)
    await until(() => m.remote.status().state === 'online')
    expect(m.remote.status()).toMatchObject({ host: '203.0.113.9', ssh: true })
    expect(m.remote.pairedThrough('203.0.113.9')).toBe(true)
    // The iPhone and other Macs find computers on Tailscale; this one is not there.
    await expect(m.remote.findPairingTarget()).rejects.toThrow('iPhone')
    await expect(m.remote.pendingPairs()).resolves.toEqual([])
    m.remote.stop()

    // The next start: another tunnel, and first a line that is down.
    tunnel.why = 'The line is down.'
    const again = mac(dir, null, undefined, tunnel)
    await until(() => again.remote.status().why === 'The line is down.')
    tunnel.why = undefined
    await until(() => again.remote.status().state === 'online')
    again.remote.forget()
    expect(closed).toBe(1)
    expect(again.remote.status()).toEqual({ home: 'mac', state: 'off' })
  })

  it('sends updates that happened while there were no subscribed desktops', async () => {
    const r = await runner()
    const dir = tmp()
    const m = mac(dir)
    await m.remote.pair({ host: '127.0.0.1', port: r.port, code: r.link.devices.newCode().code })
    await until(() => m.remote.status().state === 'online')
    m.remote.setHome('remote')
    const { id } = await m.remote.call('create', [{ name: 'Iris', look: { color: 'pink', shape: 'circle' } }]) as { id: string }
    const chat = `dot_${id}`
    await m.remote.call('say', [id, 'Before disconnect'])
    await until(() => m.chats().has(chat))
    m.remote.stop()
    await until(() => r.link.devices.list().every((device) => !r.link.server.online(device.id)))
    await until(() => !r.helm.chat(chat)?.running)
    await r.helm.send(chat, 'While the Mac was away')
    await until(() => !r.helm.chat(chat)?.running)
    const reconnected = mac(dir)
    await until(() => reconnected.chats().has(chat))
    expect(reconnected.chats().get(chat)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ kind: 'user', text: 'While the Mac was away' })])
    })
  })

  it('keeps groups in the live dots list sent to a desktop', async () => {
    const r = await runner()
    const m = mac(tmp())
    await m.remote.pair({ host: '127.0.0.1', port: r.port, code: r.link.devices.newCode().code })
    await until(() => m.remote.status().state === 'online')
    m.remote.setHome('remote')
    const a = r.service.create({ name: 'Iris', look: { color: 'pink', shape: 'circle' } })
    const b = r.service.create({ name: 'Penny', look: { color: 'blue', shape: 'circle' } })
    const group = r.service.createGroup([a.id, b.id], 'Team')
    await until(() => m.last<DotsState>(DOTS_IPC.changed)?.dots.length === 2)
    await until(() => m.last<DotsState>(DOTS_IPC.changed)?.groups?.[0]?.id === group.id, 500)
    expect(m.last<DotsState>(DOTS_IPC.changed)?.groups).toEqual([group])
  })

  it('only reads the changed history and forwards a small patch to the window', async () => {
    const r = await runner()
    const m = mac(tmp())
    const make = (name: string) => {
      const dot = r.service.create({ name, look: { color: 'pink', shape: 'circle' } })
      const timeline = Array.from({ length: 2000 }, (_, i) => ({ kind: 'text' as const, id: `a${i}`, text: 'A'.repeat(512), done: true }))
      const chat = { ...chatFor(dot), timeline }
      r.helm.dispatch({ type: 'chat/create', chat, quiet: true })
      return { dot, chat }
    }
    const active = make('Iris')
    const idle = make('Penny')
    await m.remote.pair({ host: '127.0.0.1', port: r.port, code: r.link.devices.newCode().code })
    await until(() => m.remote.status().state === 'online')
    m.remote.setHome('remote')
    await until(() => m.chats().has(active.chat.id) && m.chats().has(idle.chat.id))
    const oldMap = vi.spyOn(idle.chat.timeline, 'map')
    const offset = m.pushed.length
    await m.remote.call('say', [active.dot.id, 'Stream a reply'])
    await until(() => m.pushed.slice(offset).some(([channel, payload]) => channel === DOTS_REMOTE_IPC.chat && (payload as RemoteChatPush).chat === dotChatId(active.dot.id)))
    const update = m.last<RemoteChatPush>(DOTS_REMOTE_IPC.chat)!
    expect(update).toHaveProperty('ops')
    expect(Buffer.byteLength(JSON.stringify(update))).toBeLessThan(4000)
    expect(oldMap).not.toHaveBeenCalled()
    expect(m.chats().get(active.chat.id)).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ text: 'Stream a reply' })]) })
  })

  it('pairs, shows its dots, creates one, talks to it and sees the chat', async () => {
    const r = await runner()
    const m = mac(tmp())
    const { code } = r.link.devices.newCode()
    await expect(m.remote.pair({ host: '127.0.0.1', port: r.port, code: '000000' })).rejects.toThrow(/did not work/)
    const { code: fresh } = r.link.devices.newCode()
    expect(code).not.toBe(fresh)
    await m.remote.pair({ host: '127.0.0.1', port: r.port, code: fresh })
    await until(() => m.remote.status().state === 'online')
    expect(m.remote.status()).toMatchObject({ home: 'mac', name: 'test-vm (dots)', state: 'online' })
    // Still on "This Mac": a dots call runs here.
    expect(m.remote.route('list', [])).toBeNull()
    m.remote.setHome('remote')
    expect(m.last<DotsState>(DOTS_IPC.changed)).toMatchObject({ dots: [] })

    const made = (await m.remote.route('create', [{ name: 'Penny', look: { color: 'blue', shape: 'circle' } }])) as { id: string }
    expect(made.id).toBeTruthy()
    await until(() => (m.last<DotsState>(DOTS_IPC.changed)?.dots.length ?? 0) === 1)
    await m.remote.call('say', [made.id, 'hello there'])
    await until(() => {
      const c = m.chats().get(`dot_${made.id}`) as { head: { running?: boolean }; items: { kind: string }[] } | undefined
      return !!c && c.head.running === false && c.items.some((i) => i.kind === 'text')
    })
    const mirrored = m.chats().get(`dot_${made.id}`) as { items: { kind: string; text?: string }[] }
    // The mirror matches the dots computer's chat exactly.
    expect(JSON.parse(JSON.stringify(r.helm.chat(`dot_${made.id}`)!.timeline))).toEqual(mirrored.items)
    expect(mirrored.items[0]).toMatchObject({ kind: 'user', text: 'hello there' })

    // Back to this Mac: the screens drop the dots computer's chats and show the Mac's dots.
    m.remote.setHome('mac')
    expect(m.last<RemoteChatPush>(DOTS_REMOTE_IPC.chat)).toEqual({ chat: `dot_${made.id}`, gone: true })
    expect(m.last<DotsState>(DOTS_IPC.changed)).toEqual({ dots: [] })
  })

  it('steers a desktop follow-up and mirrors queued messages with cancellation', async () => {
    const r = await runner([
      { do: 'text', text: 'Looking through it now.' },
      { do: 'pause', ms: 550 },
      { do: 'pause', ms: 550 },
      { do: 'text', text: 'Done.' }
    ])
    const m = mac(tmp())
    await m.remote.pair({ host: '127.0.0.1', port: r.port, code: r.link.devices.newCode().code })
    await until(() => m.remote.status().state === 'online')
    m.remote.setHome('remote')
    const { id } = await m.remote.call('create', [{ name: 'Iris', look: { color: 'pink', shape: 'circle' } }]) as { id: string }
    const chat = `dot_${id}`
    const mirror = () => {
      const current = m.chats().get(chat)
      return current && !('gone' in current) ? current : undefined
    }
    await m.remote.call('say', [id, 'Look through the project'])
    await until(() => !!mirror()?.items.some((item) => (item as { kind?: string }).kind === 'text'))
    await m.remote.call('say', [id, 'Include the settings page'])
    await until(() => !!mirror()?.items.some((item) => (item as { steer?: string }).steer === 'landed'))
    expect(mirror()?.head.running).toBe(true)

    vi.spyOn(r.chats, 'steer').mockResolvedValueOnce(false)
    await m.remote.call('say', [id, 'Wait for the next turn'])
    await m.remote.call('say', [id, 'Cancel this note', null, 'queue'])
    const queue = () => mirror()?.head.queue as { id: string; text: string }[] | undefined
    await until(() => queue()?.length === 2)
    expect(queue()?.map((item) => item.text)).toEqual(['Wait for the next turn', 'Cancel this note'])
    await m.remote.call('queueItem', [id, queue()![1]!.id, 'remove'])
    await until(() => queue()?.length === 1)
    await until(() => !!r.helm.chat(chat)?.timeline.some((item) => item.kind === 'user' && item.text === 'Wait for the next turn'))
    expect(r.helm.chat(chat)?.timeline.some((item) => item.kind === 'user' && item.text === 'Cancel this note')).toBe(false)
    await until(() => mirror()?.head.running === false)
  })

  it('keeps the real reply and phone reactions when a VM dot saves a private note', async () => {
    const answer = 'Got it. Finding things will be my main job.'
    const r = await runner([
      { do: 'text', text: answer },
      { do: 'message-done' },
      { do: 'tool', kind: 'other', title: 'Saved life.md', tool: 'mcp__helm-browser__dot_note', detail: 'notes/life.md' },
      { do: 'text', text: 'Updated life.md.' }
    ])
    const m = mac(tmp())
    await m.remote.pair({ host: '127.0.0.1', port: r.port, code: r.link.devices.newCode().code })
    await until(() => m.remote.status().state === 'online')
    m.remote.setHome('remote')
    const { id } = await m.remote.call('create', [{ name: 'Iris', look: { color: 'pink', shape: 'circle' } }]) as { id: string }
    const chat = `dot_${id}`
    r.service.saveNote(id, 'notes/life.md', 'Finding things is the main job.')
    await m.remote.call('say', [id, 'Finding things will be my main job.'])
    await until(() => r.helm.chat(chat)?.running === false)
    const timeline = r.helm.chat(chat)!.timeline
    expect(timeline.filter((i) => i.kind === 'text')).toHaveLength(2)
    const delivered = cleanDotTimeline(timeline).filter((i) => i.kind === 'text')
    expect(delivered.map((i) => i.text)).toEqual([answer])
    const reply = delivered[0]!.id

    const code = r.link.devices.newCode().code
    const response = await fetch(`http://127.0.0.1:${r.port}/v1/pair`, {
      method: 'POST',
      body: JSON.stringify({ code, name: 'Test iPhone' })
    })
    expect(response.ok).toBe(true)
    const { token } = await response.json() as { token: string }
    const ws = new WebSocket(`ws://127.0.0.1:${r.port}/v1/link`)
    stops.push(() => ws.close())
    const messages: PhoneOut[] = []
    ws.addEventListener('message', (e) => messages.push(JSON.parse(String(e.data)) as PhoneOut))
    await until(() => ws.readyState === WebSocket.OPEN)
    ws.send(JSON.stringify({ k: 'hello', token, v: 1 }))
    await until(() => messages.some((msg) => msg.k === 'hello'))
    const send = (msg: PhoneIn) => ws.send(JSON.stringify(msg))
    send({ k: 'open', chat })
    await until(() => messages.some((msg) => msg.k === 'page' && msg.chat === chat))
    const page = messages.find((msg) => msg.k === 'page' && msg.chat === chat)
    expect(page?.k === 'page' && page.items.filter((item) => item.kind === 'text').map((item) => item.text)).toEqual([answer])
    send({ k: 'dot-pin', id: 'pin', dot: id, pinned: true })
    send({ k: 'dot-menu', id: 'group', dot: id, action: { kind: 'group', group: 'Agency' } })
    send({ k: 'dot-menu', id: 'hide', dot: id, action: { kind: 'hidden', hidden: true } })
    send({ k: 'dot-menu', id: 'rename', dot: id, action: { kind: 'rename', name: 'Studio Inbox' } })
    send({ k: 'dot-menu', id: 'unread', dot: id, action: { kind: 'unread', unread: true } })
    send({ k: 'dot-menu', id: 'react', dot: id, action: { kind: 'react', item: reply, emoji: '🎉' } })
    await until(() => messages.filter((msg) => msg.k === 'ack' && msg.ok).length === 6)
    await until(() => messages.some((msg) => msg.k === 'dots' && msg.dots.some((dot) =>
      dot.id === id && dot.pinned && dot.group === 'Agency' && dot.hidden && dot.name === 'Studio Inbox' && dot.unread
    )))
    await until(() => {
      const mirrored = m.chats().get(chat)
      return !!mirrored && !('gone' in mirrored) && !!mirrored.head.dotReactions
    })
    expect(m.last<DotsState>(DOTS_IPC.changed)?.dots.find((dot) => dot.id === id))
      .toMatchObject({ name: 'Studio Inbox', pinned: true, group: 'Agency', hidden: true })
    expect(m.chats().get(chat)).toMatchObject({ head: { needsYou: true, dotReactions: { [reply]: '🎉' } } })

    await m.remote.call('chatMenu', [id, { kind: 'react', item: reply, emoji: null }])
    await until(() => messages.some((msg) => msg.k === 'delta' && msg.head?.reactions && !msg.head.reactions[reply]))
    const newPrimary = r.service.create({ name: 'Scout', look: { color: 'blue', shape: 'circle' } })
    send({ k: 'dot-menu', id: 'primary', dot: newPrimary.id, action: { kind: 'primary' } })
    await until(() => messages.some((msg) => msg.k === 'dots' && msg.dots.filter((dot) => dot.primary).map((dot) => dot.id).join() === newPrimary.id))
    await until(() => m.last<DotsState>(DOTS_IPC.changed)?.dots.filter((dot) => dot.primary).map((dot) => dot.id).join() === newPrimary.id)
    send({ k: 'dot-menu', id: 'remove', dot: id, action: { kind: 'remove' } })
    await until(() => messages.some((msg) => msg.k === 'gone' && msg.chat === chat))
    await until(() => m.last<DotsState>(DOTS_IPC.changed)?.dots.length === 1)
  })

  it('moves the Mac’s dots over in one call, then removes them here', async () => {
    const r = await runner()
    const macDir = tmp()
    const local = new DotService({ dataDir: join(macDir, 'userData'), root: () => join(macDir, 'Dots'), push: () => undefined, automations: () => null, connectorNames: async () => [], watch: noWatch })
    stops.push(() => local.stop())
    const dot: Dot = { id: 'iris1', name: 'Iris', look: { color: 'pink', shape: 'star4' }, role: 'Inbox', brain: 'claude', model: 'sonnet', effort: '', aiChosen: true, connectors: [], watches: [], dir: join(macDir, 'Dots', 'iris'), setupDone: true, createdAt: 1, updatedAt: 1 }
    mkdirSync(join(dot.dir, 'notes'), { recursive: true })
    writeFileSync(join(dot.dir, 'instructions.md'), 'Answer client emails.')
    writeFileSync(join(dot.dir, 'notes', 'clients.md'), 'Acme')
    local.adopt([dot])
    const m = mac(macDir, local)
    await m.remote.pair({ host: '127.0.0.1', port: r.port, code: r.link.devices.newCode().code })
    await until(() => m.remote.status().state === 'online')
    expect(m.remote.localCount()).toBe(1)
    const chat = { id: 'dot_iris1', title: 'Iris', brain: 'claude', access: 'full', projectId: null, dir: dot.dir, sessionId: 'mac-session', running: false, needsYou: false, timeline: [{ kind: 'user', id: 'u1', text: 'hi', at: 5 }] }
    const result = await m.remote.move([chat, { id: 'not-a-dot' }])
    expect(result).toEqual({ moved: 1, skipped: 0 })
    expect(local.state().dots).toEqual([])
    expect(r.service.get('iris1')?.dir).toBe(join(r.dir, 'Dots', 'iris'))
    expect(r.helm.chat('dot_iris1')?.timeline[0]).toMatchObject({ text: 'hi' })
    expect(m.remote.status().home).toBe('remote')
    await until(() => (m.last<DotsState>(DOTS_IPC.changed)?.dots ?? []).some((d) => d.id === 'iris1'))
  })

  it('goes offline when the dots computer stops, and back online when it is there again', async () => {
    const r = await runner()
    const m = mac(tmp())
    await m.remote.pair({ host: '127.0.0.1', port: r.port, code: r.link.devices.newCode().code })
    await until(() => m.remote.status().state === 'online')
    await r.link.close()
    await until(() => m.remote.status().state === 'offline')
    await expect(m.remote.call('list', [])).rejects.toThrow(/not connected/)
    await r.link.listen('127.0.0.1', r.port)
    await until(() => m.remote.status().state === 'online')
    const statuses = m.pushed.filter(([c]) => c === DOTS_REMOTE_IPC.statusChanged).map(([, s]) => (s as DotsRemoteStatus).state)
    expect(statuses).toContain('offline')
  })

  it('a dots computer that forgot this Mac sends it back to its own dots', async () => {
    const r = await runner()
    const m = mac(tmp())
    await m.remote.pair({ host: '127.0.0.1', port: r.port, code: r.link.devices.newCode().code })
    await until(() => m.remote.status().state === 'online')
    m.remote.setHome('remote')
    for (const d of r.link.devices.list()) r.link.devices.remove(d.id)
    await r.link.close()
    await r.link.listen('127.0.0.1', r.port)
    await until(() => m.remote.status().state === 'not-paired')
    expect(m.remote.status()).toMatchObject({ home: 'mac', why: expect.stringMatching(/Pair again/) })
  })
})
