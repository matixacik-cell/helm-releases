import { DOT_CHAT_PREFIX } from './dots'

/** A source saves just the destination. Its current title comes from the user's own chat list. */
export interface ChatSource {
  chatId: string
  itemId: string
  /** Character range in the message, so even long replies open on the match. */
  match?: [number, number]
}

export interface ChatSearchAccess {
  nodePath: string
  script: string
  socket: string
  token: string
}

export const CHAT_SEARCH_SERVER = 'helm-chats'

export function chatSearchStepTitle(tool: string): string | undefined {
  const name = /^mcp__helm[-_]chats__(search_chats|read_chat_passage)$/.exec(tool)?.[1]
  return name && (name === 'search_chats' ? 'Searched past chats' : 'Read a past chat')
}

export function searchableChat(c: {
  id: string
  chatSearch?: boolean
  /** A helper's chat as an older version saved it: normal, and searchable, once the window saves it again. */
  parentId?: string
  automation?: unknown
  remote?: boolean
  archivedAt?: number
  private?: boolean
  incognito?: boolean
  deleted?: boolean
  deletedAt?: number
}): boolean {
  return !!c && typeof c.id === 'string' && !c.id.startsWith(DOT_CHAT_PREFIX) && !c.id.startsWith('friend:') &&
    !c.parentId && !c.automation && !c.remote && c.archivedAt == null && !c.private && !c.incognito &&
    !c.deleted && c.deletedAt == null && c.chatSearch !== false
}
