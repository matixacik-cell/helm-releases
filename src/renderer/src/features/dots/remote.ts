/**
 * Dots on the user's dots computer (shared/dots-link.ts, main/dots/remote.ts), the window's side: their
 * chats arrive as snapshots and updates from main (flagged `remote`) and everything the user does in one
 * (say, answer a card, stop, a setup answer) goes to the dots computer instead of a brain here.
 */
import { useSyncExternalStore } from 'react'
import { dotIdOfChat } from '@shared/dots'
import type { DotsCall, DotsRemoteApi, DotsRemoteStatus } from '@shared/dots-link'
import { DOT_NAME } from '@shared/edition'
import type { Chat } from '../../types'

/** Screenshot runs: a stand-in dots computer (the real one is reached through main only). */
let preview: DotsRemoteApi | null = null
export const setPreviewDotsRemote = (api: DotsRemoteApi | null): void => {
  preview = api
}

export const dotsRemoteApi = (): DotsRemoteApi | undefined => preview ?? (typeof window !== 'undefined' ? window.helm?.dotsRemote : undefined)

export const isRemoteChat = (chat: Chat | undefined): chat is Chat & { remote: true } => chat?.remote === true

/** A call on the dots computer; a failure becomes the toast's words. */
export async function remoteCall(method: DotsCall, args: unknown[], toast?: (msg: string) => void): Promise<unknown> {
  const api = dotsRemoteApi()
  if (!api) return null
  try {
    return await api.call(method, args)
  } catch (e) {
    toast?.(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : `Your ${DOT_NAME.dots} computer did not answer.`)
    return null
  }
}

/** The user's message into a dot chat there: it queues, steers into a waiting card or starts a turn, like here. */
export function remoteSay(chat: Chat, text: string, trigger: string | undefined, toast?: (msg: string) => void): Promise<unknown> {
  const dotId = dotIdOfChat(chat.id)
  if (!dotId) return Promise.resolve(null)
  return remoteCall('say', [dotId, text, ...(trigger ? [trigger] : [])], toast)
}

/* ------------------------------------------------------------------ where the dots run */

let status: DotsRemoteStatus | null = null
const listeners = new Set<() => void>()

export function setRemoteStatus(s: DotsRemoteStatus): void {
  status = s
  for (const l of listeners) l()
}

/** The user's dots run on the dots computer right now (the Dots screens show its dots). */
export const dotsAreRemote = (): boolean => status?.home === 'remote' && status.state !== 'off' && status.state !== 'not-paired'

export function useRemoteStatus(): DotsRemoteStatus | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => status
  )
}
