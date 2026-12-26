import { dotCallWireText, finishCallPrompt, type PhoneCall, type StoredCall } from '@shared/dot-call'
import { cleanDotTimeline } from '../../lib/dot-messages'
import type { Chat, TimelineItem } from '../../types'

function turns(timeline: readonly TimelineItem[]): Map<string, number> {
  const found = new Map<string, number>()
  timeline.forEach((item, index) => {
    if (item.kind === 'user' && item.voiceCallId) found.set(item.voiceCallId, index)
  })
  return found
}

function spoke(call: StoredCall): boolean {
  return !!call.partial.trim() || call.lines.some((line) => line.speaker === 'you')
}

function summaryOf(chat: Chat, at: number | undefined): string {
  if (at === undefined) return ''
  const next = chat.timeline.findIndex((item, index) => index > at && item.kind === 'user')
  if (next < 0 && chat.running) return ''
  return cleanDotTimeline(chat.timeline.slice(at + 1, next < 0 ? undefined : next))
    .flatMap((item) => item.kind === 'text' ? [item.text] : []).join('\n').trim().slice(0, 1000)
}

export function droppedCallNotice(chat: Chat | undefined): { id: string; text: string; at: number } | undefined {
  const call = chat?.calls?.findLast((call) => call.state === 'dropped' && spoke(call))
  if (!call || !chat) return undefined
  const at = turns(chat.timeline).get(call.call)
  const text = summaryOf(chat, at)
  return text ? { id: call.call, text: text.slice(0, 300), at: call.updatedAt } : undefined
}

/** The chat's own user items are the receipt, so reloading a chat cannot start a second copy of a turn. */
export function nextCallTurn(chat: Chat): string | undefined {
  if (!chat.calls?.length) return undefined
  const sent = turns(chat.timeline)
  for (const call of chat.calls) {
    const queued = call.lines.find((line) => line.speaker === 'you' && !sent.has(line.id))
    if (queued) return dotCallWireText(queued.id, queued.text)
    if (call.state !== 'live' && spoke(call) && !sent.has(call.call)) return finishCallPrompt(call)
  }
}

export function phoneCalls(chat: Chat): PhoneCall[] {
  if (!chat.calls?.length) return []
  const sent = turns(chat.timeline)
  // Keep the phone's paged reply within the frame limit. Full transcripts stay with the chat.
  return chat.calls.filter((call) => call.state !== 'live').slice(-12).map((call, index, recent) => {
    const summaryAt = sent.get(call.call)
    const summary = summaryOf(chat, summaryAt)
    const lastCaller = call.lines.filter((line) => line.speaker === 'you').at(-1)
    const lastCallerAt = lastCaller && sent.get(lastCaller.id)
    const anchor = (summaryAt === undefined ? undefined : chat.timeline[summaryAt]?.id)
      ?? (typeof lastCallerAt === 'number' ? chat.timeline[lastCallerAt]?.id : undefined)
      ?? call.anchor
    // The local phone retains the whole transcript. Show recent words on another paired phone.
    let remaining = index === recent.length - 1 ? 6000 : 0
    const lines = [...call.lines, ...(call.partial ? [{ id: call.call, speaker: 'you' as const, text: call.partial }] : [])]
      .reverse()
      .flatMap((line) => {
        if (remaining <= 0) return []
        const text = line.text.slice(-remaining)
        remaining -= text.length
        return [{ ...line, text }]
      })
      .reverse()
    return {
      id: call.call, seconds: Math.max(0, Math.round((call.updatedAt - call.startedAt) / 1000)),
      ...(anchor ? { anchor } : {}), dropped: call.state === 'dropped', ...(summary ? { summary } : {}), lines
    }
  })
}
