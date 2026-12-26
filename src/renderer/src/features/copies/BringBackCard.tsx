/**
 * The strip above the message box in an Own-copy chat: how much is waiting,
 * Review, and "Bring changes back", which opens a preview first. Every way it
 * can stop (a conflict, the user's unsaved edits, a project mid-merge) is explained in
 * plain words, with the one button that gets the user going again.
 */
import { useEffect, useState } from 'react'
import { Check, GitFork, TriangleAlert } from 'lucide-react'
import type { BringBackPreview, BringBackResult, CopyInfo } from '@shared/copies'
import { Counts, FileRow } from '../../components/ChangesCard'
import { Shimmer } from '../../components/ui/Shimmer'
import { cx } from '../../components/ui/cx'
import { useController } from '../../state/controller'
import type { Chat } from '../../types'
import { cleanError, copiesApi, useCopy } from './api'

const SHOWN = 6
const PRIMARY = 'h-[28px] rounded-[8px] bg-fg px-[12px] text-[13px] font-medium whitespace-nowrap text-app hover:bg-hi disabled:opacity-50'
const SECONDARY = 'h-[28px] rounded-[8px] border border-line2 bg-app px-[10px] text-[13px] whitespace-nowrap text-fg'
const GHOST = 'h-[28px] rounded-[8px] px-[10px] text-[13px] whitespace-nowrap text-fg2 hover:text-fg disabled:opacity-40'

const fileWord = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`
const names = (files: string[]) => (files.length <= 3 ? files.join(', ') : `${files.slice(0, 3).join(', ')} and ${files.length - 3} more`)

/** The plain-words reason, and which button fixes it. */
function Problem({ preview, busy, onFix, onSave }: { preview: BringBackPreview; busy: boolean; onFix: () => void; onSave: () => void }) {
  const target = preview.target ?? 'your project'
  let text = preview.reason ?? ''
  let action: React.ReactNode = null
  if (preview.state === 'conflict') {
    text = `${target} changed the same lines since this copy started, in ${names(preview.conflicts)}. Nothing was changed, so both versions are safe.`
    action = (
      <button type="button" disabled={busy} onClick={onFix} className={PRIMARY} data-copy-fix>
        Let Tinihero fix it
      </button>
    )
  }
  if (preview.state === 'dirty') {
    text = `You have unsaved edits in ${names(preview.dirty)} that this would overwrite. Nothing was changed.`
    action = (
      <button type="button" disabled={busy} onClick={onSave} className={PRIMARY} data-copy-save-edits>
        Save my edits and bring back
      </button>
    )
  }
  return (
    <div className="flex items-start gap-[10px] border-t border-line px-[14px] py-[10px]" data-copy-problem={preview.state}>
      <TriangleAlert size={14} strokeWidth={1.6} className="mt-[3px] shrink-0 text-amber" />
      <p className="min-w-0 flex-1 text-[13px] leading-[19px] text-fg2">{text}</p>
      {action}
    </div>
  )
}

export function BringBackCard({ chat }: { chat: Chat }) {
  const ctl = useController()
  const { info, refresh } = useCopy(chat.copy?.id, chat.running)
  const [preview, setPreview] = useState<BringBackPreview | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  // A new turn makes any open preview out of date.
  useEffect(() => {
    if (chat.running) {
      setOpen(false)
      setPreview(null)
      setMessage(null)
    }
  }, [chat.running])

  const api = copiesApi()
  if (!chat.copy || !api || !info) return null

  const act = async (job: () => Promise<void>) => {
    setBusy(true)
    setMessage(null)
    try {
      await job()
    } catch (e) {
      setMessage(cleanError(e, 'Tinihero could not do that.'))
    } finally {
      setBusy(false)
      refresh()
    }
  }
  const look = () =>
    act(async () => {
      setPreview(await api.preview(info.id))
      setOpen(true)
    })
  const settle = (r: BringBackResult) => {
    if (r.ok) {
      setOpen(false)
      setPreview(null)
      ctl.showToast(`Brought ${fileWord(r.files)} back to ${r.target}.`)
    } else {
      setPreview(r)
      setOpen(true)
    }
  }
  const bring = () => act(async () => settle(await api.bringBack(info.id)))
  const saveEdits = () => act(async () => settle(await api.saveEdits(info.id)))
  const fix = () =>
    act(async () => {
      const r = await api.startFix(info.id)
      setOpen(false)
      setPreview(null)
      if (r.message) void ctl.send(r.message, undefined, { chatId: chat.id })
      else ctl.showToast('It merges cleanly now. Bring the changes back when you are ready.')
    })
  const review = () => ctl.setUi({ panel: 'changes', changesTurn: `copy:${info.id}` })

  if (chat.running) {
    if (!info.fix) return null
    return (
      <Shell info={info} testState="fixing">
        <Shimmer text="Tinihero is fixing the conflict in this copy" className="text-[13px]" />
      </Shell>
    )
  }
  if (info.status === 'removed' || info.status === 'no-changes') {
    if (!info.fix) return null
  }
  if (info.status === 'brought-back') {
    return (
      <Shell info={info} testState="done">
        <span className="flex min-w-0 flex-1 items-center gap-[7px] text-[13px] text-fg2">
          <Check size={14} strokeWidth={1.75} className="shrink-0 text-success" />
          <span className="truncate">Brought back to {info.target ?? 'your project'}</span>
        </span>
      </Shell>
    )
  }

  const unresolved = info.fix?.unresolved
  const files = preview?.files ?? []
  return (
    <Shell info={info} testState={unresolved ? 'unresolved' : open ? (preview?.state ?? 'open') : 'waiting'}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-[8px] text-[13.5px] leading-[20px] text-fg">
          <span className="truncate">{info.fixedAt ? 'Conflict fixed. Ready to bring back' : `${fileWord(info.files)} changed in this copy`}</span>
          <Counts adds={info.adds} dels={info.dels} className="shrink-0 text-[12.5px]" />
        </span>
      </span>
      <button type="button" onClick={review} className={GHOST}>
        Review
      </button>
      {open ? (
        <>
          <button type="button" onClick={() => setOpen(false)} className={SECONDARY}>
            Cancel
          </button>
          {preview?.state === 'ready' && (
            <button type="button" disabled={busy} onClick={() => void bring()} className={PRIMARY} data-copy-confirm>
              {busy ? 'Bringing back...' : `Bring back to ${preview.target}`}
            </button>
          )}
        </>
      ) : (
        <button type="button" disabled={busy || !!unresolved} onClick={() => void look()} className={SECONDARY} data-copy-bring>
          Bring changes back
        </button>
      )}

      {(open || unresolved || message) && (
        <div className="-mx-[14px] -mb-[8px] mt-[8px] w-[calc(100%+28px)] shrink-0">
          {unresolved && (
            <div className="flex items-start gap-[10px] border-t border-line px-[14px] py-[10px]" data-copy-problem="unresolved">
              <TriangleAlert size={14} strokeWidth={1.6} className="mt-[3px] shrink-0 text-amber" />
              <p className="min-w-0 flex-1 text-[13px] leading-[19px] text-fg2">Tinihero did not finish fixing {names(unresolved)}: those files still show both versions.</p>
              <button type="button" disabled={busy} onClick={() => void fix()} className={PRIMARY} data-copy-fix>
                Try again
              </button>
            </div>
          )}
          {open && preview && preview.state === 'empty' && <p className="border-t border-line px-[14px] py-[10px] text-[13px] text-fg3">Nothing to bring back: this copy matches your project.</p>}
          {open && preview && (preview.state === 'conflict' || preview.state === 'dirty' || preview.state === 'blocked') && (
            <Problem preview={preview} busy={busy} onFix={() => void fix()} onSave={() => void saveEdits()} />
          )}
          {open && files.length > 0 && (
            <div className={cx('border-t border-line py-[6px]')} data-copy-preview>
              {files.slice(0, SHOWN).map((f) => (
                <FileRow key={f.path} file={f} state={null} />
              ))}
              {files.length > SHOWN && <div className="px-[16px] pb-[4px] text-[12.5px] text-fg3">and {files.length - SHOWN} more</div>}
            </div>
          )}
          {message && <p className="border-t border-line px-[14px] py-[10px] text-[13px] text-red">{message}</p>}
        </div>
      )}
    </Shell>
  )
}

function Shell({ info, testState, children }: { info: CopyInfo; testState: string; children: React.ReactNode }) {
  return (
    <div className="mb-[8px] flex flex-wrap items-center gap-[8px] overflow-hidden rounded-[10px] border border-line2 bg-raised px-[14px] py-[8px]" data-copy-card={info.id} data-copy-state={testState}>
      <GitFork size={15} strokeWidth={1.5} className="shrink-0 text-fg3" />
      {children}
    </div>
  )
}
