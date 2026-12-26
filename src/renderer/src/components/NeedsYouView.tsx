/**
 * "Needs you" as a real inbox: every approval waiting on
 * the user, with the same Deny / Allow as the card inside the chat (it answers the
 * same request), and every task that finished while the user looked elsewhere
 * (title, "Worked for 3m", files changed) with Open and Mark done.
 */
import { ArrowUpRight, Check, Folder } from 'lucide-react'
import { useController } from '../state/controller'
import { needsYouChats } from '../state/store'
import { waitingApproval } from '../lib/timeline'
import { formatDuration } from '../lib/time'
import { lastResult } from '../lib/last-result'
import { goalActive, goalStatusLine } from '@shared/goal'
import type { Chat, TimelineItem } from '../types'
import { ApprovalCard } from './ApprovalCard'
import { Counts } from './ChangesCard'
import { COLUMN } from './ChatView'
import { cx } from './ui/cx'
import { DotAsksSection, useDotAskCount } from '../features/dots/NeedsYouDots'
import { workspaceLook } from '../lib/workspace-look'
import { BuddyPicture } from './BuddyPicture'
import { AttentionPage } from './AttentionPage'
import { hue } from '../lib/hue'

type Approval = Extract<TimelineItem, { kind: 'approval' }>

export { lastResult }

export function NeedsYouView() {
  const ctl = useController()
  const { state, openChat } = ctl
  const chats = needsYouChats(state)
  const waitingIn = (c: Chat) => c.timeline.filter((i): i is Approval => i.kind === 'approval' && i.state === 'waiting')
  const approvals = chats.flatMap((c) => waitingIn(c).map((a) => ({ chat: c, a })))
  const finished = chats.filter((c) => !waitingApproval(c) && c.needsYou && !c.running)
  const projectOf = (c: Chat) => state.projects.find((p) => p.id === c.projectId)
  const dotAsks = useDotAskCount()
  const empty = chats.length + dotAsks === 0
  const workspace = workspaceLook(state.settings.appearance)

  const lists = (
    <>
        <DotAsksSection />

        {approvals.length > 0 && (
          <section className="mt-[24px]" aria-label="Waiting for your OK">
            <h2 className="mb-[8px] px-[8px] text-[13px] text-fg4">Waiting for your OK</h2>
            <div className="flex flex-col gap-[12px]">
              {approvals.map(({ chat, a }) => (
                <div key={a.id} data-inbox-approval={chat.id}>
                  <ChatLine chat={chat} folder={projectOf(chat)?.name} onOpen={() => openChat(chat.id)} />
                  <ApprovalCard item={a} brain={chat.brain} onAnswer={(allow) => ctl.respond(chat.id, a.id, allow)} />
                </div>
              ))}
            </div>
          </section>
        )}

        {finished.length > 0 && (
          <section className="mt-[24px]" aria-label="Finished">
            <h2 className="mb-[8px] px-[8px] text-[13px] text-fg4">Finished</h2>
            <ul className="overflow-hidden rounded-[12px] border border-line2 bg-raised">
              {finished.map((c, i) => {
                const r = lastResult(c)
                return (
                  <li key={c.id} onClick={() => openChat(c.id)} className={cx('attention-row sidebar-hover-row sidebar-hover-hold group/row flex min-h-[60px] items-center gap-[12px] px-[14px] py-[10px]', i > 0 && 'border-t border-line')} data-inbox-done={c.id}>
                    {/* The whole row opens the chat; this button and Open are its keyboard stops, their click is the row's. */}
                    <button type="button" className="flex min-w-0 flex-1 flex-col text-left [--sidebar-hover-color:transparent]">
                      <span className="truncate text-[13.5px] font-semibold text-fg" title={c.title}>
                        {c.title}
                      </span>
                      <span className="mt-[2px] flex min-w-0 items-center gap-[6px] text-[12.5px] text-fg3">
                        {projectOf(c) && (
                          <>
                            <Folder size={12} strokeWidth={1.6} style={hue(projectOf(c)!.color)} className="shrink-0" />
                            <span className="truncate">{projectOf(c)!.name}</span>
                            <span className="text-fg4">·</span>
                          </>
                        )}
                        <span className="shrink-0" data-inbox-goal={c.goal ? c.goal.status : undefined}>{c.goal && c.goal.status !== 'stopped' ? goalStatusLine(c.goal) : r.workedMs !== undefined ? `Worked for ${formatDuration(r.workedMs)}` : lastLine(c)}</span>
                        {r.files > 0 && (
                          <>
                            <span className="text-fg4">·</span>
                            <span className="shrink-0">
                              {r.files} {r.files === 1 ? 'file' : 'files'} changed
                            </span>
                            <Counts adds={r.adds} dels={r.dels} className="shrink-0 text-[12px]" />
                          </>
                        )}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="flex h-[28px] shrink-0 items-center gap-[5px] rounded-[8px] px-[10px] text-[12.5px] text-fg2 [--sidebar-hover-color:transparent] group-hover/row:text-fg"
                    >
                      Open
                      <ArrowUpRight size={13} strokeWidth={1.6} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); ctl.dispatch({ type: 'chat/mark-done', id: c.id }) }}
                      className="flex h-[28px] shrink-0 items-center gap-[5px] rounded-[8px] border border-ink/[0.16] px-[11px] text-[12.5px] font-medium text-fg"
                    >
                      <Check size={13} strokeWidth={1.75} />
                      Mark done
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
    </>
  )
  if (workspace) {
    return (
      <AttentionPage empty={empty} waiting={approvals.length + finished.length + dotAsks}>
        {lists}
      </AttentionPage>
    )
  }
  return (
    <div className="session-enter min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]" data-inbox>
      <div className={cx(COLUMN, 'pt-[28px] pb-[48px]')} data-inbox-column>
        <h1 className="px-[8px] font-display text-[20px] font-semibold tracking-[-0.01em] text-fg" data-inbox-title>Needs you</h1>
        <p className="mt-[4px] px-[8px] text-[13px] text-fg3">
          {empty ? 'Nothing is waiting on you right now :)' : 'Answer here, or open a task to see the whole conversation.'}
        </p>
        {empty && <div className="mt-[48px] empty:hidden"><BuddyPicture place="needs-you.now" /></div>}
        {lists}
      </div>
    </div>
  )
}

function ChatLine({ chat, folder, onOpen }: { chat: Chat; folder: string | undefined; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="attention-row sidebar-hover-row -mt-[4px] mb-[2px] flex w-full items-center gap-[6px] rounded-[8px] px-[8px] py-[4px] text-left text-[12.5px] text-fg3 hover:text-fg">
      <span className="truncate font-medium text-fg2">{chat.title}</span>
      {folder && <span className="shrink-0 text-fg4">· {folder}</span>}
      {goalActive(chat.goal) && <span className="shrink-0 text-fg3" data-inbox-goal-progress>· {goalStatusLine(chat.goal)}</span>}
      <ArrowUpRight size={13} strokeWidth={1.6} className="shrink-0" />
    </button>
  )
}

function lastLine(c: Chat): string {
  const err = [...c.timeline].reverse().find((i) => i.kind === 'error')
  return err ? 'Stopped with a problem' : 'Finished'
}
