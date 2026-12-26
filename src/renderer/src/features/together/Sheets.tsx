/** The Together page's workspace picker for "Share a project" (a flat sheet like the Sites page's). */
import { useEffect, useState, type ReactNode } from 'react'
import { GITHUB_NEW_URL, type GithubStatus } from '@shared/together'
import { X } from 'lucide-react'
import { useController } from '../../state/controller'
import { IconButton } from '../../components/ui/IconButton'
import { WorkspaceGlyph } from '../../components/WorkspaceIcon'
import { FolderDropFace, useFolderChooser } from '../../components/FolderDrop'
import { Button } from '../../components/settings/ui'
import { Shimmer } from '../../components/ui/Shimmer'
import { cx } from '../../components/ui/cx'
import { ensureWorkspace, openShareSheet } from '../../components/together/store'
import { cleanError, togetherApi, useTogether } from './api'
import { needsGithub, readinessLine } from './page-model'

function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [onClose])
  return (
    <div className="fade-in fixed inset-0 z-[70] flex items-center justify-center bg-shade/[0.38] p-[24px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label={label} className="pop-in flex max-h-full w-full max-w-[460px] flex-col overflow-hidden rounded-[14px] border border-line3 bg-pop" data-together-sheet={label}>
        <header className="flex shrink-0 items-center gap-[10px] border-b border-line2 py-[10px] pr-[10px] pl-[18px]">
          <h2 className="min-w-0 flex-1 truncate text-[14px] font-medium text-fg">{label}</h2>
          <IconButton label="Close" size="sm" onClick={onClose}>
            <X size={15} strokeWidth={1.5} />
          </IconButton>
        </header>
        <div className="min-h-0 overflow-y-auto p-[18px]">{children}</div>
      </div>
    </div>
  )
}

type Step = { kind: 'pick' } | { kind: 'github'; path: string; status: GithubStatus }

/**
 * "Share a project", one flow from nothing to a code: pick a project or drop in a new folder, make
 * it a private GitHub repo if it is not on GitHub, then Work together's Share sheet shows the code.
 */
export function PickShareSheet({ onClose, start }: { onClose: () => void; start?: string }) {
  const ctl = useController()
  const t = useTogether()
  const [step, setStep] = useState<Step>({ kind: 'pick' })
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const shared = new Set(t.projects.map((p) => p.workspace))
  const projects = ctl.state.projects

  const go = async (path: string) => {
    const api = togetherApi()
    if (!api) return
    setMessage(null)
    ensureWorkspace(ctl.state.projects, ctl.dispatch, path)
    const [ready] = await api.readiness({ workspaces: [path] }).catch(() => [undefined])
    if (!ready || ready.problem === null) {
      onClose()
      openShareSheet(path)
      return
    }
    if (needsGithub(ready)) {
      setStep({ kind: 'github', path, status: await api.githubStatus().catch(() => 'no-gh' as const) })
      return
    }
    const line = readinessLine(ready)
    setMessage([line.text, line.detail].filter(Boolean).join('. '))
  }
  useEffect(() => {
    if (start) void go(start)
    // Only when the sheet opens for one project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const { over, browse, drag } = useFolderChooser((p) => void go(p), setMessage)

  const publish = async (path: string) => {
    const api = togetherApi()
    if (!api) return
    setMessage(null)
    setBusy('Getting your folder ready')
    const off = api.onPublishStep((e) => e.workspace === path && setBusy(e.step))
    try {
      await api.publishGithub({ workspace: path })
      onClose()
      openShareSheet(path)
    } catch (e) {
      setBusy(null)
      setMessage(cleanError(e))
    } finally {
      off()
    }
  }

  if (step.kind === 'github') {
    const name = projects.find((p) => p.path === step.path)?.name ?? step.path.split(/[\\/]/).pop()
    return (
      <Sheet label="Put it on GitHub" onClose={onClose}>
        <div data-share-github-step={step.status}>
          <p className="text-[13px] leading-[20px] text-fg2">
            <span className="text-fg">{name}</span> needs a home on GitHub so your friend can download it. It stays private until you add them.
          </p>
          {step.status === 'ready' ? (
            <>
              {busy ? (
                <p className="mt-[14px] text-[12.5px] leading-[18px] text-fg3" data-publish-busy>
                  <Shimmer text={busy} />
                </p>
              ) : (
                <div className="mt-[14px] flex justify-end">
                  <Button tone="primary" onClick={() => void publish(step.path)} data-publish-github>
                    Put it on GitHub (private)
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="mt-[10px] text-[12.5px] leading-[18px] text-fg3" data-publish-manual>
                Tinihero does this with GitHub's own command-line tool (gh), and it is {step.status === 'no-gh' ? 'not installed here' : 'not signed in'}. You can make the repo yourself instead and push this folder to it.
              </p>
              <div className="mt-[14px] flex justify-end gap-[8px]">
                <Button onClick={() => void ctl.host.openExternal?.(GITHUB_NEW_URL).catch(() => undefined)} data-open-github>
                  Open GitHub
                </Button>
                <Button tone="primary" onClick={() => void go(step.path)} data-check-github>
                  I've done it, check again
                </Button>
              </div>
            </>
          )}
          {message && <p className="mt-[10px] text-[12.5px] leading-[18px] text-err">{message}</p>}
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet label="Share a project" onClose={onClose}>
      <p className="text-[13px] leading-[20px] text-fg3">{projects.length ? 'Which project? Tinihero makes a code you send to your friend.' : 'Add the folder you want to share. Tinihero makes a code you send to your friend.'}</p>
      {projects.length > 0 && (
        <div className="mt-[12px] flex flex-col gap-[4px]" data-share-pick>
          {projects.map((p) => {
            const known = t.readiness[p.path]
            const ready = readinessLine(known)
            const blocked = !!known && !ready.canShare && !needsGithub(known)
            return (
              <button
                key={p.id}
                type="button"
                disabled={blocked}
                title={blocked ? ready.detail : undefined}
                onClick={() => void go(p.path)}
                data-share-workspace={p.name}
                className="flex h-[42px] min-w-0 items-center gap-[10px] rounded-[10px] px-[10px] text-left disabled:opacity-55"
              >
                <WorkspaceGlyph project={p} />
                <span className="min-w-0 flex-1 truncate text-[13.5px] text-fg">{p.name}</span>
                {shared.has(p.path) && <span className="shrink-0 text-[12px] text-fg4">Shared</span>}
                {blocked && <span className="shrink-0 text-[12px] text-fg4">{ready.text}</span>}
              </button>
            )
          })}
        </div>
      )}
      <div
        {...drag}
        onClick={() => void browse()}
        data-share-drop
        data-over={over || undefined}
        className={cx('sidebar-hover-row mt-[12px] cursor-pointer rounded-[12px] border bg-app transition-[background-color,border-color] duration-150', projects.length ? 'h-[132px]' : 'h-[168px]', over ? 'border-solid border-action bg-action/[0.08]' : 'border-dashed border-focus')}
      >
        <FolderDropFace over={over} label={projects.length ? 'Or drop another folder here' : 'Drop a project folder here'} />
      </div>
      {message && <p className="mt-[8px] text-[12.5px] leading-[18px] text-err">{message}</p>}
    </Sheet>
  )
}
