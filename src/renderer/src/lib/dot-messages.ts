import { readDotCall } from '@shared/dot-call'
import { dotProse, stripDotMarkup } from '@shared/dots'
import { isDotPrivateWork, stripDotPrivateWork } from '@shared/dot-private-work'
import type { Chat, TimelineItem } from '../types'

export function cleanDotUser<T extends { text: string; voiceCallId?: string }>(item: T): T {
  const call = readDotCall(item.text)
  return call ? { ...item, ...call } : item
}

/** Before this field existed, saved call messages contained the whole wire envelope. */
export function migrateDotCalls(chat: Chat): Chat {
  const timeline: TimelineItem[] = []
  for (const item of chat.timeline) {
    // Older Dots offered an AI choice. Keep the saved answers paired with the remaining cards.
    timeline.push(item.kind === 'user' ? cleanDotUser(item) : item)
  }
  return timeline.length !== chat.timeline.length || timeline.some((item, index) => item !== chat.timeline[index]) ? { ...chat, timeline } : chat
}

function dotReplyWords(text: string, privateWork: boolean, streaming: boolean): string {
  return stripDotPrivateWork(stripDotMarkup(readDotCall(text)?.text ?? text), privateWork, streaming)
}

// Only after a card, drop standalone receipts. Keep independent facts, even
// in the same message ("Let me know. Outlook needs access first.").
const announcement = /^(?:i(?:['’]ve)? (?:sent|showed|put|added|posted)(?: you)?|here(?:['’]s| is| are)) (?:(?:a|the|your) )?(?:(?:question|setup) )?cards?(?: (?:above|below|for you|on (?:your|the) screen))?(?:: (?:pick|choose|select) .*)?$/i
const acknowledgement = /^(?:understood|got it|noted|i(?:['’]ll| will) wait|[\w ]{1,40} (?:noted|it is)|take your time|no rush)$/i
const waiting = /^(?:(?:i(?:['’]m| am) )?(?:still |just )?waiting (?:on|for)|i(?:['’]ll| will) wait for) (?:you|your (?:answers?|response|reply|choice|selection|input))$/i
const reminder = /^(?:please |just )?let me know(?: (?:when you(?:['’]re| are) ready|what you (?:think|prefer|choose)|which (?:one|option) you (?:prefer|choose)|your (?:choice|answer)))?$/i

function withoutCardReceipt(text: string): string {
  return text.replace(/[^.!?…\n]+(?:[.!?…]+|$)\s*/gm, (sentence) => {
    const words = sentence.trim().replace(/[.!?…]+$/, '').trim()
    return waiting.test(words) || reminder.test(words) || acknowledgement.test(words) || announcement.test(words) ? '' : sentence
  }).trim()
}

// A question is the last reply in its turn, even while the engine is still settling.
export function dotQuestionPosted(items: readonly TimelineItem[]): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'user' && !item.steer) break
    if (item.kind === 'dot-setup' && item.proposal.cards.some((c) => c.kind === 'question')) return true
  }
  return false
}

const cleanTimelines = new WeakMap<readonly TimelineItem[], { length: number; items: TimelineItem[] }>()

/** Project the same conversation for desktop Dots, the runner and phones. Keep the saved work history intact. */
export function cleanDotTimeline(items: readonly TimelineItem[]): TimelineItem[] {
  const cached = cleanTimelines.get(items)
  if (cached?.length === items.length) return cached.items
  const out: TimelineItem[] = []
  let afterCard = false
  let afterQuestion = false
  let privateWork = false
  for (const item of items) {
    switch (item.kind) {
      case 'user':
        if (!item.steer) {
          afterCard = false
          afterQuestion = false
          privateWork = false
        }
        out.push(cleanDotUser(item))
        break
      case 'dot-setup':
        afterCard = true
        afterQuestion ||= item.proposal.cards.some((c) => c.kind === 'question')
        out.push(item)
        break
      case 'tools': {
        const steps = item.steps.filter((step) => !isDotPrivateWork(step))
        privateWork ||= steps.length !== item.steps.length
        if (steps.length) out.push(steps.length === item.steps.length ? item : { ...item, steps })
        break
      }
      case 'text': {
        // A prefix like "Let me" cannot be classified until the message ends.
        // Never paint a receipt and then take it back on the final token.
        if (afterQuestion || (afterCard && !item.done)) break
        const words = dotProse(dotReplyWords(item.text, privateWork, !item.done))
        const text = afterCard ? withoutCardReceipt(words) : words
        if (!text.trim() && (item.done || text !== item.text)) break
        out.push(text === item.text ? item : { ...item, text })
        break
      }
      case 'changes':
        if (item.files.length) out.push(item.note ? { ...item, note: undefined } : item)
        break
      default:
        out.push(item)
    }
  }
  cleanTimelines.set(items, { length: items.length, items: out })
  return out
}

// Engines can end a text block to run a tool, then continue the same
// answer with a new message ID. Keep the first bubble from the outset.
// A card, an intervening user message or another visible row ends the bubble.
export function dotBubbleTimeline(items: readonly TimelineItem[]): TimelineItem[] {
  const out: TimelineItem[] = []
  let bubble = -1
  for (const item of cleanDotTimeline(items)) {
    if (item.kind === 'text') {
      const first = out[bubble]
      if (first?.kind === 'text') {
        out[bubble] = { ...first, text: first.text.trimEnd() + '\n\n' + item.text, done: item.done }
        continue
      }
      bubble = out.length
    } else if (item.kind !== 'tools') bubble = -1
    out.push(item)
  }
  return out
}

export function dotChatWords(items: readonly TimelineItem[], name: string): string {
  return cleanDotTimeline(items).flatMap((item) => {
    if (item.kind === 'user' && !item.trigger && !item.goalTurn) {
      const { text, voiceCallId } = cleanDotUser(item)
      return text.trim() ? [`You${voiceCallId ? ' (Voice call)' : ''}: ${text}`] : []
    }
    if (item.kind === 'text') {
      const { text } = item
      return text.trim() ? [`${name}: ${text}`] : []
    }
    return []
  }).join('\n\n')
}

/** A step that is a dot messaging another dot or a group (dot_message / dot_group, Claude or Pi): never a card. */
export function isDotTalk(step: { tool?: string; detail?: string }): boolean {
  return /(?:^|__)dot_(?:message|group)$/.test(step.tool ?? '') || /^\s*helm-browser(?:\.cmd)?\s+dot-(?:message|group)\b/.test(step.detail ?? '')
}

/**
 * A finished turn whose only steps were messages to other dots: its folded line says what happened ("Messaged Ceo")
 * instead of "Worked for 1s · 1 step". Null otherwise.
 */
export function dotTalkLine(steps: readonly { tool?: string; detail?: string; title: string }[]): string | null {
  if (!steps.length || !steps.every(isDotTalk)) return null
  return [...new Set(steps.map((s) => s.title))].join(' · ')
}
