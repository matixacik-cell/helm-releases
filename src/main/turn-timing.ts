/**
 * Where a typed chat's seconds went: a few rows per turn in `live-timing.log` (computer/live/timing.ts, same writer and
 * cap), `<run id> chat <model> <event> <epoch ms> <value>`. Event names and numbers only, never a word of the chat.
 *
 * Every row's value is ms since the user pressed Enter, except the token rows and `chat_retries` (counts):
 *   message_sent, chat_level_<level sent>, chat_request_left, chat_first_sign (the service's first real data, a
 *   keep-alive does not count), chat_first_thinking, chat_first_word, chat_last_word, chat_served (its model column =
 *   the model that really answered), chat_thinking_tokens + chat_answer_tokens (chat_output_tokens when the service
 *   does not split them), chat_retries, then chat_done | chat_stopped | chat_failed.
 * What did not happen has no row. The rows are written together when the turn ends.
 */
import { randomUUID } from 'node:crypto'
import type { EngineEvent, SlowStart, TurnEndReason } from '@shared/engine'
import { timingModel } from './computer/live/timing'

/** A wait shorter than this needs no words under the answer. */
export const SLOW_MS = 5000

const LEVELS = new Set(['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

interface Turn {
  sentAt: number
  model: string
  level: string
  requestAt?: number
  firstSign?: number
  firstThinking?: number
  firstWord?: number
  lastWord?: number
  firstOutput?: number
  thinkingSince?: number
  thinkingMs: number
  servedBy?: string
  usedTool: boolean
  retries: number
  /** Per reply of the turn: a later count of the same reply replaces the earlier one. */
  tokens: Map<string, { output: number; thinking?: number }>
}

export class TurnTiming {
  private readonly turns = new Map<string, Turn>()

  constructor(private readonly write: (line: string) => void, private readonly now: () => number = Date.now) {}

  /** `level` = the thinking level Helm means to send; the engine's own `request` mark corrects it. */
  begin(chatId: string, sentAt: number, model: string, level: string): void {
    this.turns.set(chatId, { sentAt, model, level, thinkingMs: 0, usedTool: false, retries: 0, tokens: new Map() })
  }

  drop(chatId: string): void {
    this.turns.delete(chatId)
  }

  event(e: EngineEvent): void {
    const t = this.turns.get(e.chatId)
    if (!t) return
    const now = this.now()
    if (e.type === 'text-delta') {
      this.output(t, now)
      this.thinking(t, false, now)
      t.firstWord ??= now
      t.lastWord = now
    } else if (e.type === 'message-done') {
      if (e.servedBy) t.servedBy = e.servedBy
    } else if (e.type === 'tool-start') {
      this.output(t, now)
      this.thinking(t, false, now)
      t.usedTool = true
    } else if (e.type === 'activity') {
      const a = e.activity
      if (a.kind === 'thinking') this.thinking(t, a.open, now)
      else if (a.kind === 'writing') this.output(t, now)
      else if (a.kind === 'request') t.requestAt ??= now
      else if (a.kind === 'retry') t.retries++
      else if (a.kind === 'timing') {
        if (a.mark === 'request') {
          t.requestAt ??= now
          if (a.level) t.level = a.level
        } else if (a.mark === 'first-sign') t.firstSign ??= now
        else if (a.mark === 'thinking') this.thinking(t, a.open, now)
        else t.tokens.set(a.reply, { output: a.output, ...(a.thinking !== undefined ? { thinking: a.thinking } : {}) })
      }
    }
  }

  private output(t: Turn, now: number): void {
    t.firstSign ??= now
    t.firstOutput ??= now
  }

  private thinking(t: Turn, open: boolean, now: number): void {
    if (open) {
      this.output(t, now)
      t.firstThinking ??= now
      t.thinkingSince ??= now
    } else if (t.thinkingSince !== undefined) {
      t.thinkingMs += now - t.thinkingSince
      t.thinkingSince = undefined
    }
  }

  /**
   * The turn is over for the screen: write its rows. Returns the longer of "waited for the model to start" and
   * "thought" when it is worth a word (over 5 s, on a plain answer: steps already show what a working turn did).
   */
  end(chatId: string, reason: TurnEndReason): SlowStart | undefined {
    const t = this.turns.get(chatId)
    if (!t) return undefined
    this.turns.delete(chatId)
    const now = this.now()
    this.thinking(t, false, now)
    this.rows(t, reason, now)
    if (t.usedTool || reason !== 'complete') return undefined
    const waited = t.requestAt !== undefined && t.firstOutput !== undefined ? t.firstOutput - t.requestAt : 0
    const ms = Math.max(waited, t.thinkingMs)
    return ms > SLOW_MS ? { on: waited >= t.thinkingMs ? 'model' : 'thinking', ms } : undefined
  }

  private rows(t: Turn, reason: TurnEndReason, now: number): void {
    const id = randomUUID()
    const row = (event: string, at: number, value: number, model = t.model): void => {
      if (Number.isSafeInteger(at) && Number.isSafeInteger(value)) this.write([id, 'chat', timingModel(model), event, at, value].join(' '))
    }
    const mark = (event: string, at: number | undefined): void => {
      if (at !== undefined) row(event, at, at - t.sentAt)
    }
    mark('message_sent', t.sentAt)
    row(`chat_level_${LEVELS.has(t.level) ? t.level : 'other'}`, t.requestAt ?? t.sentAt, (t.requestAt ?? t.sentAt) - t.sentAt)
    mark('chat_request_left', t.requestAt)
    mark('chat_first_sign', t.firstSign)
    mark('chat_first_thinking', t.firstThinking)
    mark('chat_first_word', t.firstWord)
    mark('chat_last_word', t.lastWord)
    if (t.servedBy) row('chat_served', now, now - t.sentAt, t.servedBy)
    const replies = [...t.tokens.values()].filter((r) => r.output > 0)
    if (replies.length) {
      const output = replies.reduce((n, r) => n + r.output, 0)
      if (replies.every((r) => r.thinking !== undefined)) {
        const thinking = replies.reduce((n, r) => n + r.thinking!, 0)
        row('chat_thinking_tokens', now, thinking)
        row('chat_answer_tokens', now, Math.max(0, output - thinking))
      } else row('chat_output_tokens', now, output)
    }
    if (t.retries) row('chat_retries', now, t.retries)
    mark(reason === 'complete' ? 'chat_done' : reason === 'cancelled' ? 'chat_stopped' : 'chat_failed', now)
  }
}
