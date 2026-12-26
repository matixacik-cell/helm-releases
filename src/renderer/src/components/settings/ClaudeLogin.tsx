/** "Log in with Claude": one button, in Settings > Subscriptions. The welcome shows the same login in its own row (lib/use-login). */
import { useState, type ReactNode } from 'react'
import { isWin } from '../../lib/platform'
import { useLogin } from '../../lib/use-login'
import { useController } from '../../state/controller'
import { ExtLink, GIT_WINDOWS_URL, claudeLine } from './ProviderSettings'
import { Button, Row, StatusText, TextField } from './ui'

export function ClaudeLoginRow({ id, label, card }: { id: string; label: ReactNode; card?: boolean }) {
  const ctl = useController()
  const { brains, host } = ctl
  const { busy, progress, error, login, cancel, sendCode: pass } = useLogin('claude')
  const [code, setCode] = useState('')
  const sendCode = () => {
    const value = code.trim()
    if (!value) return
    setCode('')
    pass(value)
  }

  const line = claudeLine(brains)
  const needsGit = isWin() && !!brains && !brains.gitBash
  const text = busy ? (progress?.text ?? 'Starting…') : (error ?? line.text)
  return (
    <Row
      id={id}
      label={label}
      card={!!card}
      hint={
        <>
          <StatusText card={!!card} ok={busy ? null : error ? false : line.ok}>{text}</StatusText>
          {!busy && needsGit && <div className="mt-[4px]"><ExtLink url={GIT_WINDOWS_URL}>Get Git for Windows</ExtLink></div>}
          {busy && progress?.url && <div className="mt-[4px]"><ExtLink url={progress.url}>Open the login page</ExtLink></div>}
          {busy && progress?.code && (
            <form className="mt-[8px] flex flex-wrap items-center gap-[8px]" data-login-code onSubmit={(e) => { e.preventDefault(); sendCode() }}>
              <TextField aria-label="Code from Claude’s page" placeholder="If the page shows a code, paste it here" value={code} autoComplete="off" spellCheck={false} onChange={(e) => setCode(e.target.value)} className="w-[270px]" />
              {code.trim() && <Button type="submit">Continue</Button>}
            </form>
          )}
        </>
      }
    >
      {busy ? (
        <Button tone="ghost" onClick={() => cancel()}>Cancel</Button>
      ) : needsGit ? (
        <Button onClick={() => void ctl.refreshBrains(true)}>Check again</Button>
      ) : line.ok !== true && brains ? (
        <Button tone="primary" onClick={() => void login()} disabled={!host.connectSubscription}>Log in with Claude</Button>
      ) : null}
    </Row>
  )
}
