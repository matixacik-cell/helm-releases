import { describe, expect, it } from 'vitest'
import { ChatBusyError, usagePercent, type EngineEvent, type StartChatOptions } from './engine'
import { collectTurn, FakeEngine } from './fake-engine'
import { buildStarterContext, STARTER_NOTE } from './starter-note'

const opts: StartChatOptions = { chatId: 'c1', projectDir: '/tmp/x', access: 'full' }

describe('FakeEngine', () => {
  it('streams a realistic turn: session first, tools paired, turn-done last', async () => {
    const events = await collectTurn(new FakeEngine({ stepMs: 0 }), opts, { text: 'hi' })
    expect(events[0]?.type).toBe('session')
    expect(events.at(-1)).toEqual({ type: 'turn-done', chatId: 'c1', reason: 'complete' })
    expect(events.every((e) => e.chatId === 'c1')).toBe(true)

    const starts = events.filter((e) => e.type === 'tool-start')
    const ends = events.filter((e) => e.type === 'tool-end')
    expect(starts.length).toBeGreaterThanOrEqual(4)
    expect(ends.map((e) => e.id)).toEqual(starts.map((e) => e.id))
    expect(new Set(starts.map((e) => e.kind))).toEqual(new Set(['read', 'search', 'edit', 'write', 'bash']))

    // Deltas of each message add up to its message-done text.
    const done = events.filter((e) => e.type === 'message-done')
    expect(done.length).toBe(3)
    for (const m of done) {
      const joined = events
        .filter((e): e is Extract<EngineEvent, { type: 'text-delta' }> => e.type === 'text-delta')
        .filter((e) => e.messageId === m.messageId)
        .map((e) => e.text)
        .join('')
      expect(joined).toBe(m.text)
    }
    expect(events.some((e) => e.type === 'usage')).toBe(true)
  })

  it('"draw a picture" makes a generated picture through the picture hook, then a line about it', async () => {
    const asked: string[] = []
    const engine = new FakeEngine({ stepMs: 0, picture: async (chat) => (asked.push(chat), '/tmp/pictures/boat.png') })
    const events = await collectTurn(engine, opts, { text: 'Draw a picture of a boat' })
    const img = events.find((e) => e.type === 'generated-image')
    expect(img).toMatchObject({ type: 'generated-image', chatId: 'c1', path: '/tmp/pictures/boat.png' })
    expect(asked).toEqual(['c1'])
    expect(events.some((e) => e.type === 'message-done' && /boat at sunset/.test(e.text))).toBe(true)
    // No hook (the renderer's FakeEngine): no picture, the turn still finishes.
    const plain = await collectTurn(new FakeEngine({ stepMs: 0 }), opts, { text: 'Draw a picture of a boat' })
    expect(plain.some((e) => e.type === 'generated-image')).toBe(false)
    expect(plain.at(-1)).toMatchObject({ type: 'turn-done', reason: 'complete' })
  })

  it('keeps the session id when resuming', async () => {
    const events = await collectTurn(new FakeEngine({ stepMs: 0 }), { ...opts, resumeSessionId: 'sess-42' }, { text: 'again' })
    expect(events[0]).toEqual({ type: 'session', chatId: 'c1', sessionId: 'sess-42' })
  })

  it('cancel ends the turn with reason cancelled', async () => {
    const events: EngineEvent[] = []
    const chat = await new FakeEngine({ stepMs: 5 }).startChat(opts, (e) => events.push(e))
    const turn = chat.send({ text: 'go' })
    await new Promise((r) => setTimeout(r, 20))
    await chat.cancel()
    await turn
    expect(events.at(-1)).toEqual({ type: 'turn-done', chatId: 'c1', reason: 'cancelled' })
  })

  it('refuses a second send while a turn runs', async () => {
    const chat = await new FakeEngine({ stepMs: 5 }).startChat(opts, () => {})
    const turn = chat.send({ text: 'one' })
    await expect(chat.send({ text: 'two' })).rejects.toBeInstanceOf(ChatBusyError)
    await chat.cancel()
    await turn
  })

  it('reports offline health when told to', async () => {
    expect((await new FakeEngine({ healthy: false }).health()).ok).toBe(false)
    expect((await new FakeEngine().health()).ok).toBe(true)
  })
})

describe('helpers', () => {
  it('usagePercent rounds and clamps', () => {
    expect(usagePercent(6_000, 200_000)).toBe(3)
    expect(usagePercent(500_000, 200_000)).toBe(100)
    expect(usagePercent(1, 0)).toBe(0)
  })

  it('starter note is short and appends the project CLAUDE.md', () => {
    const lines = STARTER_NOTE.split('\n').length
    expect(lines).toBeGreaterThan(10)
    expect(lines).toBeLessThanOrEqual(30)
    expect(buildStarterContext()).toBe(STARTER_NOTE)
    expect(buildStarterContext('# My project')).toContain('# My project')
  })
})
