import type { ContextRecovery } from '@shared/context-recovery'
import { RECAP_TOTAL_CHARS } from '@shared/handoff'
import type { Chat } from '../types'
import { contextBreakdown, fixedOf, pendingAttachmentTokens, SKILL_TOKENS, textTokens } from './context-breakdown'
import { freshHandoff, resumableSession } from './handoff'

interface PendingPrompt {
  text: string
  replacePrefix?: number
  files?: readonly string[]
  skillCount?: number
  existingNote?: string
}

export function prepareContextRecovery(chat: Chat, model: string | undefined, autoLimit: number, {
  text, replacePrefix = 0, files = [], skillCount = 0, existingNote
}: PendingPrompt): ContextRecovery | undefined {
  const sessionId = resumableSession(chat, model)
  if (!sessionId || chat.restart) return
  const usage = chat.usage
  const limit = usage && usage.model === model && Number.isFinite(usage.limitTokens) ? usage.limitTokens : 0
  const extras = pendingAttachmentTokens(files) + skillCount * SKILL_TOKENS
  const reserve = limit ? Math.min(8_192, Math.max(2_048, Math.ceil(limit * 0.1))) : 0
  const fixed = fixedOf(usage, chat.brain).fixed
  const room = limit ? limit - fixed - Math.ceil((text.length - replacePrefix) / 4) - extras - reserve : Infinity
  // Keep the retry meaningfully smaller than the reported history when that number is available.
  const previous = limit && usage ? Math.max(0, usage.usedTokens - fixed) : Infinity
  const chars = Math.min(RECAP_TOTAL_CHARS, Math.floor(Math.min(room, previous / 2) * 4))
  if (chars < 400) return
  const note = existingNote && existingNote.length <= chars ? existingNote : freshHandoff(chat, chars)
  if (!note) return
  const historyLimit = limit - textTokens(text) - extras - reserve
  const headroom = limit > 0 && usage && autoLimit > 0 && usage.usedTokens > historyLimit
    ? { historyLimit, canCompact: contextBreakdown({ chat }).compress.enabled, fixed }
    : undefined
  return { sessionId, note, replacePrefix, ...(headroom ? { headroom } : {}) }
}
