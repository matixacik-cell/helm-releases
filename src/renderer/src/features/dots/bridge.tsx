/**
 * Connects the window to main's dots: keeps the list fresh, runs the turns main asks for (a
 * schedule or a watcher fired: DOTS_IPC.turn) in the dot's own chat, makes that chat on its
 * first turn, and keeps each dot chat's AI in step with the dot's (the AI card). Mounted once,
 * inside the controller.
 */
import { useEffect, useRef } from 'react'
import { DOT_CHAT_PREFIX, dotChatId, dotSourceOf, type DotView } from '@shared/dots'
import { isDotReaction } from '@shared/dot-menu'
import { useController, type Controller } from '../../state/controller'
import { choiceOf, newDotChat as chatFor } from '../../state/store'
import { dotsApi, registerDotRunner, realDot, reportSetupAnswers, setRealDots, useDots } from './store'
import { dotsAreRemote, dotsRemoteApi, isRemoteChat, remoteCall, setRemoteStatus } from './remote'
import { dotQuestionPosted } from '../../lib/dot-messages'
import type { Chat } from '../../types'

const LEGACY_REACTIONS = 'helm.dot-reactions'

/** Older versions stored reactions in the window. Keep each entry until its chat carries it. */
function moveLegacyReactions(chats: Record<string, Chat>, migrating: Set<string>, dispatch: Controller['dispatch']): void {
  let saved: Record<string, unknown>
  try {
    const raw = localStorage.getItem(LEGACY_REACTIONS)
    if (!raw) return
    const data: unknown = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return
    saved = data as Record<string, unknown>
  } catch {
    return
  }
  let changed = false
  for (const [key, emoji] of Object.entries(saved)) {
    const colon = key.indexOf(':')
    if (!key.startsWith(DOT_CHAT_PREFIX) || colon < 0 || !isDotReaction(emoji)) continue
    const id = key.slice(0, colon)
    const item = key.slice(colon + 1)
    const chat = chats[id]
    if (chat?.dotReactions?.[item]) {
      delete saved[key]
      migrating.delete(key)
      changed = true
    } else if (!migrating.has(key) && chat?.timeline.some((it) => it.id === item && it.kind === 'text' && it.done)) {
      migrating.add(key)
      dispatch({ type: 'chat/dot-react', id, item, emoji })
    }
  }
  if (changed) {
    try {
      if (Object.keys(saved).length) localStorage.setItem(LEGACY_REACTIONS, JSON.stringify(saved))
      else localStorage.removeItem(LEGACY_REACTIONS)
    } catch { /* The next launch can retry. */ }
  }
}

export function DotsBridge() {
  const ctl = useController()
  const ref = useRef<Controller>(ctl)
  ref.current = ctl
  const s = useDots()
  const migrating = useRef(new Set<string>())
  // Words for a dot that is still working ("Make changes" on an ask): they go once its turn ends.
  const waiting = useRef<{ v: DotView; text: string; trigger?: string; attachments?: string[] }[]>([])
  // `attachments`: files on this Mac (photos from the user's phone); a dots computer cannot open them.
  const deliver = (v: DotView, text: string, trigger?: string, attachments?: string[]) => {
    const c = ref.current
    const id = dotChatId(v.id)
    // The user's dots run on the dots computer: it makes the chat, queues and runs the turn there.
    if (dotsAreRemote() || isRemoteChat(c.state.chats[id])) {
      return void remoteCall('say', [v.id, text, trigger, c.state.settings.general.enterWhileRunning], c.showToast)
    }
    const chat = c.state.chats[id]
    if (chat?.running) {
      // Automatic turns keep their own start marker. A person's follow-up uses the chat's visible queue and steer path.
      if (trigger) waiting.current.push({ v, text, trigger, ...(attachments ? { attachments } : {}) })
      else if (dotQuestionPosted(chat.timeline) || c.state.settings.general.enterWhileRunning === 'queue') c.queueMessage(text, attachments, { chatId: id })
      else void c.steer(text, attachments, { chatId: id })
      return
    }
    void c.send(text, attachments, { chatId: id, ...(trigger ? { trigger } : {}), ...(c.state.chats[id] ? {} : { create: chatFor(v) }) })
  }
  const busy = Object.values(ctl.state.chats)
    .filter((c) => c.running && c.id.startsWith(DOT_CHAT_PREFIX))
    .map((c) => c.id)
    .join(',')
  useEffect(() => {
    const ready = waiting.current.filter((w) => !ref.current.state.chats[dotChatId(w.v.id)]?.running)
    if (!ready.length) return
    waiting.current = waiting.current.filter((w) => !ready.includes(w))
    const first = ready[0]!
    deliver(first.v, first.text, first.trigger, first.attachments)
    waiting.current.unshift(...ready.slice(1))
  }, [busy])
  useEffect(() => {
    const api = dotsApi()
    if (!api) return
    registerDotRunner({
      send: (v, text, trigger, attachments) => deliver(v, text, trigger, attachments)
    })
    const offChanged = api.onChanged((st) => setRealDots(st.dots, st.computers, st.groups ?? []))
    const offTurn = api.onTurn((t) => {
      const v = realDot(t.dotId)
      const c = ref.current
      if (!v) return
      void c.send(t.text, undefined, { chatId: t.chatId, trigger: t.label, dotSource: dotSourceOf(t), ...(c.state.chats[t.chatId] ? {} : { create: chatFor(v) }) })
    })
    // The dots computer: where the dots run, and its dot chats as they are there.
    const remote = dotsRemoteApi()
    const offStatus = remote?.onStatus(setRemoteStatus)
    const offChat = remote?.onChat((p) => {
      if ('ops' in p) {
        ref.current.dispatch({ type: 'chat/mirror-patch', id: p.chat, head: p.head as unknown as Omit<Chat, 'timeline'>, ops: p.ops })
      } else {
        ref.current.dispatch({ type: 'chat/mirror', id: p.chat, chat: 'gone' in p ? null : ({ ...p.head, timeline: p.items } as unknown as Chat) })
      }
    })
    if (remote)
      void remote
        .status()
        .then(setRemoteStatus)
        .catch(() => undefined)
        .finally(() => api.hello())
    else api.hello()
    return () => {
      registerDotRunner(null)
      offChanged()
      offTurn()
      offStatus?.()
      offChat?.()
    }
  }, [])

  // The user's setup answers (here or on the user's phone): told to the dot once all are in and its turn is over.
  const chats = ctl.state.chats
  useEffect(() => moveLegacyReactions(chats, migrating.current, ref.current.dispatch), [chats])
  useEffect(() => {
    // (A dot chat on the dots computer: the dots computer tells it itself.)
    for (const c of Object.values(chats)) if (c.id.startsWith(DOT_CHAT_PREFIX) && !c.running && !c.remote) reportSetupAnswers(c, ref.current.dispatch)
  }, [chats])

  // The AI card (or its own setting) changed a dot's AI: its chat follows on the next message.
  const real = s.real
  useEffect(() => {
    const c = ref.current
    for (const v of real ?? []) {
      const chat = c.state.chats[dotChatId(v.id)]
      if (!chat || chat.running || chat.remote || !v.model) continue
      if (chat.brain !== v.brain || choiceOf(c.state, chat).model !== v.model) c.dispatch({ type: 'chat/set-model', id: chat.id, brain: v.brain, model: v.model, ...(v.effort ? { effort: v.effort } : {}) })
    }
    // `busy`: a change made while it worked goes in once that turn is over.
  }, [real, busy])
  return null
}
