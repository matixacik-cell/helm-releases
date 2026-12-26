/**
 * The silence clock inside ChatManager: a brain whose request goes quiet is shown as quiet,
 * cut once, then ended honestly, and every turn leaves one log line. Keep-alives never reach the screen.
 */
import { describe, expect, it } from 'vitest'
import type { EmitEvent, Engine, EngineChat, EngineEvent, StartChatOptions } from '@shared/engine'
import { ChatManager } from './chat-manager'
import { turnWatchTimings } from './turn-watch'

/** A brain that goes quiet on every message: it sends one keep-alive and a thinking block, then nothing. */
function quietEngine(withUnstick: boolean) {
  const unsticks: string[] = []
  let cancels = 0
  const engine: Engine = {
    brain: 'claude',
    health: async () => ({ ok: true, checkedAt: 0 }),
    async startChat(opts: StartChatOptions, emit: EmitEvent): Promise<EngineChat> {
      let finish: ((reason: 'complete' | 'cancelled' | 'error') => void) | undefined
      const chat: EngineChat = {
        chatId: opts.chatId,
        sessionId: undefined,
        send: () =>
          new Promise<void>((resolve) => {
            finish = (reason) => {
              emit({ type: 'turn-done', chatId: opts.chatId, reason })
              resolve()
            }
            emit({ type: 'activity', chatId: opts.chatId, activity: { kind: 'keepalive' } })
          }),
        respond: async () => {},
        compact: async () => {},
        cancel: async () => {
          cancels++
          finish?.('cancelled')
        },
        dispose: async () => {},
        ...(withUnstick
          ? {
              unstick: async (how: { note: string } | { error: string }) => {
                unsticks.push('note' in how ? `note:${how.note}` : `error:${how.error}`)
                if ('error' in how) {
                  emit({ type: 'error', chatId: opts.chatId, message: how.error })
                  finish?.('error')
                }
              }
            }
          : {})
      }
      return chat
    }
  }
  return { engine, unsticks, cancels: () => cancels }
}

describe('ChatManager: the silence clock', () => {
  it('shows the quiet, cuts it once with a note, then ends the turn honestly; one log line', async () => {
    const { engine, unsticks } = quietEngine(true)
    const events: EngineEvent[] = []
    const lines: string[] = []
    const mgr = new ChatManager(() => engine, (e) => events.push(e), { turnWatch: { timings: turnWatchTimings(300), log: (l) => lines.push(l) } })
    await mgr.start({ chatId: 'c1', brain: 'claude', projectDir: '/tmp/x', access: 'full' })
    await mgr.send('c1', { text: 'build it' })
    expect(unsticks.map((u) => u.split(':')[0])).toEqual(['note', 'error'])
    expect(unsticks[0]).toMatch(/the AI service sent nothing for .*Carry on from where you were/)
    expect(unsticks[1]).toMatch(/^error:Claude sent nothing for .*even after Tinihero asked again, so Tinihero stopped this task/)
    const waits = events.filter((e): e is Extract<EngineEvent, { type: 'waiting' }> => e.type === 'waiting')
    expect(waits[0]!.wait).toMatchObject({ on: 'model' })
    expect(waits.some((w) => w.wait?.restarted)).toBe(true)
    // Keep-alives are for the clock only.
    expect(events.some((e) => e.type === 'activity')).toBe(false)
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'error' })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/chat=c1 brain=claude .*end=error keepalives=1 restarted gave-up quiet=model:.*:restart quiet=model:.*:give-up$/)
    await mgr.disposeAll()
  })

  it('a brain that cannot cut a request: Tinihero says why itself and stops the turn', async () => {
    const { engine, cancels } = quietEngine(false)
    const events: EngineEvent[] = []
    const mgr = new ChatManager(() => engine, (e) => events.push(e), { turnWatch: { timings: turnWatchTimings(300) } })
    await mgr.start({ chatId: 'c1', brain: 'deepseek', projectDir: '/tmp/x', access: 'full' })
    await mgr.send('c1', { text: 'build it' })
    expect(events.filter((e) => e.type === 'error').map((e) => (e as { message: string }).message)[0]).toMatch(/^The AI service sent nothing for/)
    expect(cancels()).toBe(1)
    await mgr.disposeAll()
  })

  it('forwards thinking and a tool call being written to the screen (B2)', async () => {
    const events: EngineEvent[] = []
    const engine: Engine = {
      brain: 'claude',
      health: async () => ({ ok: true, checkedAt: 0 }),
      async startChat(opts, emit) {
        return {
          chatId: opts.chatId,
          sessionId: undefined,
          send: async () => {
            emit({ type: 'activity', chatId: opts.chatId, activity: { kind: 'request' } })
            emit({ type: 'activity', chatId: opts.chatId, activity: { kind: 'thinking', open: true } })
            emit({ type: 'activity', chatId: opts.chatId, activity: { kind: 'writing', tool: 'Write', file: '/p/a.ts', lines: 40 } })
            emit({ type: 'activity', chatId: opts.chatId, activity: { kind: 'retry', attempt: 2 } })
            emit({ type: 'turn-done', chatId: opts.chatId, reason: 'complete' })
          },
          respond: async () => {},
          compact: async () => {},
          cancel: async () => {},
          dispose: async () => {}
        }
      }
    }
    const mgr = new ChatManager(() => engine, (e) => events.push(e))
    await mgr.start({ chatId: 'c1', brain: 'claude', projectDir: '/tmp/x', access: 'full' })
    await mgr.send('c1', { text: 'x' })
    expect(events.filter((e) => e.type === 'activity').map((e) => (e as Extract<EngineEvent, { type: 'activity' }>).activity.kind)).toEqual(['thinking', 'writing'])
    await mgr.disposeAll()
  })
})
