/**
 * "Where we left off": a 2-3 line recap shown when the user opens a task the user has not
 * touched for a while. Made at most once per idle chat (cached on the chat by
 * the number of finished turns): by the chat's own brain when there is history
 * worth summing up, else taken from the last answer (no AI call).
 */
import type { Chat, TimelineItem } from '../../types'
import { visibleItems } from '../../lib/chat-window'
import { isTurnStart } from '../../lib/timeline'
import { finishedTurns, goalOf } from './model'
import type { Recap } from './types'

/** A chat untouched this long gets a recap when the user opens it. */
export const RECAP_IDLE_MS = 30 * 60_000
/** Biggest transcript digest sent to the brain (keeps the recap cheap). */
export const RECAP_MAX_CHARS = 6_000

export type RecapNeed = 'none' | 'answer' | 'brain'

/** Does this chat need a recap now, and how should it be made? */
export function recapNeed(chat: Chat, now = Date.now(), idleMs = RECAP_IDLE_MS): RecapNeed {
  if (chat.running) return 'none'
  const turns = finishedTurns(chat)
  if (turns < 1 || !lastAnswer(chat)) return 'none'
  if (chat.monitor?.recap?.turns === turns) return 'none'
  if (now - chat.updatedAt < idleMs) return 'none'
  // One turn: the answer IS where we left off. More: worth one cheap summary.
  return turns === 1 ? 'answer' : 'brain'
}

/** The last thing the brain said (final text of the newest turn that has one). */
export function lastAnswer(chat: Chat): string | undefined {
  const items = visibleItems(chat)
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!
    if (it.kind === 'text' && it.text.trim()) return it.text
  }
  return undefined
}

/** Markdown -> plain sentences on one line. */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function sentences(text: string, max: number, maxChars: number): string {
  // A sentence ends at . ! ? followed by a space or the end ("menu.html" is not an end).
  const parts = text.match(/.+?[.!?]+(?=\s|$)\s*|.+$/g) ?? [text]
  let out = ''
  for (const p of parts.slice(0, max)) {
    if ((out + p).length > maxChars && out) break
    out += p
  }
  out = out.trim()
  return out.length > maxChars ? `${out.slice(0, maxChars - 1).trimEnd()}…` : out
}

/** The no-AI recap: the last answer's first two sentences (+ how many files changed). */
export function answerRecap(chat: Chat, now = Date.now()): Recap {
  const answer = plainText(lastAnswer(chat) ?? '')
  const files = new Set(visibleItems(chat).flatMap((i) => (i.kind === 'changes' ? i.files.map((f) => f.path) : [])))
  const changed = files.size ? ` ${files.size === 1 ? '1 file' : `${files.size} files`} changed so far.` : ''
  return { text: `${sentences(answer, 2, 280)}${changed}`.trim(), turns: finishedTurns(chat), at: now, by: 'answer' }
}

/** What the brain is asked (one cheap call, no tools, no conversation of its own). */
export function recapPrompt(chat: Chat): string {
  const turns: string[] = []
  let cur: string[] | null = null
  const items = visibleItems(chat)
  for (const it of items) {
    if (isTurnStart(it)) {
      if (cur) turns.push(cur.join('\n'))
      cur = [`User: ${clip(plainText((it as Extract<TimelineItem, { kind: 'user' }>).text), 400)}`]
    } else if (cur && it.kind === 'text' && it.done && it.text.trim()) {
      cur.push(`AI: ${clip(plainText(it.text), 600)}`)
    } else if (cur && it.kind === 'changes' && it.files.length) {
      cur.push(`Files changed: ${it.files.slice(0, 12).map((f) => f.name).join(', ')}`)
    } else if (cur && it.kind === 'error') {
      cur.push(`Error: ${clip(it.message, 160)}`)
    }
  }
  if (cur) turns.push(cur.join('\n'))
  // Newest turns matter most: keep as many as fit, newest first, then put them back in order.
  const kept: string[] = []
  let size = 0
  for (const t of [...turns].reverse()) {
    if (size + t.length > RECAP_MAX_CHARS && kept.length) break
    kept.unshift(t)
    size += t.length
  }
  const first = items.find(isTurnStart) as Extract<TimelineItem, { kind: 'user' }> | undefined
  return [
    'You write a short recap for someone coming back to an AI coding task after a break.',
    'In 2 or 3 short sentences of plain English: what the task is, what got done, and what is left or next. No headings, no lists, no code. Reply with only the recap.',
    '',
    `Task: ${first ? goalOf(first.text) : 'unknown'}`,
    kept.length < turns.length ? `(${turns.length - kept.length} earlier turns left out)` : '',
    '',
    kept.join('\n\n')
  ]
    .filter((l, i, a) => l !== '' || a[i - 1] !== '')
    .join('\n')
}

/** The brain's reply -> at most 3 lines, plain text. */
export function cleanRecap(text: string): string {
  const lines = text
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => plainText(l))
    .filter(Boolean)
  const joined = lines.join(' ')
  return sentences(joined, 3, 420)
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s
}
