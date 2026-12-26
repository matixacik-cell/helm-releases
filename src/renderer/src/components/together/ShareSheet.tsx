/**
 * "Work together…" (a workspace's right-click / "..." menu): the share code for this
 * project, Copy, and the two things the friend needs (the code, and access to the repo).
 * Opens at once; the code fills in a moment later (git asks are local, ~50 ms).
 */
import { shareLink } from '@shared/together-code'
import { useEffect, useRef, useState } from 'react'
import { Check, Copy, ExternalLink, MessageSquareShare } from 'lucide-react'
import { NO_GIT_MESSAGE, inviteMessage, type SharedProject, type ShareResult } from '@shared/together'
import { useController } from '../../state/controller'
import { Button } from '../settings/ui'
import { cx } from '../ui/cx'
import { closeTogetherSheet, githubAccessUrl, togetherApi, useSharedProjects } from './store'
import { Sheet } from './Sheet'
import { NoGitActions } from './NoGit'
import { PEOPLE_ONLY_WORDS } from '../../features/together/sync'

const plain = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err))

/** The line about access: Helm adds them, or it does not (expired, or not GitHub). */
function addsWords(access: string | null, shared: SharedProject | undefined): string {
  if (!access || !shared) return 'Your friend needs access to the repo.'
  if ((shared.addsUntil ?? 0) > Date.now()) return 'Tinihero adds your friend on GitHub when they enter the code, for the next 24 hours.'
  return shared.addsUntil === undefined ? 'Your friend needs access to the repo.' : 'This code stopped adding new people. Press New code on the Together page for a fresh one.'
}

export function ShareSheet({ workspace }: { workspace: string }) {
  const ctl = useController()
  const project = ctl.state.projects.find((p) => p.path === workspace)
  const shared = useSharedProjects().find((p) => p.workspace === workspace)
  const [result, setResult] = useState<ShareResult | null>(shared?.short ? { code: shared.short, link: shareLink(shared.code) } : null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [retry, setRetry] = useState(0)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const copyRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const api = togetherApi()
    if (!api) {
      setError('Work together is not available here.')
      return
    }
    let live = true
    setError(null)
    api.share({ workspace }).then(
      (r) => {
        if (!live) return
        setResult(r)
        requestAnimationFrame(() => copyRef.current?.focus())
      },
      (err: unknown) => live && setError(plain(err))
    )
    return () => {
      live = false
    }
  }, [workspace, retry])
  useEffect(() => () => clearTimeout(copiedTimer.current), [])

  const copy = () => {
    if (!result) return
    void ctl.host.copyText?.(result.code)
    setCopied(true)
    clearTimeout(copiedTimer.current)
    copiedTimer.current = setTimeout(() => setCopied(false), 1800)
  }
  const copyInvite = () => {
    if (!result) return
    void ctl.host.copyText?.(inviteMessage(result.code, result.link))
    ctl.showToast('Invite copied')
  }
  const stop = () => {
    const api = togetherApi()
    closeTogetherSheet()
    void api
      ?.leave({ workspace })
      .then(() => ctl.showToast(`Stopped working together on ${project?.name ?? 'this project'}. Your files stay.`))
      .catch((err: unknown) => ctl.showToast(plain(err)))
  }

  const access = githubAccessUrl(shared?.repo ?? null)
  // Helm adds friends itself only for a GitHub repo this Helm shared, while the code is fresh.
  const helmAdds = !!access && !!shared && (shared.addsUntil ?? 0) > Date.now()
  const note = shared && (shared.sync.state === 'error' || shared.sync.state === 'offline') ? shared.sync.message : undefined

  return (
    <Sheet label="Work together" title="Work together" subtitle={project?.name ?? workspace} onClose={closeTogetherSheet} data={{ 'data-share-sheet': workspace }}>
      {error ? (
        <>
          <p className="mt-[16px] rounded-[10px] border border-line2 bg-app px-[12px] py-[10px] text-[13px] leading-[19px] text-fg2" data-share-error>
            {error}
          </p>
          {error === NO_GIT_MESSAGE && <NoGitActions onRetry={() => setRetry((n) => n + 1)} />}
        </>
      ) : (
        <>
          <div className="mt-[16px] rounded-[12px] border border-line2 bg-app px-[14px] py-[14px] text-center">
            <div data-share-code={result?.code ?? ''} aria-label="Share code" className={cx('font-mono text-[28px] leading-[36px] tracking-[0.04em] select-all', result ? 'text-fg' : 'text-fg4')} data-share-big>
              {result ? result.code : 'Making a code…'}
            </div>
          </div>
          <div className="mt-[12px] flex items-center gap-[8px]">
            <Button ref={copyRef} tone="primary" onClick={copy} disabled={!result} data-share-copy aria-live="polite">
              {copied ? (
                <>
                  <Check size={14} strokeWidth={2} className="together-pop" /> Copied
                </>
              ) : (
                <>
                  <Copy size={14} strokeWidth={1.8} /> Copy code
                </>
              )}
            </Button>
            <Button onClick={copyInvite} disabled={!result} data-share-invite>
              <MessageSquareShare size={14} strokeWidth={1.8} /> Copy invite message
            </Button>
          </div>
          <ol className="mt-[12px] space-y-[3px] text-[12.5px] leading-[18px] text-fg3" data-share-steps>
            <li>1. Copy</li>
            <li>2. Send it to your friend (Discord, iMessage)</li>
            <li>3. They click Join with a code and paste it</li>
          </ol>
          {result?.signIn && (
            <p className="mt-[12px] rounded-[10px] border border-line2 bg-app px-[12px] py-[9px] text-[12.5px] leading-[18px] text-fg2" data-share-signin>
              A GitHub sign-in window will open. Sign in with the account that owns this repo.
            </p>
          )}
          <ul className="mt-[16px] space-y-[8px] text-[13px] leading-[19px] text-fg2">
            {shared?.peopleOnly ? (
              <li data-share-people-only>{PEOPLE_ONLY_WORDS}</li>
            ) : (
            <li className="flex flex-wrap items-center gap-x-[8px] gap-y-[4px]" data-share-access>
              <span>{addsWords(access, shared)}</span>
              {!helmAdds && access && (
                <button
                  type="button"
                  onClick={() => void ctl.host.openExternal?.(access).catch(() => undefined)}
                  className="inline-flex items-center gap-[4px] rounded-[6px] text-[13px] text-fg underline decoration-line3 underline-offset-[3px] hover:decoration-fg3"
                  data-share-github
                >
                  Add them on GitHub <ExternalLink size={12} strokeWidth={1.8} />
                </button>
              )}
            </li>
            )}
          </ul>
          {note && (
            <p className="mt-[12px] text-[12px] leading-[17px] text-fg4" data-share-note>
              {note}
            </p>
          )}
        </>
      )}
      <div className="mt-[20px] flex items-center justify-between gap-[8px]">
        {shared ? (
          <Button tone="ghost" onClick={stop} className="text-fg3 hover:text-red" data-share-stop>
            Stop working together
          </Button>
        ) : (
          <span />
        )}
        <Button onClick={closeTogetherSheet} data-share-done>
          Done
        </Button>
      </div>
    </Sheet>
  )
}
