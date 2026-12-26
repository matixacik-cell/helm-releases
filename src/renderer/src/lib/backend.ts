/**
 * The renderer's view of the engines. The real app uses `window.helm`
 * (IPC to the main process). Screenshot scenarios may swap in a local
 * FakeEngine (same events, same contract) to freeze a mid-turn moment.
 */
import type { BrainId, EngineEvent, EngineHealth, FileChange } from '@shared/engine'
import { FakeEngine, type FakeStep } from '@shared/fake-engine'
import type { EngineChat } from '@shared/engine'
import type { RespondRequest, SendRequest, StartChatRequest, StartChatResult, SteerRequest } from '@shared/ipc'

export interface ChatBackend {
  start(req: StartChatRequest): Promise<StartChatResult>
  /** Only the real app has it. */
  warm?: typeof window.helm.chat.warm
  send(req: SendRequest): Promise<void>
  /** Slip a message into the running turn. false = nothing running to steer. */
  steer(req: SteerRequest): Promise<boolean>
  respond(req: RespondRequest): Promise<void>
  compact(chatId: string): Promise<void>
  cancel(chatId: string): Promise<void>
  dispose(chatId: string): Promise<void>
  /** /clear: fresh conversation, same chat. */
  clear(chatId: string): Promise<void>
  onEvent(listener: (e: EngineEvent) => void): () => void
  health(brain: BrainId): Promise<EngineHealth>
}

export function ipcBackend(): ChatBackend {
  const h = window.helm
  return {
    start: (req) => h.chat.start(req),
    warm: (req) => h.chat.warm(req),
    send: (req) => h.chat.send(req),
    steer: (req) => h.chat.steer(req),
    respond: (req) => h.chat.respond(req),
    compact: (id) => h.chat.compact(id),
    cancel: (id) => h.chat.cancel(id),
    dispose: (id) => h.chat.dispose(id),
    clear: (id) => h.chat.clear(id),
    onEvent: (l) =>
      h.chat.onEvents((events) => {
        for (const event of events) l(event)
      }),
    health: (b) => h.engines.health(b)
  }
}

export interface LocalFakeOptions {
  /** Script per chat id (falls back to `script`, then the default script). */
  scripts?: Record<string, readonly FakeStep[]>
  script?: readonly FakeStep[]
  stepMs?: number
  /** Context window size for usage events (FakeEngine default 200k). */
  limitTokens?: number
  /** Letters per streamed text chunk (FakeEngine default 6). */
  chunkChars?: number
  /**
   * Freeze a moment: after the first event matching this (inclusive), stop
   * forwarding that chat's events. Used to photograph a turn mid-flight.
   */
  freezeAfter?: (e: EngineEvent) => boolean
  /** Pretend each turn changed these files: a `changes` event right before `turn-done`. */
  changes?: readonly FileChange[]
  /** Pretend live "files changed so far": a `changes-live` event after each edit / write step. */
  liveChanges?: readonly { files: number; adds: number; dels: number }[]
}

/** In-renderer FakeEngine backend (screenshots and tests only). */
export function localFakeBackend(opts: LocalFakeOptions = {}): ChatBackend {
  const listeners = new Set<(e: EngineEvent) => void>()
  const frozen = new Set<string>()
  /** Chats running /compact: no file changes (like main, which makes no save point for it). */
  const compacting = new Set<string>()
  let turns = 0
  const editing = new Set<string>()
  const liveStep = new Map<string, number>()
  const emit = (e: EngineEvent) => {
    if (frozen.has(e.chatId)) return
    if (opts.freezeAfter?.(e)) frozen.add(e.chatId)
    if (opts.liveChanges?.length) {
      if (e.type === 'tool-start' && (e.kind === 'edit' || e.kind === 'write')) editing.add(e.id)
      if (e.type === 'tool-end' && editing.delete(e.id)) {
        const n = liveStep.get(e.chatId) ?? 0
        const live = opts.liveChanges[Math.min(n, opts.liveChanges.length - 1)]!
        liveStep.set(e.chatId, n + 1)
        listeners.forEach((l) => l(e))
        listeners.forEach((l) => l({ type: 'changes-live', chatId: e.chatId, ...live }))
        return
      }
    }
    if (e.type === 'turn-done' && e.reason !== 'cancelled' && opts.changes?.length && !compacting.has(e.chatId)) {
      const changes: EngineEvent = { type: 'changes', chatId: e.chatId, turnId: `turn_${++turns}`, saved: true, files: [...opts.changes] }
      listeners.forEach((l) => l(changes))
    }
    listeners.forEach((l) => l(e))
  }
  const chats = new Map<string, EngineChat>()
  let n = 0
  return {
    async start(req) {
      const chatId = req.chatId ?? `local_${++n}`
      await chats.get(chatId)?.dispose()
      const script = opts.scripts?.[chatId] ?? opts.script
      const engine = new FakeEngine({
        brain: req.brain,
        stepMs: opts.stepMs ?? 0,
        ...(opts.limitTokens !== undefined ? { limitTokens: opts.limitTokens } : {}),
        ...(opts.chunkChars ? { chunkChars: opts.chunkChars } : {}),
        ...(script ? { script } : {})
      })
      chats.set(chatId, await engine.startChat({ chatId, projectDir: req.projectDir, access: req.access }, emit))
      return { chatId }
    },
    async send(req) {
      const chat = chats.get(req.chatId)
      if (!chat) throw new Error(`No open chat with id ${req.chatId}`)
      await chat.send(req.message)
    },
    async steer(req) {
      const chat = chats.get(req.chatId)
      return chat?.steer ? chat.steer(req.message, req.steerId) : false
    },
    async respond(req) {
      await chats.get(req.chatId)?.respond(req.requestId, req.allow)
    },
    async compact(id) {
      const chat = chats.get(id)
      if (!chat) throw new Error(`No open chat with id ${id}`)
      compacting.add(id)
      try {
        await chat.compact()
      } finally {
        compacting.delete(id)
      }
    },
    async cancel(id) {
      await chats.get(id)?.cancel()
    },
    async dispose(id) {
      await chats.get(id)?.dispose()
      chats.delete(id)
    },
    async clear(id) {
      await chats.get(id)?.dispose()
      chats.delete(id)
    },
    onEvent(l) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    health: async () => ({ ok: true, checkedAt: Date.now() })
  }
}

/** Wrap a backend so some brains report a fixed health (scenario use). */
export function withHealth(backend: ChatBackend, overrides: Partial<Record<BrainId, EngineHealth>>): ChatBackend {
  return {
    ...backend,
    health: async (brain) => overrides[brain] ?? backend.health(brain)
  }
}
