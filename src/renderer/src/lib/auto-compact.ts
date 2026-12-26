/**
 * Auto-compact runs after a turn at the lower of Settings > General > Compact long chats
 * (default 50k tokens) and 90% of the model's context window. It uses the same compaction as
 * the Compress button (a summary + the newest turns). One quiet divider,
 * "Compacted earlier messages", no dialog. It runs before a queued message or a goal's next turn goes out.
 */
import type { Chat } from '../types'
import { DOT_CHAT_PREFIX } from '@shared/dots'
import { dotQuestionPosted } from './dot-messages'
import { contextBreakdown } from './context-breakdown'

export const AUTO_COMPACT_LABEL = 'Compacted earlier messages'
export const AUTO_COMPACTING_LABEL = 'Compacting earlier messages…'
const AUTO_COMPACT_WINDOW_SHARE = 0.9

/**
 * Is this chat, whose turn just ended, due to compact by itself? `limit` 0 = never. A chat that cannot
 * compress (nothing to compress yet, a brain that keeps more than it holds) is never due.
 */
export function autoCompactDue(chat: Chat, limit: number, archived = false): boolean {
  if (chat.id.startsWith(DOT_CHAT_PREFIX)) return false
  if (!limit || limit <= 0 || archived) return false
  if (chat.running || chat.compacting || chat.remote || !chat.sessionId) return false
  const usage = chat.usage
  if (!usage) return false
  const threshold = usage.limitTokens > 0 ? Math.min(limit, usage.limitTokens * AUTO_COMPACT_WINDOW_SHARE) : limit
  return usage.usedTokens >= threshold && contextBreakdown({ chat }).compress.enabled
}

/**
 * A dot's conversation compacts by itself in the background: once its context reaches half of
 * its model's window (not a fixed count), right after a turn, never mid-turn, with nothing shown in its chat: no
 * divider, no status, no pause. Its job, notes and playbook are in its instructions, which a compact keeps; the
 * brain keeps a summary and the newest turns. The window (dots on this Mac) and the dot runner (dots computer) both
 * use this; Code chats keep their own setting (autoCompactDue).
 */
export const DOT_COMPACT_SHARE = 0.5

export function dotCompactDue(chat: Chat, archived = false): boolean {
  if (!chat.id.startsWith(DOT_CHAT_PREFIX) || archived) return false
  if (chat.running || chat.compacting || chat.remote || !chat.sessionId) return false
  const limit = chat.usage?.limitTokens ?? 0
  if (limit <= 0 || (chat.usage?.usedTokens ?? 0) < limit * DOT_COMPACT_SHARE) return false
  return contextBreakdown({ chat }).compress.enabled
}

/** Busy as far as a person can tell: a quiet compact is not "working". */
export const visiblyRunning = (chat: Pick<Chat, 'running' | 'quietCompact' | 'timeline'> | undefined): boolean =>
  !!chat?.running && !chat.quietCompact && !dotQuestionPosted(chat.timeline)
