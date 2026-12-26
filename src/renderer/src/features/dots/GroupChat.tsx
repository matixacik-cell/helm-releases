/**
 * A group chat of dots: the header with every
 * member's bot, the thread (each message under its sender's bot and name, replies streaming in as each member writes,
 * all at once), a Members panel and the box. What the user writes goes to every member at the same time (main fires
 * their turns in parallel, sayInGroup); a dot's own dot_group / dot_message tools start the rest.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Users, X } from 'lucide-react'
import { blobColor } from '@shared/blob'
import { InlineWords, Markdown, StreamStyle } from '../../components/Markdown'
import { useMentionWords } from './mentions'
import { ActivityShimmer } from '../../components/ui/ActivityShimmer'
import { cx } from '../../components/ui/cx'
import { useController } from '../../state/controller'
import { DesktopDotComposer } from './DesktopComposer'
import { DotAvatar } from './parts'
import { Avatar } from '../../components/Avatar'
import { groupThread, groupWorking, groupWorkingLabel, type GroupPost } from './group-thread'
import { dotWorking } from '../../lib/dot-working'
import { Collapse } from '../../components/ui/Collapse'
import { motionAllowed } from '../../components/together/avatar-motion'
import { openDotsView, sayInGroup, useDots } from './store'
import type { Dot } from './data'
import type { DotGroup } from '@shared/dots'
import { DOT_NAME } from '@shared/edition'

/**
 * Two (or more) bots overlapping (never one mashed blob). Each bot
 * behind is cut by a real transparent gap around the one in front (`stackCut`), so it reads on any background, light or
 * dark, and the bots sit far enough apart that a face is never covered.
 */
export function StackedAvatars({ dots, size, looking, pointer }: { dots: readonly Dot[]; size: number; looking?: boolean; pointer?: { current: { x: number; y: number } | null } }) {
  const shown = dots.slice(0, 3)
  const { step, width } = stackGeometry(size, shown.length)
  return (
    <span aria-hidden className="relative flex shrink-0" style={{ width, height: size }} data-dots-stack>
      {shown.map((d, i) => (
        <span key={d.id} className="absolute top-0 flex" style={{ left: i * step, zIndex: shown.length - i, ...(i > 0 ? { clipPath: stackCut(size, step) } : {}) }} data-dots-stack-member={i}>
          <DotAvatar dot={d} size={size} live={false} looking={looking} pointer={pointer} />
        </span>
      ))}
    </span>
  )
}

/** How far apart the bots sit: about a quarter overlaps, so the front bot never reaches the back one's eyes. */
export function stackGeometry(size: number, count: number): { step: number; width: number } {
  const step = Math.round(size * 0.74)
  return { step, width: size + step * Math.max(0, count - 1) }
}

/**
 * The back bot's outline minus a circle around the front bot (its body reaches a little past its box, so the circle is
 * 0.56 of the size) and a 2 to 3 pt gap that grows with the size.
 */
export function stackCut(size: number, step: number): string {
  const gap = size >= 44 ? 3 : 2
  const r = +(size * 0.56 + gap).toFixed(2)
  const cx = +(size / 2 - step).toFixed(2)
  const cy = +(size / 2).toFixed(2)
  const pad = Math.ceil(size * 0.25)
  const box = `M${-pad} ${-pad}H${size + pad}V${size + pad}H${-pad}Z`
  const circle = `M${+(cx - r).toFixed(2)} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`
  return `path(evenodd, '${box} ${circle}')`
}

export function membersOf(group: DotGroup, dots: readonly Dot[]): Dot[] {
  return group.members.map((m) => dots.find((d) => d.id === m)).filter((d): d is Dot => !!d)
}

export function DotGroupView({ id, members: showMembers }: { id: string; members?: boolean }) {
  const { groups, dots } = useDots()
  const { state, showToast } = useController()
  const group = groups.find((g) => g.id === id)
  const members = useMemo(() => (group ? membersOf(group, dots) : []), [group, dots])
  const chats = state.chats
  const all = useMemo(() => (group ? groupThread(group, chats) : []), [group, chats])
  const { shown: posts, working } = useMemo(() => groupWorking(all), [all])
  // Names of the user's dots in the thread are chips that open their chats (every dot: a group has no chat of its own).
  const mentions = useMentionWords(dots, '')
  const scroller = useRef<HTMLDivElement>(null)
  const [sending, setSending] = useState(false)
  // Follow the newest words while the user is at the bottom.
  const last = posts.at(-1)
  useEffect(() => {
    const el = scroller.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight
  }, [posts.length, last?.text])
  if (!group) return null
  const asDot: Dot = { ...members[0]!, id: `group-${group.id}`, name: group.name, real: undefined }
  const send = (text: string, attachments?: string[]) => {
    if (attachments?.length) showToast('Groups take words only for now.')
    if (!text.trim()) return
    setSending(true)
    void sayInGroup(group.id, text).catch(() => showToast('That group message did not go out.')).finally(() => setSending(false))
  }
  const byId = (from: string) => members.find((m) => m.id === from) ?? dots.find((d) => d.id === from)
  return (
    <div className="flex h-full min-w-0 flex-1" data-dot-group={group.id} data-dots-chat-mode>
      <div className="relative flex min-w-0 flex-1 flex-col @container">
        <header className="drag absolute inset-x-0 top-0 z-10 grid h-[54px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-[12px] px-[12px]" data-dots-group-header>
          <span />
          <h1 className="min-w-0">
            <button
              type="button"
              onClick={() => openDotsView({ kind: 'group', id: group.id, members: !showMembers })}
              className="dots-title-pill no-drag mx-auto flex h-[38px] max-w-[320px] items-center gap-[9px] rounded-full pr-[15px] pl-[8px] text-[14.25px]"
              data-dots-title-pill
            >
              <StackedAvatars dots={members} size={23} />
              <span className="min-w-0 truncate">{group.name}</span>
            </button>
          </h1>
          <div className="no-drag ml-auto flex items-center gap-[6px]">
            <button type="button" onClick={() => openDotsView({ kind: 'group', id: group.id, members: !showMembers })} aria-pressed={!!showMembers}
              className="dots-share-pill flex h-[35px] items-center gap-[7px] rounded-full px-[15px] text-[14.25px]" data-dots-group-members-button>
              <Users size={15} strokeWidth={1.8} /> Members
            </button>
          </div>
        </header>
        <div ref={scroller} className="scroll-quiet min-h-0 flex-1 overflow-y-auto" data-nav-scroll="dots-group">
          <div className="desktop-chat-column mx-auto flex max-w-[var(--desktop-column-max)] flex-col pt-[86px] pb-[40px]" data-group-thread>
            <GroupIntro group={group} members={members} />
            <InlineWords.Provider value={mentions}>
            <StreamStyle.Provider value="sentences">
              {posts.map((p, i) => (
                <Post key={p.key} post={p} dot={p.from === 'you' ? null : byId(p.from) ?? null} grouped={posts[i - 1]?.from === p.from} />
              ))}
            </StreamStyle.Provider>
            </InlineWords.Provider>
            <GroupWorkingLine dots={working.map((id) => byId(id)).filter((d): d is Dot => !!d)} chats={chats} />
          </div>
        </div>
        <div className="mx-auto w-full max-w-[var(--desktop-column-max)] px-[16px] pb-[16px]">
          <DesktopDotComposer dot={asDot} onSend={send} busy={sending} remote={false} />
        </div>
      </div>
      {showMembers && <MembersPanel group={group} members={members} />}
    </div>
  )
}

function GroupIntro({ group, members }: { group: DotGroup; members: Dot[] }) {
  return (
    <div className="flex flex-col items-center pt-[10px] pb-[26px] text-center" data-group-intro>
      <StackedAvatars dots={members} size={58} />
      <p className="mt-[12px] text-[17px] leading-[24px] font-medium text-fg">{group.name}</p>
      <p className="mt-[2px] text-[13px] leading-[19px] text-fg3">Everyone here reads every message and answers at the same time.</p>
    </div>
  )
}

function Post({ post, dot, grouped }: { post: GroupPost; dot: Dot | null; grouped: boolean }) {
  if (!dot) {
    // The user's own words: right side, like the user's messages in a dot's chat.
    return (
      <div className={cx('flex justify-end', grouped ? 'mt-[6px]' : 'mt-[18px]')} data-group-post="you">
        <div className="max-w-[min(80%,560px)] rounded-[18px] bg-ink/[0.07] px-[14px] py-[8px] text-[15.5px] leading-[22px] whitespace-pre-wrap text-fg">{post.text}</div>
      </div>
    )
  }
  const color = blobColor(dot.look.color)
  return (
    <div className={cx('flex items-start gap-[10px]', grouped ? 'mt-[6px]' : 'mt-[18px]')} data-group-post={dot.id} style={{ '--dot-color': color } as React.CSSProperties}>
      <span className="w-[30px] shrink-0 pt-[18px]">{!grouped && <DotAvatar dot={dot} size={30} live={false} />}</span>
      <div className="flex min-w-0 flex-col">
        {!grouped && <span className="pb-[3px] pl-[2px] text-[13px] leading-[17px] font-medium text-fg2" data-group-author>{dot.name}</span>}
        {/* A reply lands whole, at its first full sentence: no fade that would show an empty bubble first. */}
        <div data-answer-text className="w-fit max-w-[min(86cqw,560px)] rounded-[18px] px-[14px] py-[8px]">
          <Markdown text={post.text} cache={!post.writing} reveal={post.writing} />
        </div>
      </div>
    </div>
  )
}

/**
 * Who is still answering, as ONE line under the thread: one small bot that
 * morphs from one working member to the next (the same drawing changes colour and shape, so it never flickers), and
 * the Code chat's thinking line: "CEO and Harbor Research are working…", or one member's own status. It
 * shrinks as answers land and folds away (220 ms) when nobody is left. Reduce motion: no cycling.
 */
const CYCLE_MS = 1400
function GroupWorkingLine({ dots, chats }: { dots: Dot[]; chats: Record<string, import('../../types').Chat | undefined> }) {
  const [turn, setTurn] = useState(0)
  const many = dots.length > 1
  useEffect(() => {
    if (!many || !motionAllowed()) return
    const t = window.setInterval(() => setTurn((n) => n + 1), CYCLE_MS)
    return () => window.clearInterval(t)
  }, [many])
  // Keep the last line while it folds away, so it never blinks empty.
  const last = useRef<{ dots: Dot[]; label: string } | null>(null)
  const single = dots.length === 1 && dots[0]!.real ? dotWorking(chats[dots[0]!.real.chatId]!)?.label : undefined
  if (dots.length) last.current = { dots, label: groupWorkingLabel(dots.map((d) => d.name), single) }
  const shown = last.current
  const face = shown?.dots[turn % (shown?.dots.length || 1)]
  return (
    <Collapse open={dots.length > 0} panel>
      {shown && face && (
        <div className="mt-[18px] flex min-h-[34px] items-center gap-[8px] pl-[2px]" role="status" aria-live="polite" data-group-working={shown.dots.map((d) => d.id).join(',')}>
          <span className="flex shrink-0" aria-hidden><DotAvatar dot={face} size={32} state="thinking" live calm /></span>
          <span key={shown.label} className="chat-thinking fade-in min-w-0 truncate text-[15px] leading-[21px]" data-group-working-label>
            <ActivityShimmer text={shown.label} />
          </span>
        </div>
      )}
    </Collapse>
  )
}

/** The user's line in a group's members: "Alex (you)", or "You" before the user named themselves. */
export const youLabel = (name: string | undefined): string => (name?.trim() ? `${name.trim()} (you)` : 'You')

function MembersPanel({ group, members }: { group: DotGroup; members: Dot[] }) {
  const you = youLabel(useController().state.settings.profile.name)
  return (
    <aside className="flex h-full w-[280px] shrink-0 flex-col bg-raised" aria-label="Members" data-group-members>
      <div className="drag flex h-[54px] shrink-0 items-center justify-between pr-[10px] pl-[18px]">
        <span className="text-[14.5px] font-medium text-fg">Members · {members.length}</span>
        <button type="button" aria-label="Close" onClick={() => openDotsView({ kind: 'group', id: group.id })} className="no-drag grid size-[30px] place-items-center rounded-full text-fg3 hover:text-fg">
          <X size={16} />
        </button>
      </div>
      <div className="flex flex-col gap-[2px] px-[8px]">
        {members.map((m) => (
          <button key={m.id} type="button" onClick={() => openDotsView({ kind: 'chat', id: m.id, panel: null })}
            className="dots-row flex h-[52px] items-center gap-[11px] rounded-[12px] px-[10px] text-left" data-group-member={m.id}>
            <DotAvatar dot={m} size={30} live={false} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[14px] leading-[19px] font-medium text-fg">{m.name}</span>
              <span className="truncate text-[12.5px] leading-[17px] text-fg3">{m.role || DOT_NAME.Dot}</span>
            </span>
          </button>
        ))}
        {/* The user: their own avatar and profile name (never "You" twice). */}
        <div className="flex h-[52px] items-center gap-[11px] px-[10px]" data-group-member-you>
          <span className="grid size-[30px] shrink-0 place-items-center overflow-hidden rounded-full"><Avatar size={30} radius={15} fontSize={14} /></span>
          <span className="min-w-0 truncate text-[14px] leading-[19px] font-medium text-fg">{you}</span>
        </div>
      </div>
    </aside>
  )
}
