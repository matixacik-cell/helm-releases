/**
 * The message box under a friend's chat. What is typed here does not run on this computer: it
 * goes, sealed, to the friend's Helm, which runs it in that chat with that chat's brain and
 * access. Same keys as the user's own chats: Enter sends; while it works Enter queues and ⌘Enter steers
 * (or the other way round, Settings > General). No attachments, skills or model picker: those
 * belong to the chat's owner.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, CornerDownRight, X } from 'lucide-react'
import { useController } from '../../state/controller'
import { modHeld, shortcut } from '../../lib/keys'
import { Tooltip } from '../../components/ui/Tooltip'
import { cx } from '../../components/ui/cx'
import { dismissPending, typeToFriend, type FriendView } from './store'

export function FriendComposer({ view, name, online, canType }: { view: FriendView; name: string; online: boolean; canType: boolean }) {
  const { state } = useController()
  const [text, setText] = useState('')
  const ta = useRef<HTMLTextAreaElement | null>(null)
  const running = view.head?.running === true
  const steerFirst = state.settings.general.enterWhileRunning === 'steer'

  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 48), 22 * 10 + 16)}px`
  }, [text])

  // Why nothing can be typed, in one plain line where the box would be.
  const closed =
    view.status === 'gone'
      ? `${name} removed this chat.`
      : !online
        ? `${name} is offline. You can type here when they are back.`
        : view.status === 'loading'
          ? null
          : !canType
            ? `${name} lets friends watch their chats, not type into them.`
            : null

  const send = (steer: boolean) => {
    if (!text.trim() || closed !== null || view.status !== 'live') return
    typeToFriend(text, steer)
    setText('')
  }
  const queue = view.head?.queue ?? []

  return (
    <div data-friend-composer>
      {(queue.length > 0 || view.pending.length > 0) && (
        <div className="fade-up mb-[8px] overflow-hidden rounded-[10px] border border-line2 bg-raised" aria-label="Waiting to send">
          {queue.length > 0 && <div className="flex h-[28px] items-center px-[12px] text-[12px] text-fg4">Sends when this reply ends</div>}
          <ul className={cx('[&>li+li]:border-t [&>li+li]:border-line', queue.length > 0 && 'border-t border-line')}>
            {queue.map((q) => (
              <li key={q.id} className="flex h-[36px] items-center gap-[8px] px-[12px]" data-friend-queued>
                <CornerDownRight size={14} strokeWidth={1.5} className="shrink-0 text-fg4" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-fg2" title={q.text}>
                  {q.text}
                </span>
                {q.from && <span className="shrink-0 text-[12px] text-fg4">{q.from.name}</span>}
              </li>
            ))}
            {view.pending.map((p) => (
              <li key={p.id} className="flex min-h-[36px] items-center gap-[8px] py-[6px] pr-[6px] pl-[12px]" data-friend-pending={p.state}>
                <CornerDownRight size={14} strokeWidth={1.5} className="shrink-0 text-fg4" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-fg2" title={p.text}>
                    {p.text}
                  </span>
                  {p.state === 'failed' && <span className="block text-[12px] leading-[17px] text-amber">{p.why}</span>}
                </span>
                {p.state === 'sending' ? (
                  <span className="shrink-0 pr-[6px] text-[12px] text-fg4">Sending to {name}…</span>
                ) : (
                  <button type="button" aria-label="Dismiss" onClick={() => dismissPending(p.id)} className="grid h-[24px] w-[24px] shrink-0 place-items-center rounded-[6px] text-fg3 hover:text-fg">
                    <X size={13} strokeWidth={1.6} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {closed !== null ? (
        <div className="flex min-h-[48px] items-center rounded-[12px] border border-line2 px-[14px] py-[10px] text-[13.5px] leading-[20px] text-fg3" data-friend-closed>
          {closed}
        </div>
      ) : (
        <div className="relative rounded-[12px] border border-line3 bg-field transition-[border-color] duration-200 focus-within:border-focus" data-composer>
          <textarea
            ref={ta}
            rows={2}
            value={text}
            autoFocus
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              // While it works: Enter does what Settings says, ⌘Enter the other.
              send(running ? modHeld(e) !== steerFirst : false)
            }}
            placeholder={`Type into ${name}’s chat…`}
            aria-label={`Message to ${name}`}
            className="block w-full resize-none bg-transparent px-[13px] pt-[12px] pb-[4px] text-[14px] leading-[22px] text-fg placeholder:text-fg3"
          />
          <div className="mx-[1px] border-t border-dashed border-line" />
          <div className="flex h-[40px] items-center gap-[8px] pr-[6px] pl-[13px]">
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-fg4" data-friend-hint>
              {running ? `Enter ${steerFirst ? 'steers' : 'queues'}, ${shortcut('⌘Enter')} ${steerFirst ? 'queues' : 'steers'}` : `Runs on ${name}’s computer, in this chat`}
            </span>
            <Tooltip label={`Send to ${name}`} side="top">
              <button
                type="button"
                aria-label={`Send to ${name}`}
                disabled={!text.trim() || view.status !== 'live'}
                onClick={() => send(running ? steerFirst : false)}
                className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] bg-action text-action-ink hover:bg-action-hi active:bg-press disabled:opacity-40 disabled:hover:bg-action"
              >
                <ArrowUp size={17} strokeWidth={2} />
              </button>
            </Tooltip>
          </div>
        </div>
      )}
    </div>
  )
}
