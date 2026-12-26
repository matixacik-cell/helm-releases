/**
 * Switching AI mid-chat, the renderer side (src/shared/handoff.ts has the why): whose
 * conversation code the chat holds, parking it when the user switches away and taking it back when
 * the user returns, and which turns the AI about to answer has not seen. Pure (tested in handoff.test.ts).
 */
import type { BrainId } from '@shared/engine'
import { recapNote, sessionKey, type RecapLine } from '@shared/handoff'
import { SUMMARY_MARK } from '@shared/rewind'
import type { Chat, TimelineItem } from '../types'
import { visibleItems } from './chat-window'
import { isTurnStart } from './rewind'
import { extractSources } from './sources'

/** The AI this chat runs on now (model missing on old saves: the caller's resolved model). */
export const chatKey = (chat: Pick<Chat, 'brain' | 'model'>, model?: string): string => sessionKey(chat.brain, chat.model ?? model)

/**
 * The conversation code to resume for the AI the chat runs on now, or undefined. A code made by
 * another AI is never handed over (old saves have no owner: the chat's AI is assumed, as before).
 */
export function resumableSession(chat: Pick<Chat, 'brain' | 'model' | 'sessionId' | 'sessionOwner'>, model?: string): string | undefined {
  if (!chat.sessionId) return undefined
  return (chat.sessionOwner ?? chatKey(chat, model)) === chatKey(chat, model) ? chat.sessionId : undefined
}

/**
 * The chat moves to another AI: its conversation code is parked under the AI that made it, and
 * the new AI gets back its own earlier one, if it had one in this chat. Same AI = unchanged.
 */
export function switchSession(chat: Chat, brain: BrainId, model: string | undefined, fromModel?: string): Chat {
  const from = chatKey(chat, fromModel)
  const to = sessionKey(brain, model)
  if (from === to) return chat
  const { sessionId, sessionOwner, parked: oldParked, restart: _cut, ...rest } = chat
  const parked = { ...oldParked }
  if (sessionId) parked[sessionOwner ?? from] = sessionId
  const back = parked[to]
  delete parked[to]
  // Turns of old saves carry no tag: they went to the AI it leaves now (so the next one hears about them).
  const timeline = chat.timeline.some((i) => isTurnStart(i) && !i.by) ? chat.timeline.map((i) => (isTurnStart(i) && !i.by ? { ...i, by: from } : i)) : chat.timeline
  return {
    ...rest,
    timeline,
    // The conversation it now talks to does not hold this epoch's turns: no exact cut at their marks.
    epoch: (chat.epoch ?? 0) + 1,
    ...(back ? { sessionId: back, sessionOwner: to } : {}),
    ...(Object.keys(parked).length ? { parked } : {})
  }
}

/** The text an AI that missed these items is told about them (user words and final answers only). */
export function recapLines(items: readonly TimelineItem[]): RecapLine[] {
  const out: RecapLine[] = []
  let by: string | undefined
  for (const i of items) {
    if (i.kind === 'user') {
      if (isTurnStart(i)) by = i.by
      // A goal's quiet "keep going" turn is Helm's, not the user's words.
      if (!i.goalTurn) out.push({ who: 'user', text: i.text })
    } else if (i.kind === 'text' && i.text.trim()) out.push({ who: 'assistant', text: i.text, ...(by ? { by } : {}) })
    else if (i.kind === 'plan') out.push({ who: 'assistant', text: `(plan) ${i.text}`, ...(by ? { by } : {}) })
  }
  return out
}

/**
 * The items of this chat the AI `key` has not seen, before the user's new message. Every turn is
 * tagged with the AI it was sent to (`by`). With its own conversation the AI holds every turn up
 * to its last one; without one (first time here, or lost) it holds none of them. Only turns
 * another AI answered count: a fresh start on the same AI is the job of edit/branch's summary.
 */
export function missedItems(chat: Chat, key: string, session: string | undefined): TimelineItem[] {
  const prior = visibleItems(chat)
  const otherAi = (i: TimelineItem) => isTurnStart(i) && !!i.by && i.by !== key
  if (!prior.some(otherAi)) return []
  let from = 0
  if (session) {
    // The last turn its conversation holds: one of its own, or an untagged one (old saves).
    let held = -1
    for (let i = prior.length - 1; i >= 0; i--) {
      const it = prior[i]!
      if (isTurnStart(it) && (!it.by || it.by === key)) {
        held = i
        break
      }
    }
    if (held >= 0) {
      const next = prior.findIndex((it, i) => i > held && isTurnStart(it))
      if (next < 0) return []
      from = next
    }
  }
  const missed = prior.slice(from)
  return missed.some(otherAi) ? [...missed] : []
}

/**
 * The hidden recap for the AI `key` about to answer this chat ('' = none). Asked BEFORE the user's new
 * message joins the timeline. A pending edit/branch summary already tells the history: no second one.
 */
export function handoffNote(chat: Chat, key: string, session: string | undefined): string {
  if (chat.pendingNote?.includes(SUMMARY_MARK)) return ''
  const missed = missedItems(chat, key, session)
  return missed.length ? conversationNote(chat, missed, false) : ''
}

/** A new engine needs the goal and evidence of work, including approvals that never ran. */
export function freshHandoff(chat: Chat, totalChars?: number): string {
  const items = visibleItems(chat)
  const clear = items.findLastIndex((i) => i.kind === 'marker' && i.label.startsWith('Started a fresh conversation'))
  return conversationNote(chat, clear < 0 ? items : items.slice(clear + 1), true, totalChars)
}

function conversationNote(chat: Chat, items: readonly TimelineItem[], fresh: boolean, totalChars?: number): string {
  const first = items.find((i) => i.kind === 'user' && !i.goalTurn && !i.trigger)
  const goal = chat.goal && ['running', 'paused'].includes(chat.goal.status)
    ? chat.goal.text : first?.kind === 'user' ? first.text : undefined
  const recent = items.slice(-80)
  const actions: string[] = []
  const approvals: string[] = []
  const sources = new Set<string>()
  // An undo invalidates older evidence. Keep the saved paths or tool outcomes after it.
  for (let i = recent.length - 1; i >= 0; i--) {
    const item = recent[i]!
    if (item.kind === 'changes' && item.undone) break
    if (item.kind === 'changes' && item.saved && actions.length < 4) {
      actions.push(...item.files.slice(0, 4 - actions.length).map((file) => `- Saved change (${file.status}): ${file.path}`))
    } else if (item.kind === 'tools' && actions.length < 4) {
      for (let j = item.steps.length - 1; j >= 0 && actions.length < 4; j--) {
        const step = item.steps[j]!
        if (step.status === 'ok') actions.push(`- Recorded successful step: ${step.title}`)
      }
    } else if (item.kind === 'approval' && item.state === 'waiting' && approvals.length < 3) {
      approvals.push(`- Unresolved approval, request again before acting: ${item.title}`)
    } else if (item.kind === 'sources' && sources.size < 4) {
      for (const source of item.sources.slice(0, 4 - sources.size)) sources.add(`- Source: ${source.baseName}/${source.path}`)
    } else if (item.kind === 'text' && item.done && sources.size < 4) {
      const end = item.text.slice(-8_000)
      if (end.includes('http')) for (const source of extractSources(end, 4 - sources.size)) sources.add(`- Source: ${source.url}`)
    }
  }
  const priority = [...(goal ? [`- Goal: ${goal}`] : []), ...actions, ...approvals, ...sources]
  return recapNote(recapLines(recent), { priority, fresh, totalChars })
}
