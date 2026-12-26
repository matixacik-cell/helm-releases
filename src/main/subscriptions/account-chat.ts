import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { ChatBusyError, type EmitEvent, type EngineChat, type StartChatOptions, type TurnEndReason, type UserMessage } from '@shared/engine'
import type { AccountProvider, SubscriptionAccount } from '@shared/subscription-accounts'
import type { SubscriptionService } from './service'
import { object } from './account-usage'

export interface SubscriptionAttempt {
  id: string
  strictResume: boolean
  /** The user's own message of this turn (a retry on another plan sends a continuation instead). */
  original?: UserMessage
  opened?(): void
  limit(reset?: number, scopedModel?: string): void
}

type OpenChat = (opts: StartChatOptions, emit: EmitEvent, attempt: SubscriptionAttempt) => EngineChat

/**
 * A conversation the program cannot open (another plan's account, deleted, another computer)
 * goes on in a fresh one: the user's message with the visible chat in front of it as context
 * (`subscriptionContext`, built by the renderer from what the user sees). Undefined = nothing to carry.
 */
export function accountContext(original: UserMessage): UserMessage | undefined {
  const context = original.subscriptionContext
  if (!context) return undefined
  const note = 'Continue the same Tinihero chat. The earlier messages below are context. Check the current state before repeating an action.'
  return { ...original, text: [note, context, original.text].filter(Boolean).join('\n\n') }
}

const CONTINUE = 'The previous model request stopped at a subscription limit. Continue the unfinished request already in this conversation. Use the existing tool results and check the current state before repeating any action.'

/** Keeps the renderer's turn open while changing the vendor process underneath it. */
export class SubscriptionChat implements EngineChat {
  readonly chatId: string
  private child?: EngineChat
  private account?: SubscriptionAccount
  private latestSession?: string
  private stopped = false
  private disposed = false
  private running = false
  private exhausted = false
  private reason: TurnEndReason = 'error'
  private steers: UserMessage[] = []
  private attemptOffset = 0
  private lastConfirmedTurn?: string

  constructor(
    private readonly opts: StartChatOptions,
    private readonly emit: EmitEvent,
    private readonly service: SubscriptionService,
    private readonly provider: AccountProvider,
    private readonly model: string | undefined,
    private readonly open: OpenChat
  ) {
    this.chatId = opts.chatId
    this.latestSession = opts.resumeSessionId
  }

  get sessionId(): string | undefined { return this.child?.sessionId ?? this.latestSession }

  private onEvent = (e: Parameters<EmitEvent>[0]): void => {
    if (e.type === 'turn-done') this.reason = e.reason
    else {
      if (e.type === 'session') {
        this.latestSession = e.sessionId
        this.lastConfirmedTurn = undefined
      }
      if (e.type === 'turn-mark') this.lastConfirmedTurn = e.mark.after
      this.emit(e)
    }
  }

  private warming?: Promise<void>
  warm(forLive = false): void {
    if (this.disposed || this.running || this.warming) return
    if (this.child) {
      if (forLive) this.child.warm?.(true)
      return
    }
    this.warming = this.service.prepareForTurn(this.provider).then(async () => {
      const row = this.service.pool.next(this.provider, this.model)
      if (row && !this.disposed) (await this.use(row, false))?.warm?.(forLive)
    }).catch(() => undefined).finally(() => { this.warming = undefined })
  }

  private unavailable(): void {
    this.emit({ type: 'error', chatId: this.chatId, message: this.service.pool.unavailable(this.provider, this.model) })
  }

  private async use(row: SubscriptionAccount, retry: boolean, original?: UserMessage): Promise<EngineChat | undefined> {
    if (this.child && this.account?.id === row.id) return this.child
    const from = this.account?.id
    const session = this.sessionId
    this.latestSession = session
    await this.child?.dispose()
    this.child = undefined
    if (this.stopped || this.disposed) return
    const { files, pool } = this.service
    files.prepare(this.provider, row.id)
    const file = files.sync(this.provider, row.id, session, this.opts.projectDir, from)
    // A conversation the vendor cannot load on the new account must never look like it was kept: the program goes on
    // in a fresh one that hears the visible chat (accountContext), and the chat says so. Never a dead end.
    const strictResume = !!session && (retry || !!from || !!file || this.provider === 'gemini')
    const cut = session === this.opts.resumeSessionId ? this.opts.resumeAt : undefined
    this.account = row
    let announced = false
    this.child = this.open({ ...this.opts, resumeSessionId: session, resumeAt: cut }, this.onEvent, {
      id: row.id,
      strictResume,
      ...(original ? { original } : {}),
      ...(retry ? { opened: () => {
        if (announced || this.stopped || this.disposed) return
        announced = true
        const name = row.email ?? (row.plan ? `another ${row.plan} account` : 'another account')
        this.emit({ type: 'subscription-switch', chatId: this.chatId, message: `Switched to ${name} (the other plan ran out)` })
      } } : {}),
      limit: (reset, scopedModel) => {
        this.exhausted = true
        pool.limited(row.id, reset, scopedModel)
      }
    })
    return this.child
  }

  private currentFile(): string | undefined {
    return this.account && this.service.files.session(this.provider, this.account.id, this.sessionId, this.opts.projectDir)
  }

  private async run(row: SubscriptionAccount, message: UserMessage | undefined, retry = false, original?: UserMessage): Promise<boolean> {
    this.reason = 'error'
    this.exhausted = false
    const release = this.service.pool.use(row.id)
    try {
      const child = await this.use(row, retry, original)
      if (!child || this.stopped) return false
      const start = this.currentFile()
      this.attemptOffset = start ? statSync(start).size : 0
      if (message) await child.send(message)
      else await child.compact()
      return this.exhausted
    } finally {
      release()
    }
  }

  private async turn(message?: UserMessage): Promise<void> {
    if (this.running) throw new ChatBusyError(this.chatId)
    this.running = true
    this.stopped = this.disposed
    this.reason = 'error'
    this.steers = []
    try {
      if (this.warming) await this.warming
      else await this.service.prepareForTurn(this.provider)
      if (this.stopped) return
      const { pool } = this.service
      const first = pool.next(this.provider, this.model)
      if (!first) return this.unavailable()
      const before = this.sessionId
      const recovery = this.provider === 'chatgpt' && !this.opts.resumeAt && this.service.files.codexContinuation(this.chatId)
      const resume = recovery && recovery.account === first.id && recovery.model === this.model && recovery.session === before ? recovery : undefined
      if (resume) this.lastConfirmedTurn ??= resume.lastConfirmedTurn
      const next = message && resume ? {
        ...message,
        text: [
          `(Note from Tinihero: A previous request in this chat stopped at the subscription limit. ${resume.requestSaved ? 'The native conversation has the unfinished request.' : 'The unfinished request is in the visible chat context.'} Use confirmed tool results and check current state before repeating an action. Continue it only if the new message calls for that.)`,
          ...(!resume.requestSaved && message.subscriptionContext ? [message.subscriptionContext] : []),
          message.text
        ].join('\n\n')
      } : message
      const limited = await this.run(first, next)
      if (message && resume) this.clearContinuation()
      if (!limited || this.stopped) return
      const second = pool.autoSwitch ? pool.next(this.provider, this.model, first.id) : undefined
      if (!second) {
        if (message) await this.saveContinuation(first)
        return this.unavailable()
      }
      if (!message) {
        if (await this.run(second, undefined, true)) this.showRemainingAccounts()
        return
      }
      // Wait until the old CLI has flushed its transcript. If it saved the user's
      // request, resume it with a hidden continuation prompt rather than inserting it twice.
      const session = this.sessionId
      await this.child?.dispose()
      this.child = undefined
      if (this.stopped) return
      const file = this.service.files.session(this.provider, first.id, session, this.opts.projectDir)
      const saved = file ? savedInput(file, this.attemptOffset, this.provider) : this.provider === 'gemini' && !!session
      if (!before && !file && this.provider !== 'gemini') this.latestSession = undefined
      else this.latestSession = session
      const extra = this.steers.filter((m) => !(Array.isArray(saved) && saved.some((text) => text.includes(m.text))))
      const attachments = extra.flatMap((m) => m.attachments ?? [])
      const text = [saved ? CONTINUE : message.text, ...extra.map((m) => m.text)].join('\n\n')
      const carry: UserMessage = saved ? { text, attachments, plan: message.plan, fast: message.fast, subscriptionContext: [message.subscriptionContext, `The unfinished request: ${message.text}`].filter(Boolean).join('\n\n') } : { ...message, text, attachments: [...(message.attachments ?? []), ...attachments] }
      if (await this.run(second, carry, true, this.provider === 'claude' ? undefined : message)) {
        await this.saveContinuation(second)
        this.showRemainingAccounts()
      } else if (resume) this.clearContinuation()
    } catch (e) {
      this.reason = 'error'
      if (!this.stopped) this.emit({ type: 'error', chatId: this.chatId, message: e instanceof Error ? e.message : 'Tinihero could not open this subscription.' })
    } finally {
      this.running = false
      this.emit({ type: 'turn-done', chatId: this.chatId, reason: this.stopped ? 'cancelled' : this.reason })
    }
  }

  private clearContinuation(): void {
    if (this.reason === 'complete') this.service.files.clearCodexContinuation(this.chatId)
  }

  private async saveContinuation(account: SubscriptionAccount): Promise<void> {
    if (this.provider !== 'chatgpt' || this.stopped) return
    const session = this.sessionId
    if (!session) return
    await this.child?.dispose()
    this.child = undefined
    if (this.stopped) return
    this.latestSession = session
    const file = this.service.files.session(this.provider, account.id, session, this.opts.projectDir)
    this.service.files.saveCodexContinuation(this.chatId, {
      account: account.id, model: this.model, session, lastConfirmedTurn: this.lastConfirmedTurn,
      requestSaved: !!(file && savedInput(file, this.attemptOffset, this.provider))
    })
  }

  private showRemainingAccounts(): void {
    if (!this.service.pool.next(this.provider, this.model)) this.unavailable()
    else this.emit({ type: 'error', chatId: this.chatId, message: 'A second plan ran out during this turn. Another plan is ready when you send again.' })
  }

  send(message: UserMessage): Promise<void> { return this.turn(message) }
  compact(): Promise<void> { return this.turn() }
  childPid(): number | undefined { return this.child?.childPid?.() }
  respond(id: string, allow: boolean): Promise<void> { return this.child?.respond(id, allow) ?? Promise.resolve() }
  denyPending(reason: string): Promise<number> { return this.child?.denyPending?.(reason) ?? Promise.resolve(0) }

  async unstick(how: { note: string } | { error: string }): Promise<void> {
    if (this.child?.unstick) return this.child.unstick(how)
    if ('error' in how) this.emit({ type: 'error', chatId: this.chatId, message: how.error })
    await this.cancel()
  }

  async steer(message: UserMessage, id: string): Promise<boolean> {
    if (!this.running || this.stopped || this.exhausted) return false
    const accepted = await this.child?.steer?.(message, id)
    if (accepted) this.steers.push(message)
    return accepted ?? false
  }

  async cancel(): Promise<void> {
    if (!this.running) return
    this.stopped = true
    await this.child?.cancel()
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.stopped = true
    await this.child?.dispose()
  }
}

/** Only inspect the appendix written by the failed turn. Both CLIs use JSONL rollouts. */
function savedInput(file: string, offset: number, provider: AccountProvider): string[] | undefined {
  const size = statSync(file).size
  const length = size - Math.min(size, offset)
  if (length === 0) return
  // Long attachments can fill the appendix. Keep the beginning where the request is recorded.
  const data = Buffer.alloc(Math.min(length, 16 * 1024 * 1024))
  const fd = openSync(file, 'r')
  try {
    readSync(fd, data, 0, data.length, size - length)
  } finally {
    closeSync(fd)
  }
  const saved: string[] = []
  for (const line of data.toString('utf8').split('\n')) {
    try {
      const entry = object(JSON.parse(line))
      const payload = object(entry.payload)
      if (provider === 'chatgpt') {
        if (entry.type === 'event_msg' && payload.type === 'user_message' && typeof payload.message === 'string') saved.push(payload.message)
        if (entry.type === 'response_item' && payload.role === 'user') saved.push(contentText(payload.content))
      } else if (provider === 'claude' && entry.type === 'user' && !entry.isMeta && !entry.toolUseResult) {
        const content = object(entry.message).content
        if (!Array.isArray(content) || !content.some((block) => object(block).type === 'tool_result')) saved.push(contentText(content))
      }
    } catch {
      // Ignore an incomplete record.
    }
  }
  return saved.length ? saved : undefined
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value.map((b) => typeof object(b).text === 'string' ? object(b).text : '').join('')
}
