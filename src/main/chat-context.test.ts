import { describe, expect, it, vi } from 'vitest'
import type { Engine, EngineEvent, UserMessage } from '@shared/engine'
import type { ContextRecovery } from '@shared/context-recovery'
import { ChatManager } from './chat-manager'

const recovery: ContextRecovery = { sessionId: 'old', note: 'Goal: finish the report. The search already ran.', replacePrefix: 0 }
const overflow: EngineEvent = { type: 'error', chatId: 'c', message: 'Maximum context length exceeded', contextOverflow: true }
const done = (reason: 'error' | 'complete' | 'cancelled'): EngineEvent => ({ type: 'turn-done', chatId: 'c', reason })

async function fixture(old: EngineEvent[], compressed?: number, fresh: EngineEvent[] = [done('complete')]) {
  const starts: (string | undefined)[] = []
  const received: UserMessage[] = []
  const events: EngineEvent[] = []
  const tasks: string[] = []
  const engine: Engine = {
    brain: 'deepseek',
    health: async () => ({ ok: true, checkedAt: 0 }),
    async startChat(opts, emit) {
      starts.push(opts.resumeSessionId)
      const resumed = !!opts.resumeSessionId
      return {
        chatId: opts.chatId,
        sessionId: opts.resumeSessionId,
        async send(message) {
          tasks.push('send')
          received.push(message)
          if (!resumed) emit({ type: 'session', chatId: 'c', sessionId: 'new' })
          for (const e of resumed ? old : fresh) emit(e)
        },
        async compact() {
          tasks.push('compact')
          if (compressed !== undefined) emit({ type: 'compacted', chatId: 'c', tokensAfter: compressed })
          emit(done(compressed === undefined ? 'error' : 'complete'))
        },
        async respond() {},
        async cancel() {},
        async dispose() {}
      }
    }
  }
  const saver = {
    begin: vi.fn(async () => 'save'),
    end: vi.fn(async () => ({ turnId: 'save', files: [], saved: true }))
  }
  const manager = new ChatManager(() => engine, (e) => events.push(e), { saver })
  await manager.start({ chatId: 'c', projectDir: '/scratch', brain: 'deepseek', access: 'ask', resumeSessionId: 'old' })
  return { manager, starts, received, events, tasks, saver }
}

describe('chat context recovery', () => {
  it('retries one definite early overflow in a fresh session with one user turn and save point', async () => {
    const f = await fixture([overflow, done('error')])
    const recap = 'The old session saw these notes.\n\n'
    await f.manager.send('c', { text: `${recap}Continue from the results.`, attachments: ['/scratch/input.png'], plan: true },
      { ...recovery, replacePrefix: recap.length })
    expect(f.starts).toEqual(['old', undefined])
    expect(f.received[1]).toEqual({ text: `${recovery.note}\n\nContinue from the results.`, attachments: ['/scratch/input.png'], plan: true })
    expect(f.events).toEqual([{ type: 'session', chatId: 'c', sessionId: 'new', replacesContext: true }, done('complete')])
    expect(f.saver.begin).toHaveBeenCalledTimes(1)
    expect(f.saver.end).toHaveBeenCalledTimes(1)
    expect(f.manager.requestOf('c')?.resumeSessionId).toBeUndefined()
  })

  it.each([
    { type: 'tool-start', chatId: 'c', id: 'tool', kind: 'computer', title: 'Clicked once' },
    { type: 'approval-request', chatId: 'c', requestId: 'approval', kind: 'computer', title: 'Continue?' },
    { type: 'text-delta', chatId: 'c', messageId: 'reply', text: 'Already started.' },
    { type: 'steered', chatId: 'c', steerId: 'follow-up' }
  ] satisfies EngineEvent[])('never retries after $type', async (action) => {
    const f = await fixture([action, overflow, done('error')])
    await f.manager.send('c', { text: 'Continue from the results.' }, recovery)
    expect(f.received).toHaveLength(1)
    expect(f.events).toEqual([action, overflow, done('error')])
  })

  it('surfaces a second overflow without replaying the prompt again', async () => {
    const f = await fixture([overflow, done('error')], undefined, [overflow, done('error')])
    await f.manager.send('c', { text: 'Continue from the results.' }, recovery)
    expect(f.received).toHaveLength(2)
    expect(f.events).toEqual([overflow, done('error')])
    await f.manager.send('c', { text: 'Follow up.' })
    expect(f.starts).toEqual(['old', undefined, 'old'])
  })

  it.each([[8_000, 'old'], [14_000, undefined], [undefined, undefined]] as const)(
    'compacts before a forecast overflow and uses a fresh session only if needed (after %s)', async (tokens, session) => {
      const f = await fixture([done('complete')], tokens)
      await f.manager.send('c', { text: 'Add this large attachment.' }, {
        ...recovery, headroom: { historyLimit: 12_000, canCompact: true, fixed: 4_000 }
      })
      expect(f.tasks).toEqual(['compact', 'send'])
      expect(f.starts.at(-1)).toBe(session)
      expect(f.events.filter((e) => e.type === 'turn-done')).toEqual([done('complete')])
    }
  )

  it('lets Stop end the preflight without sending or replacing the session', async () => {
    const f = await fixture([done('complete')])
    const send = f.manager.send('c', { text: 'Add this large attachment.' }, {
      ...recovery, headroom: { historyLimit: 12_000, canCompact: true, fixed: 4_000 }
    })
    // Let synchronous engine notifications land while compaction is still awaited.
    while (!f.tasks.length) await Promise.resolve()
    await f.manager.cancel('c')
    await send
    expect(f.tasks).toEqual(['compact'])
    expect(f.starts).toEqual(['old'])
    expect(f.events).toEqual([done('cancelled')])
  })
})
