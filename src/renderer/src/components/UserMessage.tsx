/**
 * A message the user sent: the blue bubble, plus "edit and resend".
 *
 * Hover the bubble -> a pencil to its left. Click it -> the bubble becomes a
 * text box (Enter sends, Esc cancels). Sending first shows a small inline
 * confirm listing what goes back (later messages and the files their turns
 * changed); only "Roll back and send" does anything.
 */
import { availableIntent } from '../lib/intent'
import { IntentChip } from './composer/IntentChip'
import { GoalBubbleTag } from '../features/goal/GoalParts'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useKeepRow } from '../lib/row-memory'
import { Remember } from '../features/memory/ChatParts'
import { useFriendView } from '../state/friend-view'
import { BookOpen, CornerDownRight, ListChecks, MousePointerClick, Paperclip, Pencil, Phone, Undo2 } from 'lucide-react'
import type { FileChange } from '@shared/engine'
import { useController, type EditPreview } from '../state/controller'
import type { Chat, TimelineItem } from '../types'
import { SentAttachments } from './composer/AttachmentTiles'
import { linkifyText } from '../lib/links'
import { useChatLink } from './OpenLinkDialog'
import { Tooltip } from './ui/Tooltip'
import { cx } from './ui/cx'
import { cleanDotUser } from '../lib/dot-messages'

type UserItem = Extract<TimelineItem, { kind: 'user' }>

/** `fresh`: just sent (it rises in); a bubble that was already there when the chat opened just shows. */
export function UserMessage({ chat, item: rawItem, className, fresh = true }: { chat: Chat; item: UserItem; className?: string; fresh?: boolean }) {
  const ctl = useController()
  const item = cleanDotUser(rawItem)
  // Measure the first DOM commit, including IPC and React scheduling.
  useLayoutEffect(() => {
    if (item.liveSpeech) window.helm.liveVoice?.bubble?.(chat.id, item.id)
  }, [chat.id, item.id, item.liveSpeech])
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(item.text)
  const [preview, setPreview] = useState<EditPreview | 'loading' | null>(null)
  const [busy, setBusy] = useState(false)
  useKeepRow(editing || busy)
  const ta = useRef<HTMLTextAreaElement | null>(null)
  // A message steered into a running turn is part of that turn: edit the turn's own message instead.
  // A friend's chat is edited on the friend's Helm, never from here.
  const friendView = useFriendView()
  const canEdit = !chat.running && !busy && !item.steer && !friendView

  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 48), 22 * 12 + 16)}px`
  }, [text, editing])

  useEffect(() => {
    if (editing) {
      const el = ta.current
      el?.focus()
      el?.setSelectionRange(el.value.length, el.value.length)
    }
  }, [editing])

  const start = () => {
    setText(item.text)
    setPreview(null)
    setEditing(true)
  }
  const cancel = () => {
    setEditing(false)
    setPreview(null)
  }
  const ask = async () => {
    if (!text.trim() || busy) return
    setPreview('loading')
    const p = await ctl.previewEdit(chat, item.id)
    if (!p) return cancel()
    // Nothing to roll back (the last message, no files): just send.
    if (p.laterTurns === 0 && p.restore.length === 0 && p.kept.length === 0) return void go()
    setPreview(p)
  }
  const go = async () => {
    setBusy(true)
    setEditing(false)
    setPreview(null)
    try {
      await ctl.editMessage(chat, item.id, text.trim())
    } finally {
      setBusy(false)
    }
  }

  if (editing) {
    const p = preview && preview !== 'loading' ? preview : null
    return (
      <div className={cx(className, 'flex flex-col items-end fade-up')} data-editing={item.id}>
        <div className="w-full max-w-[86%] rounded-[10px] border border-bubble-line bg-bubble">
          <textarea
            ref={ta}
            value={text}
            aria-label="Edit text"
            onChange={(e) => {
              setText(e.target.value)
              if (preview) setPreview(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                cancel()
              } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                if (p) void go()
                else void ask()
              }
            }}
            className="block w-full resize-none bg-transparent px-[13px] pt-[10px] pb-[4px] text-[13.5px] leading-[22px] text-fg outline-none placeholder:text-fg3"
          />
          {!p && (
            <div className="flex items-center justify-end gap-[8px] px-[8px] pb-[8px]">
              <span className="mr-auto pl-[5px] text-[12px] text-fg3">Later messages are removed and their file changes put back</span>
              <SmallButton onClick={cancel}>Cancel</SmallButton>
              <SmallButton primary disabled={!text.trim() || preview === 'loading'} onClick={() => void ask()}>
                Send
              </SmallButton>
            </div>
          )}
        </div>
        {p && <RollbackConfirm preview={p} onCancel={() => setPreview(null)} onConfirm={() => void go()} />}
      </div>
    )
  }

  const intent = availableIntent(item.intent)
  return (
    <div className={cx(className, 'flex flex-col items-end', fresh && 'fade-up')} {...(item.steer ? { 'data-steer': item.steer } : {})}>
      {item.voiceCallId && (
        <div data-voice-call className="mb-[4px] flex items-center gap-[5px] px-[4px] text-[12px] leading-[17px] text-fg3">
          <Phone size={12} aria-hidden /> Voice call
        </div>
      )}
      {item.from && (
        // Work together: someone else typed this one.
        <div className="mb-[3px] pr-[3px] text-[12px] leading-[16px] text-fg3" data-message-from={item.from.id}>
          {item.from.name}
        </div>
      )}
      {item.attachments && item.attachments.length > 0 && (friendView ? <AttachmentNames names={item.attachments} /> : <SentAttachments paths={item.attachments} itemId={item.id} className="mb-[6px] justify-end" />)}
    <div className="group/user flex max-w-full items-start justify-end gap-[6px]" data-user-message={item.id}>
      {!friendView && <Remember chat={chat} text={item.text} user />}
      {canEdit && (
        <Tooltip label="Edit and resend" side="top">
          <button
            type="button"
            aria-label="Edit and resend"
            onClick={start}
            className="mt-[6px] grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] text-fg3 opacity-0 group-hover/user:opacity-100 hover:text-fg focus-visible:opacity-100"
          >
            <Pencil size={14} strokeWidth={1.6} />
          </button>
        </Tooltip>
      )}
      <div data-chat-text className="selectable max-w-full rounded-[10px] bg-bubble px-[13px] py-[10px] text-[13.5px] leading-[24px] whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
        {item.quotes && item.quotes.length > 0 && (
          <div className="mb-[6px] flex flex-col gap-[4px]" data-sent-quotes>
            {item.quotes.map((q, i) => (
              <div
                key={i}
                title={q}
                className="line-clamp-3 border-l-2 border-bubble-line pl-[9px] text-[12.5px] leading-[19px] whitespace-pre-wrap text-fg3"
                data-sent-quote
                data-find-text
              >
                {q}
              </div>
            ))}
          </div>
        )}
        {item.plan && (
          <span className="mr-[8px] inline-flex translate-y-[-1px] items-center gap-[4px] rounded-[5px] border border-bubble-line px-[6px] text-[12px] leading-[18px] text-link">
            <ListChecks size={12} strokeWidth={1.7} />
            Plan
          </span>
        )}
        {item.goalStart && <GoalBubbleTag />}
        {intent && <IntentChip intent={intent} size="bubble" onRemove={() => undefined} className="mr-[8px] translate-y-[1px]" />}
        {item.skills && item.skills.length > 0 && (
          <div className="mb-[6px] flex flex-wrap gap-[6px]">
            {item.skills.map((k) => (
              <span key={k} className="inline-flex items-center gap-[5px] rounded-[5px] bg-chip px-[7px] py-[1px] text-[12.5px] text-fg2" data-sent-skill={k}>
                <BookOpen size={12} strokeWidth={1.5} />
                {k}
              </span>
            ))}
          </div>
        )}
        <span data-find-text><LinkedText text={item.text} /></span>
        {(item.annotations?.length ?? 0) > 0 && (
          <div className="mt-[6px] flex flex-wrap gap-[6px]">
            {item.annotations?.map((a) => (
              <span key={a.id} title={a.comment} className="inline-flex max-w-[280px] items-center gap-[5px] rounded-[5px] bg-chip px-[7px] py-[1px] text-[12.5px] text-fg2">
                <MousePointerClick size={12} strokeWidth={1.5} className="shrink-0" />
                <span className="truncate">{a.label}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
      {item.steer && (
        <div className="mt-[4px] flex items-center gap-[5px] pr-[2px] text-[12px] text-fg4">
          <CornerDownRight size={12} strokeWidth={1.6} />
          {item.answers
            ? item.steer === 'pending'
              ? 'Sent instead of Allow or Deny: it reads this now'
              : 'Sent instead of Allow or Deny'
            : item.steer === 'pending'
              ? 'Steering: it reads this after its current step'
              : 'Steered in while it worked'}
        </div>
      )}
    </div>
  )
}

/** A friend's attachments: the files are on their Mac, so only the names show. */
function AttachmentNames({ names }: { names: string[] }) {
  return (
    <div className="mb-[6px] flex flex-wrap justify-end gap-[6px]" data-attachment-names>
      {names.map((n, i) => (
        <span key={i} className="inline-flex max-w-[240px] items-center gap-[5px] rounded-[6px] border border-line2 px-[8px] py-[2px] text-[12.5px] text-fg3">
          <Paperclip size={12} strokeWidth={1.5} className="shrink-0" />
          <span className="truncate">{n}</span>
        </span>
      ))}
    </div>
  )
}

/** The user's words, with web addresses as links. Never markdown; the characters are exactly what the user typed. */
function LinkedText({ text }: { text: string }) {
  return (
    <>
      {linkifyText(text).map((p, i) => (p.href ? <BubbleLink key={i} href={p.href} text={p.text} /> : p.text))}
    </>
  )
}

function BubbleLink({ href, text }: { href: string; text: string }) {
  const link = useChatLink(href)
  return (
    <a href={href} {...link} draggable={false} data-user-link className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
      {text}
    </a>
  )
}

/** "Roll back and send?" with the files that go back, before anything happens. */
function RollbackConfirm({ preview, onCancel, onConfirm }: { preview: EditPreview; onCancel: () => void; onConfirm: () => void }) {
  const { laterTurns, restore, kept } = preview
  const what: string[] = []
  if (laterTurns > 0) what.push(`${laterTurns} later ${laterTurns === 1 ? 'message' : 'messages'}`)
  if (restore.length > 0) what.push(`${restore.length} ${restore.length === 1 ? 'file' : 'files'}`)
  return (
    <div className="pop-in mt-[8px] w-full max-w-[86%] overflow-hidden rounded-[8px] border border-line bg-raised" role="group" aria-label="Confirm edit" data-rollback-confirm>
      <div className="flex items-center gap-[10px] px-[14px] pt-[11px] pb-[8px]">
        <Undo2 size={15} strokeWidth={1.6} className="shrink-0 text-fg3" />
        <span className="text-[13px] leading-[18px] text-fg">
          {what.length ? `Rolls back ${what.join(' and ')}, then sends your edit.` : 'Sends your edit from here.'}
        </span>
      </div>
      {(restore.length > 0 || kept.length > 0) && (
        <div className="max-h-[150px] overflow-y-auto px-[14px] pb-[6px]" data-rollback-files>
          {restore.map((f) => (
            <FileLine key={f.path} file={f} />
          ))}
          {kept.map((f) => (
            <FileLine key={f.path} file={f} kept />
          ))}
        </div>
      )}
      {kept.length > 0 && (
        <div className="px-[14px] pb-[6px] text-[12px] leading-[17px] text-amber">
          {kept.length === 1 ? 'That file' : 'Those files'} changed again since, so {kept.length === 1 ? 'it stays' : 'they stay'} as {kept.length === 1 ? 'it is' : 'they are'}.
        </div>
      )}
      <div className="flex items-center justify-end gap-[8px] border-t border-line px-[10px] py-[8px]">
        <SmallButton onClick={onCancel}>Cancel</SmallButton>
        <SmallButton primary autoFocus onClick={onConfirm}>
          Roll back and send
        </SmallButton>
      </div>
    </div>
  )
}

function FileLine({ file, kept }: { file: FileChange; kept?: boolean }) {
  const verb = file.status === 'added' ? 'removed' : file.status === 'deleted' ? 'brought back' : 'put back'
  return (
    <div className="flex h-[24px] items-center gap-[10px] text-[12.5px]" title={file.path}>
      <span className={cx('min-w-0 flex-1 truncate font-mono text-[12px]', kept ? 'text-fg3' : 'text-fg2')}>{file.name}</span>
      <span className={cx('shrink-0', kept ? 'text-amber' : 'text-fg3')}>{kept ? 'kept' : verb}</span>
    </div>
  )
}

function SmallButton(props: { children: ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean; autoFocus?: boolean }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      autoFocus={props.autoFocus}
      className={cx(
        'h-[28px] rounded-[8px] px-[10px] text-[13px] disabled:opacity-45',
        props.primary ? 'bg-fg font-medium text-app hover:bg-hi' : 'border border-line2 text-fg'
      )}
    >
      {props.children}
    </button>
  )
}
