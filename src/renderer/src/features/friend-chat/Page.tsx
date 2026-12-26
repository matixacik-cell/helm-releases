/**
 * A friend's chat, open in the main area: their conversation and its live steps, drawn by the
 * same chat view as the user's own chats (read from what their Helm sends while it is open), and a
 * message box that types into it on THEIR computer. Nothing here is saved.
 */
import { useMemo } from 'react'
import { ChatView } from '../../components/ChatView'
import { Blob } from '../../components/dots/Blob'
import { chromeRightEdge } from '../../components/WindowChrome'
import { cx } from '../../components/ui/cx'
import { useController } from '../../state/controller'
import { FriendViewContext } from '../../state/friend-view'
import { TogetherAreaNav, useTogetherArea } from '../together/AreaNav'
import { useTogether } from '../together/api'
import { FeatureEmpty, FeatureShell } from '../FeatureShell'
import { FEATURE_INFO } from '../nav'
import { useWorkspacePages } from '../PageFrame'
import type { FeaturePageProps } from '../registry'
import { FriendComposer } from './FriendComposer'
import { friendLook } from './people'
import { watchedChat } from './project'
import { isLive, linkOf, listKey, loadEarlier, useFriendChats } from './store'

export default function FriendChatPage(_props: FeaturePageProps) {
  const fc = useFriendChats()
  const area = useTogetherArea()
  const { ui } = useController()
  const workspace = useWorkspacePages()
  const { projects: shared } = useTogether()
  const v = fc.view

  const link = v ? linkOf(fc, v.ref.workspace, v.ref.friend) : undefined
  const name = link?.name ?? fc.friends.find((f) => f.id === v?.ref.friend)?.name ?? 'Your friend'
  const online = isLive(link)
  const owner = useMemo(() => ({ owner: { id: v?.ref.friend ?? '', name } }), [v?.ref.friend, name])
  const head = v?.head ?? null
  const items = v?.items
  const friend = v?.ref.friend
  const chat = useMemo(
    // Offline: what was on screen stays, but nothing is "running" from here.
    () => (head && items && friend ? watchedChat({ friend, head: online ? head : { ...head, running: false, compacting: false }, items }) : null),
    [head, items, friend, online]
  )

  if (!v) {
    const info = FEATURE_INFO['friend-chat']
    return (
      <>
      <TogetherAreaNav {...area} />
      <FeatureShell title={info.title} subtitle={info.subtitle}>
        <FeatureEmpty icon={info.icon} title="No chat is open" text="Pick one of a friend's chats under a shared project in the sidebar." />
      </FeatureShell>
      </>
    )
  }

  const list = fc.lists[listKey(v.ref.workspace, v.ref.friend)]
  const title = head?.title ?? list?.chats.find((c) => c.id === v.ref.chat)?.title ?? 'Chat'
  const status = v.status === 'gone' ? 'Removed' : !online ? `${name} is offline` : head?.running ? 'Working' : ''
  const earlier = v.status === 'live' && v.from > 0 && (
    <div className="flex justify-center pb-[10px]">
      <button
        type="button"
        onClick={loadEarlier}
        disabled={v.earlier || !online}
        data-friend-earlier
        className="h-[26px] rounded-full border border-line2 px-[11px] text-[12.5px] text-fg2 hover:text-fg disabled:text-fg4"
      >
        {v.earlier ? 'Getting earlier messages…' : 'Show earlier messages'}
      </button>
    </div>
  )

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-friend-chat={v.ref.chat} data-friend-status={v.status} data-friend-online={online || undefined}>
      <TogetherAreaNav {...area} />
      <header className="drag caption-pad flex h-[40px] shrink-0 items-center gap-[8px] pr-[14px]" style={{ paddingLeft: workspace || ui.sidebarOpen ? 18 : chromeRightEdge() }}>
        <Blob color={friendLook(shared, v.ref.workspace, v.ref.friend).color} shape={friendLook(shared, v.ref.workspace, v.ref.friend).body} size={18} live={false} />
        <span className="shrink-0 text-[13.5px] text-fg2" data-friend-name>
          {name}
        </span>
        <span className="text-fg4">·</span>
        <h1 className="min-w-0 truncate text-[13.5px] text-fg2" title={title}>
          {title}
        </h1>
        {status && (
          <span className={cx('ml-auto shrink-0 text-[12.5px]', online ? 'text-fg3' : 'text-fg4')} data-friend-state>
            {status}
          </span>
        )}
      </header>
      <FriendViewContext.Provider value={owner}>
        {chat ? (
          <ChatView chat={chat} before={earlier || undefined} footer={<FriendComposer view={v} name={name} online={online} canType={list?.canType !== false} />} />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center px-[24px] text-center text-[13.5px] text-fg3" data-friend-waiting>
            {online ? `Getting ${name}’s chat…` : `${name} is offline. Their chats open when they are back.`}
          </div>
        )}
      </FriendViewContext.Provider>
    </div>
  )
}
