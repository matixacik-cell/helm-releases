/**
 * The small icon row under a finished reply (no thumbs):
 * Copy (that turn's reply text) and Branch from here (a new chat in the same
 * folder with the history up to this reply). The latest reply always shows it;
 * earlier replies show it on hover or keyboard focus.
 */

import { familyOf } from '@shared/model-family'
import { BrandIcon } from './ui/BrandIcon'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, GitFork } from 'lucide-react'
import { RiFileCopyLine } from '@remixicon/react'
import { workspaceLook } from '../lib/workspace-look'
import { useController } from '../state/controller'
import { useIsSetupChat } from './onboarding/draft'
import { turnServedBy, turnText } from '../lib/rewind'
import { Remember } from '../features/memory/ChatParts'
import { useFriendView } from '../state/friend-view'
import type { Chat } from '../types'
import { Tooltip } from './ui/Tooltip'
import { cx } from './ui/cx'

export function ReplyActionRow({ chat, endItemId, latest, className }: { chat: Chat; endItemId: string; latest: boolean; className?: string }) {
  // A friend's chat: copying is fine, branching would need its files and its brain's session.
  const friendView = useFriendView()
  const served = turnServedBy(chat, endItemId)
  if (useIsSetupChat(chat.id)) return null
  return (
    <div
      className={cx(
        'flex h-[26px] items-center gap-[4px] px-[3px] transition-opacity duration-150',
        latest ? 'opacity-100' : 'opacity-0 hover:opacity-100 focus-within:opacity-100',
        className
      )}
      data-reply-actions={endItemId}
    >
      <CopyButton chat={chat} endItemId={endItemId} />
      {!friendView && <BranchButton chat={chat} endItemId={endItemId} />}
      {!friendView && <Remember chat={chat} text={turnText(chat, endItemId)} />}
      {/* Which model really answered, as its server said (Helm hides nothing). */}
      {served && (
        <span className="ml-[6px] flex min-w-0 items-center gap-[5px] text-[12px] leading-[16px] text-fg4" title={`Answered by ${served} (the model its server reported)`} data-served-by={served}>
          <BrandIcon mark={familyOf(served)?.mark ?? null} size={12} />
          <span className="truncate">{served}</span>
        </span>
      )}
    </div>
  )
}

function CopyButton({ chat, endItemId }: { chat: Chat; endItemId: string }) {
  const { host, showToast, state } = useController()
  const workspace = workspaceLook(state.settings.appearance)
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const text = turnText(chat, endItemId)
  const copy = async () => {
    try {
      if (host.copyText) await host.copyText(text)
      else await navigator.clipboard.writeText(text)
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1400)
    } catch {
      showToast('Tinihero could not copy that.')
    }
  }
  return (
    <ReplyIcon
      label={copied ? 'Copied' : 'Copy'}
      disabled={!text}
      onClick={() => void copy()}
      icon={copied ? <Check size={15} strokeWidth={1.75} /> : workspace ? <RiFileCopyLine size={14} /> : <Copy size={15} strokeWidth={1.5} />}
    />
  )
}

export function BranchButton({ chat, endItemId }: { chat: Chat; endItemId: string }) {
  const ctl = useController()
  return <ReplyIcon label="Branch from here" disabled={chat.running} onClick={() => ctl.branchFrom(chat, endItemId)} icon={<GitFork size={16} strokeWidth={1.5} />} />
}

/** One 26px icon button of the row: fg3, brighter on hover, a tiny press. */
export function ReplyIcon({ label, icon, onClick, disabled }: { label: string; icon: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <Tooltip label={label} side="top">
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        className="grid h-[26px] w-[26px] place-items-center rounded-[6px] text-fg3 hover:text-fg disabled:pointer-events-none disabled:opacity-40"
      >
        {icon}
      </button>
    </Tooltip>
  )
}
