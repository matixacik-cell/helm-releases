/**
 * Connects shared chats to the app: main's events into the store, this person's chats out to
 * friends (publisher.ts), and a friend's typed message into the normal send path of the chat it
 * names (same brain, access, queue and steer as the user's own messages, with the friend's name on it).
 */
import { useEffect, useRef } from 'react'
import { useController } from '../../state/controller'
import { chatsOf, choiceOf } from '../../state/store'
import { togetherApi } from '../together/api'
import { friendChatsApi } from './api'
import { projectsOfShared } from './people'
import { Publisher } from './publisher'
import { closeFriendChat, setOwnerHandlers, startFriendChats } from './store'

export function FriendChatsBridge() {
  const ctl = useController()
  const ref = useRef(ctl)
  ref.current = ctl
  const pub = useRef<Publisher | null>(null)

  useEffect(() => {
    if (!friendChatsApi()) return
    /** Chats a friend's message is starting right now (their `running` shows a render later). */
    const starting = new Set<string>()
    const publisher = new Publisher({
      send: (workspace, to, msg) => friendChatsApi()?.send({ workspace, to, msg }) ?? Promise.resolve({ ok: false }),
      chatsIn: (workspace) => {
        const s = ref.current.state
        return projectsOfShared(s.projects, workspace).flatMap((p) => chatsOf(s, p.id))
      },
      canType: () => ref.current.state.settings.together.friendsType,
      modelOf: (chat) => choiceOf(ref.current.state, chat).model,
      prompt: (chat, text, steer, from) => {
        const c = ref.current
        const now = c.state.chats[chat.id]
        if (!now) return
        if (now.running || starting.has(chat.id)) {
          if (steer && now.running) void c.steer(text, undefined, { chatId: chat.id, from })
          else c.dispatch({ type: 'queue/add', id: chat.id, item: { id: `q_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text, from } })
          return
        }
        starting.add(chat.id)
        void c.send(text, undefined, { chatId: chat.id, from }).finally(() => starting.delete(chat.id))
      }
    })
    pub.current = publisher
    setOwnerHandlers(
      (workspace, from, msg) => publisher.onMessage(workspace, from, msg),
      (links) => publisher.setLinks(links)
    )
    const stop = startFriendChats(togetherApi()?.meId() ?? Promise.resolve(''))
    return () => {
      stop()
      publisher.stop()
      pub.current = null
      setOwnerHandlers(null, null)
    }
  }, [])

  // Anything about the chats (a new one, a title, a token of an answer) or the typing switch.
  const { chats, projects } = ctl.state
  const canType = ctl.state.settings.together.friendsType
  useEffect(() => pub.current?.changed(), [chats, projects, canType])

  // The user left the friend's chat (another page, one of the user's own chats, New Task): their Helm stops sending it.
  // Settings sit on top of it and leave it open underneath.
  const page = ctl.ui.page
  useEffect(() => {
    if (page !== 'friend-chat') closeFriendChat()
  }, [page])
  return null
}
