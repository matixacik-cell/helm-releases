/**
 * "Join with a code" (/join, or a helm://join/... link): paste the code a friend sent.
 * The code is read right here as you paste it (no network): the project's name, whose it
 * is and the branch show at once, and a typo is caught before anything downloads.
 * Join clones it (if needed) into Helm/Projects, adds it as a workspace and opens a task there.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, FolderGit2 } from 'lucide-react'
import { readCode, repoName, tryDecodeShareCode } from '@shared/together-code'
import { GITHUB_SIGNUP_URL, GITHUB_SIGN_IN_NEEDED, JOIN_CANCELLED, NEED_GITHUB_NAME, NO_GIT_MESSAGE, OLDER_CODE_MESSAGE, asksGithubName, type JoinStep } from '@shared/together'
import { useController } from '../../state/controller'
import { Button } from '../settings/ui'
import { cx } from '../ui/cx'
import { closeTogetherSheet, ensureWorkspace, repoLabel, togetherApi } from './store'
import { Sheet } from './Sheet'
import { NoGitActions } from './NoGit'
import { Shimmer } from '../ui/Shimmer'

const plain = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err))

/** /Users/you/Helm -> ~/Helm (C:\Users\you\Helm -> ~\Helm). */
const tilde = (p: string) => p.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/, '~')

export function JoinSheet({ code: initial }: { code: string }) {
  const ctl = useController()
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [home, setHome] = useState<string | null>(null)
  const input = useRef<HTMLTextAreaElement | null>(null)
  const decoded = useMemo(() => tryDecodeShareCode(text), [text])
  const [signIn, setSignIn] = useState(false)
  // A long wait with no words looks frozen: say what it may be waiting for.
  const [slow, setSlow] = useState(false)
  // What the Join is waiting for (asking the owner, the invite on GitHub).
  const [step, setStep] = useState<JoinStep | null>(null)
  const [askName, setAskName] = useState(false)
  const [githubUser, setGithubUser] = useState('')
  const running = useRef(false)
  const read = useMemo(() => readCode(text), [text])
  const short = read.kind === 'short' ? read.code : null

  useEffect(() => {
    requestAnimationFrame(() => {
      input.current?.focus()
      if (initial) input.current?.select()
    })
    let live = true
    void ctl.host
      .systemInfo?.()
      .then((s) => live && setHome(s.helmHome))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [ctl.host, initial])

  const repo = decoded.ok && !decoded.decoded.info.older ? decoded.decoded.info.repo : null
  useEffect(() => {
    let live = true
    setSignIn(false)
    if (repo) void togetherApi()?.signInNeeded({ repo }).then((v) => live && setSignIn(v), () => undefined)
    return () => {
      live = false
    }
  }, [repo])
  useEffect(() => togetherApi()?.onJoinStep?.(setStep), [])
  // Closing the sheet stops a Join that is only waiting for the invite.
  useEffect(() => () => void (running.current && togetherApi()?.cancelJoin?.()), [])
  useEffect(() => {
    setSlow(false)
    if (!busy) return
    const t = setTimeout(() => setSlow(true), 5_000)
    return () => clearTimeout(t)
  }, [busy])

  const older = decoded.ok && !!decoded.decoded.info.older
  const info = decoded.ok && !older ? decoded.decoded.info : null
  const label = info ? repoLabel(info.repo) : null
  const folderName = info ? repoName(info.repo) : ''
  const sep = home?.includes('\\') ? '\\' : '/'
  const destination = home ? `${tilde(home)}${sep}Projects${sep}${folderName}` : null
  // Say what is wrong only once it looks like a whole code (not while the user is still typing it).
  const problem = error || (older ? OLDER_CODE_MESSAGE : read.kind === 'bad' && read.whole ? read.message : '')

  const join = () => {
    const api = togetherApi()
    if ((!info && !short) || busy || !api) return
    setBusy(true)
    setError('')
    setStep(null)
    running.current = true
    api.join({ code: short ?? (decoded.ok ? decoded.decoded.code : ''), ...(githubUser.trim() ? { githubUser: githubUser.trim() } : {}) }).then(
      (p) => {
        running.current = false
        const id = ensureWorkspace(ctl.state.projects, ctl.dispatch, p.workspace)
        closeTogetherSheet()
        ctl.setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
        ctl.dispatch({ type: 'task/new', projectId: id })
        ctl.showToast(`Joined ${label?.name ?? 'the project'}. Tinihero keeps it in sync while you both work.`)
      },
      (err: unknown) => {
        running.current = false
        const message = plain(err)
        setBusy(false)
        setStep(null)
        if (message === JOIN_CANCELLED) return
        setError(message)
        if (asksGithubName(message)) setAskName(true)
      }
    )
  }

  return (
    <Sheet label="Join with a code" title="Join a friend’s project" subtitle="Paste the code they sent you" onClose={closeTogetherSheet} data={{ 'data-join-sheet': '' }}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          join()
        }}
      >
        <textarea
          ref={input}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setError('')
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              join()
            }
          }}
          rows={3}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="characters"
          aria-label="Share code"
          placeholder="HELM-…"
          disabled={busy}
          className="mt-[16px] block w-full resize-none rounded-[10px] border border-line2 bg-app px-[12px] py-[9px] font-mono text-[13px] leading-[21px] tracking-[0.03em] text-fg own-hover placeholder:text-fg4 hover:border-line3 focus:border-focus disabled:opacity-60"
        />

        <div className="mt-[10px] min-h-[54px]">
          {info && label ? (
            <div className="fade-in flex items-center gap-[10px] rounded-[10px] border border-line2 px-[12px] py-[9px]" data-join-preview={label.name}>
              <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[8px] bg-ink/[0.06] text-fg2">
                <FolderGit2 size={16} strokeWidth={1.6} />
              </span>
              <div className="min-w-0">
                <div className="truncate text-[13.5px] leading-[19px] font-medium text-fg">{label.name}</div>
                <div className="truncate text-[12px] leading-[17px] text-fg3">
                  {label.owner ? `${label.owner}’s project, ` : ''}branch {info.branch}
                  {destination ? `. Goes to ${destination}` : ''}
                </div>
              </div>
            </div>
          ) : short && !problem ? (
            <div className="fade-in flex items-center gap-[10px] rounded-[10px] border border-line2 px-[12px] py-[9px]" data-join-short={short}>
              <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[8px] bg-ink/[0.06] text-fg2">
                <FolderGit2 size={16} strokeWidth={1.6} />
              </span>
              <div className="min-w-0 text-[12.5px] leading-[18px] text-fg2">That code looks right. Tinihero asks your friend’s Tinihero for the project when you press Join.</div>
            </div>
          ) : problem ? (
            <p className="pt-[4px] text-[12.5px] leading-[18px] text-err" data-join-error>
              {problem}
            </p>
          ) : (
            <p className="pt-[4px] text-[12.5px] leading-[18px] text-fg4">Tinihero downloads the project and keeps it in sync with theirs while you both work. If you are new to it, Tinihero adds you on GitHub.</p>
          )}
          {info && problem && (
            <p className="mt-[8px] text-[12.5px] leading-[18px] text-err" data-join-error>
              {problem}
            </p>
          )}
          {signIn && !busy && !problem && (
            <p className="mt-[8px] text-[12.5px] leading-[18px] text-fg2" data-join-signin>
              A GitHub sign-in window will open. Sign in with your GitHub account.
            </p>
          )}
          {error === NO_GIT_MESSAGE && <NoGitActions onRetry={join} busy={busy} />}
          {askName && (
            <label className="mt-[10px] block" data-join-github-name>
              <span className="block text-[12.5px] leading-[18px] text-fg2">Your GitHub username</span>
              <input
                value={githubUser}
                onChange={(e) => {
                  setGithubUser(e.target.value)
                  setError('')
                }}
                disabled={busy}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="your-name"
                className="mt-[5px] block h-[32px] w-full rounded-[9px] border border-line2 bg-app px-[10px] text-[13px] text-fg own-hover placeholder:text-fg4 hover:border-line3 focus:border-focus disabled:opacity-60"
              />
            </label>
          )}
          {(error === NEED_GITHUB_NAME || error === GITHUB_SIGN_IN_NEEDED || (askName && !busy)) && (
            <button
              type="button"
              onClick={() => void ctl.host.openExternal?.(GITHUB_SIGNUP_URL).catch(() => undefined)}
              className="mt-[8px] inline-flex items-center gap-[4px] rounded-[6px] text-[12.5px] leading-[18px] text-fg3 underline decoration-line3 underline-offset-[3px] hover:text-fg hover:decoration-fg3"
              data-join-signup
            >
              No GitHub account yet? Make one for free <ExternalLink size={12} strokeWidth={1.8} />
            </button>
          )}
          {busy && (
            <p className="mt-[8px] text-[12.5px] leading-[18px] text-fg3" data-join-busy {...(step ? { 'data-join-step': step.line } : {})}>
              <Shimmer text={step?.line ?? (short && !slow ? 'Asking your friend’s Tinihero for the project…' : signIn ? 'Waiting for your GitHub sign-in. Finish it in your browser, then Tinihero downloads the project.' : slow ? 'Still working. If a GitHub sign-in window opened, finish it in your browser.' : `Downloading ${label?.name ?? 'the project'}. Big projects take a minute.`)} />
            </p>
          )}
          {busy && step?.url && (
            <button
              type="button"
              onClick={() => void ctl.host.openExternal?.(step.url!).catch(() => undefined)}
              className="mt-[6px] inline-flex items-center gap-[4px] rounded-[6px] text-[12.5px] leading-[18px] text-fg2 underline decoration-line3 underline-offset-[3px] hover:text-fg hover:decoration-fg3"
              data-join-invite-page
            >
              Open the GitHub page again <ExternalLink size={12} strokeWidth={1.8} />
            </button>
          )}
        </div>

        <div className="mt-[16px] flex justify-end gap-[8px]">
          <Button tone="ghost" onClick={closeTogetherSheet}>
            Cancel
          </Button>
          <Button tone="primary" type="submit" disabled={(!info && !short) || busy} className={cx(busy && 'opacity-70')} data-join-confirm>
            {busy ? (step ? 'Waiting…' : 'Downloading…') : label ? `Join ${label.name}` : 'Join'}
          </Button>
        </div>
      </form>
    </Sheet>
  )
}
