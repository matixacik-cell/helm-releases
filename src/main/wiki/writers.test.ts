import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { ChatWriters, WriterError, type WriterChats } from './writers'

/** Chats that answer each send with the given events. */
function chats(answer: (chatId: string) => EngineEvent[]) {
  const started: { req: unknown; role: unknown }[] = []
  const disposed: string[] = []
  let w: ChatWriters
  const c: WriterChats = {
    async start(req, role) {
      started.push({ req, role })
    },
    async send(chatId) {
      for (const e of answer(chatId)) w.observe(e)
    },
    async cancel() {},
    async dispose(id) {
      disposed.push(id)
    }
  }
  w = new ChatWriters(c, 5_000)
  return { w, started, disposed }
}

const job = { key: 'wiki_x_overview_1', dir: '/p', brain: { brain: 'deepseek' as const, model: 'm' }, title: 'Overview', task: 'HELM REPO WIKI PAGE' }

describe('ChatWriters', () => {
  it('returns the last message, from a chat that only reads, and disposes it', async () => {
    const { w, started, disposed } = chats((chatId) => [
      { type: 'message-done', chatId, text: 'Let me look.' } as EngineEvent,
      { type: 'message-done', chatId, text: '# Overview\n\nHi.' } as EngineEvent,
      { type: 'turn-done', chatId, reason: 'complete' } as EngineEvent
    ])
    expect(await w.write(job)).toBe('# Overview\n\nHi.')
    expect(started[0]).toMatchObject({ req: { chatId: job.key, brain: 'deepseek', model: 'm', projectDir: '/p' }, role: { name: 'Repo Wiki: Overview' } })
    expect(disposed).toEqual([job.key])
  })
  it('an error or an empty answer rejects', async () => {
    const bad = chats((chatId) => [{ type: 'error', chatId, message: 'offline' } as EngineEvent, { type: 'turn-done', chatId, reason: 'error' } as EngineEvent])
    await expect(bad.w.write(job)).rejects.toThrow('offline')
    const empty = chats((chatId) => [{ type: 'turn-done', chatId, reason: 'complete' } as EngineEvent])
    await expect(empty.w.write(job)).rejects.toBeInstanceOf(WriterError)
  })
})
