/**
 * The quiet line a dot's memory change leaves in its chat. Show opens the dot's Activity and memory panel, where the
 * user can fix or delete the line.
 */
import { BookmarkCheck, BookmarkMinus } from 'lucide-react'
import { dotIdOfChat } from '@shared/dots'
import { memoryReceipt } from '@shared/dot-memory'
import type { Chat, TimelineItem } from '../../types'
import { openDotsView } from './store'

type Saved = Extract<TimelineItem, { kind: 'dot-memory' }>

export function DotMemoryLine({ chat, item }: { chat: Chat; item: Saved }) {
  const dot = dotIdOfChat(chat.id)
  const Icon = item.saved.action === 'forgot' ? BookmarkMinus : BookmarkCheck
  return (
    <div className="flex max-w-[520px] items-center gap-[7px] text-[12.5px] leading-[18px] text-fg3" data-dot-memory-line={item.saved.action}>
      <Icon size={13} strokeWidth={1.6} className="shrink-0 text-fg4" aria-hidden />
      <span className="min-w-0 truncate">{memoryReceipt(item.saved)}</span>
      {dot && (
        <button
          type="button"
          onClick={() => openDotsView({ kind: 'chat', id: dot, panel: 'memory' })}
          className="shrink-0 rounded-[6px] px-[5px] text-fg4 hover:text-fg"
          data-dot-memory-show
        >
          Show
        </button>
      )}
    </div>
  )
}
