/** `window.helm.friendChats`, or a stand-in for screenshot scenarios and component tests. */
import type { FriendChatsApi } from '@shared/together-chats'

let override: FriendChatsApi | null = null

export function setFriendChatsApi(api: FriendChatsApi | null): void {
  override = api
}

export function friendChatsApi(): FriendChatsApi | null {
  if (override) return override
  return (globalThis as { helm?: { friendChats?: FriendChatsApi } }).helm?.friendChats ?? null
}
