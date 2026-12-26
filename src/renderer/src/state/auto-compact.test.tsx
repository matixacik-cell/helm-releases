// @vitest-environment jsdom
/**
 * Auto-compact through the real controller and store (FakeEngine, no model): a chat whose context reached
 * Settings > General > Compact long chats compresses its earlier messages by itself right after the turn,
 * shows one quiet "Compacted earlier messages" divider, and a queued message waits for it. Never after Stop,
 * never when it is off or below the limit, never twice for one turn.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BrainId } from '@shared/engine'
import { localFakeBackend, type ChatBackend, type LocalFakeOptions } from '../lib/backend'
import { AUTO_COMPACT_LABEL, autoCompactDue } from '../lib/auto-compact'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE } from './store'
import { resetComposerExtras } from './composer-extras'
import type { Chat, TimelineItem } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const blank = (brain: BrainId = 'claude'): Chat => ({ id: 'c1', projectId: null, dir: '/work', title: 'New', brain, access: 'full', timeline: [], running: false, needsYou: false, createdAt: 0, updatedAt: 0 })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  resetComposerExtras()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/** The fake's turns report 4.1k-12.3k tokens; the limit is set below or above that. */
async function mount(limit: number, initial: Chat = blank(), fake: LocalFakeOptions = {}) {
  const sends: string[] = []
  const compacts: string[] = []
  const base = localFakeBackend({ stepMs: 1, ...fake })
  const backend: ChatBackend = { ...base, send: (req) => (sends.push(req.message.text), base.send(req)), compact: (id) => (compacts.push(id), base.compact(id)) }
  let ctl!: Controller
  function Grab() {
    ctl = useController()
    return null
  }
  const settings = { ...INITIAL_STATE.settings, general: { ...INITIAL_STATE.settings.general, autoCompactTokens: limit } }
  await act(async () => {
    root.render(
      <ControllerProvider backend={backend} host={{}} initialState={{ ...INITIAL_STATE, settings, chats: { [initial.id]: initial }, selectedChatId: initial.id }}>
        <Grab />
      </ControllerProvider>
    )
  })
  return { sends, compacts, get: () => ctl, chat: () => ctl.state.chats[initial.id]! }
}
const settle = (ms = 60) => act(async () => new Promise((r) => setTimeout(r, ms)))
async function until(m: Awaited<ReturnType<typeof mount>>, ok: (c: Chat) => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (ok(m.chat())) return
    await settle(10)
  }
  throw new Error(`never happened: ${what}`)
}
const markers = (c: Chat) => c.timeline.filter((i): i is Extract<TimelineItem, { kind: 'marker' }> => i.kind === 'marker').map((i) => i.label)
const send = (m: Awaited<ReturnType<typeof mount>>, text: string) => act(async () => void m.get().send(text))

describe('auto-compact (Settings > General > Compact long chats)', () => {
  it('over the limit: the turn ends, the earlier messages are compacted by themselves, one quiet divider', async () => {
    const m = await mount(5_000)
    await send(m, 'Build the page')
    await until(m, (c) => markers(c).some((l) => l.startsWith(AUTO_COMPACT_LABEL)), 'the divider')
    await until(m, (c) => !c.running, 'the end')
    const c = m.chat()
    expect(m.compacts).toEqual(['c1'])
    expect(markers(c)).toHaveLength(1)
    expect(markers(c)[0]).toMatch(/^Compacted earlier messages( · .+)?$/)
    // The meter shows what is left: the fixed part + the fake's 2,050 (it said 12,300 before).
    expect(c.usage?.usedTokens).toBeLessThan(12_300)
    expect(c.autoCompact).toBeUndefined()
    expect(c.compacting).toBeFalsy()
    // No error, no card: one line.
    expect(c.timeline.some((i) => i.kind === 'error')).toBe(false)
  })

  it('compacts a 32k conversation once before reaching the configured 50k limit', async () => {
    const m = await mount(50_000, blank('cli'), {
      limitTokens: 32_000,
      script: [
        { do: 'usage', usedTokens: 19_000 },
        { do: 'text', text: 'I checked the order filters.' },
        { do: 'usage', usedTokens: 31_000 }
      ]
    })
    await send(m, 'Check the order filters')
    await until(m, (c) => markers(c).length === 1 && !c.running, 'one compaction before the limit')
    await settle(80)
    expect(m.compacts).toEqual(['c1'])
    expect(markers(m.chat())[0]).toMatch(/^Compacted earlier messages/)
  })

  it('a queued message waits for the compaction, then goes out by itself', async () => {
    const m = await mount(5_000)
    await send(m, 'Build the page')
    await until(m, (c) => c.running, 'the turn')
    await act(async () => m.get().queueMessage('Now make it blue'))
    await until(m, (c) => m.sends.length === 2 && !c.running && m.compacts.length === 2, 'the queued message and its own compaction')
    const c = m.chat()
    const order = c.timeline.filter((i) => i.kind === 'user' || i.kind === 'marker').map((i) => (i.kind === 'user' ? `user:${i.text}` : 'divider'))
    // Its own turn went over the limit too: compacted after it as well.
    expect(order).toEqual(['user:Build the page', 'divider', 'user:Now make it blue', 'divider'])
  })

  it('never twice for one turn, even when the context stays over the limit', async () => {
    const m = await mount(1_000)
    await send(m, 'Build the page')
    await until(m, (c) => markers(c).length === 1 && !c.running, 'one compaction')
    await settle(200)
    expect(m.compacts).toHaveLength(1)
    expect(m.chat().usage!.usedTokens).toBeGreaterThanOrEqual(1_000)
  })

  it('off, or below the limit: nothing happens', async () => {
    for (const limit of [0, 500_000]) {
      const m = await mount(limit)
      await send(m, 'Build the page')
      await until(m, (c) => !c.running && (c.usage?.usedTokens ?? 0) > 0, 'the turn')
      await settle(150)
      expect(m.compacts).toEqual([])
      expect(markers(m.chat())).toEqual([])
      act(() => root.unmount())
      root = createRoot(container)
    }
  })

  it('not after the user\'s Stop', async () => {
    const m = await mount(1_000)
    await send(m, 'Build the page')
    await until(m, (c) => (c.usage?.usedTokens ?? 0) > 1_000, 'usage')
    await act(async () => m.get().stop('c1'))
    await until(m, (c) => !c.running, 'stopped')
    await settle(150)
    expect(m.compacts).toEqual([])
  })
})

describe('autoCompactDue', () => {
  const at = (used: number, extra: Partial<Chat> = {}): Chat => ({
    ...blank(),
    sessionId: 's1',
    usage: { usedTokens: used, limitTokens: 200_000, fixed: 12_000, fixedBrain: 'claude' },
    timeline: [{ kind: 'user', id: 'u1', text: 'x'.repeat(4000), at: 0 }],
    ...extra
  })
  it('only a finished, saved conversation over the limit on a brain that can compress', () => {
    expect(autoCompactDue(at(50_000), 50_000)).toBe(true)
    expect(autoCompactDue(at(49_999), 50_000)).toBe(false)
    expect(autoCompactDue(at(80_000), 0)).toBe(false)
    expect(autoCompactDue(at(80_000, { running: true }), 50_000)).toBe(false)
    expect(autoCompactDue(at(80_000, { compacting: true }), 50_000)).toBe(false)
    expect(autoCompactDue(at(80_000, { sessionId: undefined }), 50_000)).toBe(false)
    expect(autoCompactDue(at(80_000, { remote: true }), 50_000)).toBe(false)
    expect(autoCompactDue(at(80_000), 50_000, true)).toBe(false)
  })
  it('every brain: Pi and the subscription programs too', () => {
    for (const brain of ['deepseek', 'cli'] as const) expect(autoCompactDue(at(60_000, { brain, usage: { usedTokens: 60_000, limitTokens: 1_000_000 } }), 50_000), brain).toBe(true)
  })

  it('uses the lower of the setting and 90% of the reported window', () => {
    const small = (usedTokens: number, limitTokens = 32_000) =>
      at(usedTokens, { usage: { usedTokens, limitTokens, fixed: 12_000, fixedBrain: 'claude' } })
    expect(autoCompactDue(small(28_799), 50_000)).toBe(false)
    expect(autoCompactDue(small(28_800), 50_000)).toBe(true)
    expect(autoCompactDue(small(24_000), 24_000)).toBe(true)
    expect(autoCompactDue(small(31_000), 0)).toBe(false)
    expect(autoCompactDue(small(49_999, 0), 50_000)).toBe(false)
    expect(autoCompactDue(small(50_000, 0), 50_000)).toBe(true)
  })

  it('skips compaction when nearly all loaded tokens are fixed instructions and tools', () => {
    const chat = at(31_000, { usage: { usedTokens: 31_000, limitTokens: 32_000, fixed: 30_500, fixedBrain: 'claude' } })
    expect(autoCompactDue(chat, 50_000)).toBe(false)
  })
})

describe('the divider, on every brain', () => {
  it('Claude, Pi and the subscription programs: "Compacted earlier messages", then the flag is gone', async () => {
    const { applyEvent } = await import('../lib/timeline')
    for (const brain of ['claude', 'deepseek', 'cli'] as const) {
      const c: Chat = { ...blank(brain), running: true, compacting: true, autoCompact: true, sessionId: 's', usage: { usedTokens: 60_000, limitTokens: 200_000, fixed: 10_000, fixedBrain: brain } }
      const after = applyEvent(applyEvent(c, { type: 'compacted', chatId: 'c1', tokensBefore: 60_000, tokensAfter: 4_000 }), { type: 'turn-done', chatId: 'c1', reason: 'complete' })
      expect(markers(after), brain).toEqual([expect.stringMatching(/^Compacted earlier messages · /)])
      expect(after.autoCompact, brain).toBeUndefined()
      expect(after.running, brain).toBe(false)
      // The Compress button keeps its own words.
      const manual = applyEvent({ ...c, autoCompact: undefined }, { type: 'compacted', chatId: 'c1' })
      expect(markers(manual), brain).toEqual(['Conversation compressed'])
    }
  })
})
