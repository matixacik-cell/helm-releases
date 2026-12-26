/**
 * Under the message box: "Local" or "Own copy". A menu on a new task in a git
 * workspace; plain words once the chat has started (the choice is locked).
 * In the header: the copy's branch, quietly.
 */
import { useRef, useState } from 'react'
import { ChevronDown, GitBranch, GitFork, Monitor } from 'lucide-react'
import { RiComputerLine } from '@remixicon/react'
import { LookIcon } from '../../components/ui/LookIcon'
import { OWN_COPY_TOOLTIP } from '@shared/copies'
import { Menu, MenuItem } from '../../components/ui/Menu'
import { Tooltip } from '../../components/ui/Tooltip'
import { cx } from '../../components/ui/cx'
import type { Chat } from '../../types'
import { setDraftCopy, useDraftCopy } from './api'

const LOCAL_HINT = 'Works right in your project folder'

function Label({ own }: { own: boolean }) {
  const Icon = own ? GitFork : Monitor
  return (
    <>
      {own ? <Icon size={15} strokeWidth={1.5} className="shrink-0" /> : <LookIcon workspace={<RiComputerLine size={14} className="shrink-0" />} other={<Icon size={15} strokeWidth={1.5} className="shrink-0" />} />}
      {own ? 'Own copy' : 'Local'}
    </>
  )
}

export function CopyChip({ chat, projectId, isRepo }: { chat: Chat | null; projectId: string | null; isRepo: boolean }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const draft = useDraftCopy(projectId)
  const own = chat ? !!chat.copy : draft

  // A started chat stays where it is; a folder without git has no copies to offer.
  if (chat || !projectId || !isRepo) {
    return (
      <Tooltip label={chat?.copy ? `In its own copy on ${chat.copy.branch}` : LOCAL_HINT} side="top">
        <span className="flex h-[26px] items-center gap-[7px] px-[6px]" data-copy-chip={own ? 'own' : 'local'} data-locked>
          <Label own={own} />
        </span>
      </Tooltip>
    )
  }
  const pick = (next: boolean) => {
    setDraftCopy(projectId, next)
    setOpen(false)
  }
  return (
    <>
      <Tooltip label={OWN_COPY_TOOLTIP} side="top">
        <button
          ref={anchor}
          type="button"
          aria-label={`Where this task works: ${own ? 'Own copy' : 'Local'}`}
          aria-haspopup="menu"
          aria-expanded={open}
          data-copy-chip={own ? 'own' : 'local'}
          onClick={() => setOpen((o) => !o)}
          className={cx(
            'flex h-[26px] items-center gap-[7px] rounded-[6px] px-[6px] hover:text-fg',
            open && 'text-fg'
          )}
        >
          <Label own={own} />
          <ChevronDown size={12} strokeWidth={1.6} className="shrink-0 text-fg3" />
        </button>
      </Tooltip>
      <Menu open={open} onClose={() => setOpen(false)} anchor={anchor} side="top" label="Where this task works" width={320}>
        <MenuItem icon={<Monitor size={15} strokeWidth={1.5} />} label="Local" hint={LOCAL_HINT} selected={!own} onSelect={() => pick(false)} />
        <MenuItem icon={<GitFork size={15} strokeWidth={1.5} />} label="Own copy" hint={OWN_COPY_TOOLTIP} selected={own} onSelect={() => pick(true)} />
      </Menu>
    </>
  )
}

export function BranchChip({ chat }: { chat: Chat | null }) {
  if (!chat?.copy) return null
  return (
    <Tooltip label={`This chat works in its own copy, on branch ${chat.copy.branch}`}>
      <span className="ml-[6px] flex h-[22px] max-w-[220px] min-w-0 items-center gap-[5px] rounded-[6px] border border-line px-[6px] text-[12px] text-fg3" data-branch-chip>
        <GitBranch size={12} strokeWidth={1.6} className="shrink-0" />
        <span className="truncate">{chat.copy.branch}</span>
      </span>
    </Tooltip>
  )
}
