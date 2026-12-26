/**
 * The one notice for a share that needs the user: new files Helm held back (too many or too big to share
 * without asking), or a send to GitHub that keeps failing. A sentence that says what and how much, and real
 * buttons. The same block on the Together page's project card and inside the chat pill's card.
 */
import { useState } from 'react'
import { CloudOff, PackageOpen } from 'lucide-react'
import type { SharedProject } from '@shared/together'
import { decideHeld, syncNow } from '../../features/together/api'
import { syncTrouble } from '../../features/together/sync'
import { cx } from '../ui/cx'

const BUTTON = 'tg-raise no-drag inline-flex h-[28px] shrink-0 items-center justify-center rounded-[8px] px-[11px] text-[12.5px] transition-[background-color,opacity] duration-150 disabled:opacity-55'
const SOLID = 'bg-action font-medium text-action-ink enabled:hover:bg-action-hi'
const PLAIN = 'border border-line2 bg-btn text-fg'

export function SyncNotice({ project: p, compact, className }: { project: SharedProject; compact?: boolean; className?: string }) {
  const trouble = syncTrouble(p)
  const [busy, setBusy] = useState(false)
  if (!trouble) return null
  const run = (job: Promise<void>) => {
    setBusy(true)
    void job.finally(() => setBusy(false))
  }
  const Icon = trouble.kind === 'held' ? PackageOpen : CloudOff
  return (
    <div
      role="status"
      className={cx('tg-well flex gap-[10px] rounded-[10px] border bg-ink/[0.03]', trouble.tone === 'bad' ? 'border-err/35' : 'border-amber/40', compact ? 'flex-col p-[10px]' : 'flex-wrap items-center px-[12px] py-[10px]', className)}
      data-sync-notice={trouble.kind}
      data-sync-notice-tone={trouble.tone}
    >
      <div className={cx('flex min-w-0 gap-[9px]', !compact && 'flex-1 basis-[320px]')}>
        <Icon size={16} strokeWidth={1.5} className={cx('mt-[1px] shrink-0', trouble.tone === 'bad' ? 'text-err' : 'text-amber')} aria-hidden />
        <p className="min-w-0 text-[12.5px] leading-[18px] text-fg2" data-sync-notice-text>
          {trouble.text}
        </p>
      </div>
      <div className={cx('flex shrink-0 gap-[6px]', compact && 'pl-[25px]')}>
        {trouble.kind === 'held' && trouble.keep && (
          // Keeping them here is the safe answer: it is the solid button when they are already in the way of a send.
          <button type="button" disabled={busy} onClick={() => run(decideHeld(p.workspace, false))} className={cx(BUTTON, trouble.tone === 'bad' ? SOLID : PLAIN)} data-held-keep>
            {trouble.keep}
          </button>
        )}
        {trouble.kind === 'held' && trouble.share && (
          <button type="button" disabled={busy} onClick={() => run(decideHeld(p.workspace, true))} className={cx(BUTTON, trouble.tone === 'bad' ? PLAIN : SOLID)} data-held-share>
            {trouble.share}
          </button>
        )}
        {trouble.kind === 'stuck' && (
          <button type="button" disabled={busy || p.sync.state === 'syncing'} onClick={() => run(syncNow(p.workspace))} className={cx(BUTTON, SOLID)} data-sync-retry>
            {trouble.retry}
          </button>
        )}
      </div>
    </div>
  )
}
