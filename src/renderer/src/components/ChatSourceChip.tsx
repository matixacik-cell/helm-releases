import { MessageSquareText } from 'lucide-react'
import { searchableChat, type ChatSource } from '@shared/chat-search'
import { hiddenCount } from '../lib/chat-window'
import { useController, useSourceChat } from '../state/controller'
import { useFriendView } from '../state/friend-view'

export function ChatSourceChip({ source }: { source: ChatSource }) {
  const { openChat } = useController()
  const chat = useSourceChat(source.chatId)
  const friend = useFriendView()
  if (friend || !chat || !searchableChat(chat) ||
      chat.timeline.findIndex(item => item.id === source.itemId) < hiddenCount(chat)) return null
  return (
    <button
      type="button"
      data-chat-source={chat.id}
      title={chat.title}
      onClick={() => openChat(chat.id, source)}
      className="source-chip mx-[8px] mt-[10px] inline-flex h-[24px] max-w-[min(90%,280px)] items-center gap-[5px] rounded-[6px] border border-line2 bg-chip px-[6px] text-[12px] text-fg2 hover:text-fg"
    >
      <MessageSquareText size={13} className="shrink-0" />
      <bdi className="truncate">{chat.title}</bdi>
    </button>
  )
}
