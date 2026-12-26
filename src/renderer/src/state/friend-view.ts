/**
 * Set around a chat view that shows a FRIEND's chat (Work together, features/friend-chat): the
 * conversation is theirs and lives on their Mac, so the rows draw without the things only its
 * owner can do (edit and resend, Undo, Review, Branch, the task monitor).
 */
import { createContext, useContext } from 'react'
import type { MessageAuthor } from '@shared/together-chats'

export interface FriendViewInfo {
  /** Whose chat this is. */
  owner: MessageAuthor
}

export const FriendViewContext = createContext<FriendViewInfo | null>(null)

export const useFriendView = (): FriendViewInfo | null => useContext(FriendViewContext)
