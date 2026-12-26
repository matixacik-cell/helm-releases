/**
 * Repo Wiki page writers: each page is written by its own short-lived Helm
 * chat, started as a reader (ReaderRole: same
 * engines, same instructions, read/search tools only, "do only this task, the
 * last message is the report"). The writer's last message is the page.
 *
 * Electron-free: runs on anything shaped like ChatManager (tests use the FakeEngine).
 */
import type { EngineEvent, ReaderRole } from '@shared/engine'
import type { StartChatRequest } from '@shared/ipc'
import type { WikiBrain } from '@shared/wiki'

export interface WriterChats {
  start(req: StartChatRequest, role?: ReaderRole): Promise<unknown>
  send(chatId: string, message: { text: string }): Promise<void>
  cancel(chatId: string): Promise<void>
  dispose(chatId: string): Promise<void>
}

export interface WriteJob {
  /** Unique per page run (becomes the chat id). */
  key: string
  dir: string
  brain: WikiBrain
  title: string
  task: string
}

export interface WikiWriter {
  /** Resolves with the writer's final message; rejects on an error, a stop or the time limit. */
  write(job: WriteJob): Promise<string>
  cancel(key: string): Promise<void>
}

export class WriterError extends Error {
  constructor(
    message: string,
    readonly stopped = false
  ) {
    super(message)
    this.name = 'WriterError'
  }
}

/** A page that takes longer than this is stopped (the run goes on with the others). */
export const PAGE_TIME_LIMIT_MS = 12 * 60_000

interface Live {
  texts: string[]
  error?: string
  end?: 'complete' | 'cancelled' | 'error'
  stopped: boolean
}

export class ChatWriters implements WikiWriter {
  private readonly live = new Map<string, Live>()

  constructor(
    private readonly chats: WriterChats,
    private readonly limitMs = PAGE_TIME_LIMIT_MS
  ) {}

  /** Every event of the writers' ChatManager comes through here. */
  observe(e: EngineEvent): void {
    const l = this.live.get(e.chatId)
    if (!l) return
    if (e.type === 'message-done' && e.text.trim()) l.texts.push(e.text)
    else if (e.type === 'error') l.error = e.message
    else if (e.type === 'turn-done') l.end = e.reason
  }

  async write(job: WriteJob): Promise<string> {
    const chatId = job.key
    const l: Live = { texts: [], stopped: false }
    this.live.set(chatId, l)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await this.chats.start(
        {
          chatId,
          brain: job.brain.brain,
          projectDir: job.dir,
          access: 'full',
          ...(job.brain.model ? { model: job.brain.model } : {}),
          ...(job.brain.effort ? { effort: job.brain.effort } : {})
        },
        { name: `Repo Wiki: ${job.title}` }
      )
      if (l.stopped) throw new WriterError('Stopped.', true)
      timer = setTimeout(() => {
        l.error = `It took longer than ${Math.round(this.limitMs / 60_000)} minutes, so Tinihero stopped it.`
        void this.chats.cancel(chatId)
      }, this.limitMs)
      await this.chats.send(chatId, { text: job.task })
      if (l.stopped) throw new WriterError('Stopped.', true)
      if (l.end === 'cancelled' || l.end === 'error' || l.error) throw new WriterError(l.error ?? 'The writer stopped before finishing.')
      const text = l.texts.at(-1)?.trim()
      if (!text) throw new WriterError('The writer finished without writing the page.')
      return text
    } catch (err) {
      if (err instanceof WriterError) throw err
      throw new WriterError(l.stopped ? 'Stopped.' : err instanceof Error ? err.message : String(err), l.stopped)
    } finally {
      clearTimeout(timer)
      this.live.delete(chatId)
      await this.chats.dispose(chatId).catch(() => undefined)
    }
  }

  async cancel(key: string): Promise<void> {
    const l = this.live.get(key)
    if (!l) return
    l.stopped = true
    await this.chats.cancel(key).catch(() => undefined)
  }
}
