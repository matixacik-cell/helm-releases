import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { AppWindow, Globe, X } from 'lucide-react'
import type { LoginBoxApi, LoginBoxView } from '@shared/logins'
import { isWin } from '../lib/platform'
import { Button, TextField } from '../components/settings/ui'

/** Helm's own sign-in box (window: src/main/logins/box.ts), in the look of Settings > Logins. */
export function LoginBox({ view, api }: { view: LoginBoxView; api: LoginBoxApi }) {
  const [username, setUsername] = useState(view.username)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const card = useRef<HTMLFormElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const Icon = view.kind === 'site' ? Globe : AppWindow
  // The window is as tall as the form, also when an error or a font makes it grow.
  useLayoutEffect(() => {
    const form = card.current!
    const fit = () => api.size(form.getBoundingClientRect().height)
    const watch = new ResizeObserver(fit)
    watch.observe(form)
    fit()
    return () => watch.disconnect()
  }, [api])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') api.close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [api])

  async function save() {
    const field = password.current
    if (!field || busy) return
    setBusy(true)
    // It leaves the page in one call and is never kept in its state.
    const sent = api.save(username, field.value)
    field.value = ''
    const result = await sent.catch(() => ({ error: 'Tinihero couldn’t save this login. Try again.' }))
    if (!result.error) return
    setBusy(false)
    setError(result.error)
    field.focus()
  }

  return <form ref={card} autoComplete="off" className="bg-pop p-[18px] text-[13px] text-fg2"
    onSubmit={e => { e.preventDefault(); void save() }}>
    <div className="flex items-start justify-between gap-[12px]" style={{ WebkitAppRegion: 'drag' } as CSSProperties}>
      <h1 className="min-w-0 text-[15px] leading-[21px] font-medium break-words text-fg">{view.rejected ? 'New password' : 'Sign in'}</h1>
      <button type="button" aria-label="Close" onClick={() => api.close()} style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
        className="rounded-[6px] p-[5px] text-fg3 hover:text-fg"><X size={15} strokeWidth={1.6} /></button>
    </div>
    <div className="mt-[14px] flex flex-col gap-3">
      {view.resembles && <p role="alert" className="text-red">This isn’t {view.resembles}. Check the address before you type a password.</p>}
      {view.rejected && <p>The page didn’t take the saved one.</p>}
      <div className="flex min-w-0 items-center gap-[8px] text-fg"><Icon size={15} strokeWidth={1.5} className="shrink-0 text-fg3" />
        <span className="min-w-0 break-all" data-login-place>{view.kind === 'site' ? view.place : view.name}</span></div>
      <label className="grid gap-1">Username or email
        <TextField required maxLength={1024} spellCheck={false} autoCapitalize="off" autoFocus={!view.username} value={username}
          onChange={e => setUsername(e.target.value)} /></label>
      <label className="grid gap-1">Password
        <TextField ref={password} required type="password" maxLength={1024} autoComplete="new-password" spellCheck={false} autoFocus={!!view.username}
          onCopy={e => e.preventDefault()} onCut={e => e.preventDefault()} /></label>
      {error && <p role="alert" className="text-red">{error}</p>}
      <p className="text-[12px] leading-[17px] text-fg3">Tinihero encrypts it on this {isWin() ? 'PC' : 'Mac'}. The AI never sees it.</p>
      <div className="mt-1 flex justify-end gap-2"><Button onClick={() => api.close()}>Cancel</Button>
        <Button type="submit" tone="primary" disabled={busy}>Save and sign in</Button></div>
    </div>
  </form>
}
