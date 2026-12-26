import { describe, expect, it, vi } from 'vitest'
import { BRAINS, type EngineEvent } from '@shared/engine'
import { FakeEngine } from '@shared/fake-engine'
import { ChatManager } from './chat-manager'
import { createEngineRegistry, parseFakeOffline } from './engines'
import { ClaudeEngine } from './engines/claude'
import { readShotsConfig, parseSizes } from './shots'

describe('ChatManager', () => {
  it('prepares Pi with computer access when the user composes, without sending a turn', async () => {
    const fake = new FakeEngine({ brain: 'deepseek', stepMs: 0 })
    const events: EngineEvent[] = []
    const start = vi.spyOn(fake, 'startChat')
    const computer = { url: 'http://127.0.0.1:1', token: 'fixture', binDir: '/bin', nodePath: '/node' }
    const manager = new ChatManager(() => Object.assign(fake, { warms: true }), e => events.push(e), { computerAccess: () => computer })
    const req = { chatId: 'warmed', brain: 'deepseek', projectDir: '/tmp', access: 'full' } as const
    try {
      await manager.warm(req)
      expect(start).not.toHaveBeenCalled()
      await manager.warm({ ...req, composing: true })
      expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ computer }), expect.any(Function))
      expect(events).toEqual([])
      await manager.start(req)
      await manager.send(req.chatId, { text: 'Hello' })
      expect(start).toHaveBeenCalledOnce()
      expect(events.filter(e => e.type === 'turn-done')).toHaveLength(1)
    } finally { await manager.disposeAll() }
  })

  it.each(BRAINS.map(({ id }) => id))('gives the %s Code brain the real file instructions and writer', async (brain) => {
    const fake = new FakeEngine({ brain, stepMs: 0 })
    const start = vi.spyOn(fake, 'startChat')
    const documentTool = { nodePath: '/Helm/Helm Helper', script: '/Helm/document-cli.js' }
    const mgr = new ChatManager(() => fake, () => undefined, { documentTool, instructions: () => 'Use short replies.' })
    try {
      await mgr.start({ brain, projectDir: '/tmp/x', access: 'full' })
      const options = start.mock.calls[0]?.[0]
      expect(options?.documentTool).toEqual(documentTool)
      expect(options?.instructions).toContain('Use short replies.')
      expect(options?.instructions).toContain('create the real file in the working folder')
      expect(options?.instructions).toContain('Do not paste the whole table in chat.')
      expect(options?.instructions).toContain(documentTool.script)
    } finally {
      await mgr.disposeAll()
    }
  })

  it('builds the dot brief once per check and keeps its engine when the brief stays the same', async () => {
    const id = 'dot_iris'
    const fake = new FakeEngine({ stepMs: 0 })
    const start = vi.spyOn(fake, 'startChat')
    const capabilities = { computer: true, terminal: false, desktop: false, apps: ['mail'] }
    let note = 'Iris checks mail'
    const launch = vi.fn((_id, _brain, caps) => ({ id: 'iris', note, selection: { helm: caps?.apps ?? [], user: [], project: [] }, key: note }))
    const dots = { launch, isDot: (chat: string) => chat === id, capabilities: async () => capabilities }
    const mgr = new ChatManager(() => fake, () => undefined, { dots })
    try {
      await mgr.start({ chatId: id, brain: 'claude', projectDir: '/tmp/x', access: 'full' })
      await mgr.send(id, { text: 'Any mail?' })
      expect(launch.mock.calls).toEqual([[id, 'claude', capabilities], [id, 'claude', capabilities]])
      expect(start).toHaveBeenCalledTimes(1)
      note = 'Iris checks the inbox only'
      await mgr.send(id, { text: 'And now?' })
      expect(start).toHaveBeenCalledTimes(2)
      expect(start.mock.calls[1]?.[0]).toMatchObject({ instructions: note, resumeSessionId: expect.any(String) })
    } finally {
      await mgr.disposeAll()
    }
  })

  it('starts chats, forwards events and disposes', async () => {
    const events: EngineEvent[] = []
    const fake = new FakeEngine({ stepMs: 0 })
    const mgr = new ChatManager(() => fake, (e) => events.push(e))
    const { chatId } = await mgr.start({ brain: 'claude', projectDir: '/tmp/x', access: 'full' })
    expect(chatId).toMatch(/[0-9a-f-]{36}/)
    await mgr.send(chatId, { text: 'hi' })
    expect(events.at(-1)?.type).toBe('turn-done')
    expect(mgr.size).toBe(1)
    await mgr.dispose(chatId)
    expect(mgr.size).toBe(0)
    await expect(mgr.send(chatId, { text: 'x' })).rejects.toThrow(/No open chat/)
  })

  it('runs two chats at once without mixing events', async () => {
    const events: EngineEvent[] = []
    const fake = new FakeEngine({ stepMs: 0 })
    const mgr = new ChatManager(() => fake, (e) => events.push(e))
    await mgr.start({ chatId: 'a', brain: 'claude', projectDir: '/p', access: 'full' })
    await mgr.start({ chatId: 'b', brain: 'deepseek', projectDir: '/p', access: 'ask' })
    await Promise.all([mgr.send('a', { text: '1' }), mgr.send('b', { text: '2' })])
    const doneA = events.filter((e) => e.chatId === 'a' && e.type === 'turn-done')
    const doneB = events.filter((e) => e.chatId === 'b' && e.type === 'turn-done')
    expect(doneA.length).toBe(1)
    expect(doneB.length).toBe(1)
  })
})

describe('ChatManager: browser + approvals', () => {
  it('passes the browser access to engines and routes respond()', async () => {
    const events: EngineEvent[] = []
    const fake = new FakeEngine({
      stepMs: 0,
      script: [{ do: 'approval-tool', kind: 'write', title: 'Wrote a.txt', detail: 'a.txt' }, { do: 'text', text: 'ok' }]
    })
    const seen: unknown[] = []
    const engine = {
      brain: 'claude' as const,
      health: () => fake.health(),
      startChat: (o: Parameters<FakeEngine['startChat']>[0], emit: Parameters<FakeEngine['startChat']>[1]) => {
        seen.push(o.browser)
        return fake.startChat(o, emit)
      }
    }
    const access = { url: 'http://127.0.0.1:1', token: 't', binDir: '/bin', nodePath: '/node' }
    const mgr = new ChatManager(() => engine, (e) => events.push(e), { browserAccess: () => access })
    const { chatId } = await mgr.start({ chatId: 'c1', brain: 'claude', projectDir: '/tmp/x', access: 'ask' })
    expect(seen).toEqual([access])
    const turn = mgr.send(chatId, { text: 'write it' })
    await new Promise((r) => setTimeout(r, 5))
    const req = events.find((e) => e.type === 'approval-request')
    expect(req?.type === 'approval-request' && req.title).toBe('Wrote a.txt')
    if (req?.type !== 'approval-request') throw new Error('no approval request')
    await mgr.respond(chatId, req.requestId, true)
    await turn
    expect(events.find((e) => e.type === 'approval-done')).toMatchObject({ allowed: true })
    expect(events.find((e) => e.type === 'tool-end')).toMatchObject({ ok: true })
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'complete' })
  })

  it('cancel denies a pending approval and ends the turn', async () => {
    const events: EngineEvent[] = []
    const fake = new FakeEngine({ stepMs: 0, script: [{ do: 'approval-tool', kind: 'bash', title: 'Ran rm x' }] })
    const mgr = new ChatManager(() => fake, (e) => events.push(e))
    const { chatId } = await mgr.start({ brain: 'claude', projectDir: '/tmp/x', access: 'ask' })
    const turn = mgr.send(chatId, { text: 'go' })
    await new Promise((r) => setTimeout(r, 5))
    await mgr.cancel(chatId)
    await turn
    expect(events.find((e) => e.type === 'approval-done')).toMatchObject({ allowed: false })
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'cancelled' })
  })
})

describe('ChatManager: computer use that comes on after a chat started', () => {
  it('the chat hears why it is off, Windows checks its helper again, and the next message restarts the brain WITH the tool', async () => {
    const fake = new FakeEngine({ stepMs: 0 })
    const starts: { computer: unknown; computerOff: unknown; resume: unknown }[] = []
    const engine = {
      brain: 'claude' as const,
      health: () => fake.health(),
      startChat: (o: Parameters<FakeEngine['startChat']>[0], emit: Parameters<FakeEngine['startChat']>[1]) => {
        starts.push({ computer: o.computer, computerOff: o.computerOff, resume: o.resumeSessionId })
        return fake.startChat(o, emit)
      }
    }
    const access = { url: 'http://127.0.0.1:1', token: 't', binDir: '/bin', nodePath: '/node' }
    let on = false
    let rechecks = 0
    const mgr = new ChatManager(
      () => engine,
      () => undefined,
      {
        computerAccess: () => (on ? access : undefined),
        computerOff: () => (on ? undefined : "Windows blocked Tinihero's helper (helm-tools.exe)"),
        computerRecheck: () => void rechecks++
      }
    )
    await mgr.start({ chatId: 'c', brain: 'claude', projectDir: '/tmp/x', access: 'full' })
    await mgr.send('c', { text: 'open Notepad' })
    expect(starts).toEqual([{ computer: undefined, computerOff: "Windows blocked Tinihero's helper (helm-tools.exe)", resume: undefined }])
    expect(rechecks).toBe(1)
    // Still off: the same brain answers.
    await mgr.send('c', { text: 'again' })
    expect(starts).toHaveLength(1)
    // The helper passed (Try again, or a late check): the next message restarts on the same session with the tool.
    on = true
    await mgr.send('c', { text: 'open Notepad' })
    expect(starts).toHaveLength(2)
    expect(starts[1]).toMatchObject({ computer: access, computerOff: undefined })
    // Same conversation: the brain resumes its session.
    expect(starts[1]!.resume).toEqual(expect.any(String))
    await mgr.send('c', { text: 'thanks' })
    expect(starts).toHaveLength(2)
    expect(rechecks).toBe(1)
  })
})

describe('ChatManager: switching AI', () => {
  it("a chat restarted on another AI never revives with the previous AI's conversation code", async () => {
    const fake = new FakeEngine({ stepMs: 0 })
    const starts: { brain: string; resume: unknown }[] = []
    const engineFor = (brain: 'claude' | 'cli') => ({
      brain,
      health: () => fake.health(),
      startChat: (o: Parameters<FakeEngine['startChat']>[0], emit: Parameters<FakeEngine['startChat']>[1]) => {
        starts.push({ brain, resume: o.resumeSessionId })
        return fake.startChat(o, emit)
      }
    })
    const mgr = new ChatManager((b) => engineFor(b === 'cli' ? 'cli' : 'claude'), () => undefined)
    await mgr.start({ chatId: 'c', brain: 'claude', projectDir: '/tmp/x', access: 'full' })
    await mgr.send('c', { text: 'hi' })
    // The user picks ChatGPT: the screen starts it with no code (Claude's is not its own).
    await mgr.start({ chatId: 'c', brain: 'cli', model: 'chatgpt/gpt-6.2-sol', projectDir: '/tmp/x', access: 'full' })
    // Parked before ChatGPT said a word (e.g. "Restart chat"), then the next message revives it.
    await mgr.park('c')
    await mgr.send('c', { text: 'a picture please' })
    expect(starts.map((x) => x.brain)).toEqual(['claude', 'cli', 'cli'])
    expect(starts[1]!.resume).toBeUndefined()
    expect(starts[2]!.resume).toBeUndefined()
  })
})

describe('engine registry', () => {
  it('real Claude and Pi engines are wired in (one instance per brain)', () => {
    const get = createEngineRegistry({ useFake: false, piAgentDir: '/tmp/helm-test-pi-agent' })
    // No health() here: it would run the real binary / hit the network (covered in the engine tests).
    expect(get('claude')).toBeInstanceOf(ClaudeEngine)
    expect(get('deepseek').brain).toBe('deepseek')
    expect(get('deepseek')).not.toBeInstanceOf(FakeEngine)
    expect(get('claude')).toBe(get('claude'))
  })

  it('HELM_FAKE_OFFLINE makes chosen fake brains report offline', async () => {
    expect(parseFakeOffline(' DeepSeek, nope ,')).toEqual(['deepseek'])
    const get = createEngineRegistry({ useFake: true, fakeOffline: parseFakeOffline('deepseek') })
    expect((await get('deepseek').health()).ok).toBe(false)
    expect((await get('claude').health()).ok).toBe(true)
  })

  it('fake mode gives healthy fake engines', async () => {
    const get = createEngineRegistry(true)
    expect((await get('deepseek').health()).ok).toBe(true)
    expect(get('deepseek').brain).toBe('deepseek')
  })
})

describe('shots config', () => {
  it('is off unless HELM_SHOTS=1', () => {
    expect(readShotsConfig({})).toBeNull()
  })
  it('defaults to the three sizes and the default scenario', () => {
    const cfg = readShotsConfig({ HELM_SHOTS: '1' })
    expect(cfg?.scenario).toBe('default')
    expect(cfg?.sizes.map((s) => `${s.width}x${s.height}`)).toEqual(['2560x1440', '1440x900', '1100x720'])
  })
  it('rejects bad scenario names and sizes', () => {
    expect(() => readShotsConfig({ HELM_SHOTS: '1', HELM_SCENARIO: '../evil' })).toThrow()
    expect(() => parseSizes('big')).toThrow()
  })
})
