/**
 * What the user's phone gets of a chat: the same projection friends get (features/friend-chat/project.ts),
 * except approval cards, which stay real cards (id, title, the command) so the phone can answer them,
 * and pictures the AI made, which go as `image` items (the bytes come over HTTP, never the path).
 */
import { PHONE_IMAGE_TYPES, type PhoneApprovalItem, type PhoneChatInfo, type PhoneHead, type PhoneImageItem, type PhoneItem, type PhoneSetupItem, type PhoneTurn } from '@shared/phone-link'
import { plainEffort } from '@shared/models'
import { visibleItems } from '../../lib/chat-window'
import { lastTurnItems, liveDoing, turnSeed, turnStartedAt } from '../../lib/live-status'
import { waitingApproval } from '../../lib/timeline'
import type { Chat, TimelineItem } from '../../types'
import { headOf, projectItem } from '../friend-chat/project'
import { phoneSetupItem } from './dots'
import { dotCallWireText } from '@shared/dot-call'
import { shownBySentence } from '../../lib/markdown-blocks'
import { cleanDotTimeline, dotBubbleTimeline, dotQuestionPosted } from '../../lib/dot-messages'
import { dotIdOfChat } from '@shared/dots'
import { isDotPrivateWork } from '@shared/dot-private-work'
import { phoneCalls } from './calls'

const approvals = new WeakMap<object, PhoneApprovalItem>()
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s)

function approvalItem(item: Extract<TimelineItem, { kind: 'approval' }>): PhoneApprovalItem {
  let w = approvals.get(item)
  if (!w) {
    w = {
      kind: 'approval',
      id: item.id,
      title: clip(item.title, 300),
      toolKind: item.toolKind,
      state: item.state === 'waiting' ? 'waiting' : item.state === 'allowed' ? 'allowed' : 'denied',
      ...(item.detail !== undefined ? { detail: clip(item.detail, 4000) } : {}),
      ...(item.heading ? { heading: item.heading } : {}),
      ...(item.allowLabel ? { allowLabel: item.allowLabel } : {}),
      ...(item.takeover ? { takeover: true } : {})
    }
    approvals.set(item, w)
  }
  return w
}

const pictures = new WeakMap<object, PhoneImageItem>()

/** A picture file the phone can show (the same types main serves). */
export const isPicture = (path: string): boolean => (path.split('.').pop()?.toLowerCase() ?? '') in PHONE_IMAGE_TYPES

function imageItem(item: Extract<TimelineItem, { kind: 'generated-image' }>): PhoneImageItem {
  let w = pictures.get(item)
  if (!w) {
    w = { kind: 'image', id: item.id, name: item.path.split(/[\\/]/).pop() ?? 'picture.png' }
    pictures.set(item, w)
  }
  return w
}

const setups = new WeakMap<object, { name: string; w: PhoneSetupItem }>()
const triggers = new WeakMap<object, PhoneItem>()
const calls = new WeakMap<object, PhoneItem>()

/** A dot's setup cards (its name is in the AI card's question). */
function setupItem(item: Extract<TimelineItem, { kind: 'dot-setup' }>, dotName: string): PhoneSetupItem {
  const had = setups.get(item)
  if (had?.name === dotName) return had.w
  const w = phoneSetupItem(item, dotName)
  setups.set(item, { name: dotName, w })
  return w
}

/** A turn a schedule, a watcher or the user's setup answers started: a quiet line ("Weekdays at 8:00"), never the words the AI was
* told. */
function triggerItem(item: Extract<TimelineItem, { kind: 'user' }>): PhoneItem {
  let w = triggers.get(item)
  if (!w) {
    w = { kind: 'marker', id: item.id, label: clip(item.trigger ?? '', 200) }
    triggers.set(item, w)
  }
  return w
}

/** The chat as the phone shows it, oldest first. The same objects come back while the chat's items do not change. */
export function projectPhoneTimeline(chat: Pick<Chat, 'timeline' | 'hiddenThrough'>, dotName?: string): PhoneItem[] {
  const out: PhoneItem[] = []
  const items = visibleItems(chat)
  for (let item of dotName === undefined ? items : dotBubbleTimeline(items)) {
    if (dotName !== undefined && item.kind === 'text' && !item.done) {
      const text = shownBySentence(item.text).trimEnd()
      if (!text.trim()) continue
      if (text !== item.text) item = { ...item, text }
    }
    if (dotName !== undefined && item.kind === 'changes') continue
    const w =
      item.kind === 'approval'
        ? approvalItem(item)
        : item.kind === 'generated-image'
          ? isPicture(item.path)
            ? imageItem(item)
            : null
          : dotName !== undefined && item.kind === 'dot-setup'
            ? setupItem(item, dotName)
            : item.kind === 'user' && item.trigger
              ? triggerItem(item)
              : projectItem(item)
    if (!w) continue
    // Keep old iPhones able to match the call turn. Their view decodes this
    // envelope, while the saved transcript only contains the spoken words.
    if (w.kind === 'user' && item.kind === 'user' && item.voiceCallId) {
      const call = calls.get(item) ?? { ...w, text: dotCallWireText(item.voiceCallId, w.text) }
      calls.set(item, call)
      out.push(call)
      continue
    }
    out.push(w)
  }
  return out
}

/** The pictures of a chat the phone may fetch: item id -> file. */
export function chatPictures(chat: Pick<Chat, 'timeline' | 'hiddenThrough'>): { item: string; path: string }[] {
  const out: { item: string; path: string }[] = []
  for (const item of visibleItems(chat)) if (item.kind === 'generated-image' && isPicture(item.path)) out.push({ item: item.id, path: item.path })
  return out
}

export function phoneChatInfo(chat: Chat, workspace: string, model: string | undefined): PhoneChatInfo {
  return {
    id: chat.id,
    title: chat.title.slice(0, 200),
    workspace,
    brain: chat.brain,
    ...(model ? { model } : {}),
    running: chat.running,
    ...(waitingApproval(chat) ? { waiting: true } : {}),
    ...(chat.needsYou && !chat.running ? { unread: true } : {}),
    ...(chat.pinned ? { pinned: true } : {}),
    createdAt: chat.createdAt,
    updatedAt: Math.floor(chat.updatedAt / 60_000) * 60_000
  }
}

/** The running turn's live line, as the desktop draws it (seed + start = the same funny word). */
export function phoneTurn(chat: Chat): PhoneTurn | undefined {
  if (!chat.running) return undefined
  if (dotIdOfChat(chat.id)) {
    if (dotQuestionPosted(chat.timeline)) return undefined
    const writing = chat.activity?.writing
    chat = {
      ...chat,
      timeline: cleanDotTimeline(chat.timeline),
      ...(writing && isDotPrivateWork({ kind: 'write', tool: writing.tool, ...(writing.file && { detail: writing.file }) })
        ? { activity: { ...chat.activity, writing: undefined } }
        : {})
    }
  }
  const steps = lastTurnItems(chat).reduce((n, i) => n + (i.kind === 'tools' ? i.steps.length : 0), 0)
  return {
    seed: turnSeed(chat),
    startedAt: turnStartedAt(chat),
    doing: clip(liveDoing(chat), 120),
    steps,
    ...(waitingApproval(chat) ? { waiting: true } : {})
  }
}

export function phoneHead(chat: Chat, choice: { model?: string; effort?: string }, hasDir: boolean): PhoneHead {
  const turn = phoneTurn(chat)
  return {
    ...headOf(chat, choice.model),
    ...(choice.effort ? { effort: plainEffort(choice.effort) } : {}),
    ...(hasDir ? { hasDir: true } : {}),
    ...(turn ? { turn } : {}),
    ...(chat.calls?.length ? { calls: phoneCalls(chat) } : {}),
    ...(chat.dotReactions ? { reactions: chat.dotReactions } : {})
  }
}
