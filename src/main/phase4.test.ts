import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Engine, EngineChat, StartChatOptions } from '@shared/engine'
import { ChatManager, WARM_IDLE_MS, type ChatManagerOptions } from './chat-manager'
import { ChatFolders, dayStamp } from './chat-folders'
import { LeaveWatch, nextPollMs } from './island/pointer'
import { createClaudeEngine } from './engines/claude'
import { EventLog, FakeChild, fakeSpawner, loadSegments } from './engines/claude/test-helpers'
import { TerminalManager } from './terminal/manager'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-p4-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

function warmBed(overrides: { guard?: ChatManagerOptions['guard']; warms?: boolean; lazy?: boolean; connectors?: number; connectorSource?: ChatManagerOptions['connectors']; computer?: boolean; live?: string } = {}) {
  const made: { opts: StartChatOptions; warmed: number; disposed: number; chat: EngineChat }[] = []
  const engine = {
    brain: 'claude',
    warms: overrides.warms ?? true,
    health: async () => ({ ok: true }),
    startChat: async (opts: StartChatOptions) => {
      const rec = { opts, warmed: 0, disposed: 0, chat: undefined as unknown as EngineChat }
      rec.chat = {
        chatId: opts.chatId,
        sessionId: undefined,
        warm: () => void rec.warmed++,
        send: async () => undefined,
        respond: async () => undefined,
        compact: async () => undefined,
        cancel: async () => undefined,
        dispose: async () => void rec.disposed++
      } as unknown as EngineChat
      made.push(rec)
      return rec.chat
    }
  } as unknown as Engine
  let instructions = 'first'
  const mgr = new ChatManager(() => engine, () => undefined, {
    guard: overrides.guard,
    liveChat: id => id === overrides.live,
    instructions: () => instructions,
    ...(overrides.lazy ? { lazyFolders: { isLazy: () => true, ensure: () => undefined, isEmpty: () => false, release: () => false } } : {}),
    ...(overrides.connectors ? { connectors: { selection: () => ({ user: ['a'], project: [] }) as never, launch: () => ({}) as never } } : {}),
    ...(overrides.connectorSource ? { connectors: overrides.connectorSource } : {}),
    ...(overrides.computer ? { computerAccess: () => ({}) as never } : {})
  })
  return { mgr, made, setInstructions: (s: string) => (instructions = s) }
}
const request = (chatId = 'c', extra = {}) => ({ chatId, brain: 'claude' as const, projectDir: dir, access: 'full' as const, ...extra })

describe('starting the brain ahead of the first message', () => {
  it('prepares only the Live owner with computer tools, even without a project, and reuses the process', async () => {
    const { mgr, made } = warmBed({ computer: true, lazy: true, live: 'c' })
    await mgr.warm(request('other'))
    expect(made).toHaveLength(0)
    await mgr.warm(request())
    expect(made[0]?.warmed).toBe(1)
    await mgr.start(request())
    expect(made).toHaveLength(1)
    await mgr.disposeAll()
  })
  it('the next start with the same request uses it instead of a new one', async () => {
    const { mgr, made } = warmBed()
    await mgr.warm(request())
    expect(made).toHaveLength(1)
    expect(made[0]!.warmed).toBe(1)
    await mgr.start(request())
    expect(made).toHaveLength(1)
    expect(made[0]!.disposed).toBe(0)
  })
  it.each([
    ['another model', { model: 'other' }],
    ['another access mode', { access: 'ask' as const }],
    ['another session', { resumeSessionId: 'x' }]
  ])('%s starts fresh', async (_n, extra) => {
    const { mgr, made } = warmBed()
    await mgr.warm(request())
    await mgr.start(request('c', extra))
    expect(made).toHaveLength(2)
    expect(made[0]!.disposed).toBe(1)
  })
  it('new instructions start fresh', async () => {
    const { mgr, made, setInstructions } = warmBed()
    await mgr.warm(request())
    setInstructions('second')
    await mgr.start(request())
    expect(made).toHaveLength(2)
  })
  it('an unused brain stops by itself and leaves no trace', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { mgr, made } = warmBed()
    await mgr.warm(request())
    await vi.advanceTimersByTimeAsync(WARM_IDLE_MS + 1)
    expect(made[0]!.disposed).toBe(1)
    expect(mgr.size).toBe(0)
    expect(mgr.requestOf('c')).toBeUndefined()
    expect(mgr.connectorsOf('c')).toBeNull()
  })
  it('asking again keeps it going', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { mgr, made } = warmBed()
    await mgr.warm(request())
    await vi.advanceTimersByTimeAsync(WARM_IDLE_MS - 1000)
    await mgr.warm(request())
    await vi.advanceTimersByTimeAsync(WARM_IDLE_MS - 1000)
    expect(made).toHaveLength(1)
    expect(made[0]!.disposed).toBe(0)
  })
  it('a message makes it a normal running brain: it no longer stops by itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { mgr, made } = warmBed()
    await mgr.warm(request())
    await mgr.send('c', { text: 'hi' })
    await vi.advanceTimersByTimeAsync(WARM_IDLE_MS + 1)
    expect(made[0]!.disposed).toBe(0)
  })
  it('one at a time: opening another chat stops the first', async () => {
    const { mgr, made } = warmBed()
    await mgr.warm(request('a'))
    await mgr.warm(request('b'))
    expect(made.map((m) => m.disposed)).toEqual([1, 0])
    expect(mgr.size).toBe(1)
  })
  it('never for a running brain', async () => {
    const { mgr, made } = warmBed()
    await mgr.start(request())
    await mgr.warm(request())
    expect(made).toHaveLength(1)
    expect(made[0]!.warmed).toBe(0)
  })
  it.each([
    ['an engine that cannot', { warms: false }, {}],
    ['a folder made only when the AI works', { lazy: true }, {}],
    ['chats with connectors (their servers would start)', { connectors: 1 }, {}],
    ['computer use', { computer: true }, {}],
    ['a cut conversation', {}, { resumeAt: { after: 'x' } }]
  ])('never for %s', async (_n, bed, extra) => {
    const { mgr, made } = warmBed(bed)
    await mgr.warm(request('c', extra))
    expect(made).toHaveLength(0)
  })
  it('connectors on Pi: once the user types, never for a chat the user only looks at, never on another brain', async () => {
    const pi = { brain: 'deepseek' as const }
    const { mgr, made } = warmBed({ connectors: 1, computer: true })
    await mgr.warm(request('c', pi))
    await mgr.warm({ ...request('c'), composing: true })
    expect(made).toHaveLength(0)
    await mgr.warm({ ...request('c', pi), composing: true })
    await mgr.warm({ ...request('c', pi), composing: true })
    expect(made).toHaveLength(1)
    expect(mgr.connectorsOf('c')).toBeNull()
    await mgr.start(request('c', pi))
    expect(made).toHaveLength(1)
    expect(mgr.connectorsOf('c')).toEqual({ user: ['a'], project: [] })
    await mgr.disposeAll()
  })
  it('a connector switched, signed in or removed after the user typed: the message starts with what is on now', async () => {
    const pi = { brain: 'deepseek' as const }
    let user = ['a']
    const launched: string[][] = []
    const { mgr, made } = warmBed({ connectorSource: { selection: () => ({ user, project: [] }), launch: (s) => (launched.push(s.user), {} as never) } })
    await mgr.warm({ ...request('c', pi), composing: true })
    user = ['a', 'b']
    await mgr.start(request('c', pi))
    expect(launched).toEqual([['a'], ['a', 'b']])
    expect(made.map((m) => m.disposed)).toEqual([1, 0])
    await mgr.warm({ ...request('d', pi), composing: true })
    await mgr.forgetStaleWarm()
    expect(made.map((m) => m.disposed)).toEqual([1, 0, 1])
    expect(mgr.connectorsOf('d')).toBeNull()
    await mgr.forgetStaleWarm()
    expect(made[1]!.disposed).toBe(0)
    await mgr.disposeAll()
  })
  it('the user\'s key or server changed after the user typed: the waiting brain goes, one without a key stays', async () => {
    const { mgr, made } = warmBed()
    await mgr.warm(request('a', { keyModel: 'openai/x' }))
    await mgr.forgetStaleWarm()
    await mgr.warm(request('b'))
    await mgr.forgetStaleWarm()
    expect(made.map((m) => m.disposed)).toEqual([1, 0])
    await mgr.disposeAll()
  })
  it('never for a folder that is gone', async () => {
    const { mgr, made } = warmBed()
    await mgr.warm({ ...request(), projectDir: join(dir, 'nope') })
    expect(made).toHaveLength(0)
  })
})

function claudeBed() {
  const child = new FakeChild({})
  const spawner = fakeSpawner([child])
  const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: { HOME: '/h', PATH: '/p' }, interruptTimeoutMs: 200, stopGraceMs: 20, exitFlushMs: 20 })
  const log = new EventLog()
  return { child, spawner, log, start: () => engine.startChat({ chatId: 'c1', projectDir: dir, access: 'full' }, log.emit) }
}

describe('Claude: a process started ahead of time', () => {
  it('sends nothing and tells the screen nothing until a message', async () => {
    const { child, log, spawner, start } = claudeBed()
    const chat = await start()
    chat.warm!()
    await vi.waitFor(() => expect(spawner.calls).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(child.written).toEqual([])
    expect(log.events).toEqual([])
    await chat.dispose()
  })
  it('a warm() twice starts one process', async () => {
    const { spawner, start } = claudeBed()
    const chat = await start()
    chat.warm!()
    chat.warm!()
    await vi.waitFor(() => expect(spawner.calls).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(spawner.calls).toHaveLength(1)
    await chat.dispose()
  })
  it('unused, it is stopped at once without a graceful exit', async () => {
    const { child, spawner, start } = claudeBed()
    const chat = await start()
    chat.warm!()
    await vi.waitFor(() => expect(spawner.calls).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 20))
    await chat.dispose()
    await vi.waitFor(() => expect(child.signals).toEqual(['SIGKILL']))
    expect(child.stdinClosed).toBe(false)
  })
})

describe('sweeping empty chat folders after startup', () => {
  const stamp = dayStamp(new Date(2026, 0, 2))
  it('removes what an earlier run left, keeps what a chat is using now', async () => {
    const root = join(dir, 'chats')
    const folders = new ChatFolders(() => root, join(dir, 'reg.json'))
    const old = join(root, stamp, 'old')
    mkdirSync(old, { recursive: true })
    const inUse = join(root, stamp, 'in-use')
    folders.ensure(inUse)
    const { removed } = await folders.sweepSoon()
    expect(removed).toContain(old)
    expect(existsSync(old)).toBe(false)
    expect(existsSync(inUse)).toBe(true)
  })
})

describe('island pointer polling', () => {
  it('every frame near the card, less often when far', () => {
    expect(nextPollMs(0, 8)).toBe(8)
    expect(nextPollMs(40, 8)).toBe(8)
    expect(nextPollMs(240, 8)).toBe(30)
    expect(nextPollMs(5000, 8)).toBe(100)
  })
  it('a fast pointer cannot reach the card between two looks', () => {
    for (const d of [100, 400, 700]) expect(nextPollMs(d, 8) * 8).toBeLessThanOrEqual(d)
  })
  it('remembers how far the pointer was', () => {
    const watch = new LeaveWatch(false)
    const card = { x: 100, y: 100, width: 100, height: 100 }
    watch.sample(1, { x: 700, y: 150 }, card, { x: 0, y: 0, width: 300, height: 300 })
    expect(watch.distance).toBe(501)
  })
})

describe('terminal history', () => {
  it('keeps the last 256 KB however the output arrives', () => {
    let feed: (d: string) => void = () => undefined
    const pty = { pid: 1, onData: (f: (d: string) => void) => (feed = f), onExit: () => undefined, write: () => undefined, resize: () => undefined, kill: () => undefined }
    const mgr = new TerminalManager({ onData: () => undefined, onExit: () => undefined, loadPty: () => ({ spawn: () => pty }) as never, platform: 'linux', env: { SHELL: '/bin/sh' } })
    const { id } = mgr.create({ cols: 80, rows: 24, cwd: dir } as never)
    const chunk = 'x'.repeat(1024)
    for (let i = 0; i < 2000; i++) feed(chunk + String(i).padStart(6, '0'))
    const kept = mgr.replay(id)
    expect(kept.length).toBe(256 * 1024)
    expect(kept.endsWith('001999')).toBe(true)
    mgr.killAll()
  })
})

describe('a brain started ahead of the first message: races and changes', () => {
  function slowBed() {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const made: { disposed: number; opts: StartChatOptions }[] = []
    const engine = {
      brain: 'claude',
      warms: true,
      health: async () => ({ ok: true }),
      startChat: async (opts: StartChatOptions) => {
        const rec = { disposed: 0, opts }
        made.push(rec)
        await gate
        return { chatId: opts.chatId, sessionId: undefined, warm: () => undefined, send: async () => undefined, respond: async () => undefined, compact: async () => undefined, cancel: async () => undefined, dispose: async () => void rec.disposed++ } as unknown as EngineChat
      }
    } as unknown as Engine
    return { mgr: new ChatManager(() => engine, () => undefined), made, release }
  }
  it('Enter while the brain is still starting: one brain, not two', async () => {
    const { mgr, made, release } = slowBed()
    const warming = mgr.warm(request('new'))
    const starting = mgr.start(request('new'))
    await vi.waitFor(() => expect(made).toHaveLength(1))
    release()
    await Promise.all([warming, starting])
    expect(made).toHaveLength(1)
    expect(mgr.size).toBe(1)
  })
  it.each(['same', 'other', 'close', 'reopen'])('a slow guard while warming and starting a chat: %s', async choice => {
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    const guard = vi.fn(async () => { await ready; return { url: 'http://127.0.0.1:1234/test' } })
    const { mgr, made } = warmBed({ guard })
    const warming = mgr.warm(request())
    if (choice === 'reopen') await mgr.dispose('c')
    const starting = mgr.start(request('c', choice === 'other' ? { model: 'other' } : {}))
    if (choice === 'close') await mgr.dispose('c')
    expect(guard).toHaveBeenCalledOnce()
    expect(made).toHaveLength(0)
    release()
    if (choice === 'close') await expect(starting).rejects.toThrow('Chat closed')
    else await starting
    await warming
    expect(made).toHaveLength(choice === 'close' ? 0 : choice === 'other' ? 2 : 1)
    if (choice === 'other') {
      expect(made[0]?.disposed).toBe(1)
      expect(made[1]?.opts.model).toBe('other')
    }
    expect(made.every(x => x.opts.guard?.url === 'http://127.0.0.1:1234/test')).toBe(true)
    expect(mgr.size).toBe(choice === 'close' ? 0 : 1)
    await mgr.disposeAll()
  })
  it('Enter with other choices while it is starting: the old one is stopped', async () => {
    const { mgr, made, release } = slowBed()
    const warming = mgr.warm(request('new'))
    const starting = mgr.start(request('new', { model: 'other' }))
    release()
    await Promise.all([warming, starting])
    expect(made).toHaveLength(2)
    expect(made[0]!.disposed).toBe(1)
    expect(mgr.size).toBe(1)
  })
  it('asking again with other choices replaces it instead of keeping the stale one', async () => {
    const { mgr, made } = warmBed()
    await mgr.warm(request('new'))
    await mgr.warm(request('new', { model: 'other' }))
    expect(made).toHaveLength(2)
    expect(made[0]!.disposed).toBe(1)
    await mgr.start(request('new', { model: 'other' }))
    expect(made).toHaveLength(2)
  })
})

it('hands a spoken request to one warm Sonnet process without a restart', async () => {
  const ready = vi.fn()
  const child = new FakeChild({ segments: loadSegments('07-plain-lean-default-model.jsonl') })
  const spawner = fakeSpawner([child])
  const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: { HOME: dir }, stopGraceMs: 20 })
  let first = 0
  const mgr = new ChatManager(() => engine, event => {
    if (!first && ['text-delta', 'message-done'].includes(event.type)) first = performance.now()
  }, { liveChat: id => id === 'c', helperReady: ready })
  try {
    await mgr.start(request('c', { model: 'opus', effort: 'high' }))
    const handoff = request('c', { model: 'sonnet', effort: 'low', liveMode: 'fast' })
    const warm = () => mgr.warm(handoff)
    await warm()
    await warm()
    await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce(), { interval: 5 })
    expect(mgr.requestOf('c')?.model).toBe('opus')
    expect(child.written).toHaveLength(0)
    const { env, args } = spawner.calls[0]!
    expect(env.MAX_THINKING_TOKENS).toBe('0')
    expect(args.join(' ')).toContain('--model sonnet --effort low')
    expect(JSON.parse(args[args.indexOf('--settings') + 1]!).alwaysThinkingEnabled).toBe(false)
    const start = performance.now()
    await mgr.start(handoff)
    await mgr.send('c', { text: 'Continue the Live task.' })
    expect(first - start).toBeGreaterThan(0)
    expect(first - start).toBeLessThan(1500)
    if (process.env.HELM_LIVE_BENCH) console.log('warm_handoff_ms', (first - start).toFixed(2))
    expect(spawner.calls).toHaveLength(1)
    mgr.endLive('c')
    await vi.waitFor(() => expect(child.exited).toBe(true))
  } finally { await mgr.disposeAll() }
})

it('closes the unused Live process when the call ends', async () => {
  const { mgr, made } = warmBed({ computer: true, live: 'c' })
  await mgr.warm(request('c', { model: 'sonnet', effort: 'low', liveMode: 'fast' }))
  expect(made[0]?.warmed).toBe(1)
  mgr.endLive('c')
  expect(made[0]?.disposed).toBe(1)
  expect(mgr.size).toBe(0)
})

it.each([
  ['claude', 'opus', 'haiku'],
  ['cli', 'chatgpt/gpt-6.2-astra', 'chatgpt/gpt-6-luna'],
  ['cli', 'gemini/gemini-4-carbon', 'gemini/gemini-4-neon'],
  ['deepseek', 'own/large-model', undefined]
] as const)('chooses a cold backup for %s / %s without changing the chat', async (brain, model, expected) => {
  const { mgr } = warmBed({ live: 'c' })
  try {
    await mgr.start({ ...request(), brain, model })
    expect(mgr.backupPilot('c')?.modelId).toBe(expected)
    expect(mgr.requestOf('c')).toMatchObject({ brain, model })
  } finally { await mgr.disposeAll() }
})
