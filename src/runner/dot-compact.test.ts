/**
 * The dots computer: a dot's conversation compacts by itself in the background, the same rule
 * as the window (lib/auto-compact.ts dotCompactDue): after a turn at half its model's window, nothing shown, and a
 * message the user sends meanwhile waits for it (the brain is busy). Stand-in brains, no model.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { HeadlessHelm, type RunnerChats } from './headless'
import type { Chat, TimelineItem } from '../renderer/src/types'

const LONG = 'Leads, openers and replies for the cold email plan. '.repeat(60)
const history: TimelineItem[] = Array.from({ length: 10 }, (_, i): TimelineItem[] => [
  { kind: 'user', id: `u${i}`, at: i, text: `Q${i} ${LONG}` },
  { kind: 'text', id: `a${i}`, done: true, text: `A${i} ${LONG}` }
]).flat()

function setup() {
  const calls: string[] = []
  let helm!: HeadlessHelm
  const emit = (e: EngineEvent) => helm.onEvent(e)
  const chats: RunnerChats = {
    start: async () => undefined,
    send: async (id, m) => void calls.push(`send ${id} ${m.text.slice(0, 20)}`),
    steer: async () => true,
    respond: async () => undefined,
    denyPending: async () => 0,
    cancel: async () => undefined,
    compact: async (id) => {
      calls.push(`compact ${id}`)
      // The brain's own compaction: a smaller context, then its turn ends.
      setTimeout(() => {
        emit({ type: 'compacted', chatId: id, tokensBefore: 130_000, tokensAfter: 7_000 })
        emit({ type: 'turn-done', chatId: id, reason: 'complete' })
      }, 5)
    }
  }
  helm = new HeadlessHelm({ chats, file: join(mkdtempSync(join(tmpdir(), 'helm-dot-compact-')), 'chats.json'), changed: () => undefined, saveMs: 5 })
  const chat: Chat = { id: 'dot_jeff', projectId: null, dir: '/w', title: 'Jeff', brain: 'claude', access: 'full', timeline: history, running: false, needsYou: false, createdAt: 0, updatedAt: 0, sessionId: 's1', engine: { brain: 'claude', access: 'full' } }
  helm.dispatch({ type: 'chat/create', chat, quiet: true })
  return { helm, calls, emit }
}
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

describe('the dot runner compacts its dots quietly', () => {
  it('a turn ends at half the window: compacted, no divider, and the user\'s next message waits for it', async () => {
    const { helm, calls, emit } = setup()
    await helm.send('dot_jeff', 'Any replies?')
    emit({ type: 'usage', chatId: 'dot_jeff', usedTokens: 130_000, limitTokens: 200_000 })
    helm.say('dot_jeff', 'And the Austin one?') // queued: the turn still runs
    emit({ type: 'turn-done', chatId: 'dot_jeff', reason: 'complete' })
    await tick()
    expect(calls[0]).toMatch(/^send dot_jeff Any replies/)
    expect(calls[1]).toBe('compact dot_jeff')
    // The user's queued message went out only after the compact.
    expect(calls[2]).toMatch(/^send dot_jeff And the Austin/)
    const c = helm.chat('dot_jeff')!
    expect(c.timeline.some((i) => i.kind === 'marker')).toBe(false)
    expect(c.usage!.usedTokens).toBeLessThan(130_000)
  })
  it('below half, after Stop, or not a dot: never', async () => {
    const { helm, calls, emit } = setup()
    await helm.send('dot_jeff', 'Hi')
    emit({ type: 'usage', chatId: 'dot_jeff', usedTokens: 90_000, limitTokens: 200_000 })
    emit({ type: 'turn-done', chatId: 'dot_jeff', reason: 'complete' })
    await helm.send('dot_jeff', 'More')
    emit({ type: 'usage', chatId: 'dot_jeff', usedTokens: 150_000, limitTokens: 200_000 })
    emit({ type: 'turn-done', chatId: 'dot_jeff', reason: 'cancelled' })
    await tick()
    expect(calls.filter((c) => c.startsWith('compact'))).toEqual([])
  })
})
