/**
 * Under a shared workspace in the sidebar: each friend's chats of that project, marked with the
 * friend's character. Click one to open it live. A friend who is offline keeps their last
 * known chats, greyed and not openable; a friend on an old Helm has a line saying so. Only the
 * shared workspace itself shows its friends: every other workspace stays private.
 */
import { useState } from 'react'
import type { FriendLink, SharedChatInfo } from '@shared/together-chats'
import type { AvatarLook } from '@shared/avatar'
import { Blob } from '../../components/dots/Blob'
import { RunningGlyph } from '../../components/RunningGlyph'
import { cx } from '../../components/ui/cx'
import { useController } from '../../state/controller'
import type { Project } from '../../types'
import { useTogether } from '../together/api'
import { useOpenPage } from '../open'
import { friendLook, sharedOfRow } from './people'
import { isLive, listKey, openFriendChat, useFriendChats } from './store'

const CAP = 5
const ROW = 'flex h-[var(--row-h)] w-full shrink-0 items-center gap-[7px] rounded-[6px] pr-[10px] pl-[28px] text-left text-[13.5px] transition-colors duration-150'

export function FriendRows({ project }: { project: Project }) {
  const fc = useFriendChats()
  const { state } = useController()
  const { projects: shared } = useTogether()
  const sp = sharedOfRow(shared, state.projects, project)
  if (!sp) return null
  const links = fc.links.filter((l) => l.workspace === sp.workspace)
  if (links.length === 0) return null
  return (
    <div data-friend-rows={project.name}>
      {links.map((l) => (
        <FriendBlock key={l.id} link={l} look={friendLook(shared, l.workspace, l.id)} />
      ))}
    </div>
  )
}

export function FriendBlock({ link, look, query = '' }: { link: FriendLink; look: AvatarLook; query?: string }) {
  const fc = useFriendChats()
  const [all, setAll] = useState(false)
  const face = <Blob color={look.color} shape={look.body} size={15} live={false} />
  if (link.state === 'outdated') {
    return (
      <div className={cx(ROW, 'text-fg4')} data-friend-outdated={link.id} title={`${link.name}'s Tinihero is an older version`}>
        {face}
        <span className="min-w-0 flex-1 truncate">{link.name} needs to update Tinihero to share chats</span>
      </div>
    )
  }
  if (link.state === 'connecting') {
    return (
      <div className={cx(ROW, 'text-[13px] text-fg4')} data-friend-connecting={link.id}>
        {face}
        <span className="min-w-0 flex-1 truncate">Connecting to {link.name}…</span>
      </div>
    )
  }
  const live = isLive(link)
  const list = fc.lists[listKey(link.workspace, link.id)]
  const chats = (list?.chats ?? []).filter((c) => !query || link.name.toLowerCase().includes(query) || c.title.toLowerCase().includes(query))
  const shown = all ? chats : chats.slice(0, CAP)
  return (
    <div data-friend-block={link.id} data-friend-online={live || undefined}>
      {shown.map((c) => (
        <FriendChatRow key={c.id} link={link} chat={c} live={live} face={face} />
      ))}
      {chats.length > CAP && (
        <button type="button" onClick={() => setAll(!all)} className={cx(ROW, 'sidebar-hover-row text-[13px] text-fg3 hover:text-fg2')}>
          {all ? 'Show less' : `Show more (${chats.length - CAP})`}
        </button>
      )}
      {!live ? (
        <div className={cx(ROW, 'text-[13px] text-fg4')} data-friend-offline={link.id}>
          {chats.length === 0 && face}
          <span className="min-w-0 flex-1 truncate">{link.name} is offline</span>
        </div>
      ) : chats.length === 0 && list && list.at > 0 ? (
        <div className={cx(ROW, 'text-[13px] text-fg4')}>
          {face}
          <span className="min-w-0 flex-1 truncate">{link.name} has no tasks here yet</span>
        </div>
      ) : null}
    </div>
  )
}

function FriendChatRow({ link, chat, live, face }: { link: FriendLink; chat: SharedChatInfo; live: boolean; face: React.ReactNode }) {
  const { ui } = useController()
  const fc = useFriendChats()
  const openPage = useOpenPage()
  const v = fc.view
  const selected = ui.page === 'friend-chat' && !!v && v.ref.workspace === link.workspace && v.ref.friend === link.id && v.ref.chat === chat.id
  return (
    <button
      type="button"
      disabled={!live}
      onClick={() => {
        openFriendChat({ workspace: link.workspace, friend: link.id, chat: chat.id })
        openPage('friend-chat')
      }}
      aria-current={selected ? 'page' : undefined}
      title={live ? `${link.name}: ${chat.title}` : `${link.name} is offline`}
      data-friend-chat-row={chat.id}
      className={cx(ROW, selected ? 'bg-pill text-fg' : live ? 'sidebar-hover-row sidebar-hover-press text-fg3 hover:text-fg2' : 'cursor-default text-fg4')}
    >
      <span className={cx('flex shrink-0', !live && 'opacity-50')}>{face}</span>
      <span className="min-w-0 flex-1 truncate">{chat.title}</span>
      {live && chat.waiting ? <span className="shrink-0 text-[11.5px] text-fg4">Waiting</span> : live && chat.running ? <RunningGlyph className="shrink-0" /> : null}
    </button>
  )
}
