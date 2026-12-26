/**
 * Messages waiting for the current turn to finish: bubbles above the
 * composer. Each row: the text, "Send now" (slips it into the running turn),
 * edit (back into the box) and remove. They go out by themselves, oldest
 * first, when the turn ends (not after the user pressed Stop).
 * While the turn has been quiet (the silence clock), a slipped-in message could
 * never land: the head says so and "Send now" becomes "Stop and send".
 */
import { Paperclip, Pencil, X } from 'lucide-react'
import type { QueuedMessage } from '../../types'
import { formatElapsed } from '../../lib/time'
import { useNow } from '../../lib/use-now'
import { IconButton } from '../ui/IconButton'

export function QueueList(props: {
  items: QueuedMessage[]
  paused: boolean
  running: boolean
  /** The running reply has been quiet since then (epoch ms; main's silence clock). */
  quietSince?: number | undefined
  onSendNow: (id: string) => void
  onEdit?: (item: QueuedMessage) => void
  onRemove: (id: string) => void
}) {
  const now = useNow(props.quietSince !== undefined, 1000)
  if (props.items.length === 0) return null
  const stalled = props.running && props.quietSince !== undefined
  const head = props.paused
    ? 'Waiting for you: you stopped the last reply'
    : stalled
      ? `The reply has been quiet for ${formatElapsed(Math.max(0, now - props.quietSince!))}. Stop it to ask now`
      : props.running
        ? `Sends when this reply ends`
        : 'Sending…'
  return (
    <div className="fade-up mb-[8px]" data-queue aria-label="Waiting to send">
      <div className={stalled ? 'flex h-[28px] items-center px-[12px] text-[12px] text-amber' : 'flex h-[28px] items-center px-[12px] text-[12px] text-fg4'} data-queue-head>
        {head}
      </div>
      <ul className="flex flex-col items-end gap-[4px]">
        {props.items.map((q) => (
          <li key={q.id} className="flex min-h-[36px] max-w-full items-center gap-[8px] rounded-[13px] border border-line2 bg-pill pr-[6px] pl-[12px]" data-queue-item>
            <span className="min-w-0 flex-1 truncate text-[13px] text-fg2" title={q.text}>
              {q.text}
            </span>
            {q.attachments?.length ? (
              <span className="flex shrink-0 items-center gap-[3px] text-[12px] text-fg4" title={q.attachments.map((a) => a.split(/[\\/]/).pop()).join(', ')}>
                <Paperclip size={12} strokeWidth={1.5} />
                {q.attachments.length}
              </span>
            ) : null}
            <span className="shrink-0 text-[11px] text-fg3">Queued</span>
            <button
              type="button"
              onClick={() => props.onSendNow(q.id)}
              className="h-[24px] shrink-0 rounded-[6px] border border-line2 bg-app px-[8px] text-[12.5px] text-fg2 hover:text-fg"
            >
              {stalled ? 'Stop and send' : 'Send now'}
            </button>
            {props.onEdit && (
              <IconButton label="Edit" size="sm" onClick={() => props.onEdit?.(q)}>
                <Pencil size={13} strokeWidth={1.5} />
              </IconButton>
            )}
            <IconButton label="Remove from queue" size="sm" onClick={() => props.onRemove(q.id)}>
              <X size={14} strokeWidth={1.5} />
            </IconButton>
          </li>
        ))}
      </ul>
    </div>
  )
}
