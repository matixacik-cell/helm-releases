/**
 * The auto-update popup: a small card at the
 * bottom of the sidebar. While an update downloads in the background it shows
 * real progress (percent + MB); "Restart to update" appears only once the
 * download is complete AND passed Helm's signature check. "Restart to update"
 * quits, swaps in the new version and reopens; "Later" hides it until the next
 * start, and closing Helm installs it silently. A real failure shows here too:
 * one plain sentence, "Try again", and the release page on GitHub.
 */
import { useEffect, useState } from 'react'
import { ArrowDownToLine, TriangleAlert, X } from 'lucide-react'
import type { UpdateState } from '@shared/ipc'
import { updateFailureSentence, updateFailureShowsCard } from '@shared/update-failure'
import { cx } from './ui/cx'

/** Screenshot scenarios set this instead of a real download. */
let demo: UpdateState | null = null
const demoListeners = new Set<(s: UpdateState) => void>()
export function setUpdateDemo(state: UpdateState): void {
  demo = state
  demoListeners.forEach((l) => l(state))
}

export function useUpdateState(): UpdateState {
  const [state, setState] = useState<UpdateState>(demo ?? { state: 'idle' })
  useEffect(() => {
    demoListeners.add(setState)
    const api = window.helm?.update
    let off = () => {}
    if (api) {
      off = api.onState((s) => setState((cur) => (demo ? cur : s)))
      api
        .get()
        .then((s) => setState((cur) => (demo ? cur : s)))
        .catch(() => undefined)
    }
    return () => {
      demoListeners.delete(setState)
      off()
    }
  }, [])
  return state
}

export function UpdateToast({ width }: { width: number }) {
  const update = useUpdateState()
  const [hiddenFor, setHiddenFor] = useState<string | null>(null)
  const [restarting, setRestarting] = useState(false)
  const failed = update.state === 'error' && updateFailureShowsCard(update.failure)
  const failureKey = `${update.failure}:${update.version ?? ''}`
  if (failed && hiddenFor !== failureKey) return <UpdateFailed update={update} width={width} onHide={() => setHiddenFor(failureKey)} />
  if (update.state === 'downloading' && hiddenFor !== `dl:${update.version ?? ''}`) {
    return <UpdateDownloading update={update} width={width} onHide={() => setHiddenFor(`dl:${update.version ?? ''}`)} />
  }
  const show = update.state === 'ready' && !!update.version && hiddenFor !== update.version
  if (!show) return null
  return (
    <div
      role="status"
      aria-label="Update ready"
      data-update="ready"
      className="card-enter fixed bottom-[58px] left-[10px] z-[70]"
      style={{ width: Math.max(220, width - 20) }}
    >
      <div className="rounded-[10px] border border-line3 bg-pop p-[12px]">
        <div className="flex items-start gap-[10px]">
          <div className="mt-[1px] flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] bg-ink/[0.07] text-fg2">
            <ArrowDownToLine size={15} strokeWidth={1.6} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] leading-[18px] font-medium text-fg">Tinihero {update.version} is ready</div>
            <div className="mt-[1px] text-[12.5px] leading-[17px] text-fg3">Restart now, or it installs when you close Tinihero.</div>
          </div>
        </div>
        <div className="mt-[10px] flex items-center justify-end gap-[6px]">
          <button
            type="button"
            onClick={() => setHiddenFor(update.version ?? null)}
            className="h-[28px] rounded-[7px] px-[10px] text-[12.5px] text-fg2 hover:text-fg"
          >
            Later
          </button>
          <button
            type="button"
            disabled={restarting || !!update.waiting}
            onClick={() => {
              setRestarting(true)
              void window.helm?.update?.install().catch(() => setRestarting(false))
            }}
            className={cx(
              'h-[28px] rounded-[7px] px-[11px] text-[12.5px] font-medium',
              'bg-action text-action-ink hover:bg-action-hi active:bg-press disabled:opacity-70'
            )}
          >
            {update.waiting ? 'Waiting for your task…' : restarting ? 'Restarting…' : 'Restart to update'}
          </button>
        </div>
      </div>
    </div>
  )
}

function UpdateFailed({ update, width, onHide }: { update: UpdateState; width: number; onHide: () => void }) {
  const [trying, setTrying] = useState(false)
  return (
    <div role="status" aria-label="Update failed" data-update="error" className="card-enter fixed bottom-[58px] left-[10px] z-[70]" style={{ width: Math.max(220, width - 20) }}>
      <div className="rounded-[10px] border border-line3 bg-pop p-[12px]">
        <div className="flex items-start gap-[10px]">
          <div className="mt-[1px] flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] bg-ink/[0.07] text-fg2">
            <TriangleAlert size={15} strokeWidth={1.6} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] leading-[18px] font-medium text-fg">{updateFailureSentence(update.failure)}</div>
            {update.logPath && (
              <button type="button" onClick={() => void window.helm?.update?.revealLog()} title={update.logPath} className="mt-[2px] block text-left text-[11.5px] leading-[15px] text-fg3 underline-offset-2 hover:text-fg2 hover:underline">
                Details in update.log
              </button>
            )}
          </div>
          <CloseButton onClick={onHide} />
        </div>
        <div className="mt-[10px] grid gap-[4px] whitespace-nowrap">
          <button
            type="button"
            disabled={trying}
            onClick={() => {
              setTrying(true)
              void (window.helm?.update?.check() ?? Promise.resolve()).catch(() => undefined).finally(() => setTrying(false))
            }}
            className="h-[28px] rounded-[7px] bg-action px-[11px] text-[12.5px] font-medium text-action-ink hover:bg-action-hi active:bg-press disabled:opacity-70"
          >
            {trying ? 'Trying…' : 'Try again'}
          </button>
          <button
            type="button"
            onClick={() => void window.helm?.update?.openDownload()}
            className="h-[28px] rounded-[7px] px-[10px] text-[12.5px] text-fg2 hover:text-fg"
          >
            Download from GitHub
          </button>
        </div>
      </div>
    </div>
  )
}

/** "71" / "168 MB": whole megabytes, so the line fits a narrow sidebar. */
function mb(bytes: number | undefined): string {
  return `${Math.round((bytes ?? 0) / 1_000_000)} MB`
}

/** While it downloads: real progress, so nobody wonders whether anything is happening. */
function UpdateDownloading({ update, width, onHide }: { update: UpdateState; width: number; onHide: () => void }) {
  const total = update.total ?? 0
  const pct = total > 0 ? Math.min(100, Math.floor(((update.received ?? 0) / total) * 100)) : 0
  return (
    <div role="status" aria-label="Downloading update" data-update="downloading" className="card-enter fixed bottom-[58px] left-[10px] z-[70]" style={{ width: Math.max(220, width - 20) }}>
      <div className="rounded-[10px] border border-line3 bg-pop p-[12px]">
        <div className="flex items-start gap-[10px]">
          <div className="mt-[1px] flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] bg-ink/[0.07] text-fg2">
            <ArrowDownToLine size={15} strokeWidth={1.6} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] leading-[18px] font-medium text-fg">Downloading {update.version}</div>
            <div className="mt-[1px] text-[12.5px] leading-[17px] whitespace-nowrap text-fg3 tabular-nums" data-update-progress={pct}>
              {update.verifying ? 'Checking it is from Tinihero…' : total > 0 ? `${pct}% · ${mb(update.received).replace(' MB', '')} of ${mb(total)}` : 'Starting…'}
            </div>
          </div>
          <CloseButton onClick={onHide} />
        </div>
        <div className="mt-[10px] h-[4px] overflow-hidden rounded-[2px] bg-ink/[0.08]" aria-hidden>
          <div className="h-full rounded-[2px] bg-action transition-[width] duration-200" style={{ width: `${update.verifying ? 100 : pct}%` }} />
        </div>
      </div>
    </div>
  )
}

function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Hide"
      title="Hide"
      onClick={onClick}
      className="-mt-[3px] -mr-[4px] flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] text-fg3 hover:text-fg"
    >
      <X size={13} strokeWidth={1.8} />
    </button>
  )
}
