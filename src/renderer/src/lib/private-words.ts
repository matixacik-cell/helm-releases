import { hidesBefore, without } from '@shared/private-line'
import type { Chat } from '../types'

// "That's my password" after a bare word: the word leaves the bubble, the
// answers that repeated it, the title and so every later history.
export function hideGiven(chat: Chat, text: string, id?: string): Chat {
  const i = chat.timeline.findLastIndex(item => item.kind === 'user' && item.id !== id)
  const last = chat.timeline[i]
  if (last?.kind !== 'user' || !hidesBefore(last.text, text)) return chat
  const word = last.text
  return { ...chat, title: without(chat.title, word), timeline: chat.timeline.map((item, n) =>
    n >= i && (item.kind === 'user' || item.kind === 'text') ? { ...item, text: without(item.text, word), ...('raw' in item && item.raw ? { raw: without(item.raw, word) } : {}) } : item) }
}
