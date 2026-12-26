/**
 * The task monitor opening by itself on a longer job. Once per job, only where it takes nothing from the user:
 * never over a panel the user has open, in a narrow window, in a Live call, or on a chat where the user closed it.
 */
import { useEffect, useMemo, useRef } from 'react'
import { useLiveVoice } from '../../components/LiveSwitch'
import { visibleItems } from '../../lib/chat-window'
import { jobStart } from '../../lib/timeline'
import { paneCount } from '../../lib/split-layout'
import { useController } from '../../state/controller'
import { isDotChat } from '../../state/store'
import type { Chat } from '../../types'
import { jobOf, opensAt } from './steps'

/** Below this the chat needs the room. */
export const AUTO_OPEN_MIN_WINDOW = 1100

/** Helm opened it for this chat's latest job (and the user has not opened or closed it here themselves). */
export function openedByItself(chat: Chat, windowWidth?: number): boolean {
  const m = chat.monitor
  return !!m?.openedFor && m.open === undefined && (windowWidth ?? window.innerWidth) >= AUTO_OPEN_MIN_WINDOW && m.openedFor === jobStart(visibleItems(chat))?.id
}

/** Jobs that had their one chance: closing the browser later must not bring up a panel the user never saw. */
const decided = new Set<string>()

export function useOpenOnLongJobs(): void {
  const { ui, selectedChat: chat, state, dispatch } = useController()
  const s = state.settings.taskMonitor
  const voice = useLiveVoice()
  const free = !ui.panel && window.innerWidth >= AUTO_OPEN_MIN_WINDOW && voice?.chatId !== chat?.id
  const freeRef = useRef(free)
  freeRef.current = free

  // The floating monitor lies over the chat, and split view has no room for one more column.
  const may = s.openOnLongJobs && s.mode === 'fixed' && !s.showByDefault && !ui.inbox && paneCount(state.panes) === 1
  const chatId = may && chat && chat.running && chat.monitor?.open === undefined && !isDotChat(chat) ? chat.id : undefined
  const job = useMemo(() => (chatId && chat ? jobOf(chat) : undefined), [chatId, chat])
  const jobId = job?.id
  const at = job && opensAt(job)
  useEffect(() => {
    if (!chatId || !jobId || at === undefined || decided.has(jobId)) return
    const t = setTimeout(() => {
      decided.add(jobId)
      if (freeRef.current) dispatch({ type: 'monitor/open-for-job', id: chatId, job: jobId })
    }, Math.max(0, at - Date.now()))
    return () => clearTimeout(t)
  }, [chatId, jobId, at, dispatch])
}
