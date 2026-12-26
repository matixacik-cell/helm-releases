/**
 * The file-changes card after a turn that changed files:
 * total +adds -dels, a row per file, "Show N more files", "Undo" (asks once,
 * inline) and "Review" (opens the Changes panel on this turn's diff).
 */
import { useState } from 'react'
import { useKeepRow, useRowState } from '../lib/row-memory'
import { ChevronDown, FileDiff, Undo2 } from 'lucide-react'
import type { FileChange } from '@shared/engine'
import type { UndoPlan } from '@shared/ipc'
import { changesTotals, fileCount } from '@shared/file-changes'
import { useController } from '../state/controller'
import { useFriendView } from '../state/friend-view'
import type { Chat, TimelineItem } from '../types'
import { cx } from './ui/cx'
import { FileGlyph } from './ui/FileGlyph'

type ChangesItem = Extract<TimelineItem, { kind: 'changes' }>

const SHOWN = 3
// One formatter, made once: toLocaleString builds one per call, and the monitor draws these by the hundred.
const numberFormat = new Intl.NumberFormat('en-US')
const fmt = (n: number) => numberFormat.format(n)

export function Counts({ adds, dels, hideZero, className }: { adds: number; dels: number; hideZero?: boolean; className?: string }) {
  return (
    <span className={cx('font-mono tabular-nums', className)}>
      {(!hideZero || adds > 0) && <span className="text-add">+{fmt(adds)}</span>} {(!hideZero || dels > 0) && <span className="text-red">-{fmt(dels)}</span>}
    </span>
  )
}

export function ChangesCard({ chat, item }: { chat: Chat; item: ChangesItem }) {
  const ctl = useController()
  // A friend's chat: the files and their save points are on the friend's Mac.
  const friendView = useFriendView()
  const [expanded, setExpanded] = useRowState('changes:expanded', false)
  const [confirm, setConfirm] = useState<UndoPlan | 'loading' | null>(null)
  const [busy, setBusy] = useState(false)
  useKeepRow(confirm !== null || busy)
  const totals = changesTotals(item)
  const count = fileCount(item)
  const files = expanded ? item.files : item.files.slice(0, SHOWN)
  const more = item.files.length - SHOWN
  const notListed = item.omitted?.files ?? 0
  const undone = item.undone
  const restored = new Set(undone?.restored ?? [])
  const skipped = new Set(undone?.skipped ?? [])

  const askUndo = async () => {
    const dir = ctl.dirOf(chat)
    if (!dir || !ctl.host.undoPlan) return
    setConfirm('loading')
    try {
      setConfirm(await ctl.host.undoPlan(dir, chat.id, item.id))
    } catch (e) {
      setConfirm(null)
      ctl.showToast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Undo is not available.')
    }
  }
  const doUndo = async () => {
    setBusy(true)
    await ctl.undoTurn(chat, item.id)
    setBusy(false)
    setConfirm(null)
  }

  const plan = confirm && confirm !== 'loading' ? confirm : null

  return (
    <div className="overflow-hidden rounded-[8px] border border-line bg-raised" data-changes-card={item.id}>
      <div className="flex items-center gap-[16px] border-b border-line px-[16px] py-[12px]">
        <span className="grid h-[40px] w-[40px] shrink-0 place-items-center rounded-[6px] bg-tile text-fg3">
          <FileDiff size={18} strokeWidth={1.5} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <strong className="text-[14px] leading-[20px] font-semibold text-fg">
            Edited {fmt(count)} {count === 1 ? 'file' : 'files'}
          </strong>
          <Counts adds={totals.adds} dels={totals.dels} className={cx('mt-[3px] text-[13px] leading-[16px]', undone && 'line-through decoration-fg4')} />
          {undone && (
            <div className="text-[12.5px] text-fg3" data-undone>
              {undone.restored.length > 0 ? `Undone: ${undone.restored.length} ${undone.restored.length === 1 ? 'file is' : 'files are'} back` : 'Nothing to undo'}
              {undone.skipped.length > 0 && `, ${undone.skipped.length} kept as you changed ${undone.skipped.length === 1 ? 'it' : 'them'}`}
            </div>
          )}
        </div>
        {!undone && !confirm && !friendView && (
          <div className="flex shrink-0 items-center gap-[8px]">
            {item.saved && (
              <button
                type="button"
                onClick={() => void askUndo()}
                disabled={chat.running}
                className="h-[28px] rounded-[8px] px-[10px] text-[13px] text-fg2 hover:text-fg disabled:opacity-40"
              >
                Undo
              </button>
            )}
            <button
              type="button"
              onClick={() => ctl.review(item.id)}
              className="h-[28px] rounded-[8px] border border-line2 bg-app px-[10px] text-[13px] text-fg"
            >
              Review
            </button>
          </div>
        )}
        {confirm && (
          <div className="flex shrink-0 items-center gap-[8px]" role="group" aria-label="Confirm undo">
            <span className="text-[13px] text-fg2">Put {plan ? (plan.restore.length === 1 ? 'this file' : 'these files') : 'the files'} back?</span>
            <button
              type="button"
              autoFocus
              onClick={() => setConfirm(null)}
              className="h-[28px] rounded-[8px] border border-line2 px-[10px] text-[13px] text-fg"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!plan || busy || plan.restore.length === 0}
              onClick={() => void doUndo()}
              className="flex h-[28px] items-center gap-[6px] rounded-[8px] bg-fg px-[10px] text-[13px] font-medium text-app hover:bg-hi disabled:opacity-50"
            >
              <Undo2 size={14} strokeWidth={1.75} />
              Undo changes
            </button>
          </div>
        )}
      </div>

      {plan && plan.skip.length > 0 && (
        <div className="border-b border-line px-[16px] py-[8px] text-[12.5px] leading-[18px] text-amber">
          {plan.skip.length === 1 ? '1 file' : `${plan.skip.length} files`} changed again after this turn, so Undo leaves {plan.skip.length === 1 ? 'it' : 'them'} as {plan.skip.length === 1 ? 'it is' : 'they are'}: {plan.skip.map((f) => f.name).join(', ')}
        </div>
      )}

      <div className="py-[6px]">
        {files.map((f) => (
          <FileRow key={f.path} file={f} state={restored.has(f.name) ? 'undone' : skipped.has(f.name) ? 'kept' : null} />
        ))}
        {more > 0 && (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            aria-expanded={expanded}
            className="mx-[16px] flex h-[32px] items-center gap-[3px] rounded-[8px] [--hover-inset:0_-8px] text-[13.5px] font-medium text-fg hover:text-hi"
          >
            {expanded ? 'Show fewer files' : `Show ${more} more ${more === 1 ? 'file' : 'files'}`}
            <ChevronDown size={15} strokeWidth={1.6} className={cx('ml-[3px] transition-transform duration-150 ease-[ease]', expanded && 'rotate-180')} />
          </button>
        )}
        {expanded && notListed > 0 && (
          <div className="px-[16px] py-[6px] text-[12.5px] text-fg3" data-not-listed>
            {fmt(notListed)} more {notListed === 1 ? 'file is' : 'files are'} not listed here (a big install or download). Review shows every one.
          </div>
        )}
      </div>
    </div>
  )
}

export function FileRow({ file, state }: { file: FileChange; state: 'undone' | 'kept' | null }) {
  return (
    <div className="group/file flex h-[32px] items-center gap-[10px] px-[16px]" title={file.path}>
      <FileGlyph name={file.name} className={state === 'undone' ? 'opacity-40' : ''} />
      <span className={cx('min-w-0 flex-1 truncate text-[13.5px] transition-colors duration-150', state === 'undone' ? 'text-fg4 line-through' : 'text-fg2 group-hover/file:text-add')}>
        {file.name}
        {file.status === 'added' && <span className="ml-[8px] text-[12px] text-fg4 no-underline">new</span>}
        {file.status === 'deleted' && <span className="ml-[8px] text-[12px] text-fg4">deleted</span>}
      </span>
      {state === 'kept' && <span className="text-[12px] text-amber">kept</span>}
      {file.binary ? <span className="text-[12.5px] text-fg4">binary</span> : <Counts adds={file.adds} dels={file.dels} className="text-[13px]" />}
    </div>
  )
}

/**
 * A turn's Undo outside the chat: the Changes panel's turn header. Asks once ("Put these files back?"), then
 * restores the files still exactly as that turn left them (checkpoints.ts).
 */
export function UndoTurn({ chat, item }: { chat: Chat; item: ChangesItem }) {
  const ctl = useController()
  const friendView = useFriendView()
  const [confirm, setConfirm] = useState<UndoPlan | 'loading' | null>(null)
  const [busy, setBusy] = useState(false)
  if (friendView || !item.saved || item.undone) return null
  const plan = confirm && confirm !== 'loading' ? confirm : null
  const ask = async () => {
    const dir = ctl.dirOf(chat)
    if (!dir || !ctl.host.undoPlan) return
    setConfirm('loading')
    try {
      setConfirm(await ctl.host.undoPlan(dir, chat.id, item.id))
    } catch (e) {
      setConfirm(null)
      ctl.showToast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Undo is not available.')
    }
  }
  if (!confirm) {
    return (
      <button
        type="button"
        onClick={() => void ask()}
        disabled={chat.running}
        data-undo-turn={item.id}
        className="flex h-[26px] shrink-0 items-center gap-[5px] rounded-[6px] px-[8px] text-[12.5px] text-fg2 hover:text-fg disabled:opacity-40"
      >
        <Undo2 size={13} strokeWidth={1.75} />
        Undo
      </button>
    )
  }
  return (
    <div className="flex shrink-0 items-center gap-[6px]" role="group" aria-label="Confirm undo" title={plan && plan.skip.length > 0 ? `Changed again since, kept as they are: ${plan.skip.map((f) => f.name).join(', ')}` : undefined}>
      <span className="text-[12.5px] text-fg2">Put {plan ? (plan.restore.length === 1 ? 'this file' : 'these files') : 'the files'} back?</span>
      <button type="button" autoFocus onClick={() => setConfirm(null)} className="h-[26px] rounded-[6px] border border-line2 px-[8px] text-[12.5px] text-fg">
        Cancel
      </button>
      <button
        type="button"
        disabled={!plan || busy || plan.restore.length === 0}
        onClick={async () => {
          setBusy(true)
          await ctl.undoTurn(chat, item.id)
          setBusy(false)
          setConfirm(null)
        }}
        className="h-[26px] rounded-[6px] bg-fg px-[8px] text-[12.5px] font-medium text-app hover:bg-hi disabled:opacity-50"
      >
        Undo changes
      </button>
    </div>
  )
}
