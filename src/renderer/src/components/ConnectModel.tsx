/**
 * The model menu's second step: the user clicked a model whose maker is not connected, so it connects right here.
 * Shortest way first: a key this computer already has, else the plan's own sign-in (Claude, ChatGPT), else a
 * pasted key. Kimi, MiniMax and Qwen lead with the plan: Kimi's login, or the plan's own key, which the same field takes
 * (the maker says what a key is). Google's plan logs in as Kimi's does. The menu picks the model by itself once the maker
 * is connected (WorkspaceModelPicker).
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { RiArrowLeftSLine, RiArrowRightUpLine, RiKey2Line } from '@remixicon/react'
import { keyMakerName, noPlanNote, planOfMaker, type ApiKeyProvider, type ConnectApiKeyResult, type FoundApiKey } from '@shared/api-key-providers'
import type { PickerRow, PickerTab } from '@shared/model-picker'
import { providerInfo } from '@shared/providers'
import type { AccountProvider } from '@shared/subscription-accounts'
import { enableClaudeLogin } from '../lib/claude-login'
import { dismissActivePopover, useEscapeLayer } from '../lib/popover'
import { useController } from '../state/controller'
import { BrandIcon, modelMark } from './ui/BrandIcon'
import { MenuItem } from './ui/Menu'

const FAILED = 'Tinihero couldn’t connect that key. Try again.'
const plain = (e: unknown) => (e instanceof Error ? e.message : String(e))
  .replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '').replace('Try Add account again.', 'Try again.')

export function ConnectModel({ row, tab, found, foot, onBack, onConnected }: {
  row: PickerRow; tab: PickerTab; found: FoundApiKey | undefined; foot: ReactNode; onBack: () => void
  /** The maker was connected already and this adds its plan: nothing else tells the menu that it worked. */
  onConnected?: (() => void) | undefined
}) {
  const ctl = useController()
  const maker = tab.provider.id as ApiKeyProvider
  const name = keyMakerName(maker)
  const plan = planOfMaker(maker)
  const account: AccountProvider | undefined = maker === 'anthropic' ? 'claude' : maker === 'openai' ? 'chatgpt' : undefined
  /** Kimi's and Google's plans log in through their own program. */
  const login = maker === 'moonshotai' ? 'kimi' as const : maker === 'google' ? 'gemini' as const : undefined
  const loginName = login === 'gemini' ? 'Google' : name
  const planName = account === 'claude' ? 'Claude' : 'ChatGPT'
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const [key, setKey] = useState('')
  const [pasting, setPasting] = useState(false)
  const [busy, setBusy] = useState<'key' | 'plan'>()
  const [error, setError] = useState<string>()
  const [signIn, setSignIn] = useState<{ text: string; url?: string }>()
  // A key found while the user already types never takes the field away.
  const useFound = !!found && !pasting && !key

  // The first thing to do holds the keyboard: Use it, the sign-in, or the field.
  useLayoutEffect(() => {
    const first = pasting ? null : box.current?.querySelector<HTMLElement>('.ws-connect-button:not([data-plan-page] *)')
    ;(first ?? field.current)?.focus({ preventScroll: true })
  }, [useFound, pasting, busy === 'plan'])
  useEffect(() => account && ctl.host.subscriptionAccounts?.onProgress((p) => {
    if (p.provider === account) setSignIn({ text: p.text, ...(p.url ? { url: p.url } : {}) })
  }), [account, ctl.host])
  useEffect(() => login && ctl.host.onSubscriptionProgress?.((p) => {
    if (p.id !== login) return
    if (p.step === 'done') void ctl.refreshBrains()
    else if (p.step !== 'error') setSignIn({ text: p.text, ...(p.url ? { url: p.url } : {}) })
  }), [login, ctl.host, ctl.refreshBrains])

  const connect = async (check: () => Promise<ConnectApiKeyResult> | undefined) => {
    if (busy === 'key') return
    if (busy === 'plan') cancelPlan()
    setBusy('key')
    setError(undefined)
    const result = await Promise.resolve(check()).catch(() => undefined)
    setBusy(undefined)
    if (result?.ok) return onConnected?.()
    setError(result?.detail ?? FAILED)
    // The found key did not work: the field takes its place.
    setPasting(true)
    requestAnimationFrame(() => { field.current?.focus(); field.current?.select() })
  }
  const paste = (value: string) => {
    const clean = value.trim()
    if (!clean || busy === 'key') return
    setKey(clean)
    void connect(() => ctl.host.connectApiKey?.(maker, clean))
  }
  const startPlan = async () => {
    if (!(account || login) || busy) return
    setBusy('plan')
    setError(undefined)
    setSignIn({ text: 'Opening sign-in…' })
    try {
      if (login) await ctl.host.connectSubscription?.(login)
      if (account === 'claude') await enableClaudeLogin(ctl)
      // Claude can be signed in already, with only the old key setting in the way.
      if (account && (account !== 'claude' || !ctl.brains?.claude.loggedIn)) await ctl.host.subscriptionAccounts?.act({ kind: 'add', provider: account })
      await ctl.refreshBrains()
      if (login) {
        ctl.refreshHealth()
        onConnected?.()
      }
    } catch (e) {
      const why = plain(e)
      // Started before and still open in the browser: keep waiting for that one.
      if (/already (open|connecting)/i.test(why)) return setSignIn({ text: 'Finish signing in in your browser.' })
      if (why !== 'Sign-in stopped.' && why !== 'Stopped.') setError(why)
    }
    // A key pasted meanwhile stopped this sign-in: its own check goes on.
    setBusy((now) => (now === 'plan' ? undefined : now))
    setSignIn(undefined)
  }
  const cancelPlan = () => {
    if (login) void ctl.host.cancelSubscription?.(login)
    if (account) void ctl.host.subscriptionAccounts?.act({ kind: 'cancel', provider: account }).catch(() => undefined)
    setBusy(undefined)
    setSignIn(undefined)
  }
  const back = () => {
    if (busy === 'plan') cancelPlan()
    onBack()
  }
  // The app hears Escape before this menu does: it goes one step back, not out of the menu.
  useEscapeLayer(true, back)

  /** The arrows go through every row and the field in page order; letters and a paste always reach the field. */
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      dismissActivePopover()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const stops = [...(box.current?.querySelectorAll<HTMLElement>('[data-menu-item]:not([aria-disabled="true"]), [data-connect-field]') ?? [])]
      const at = stops.indexOf(document.activeElement as HTMLElement)
      stops[(at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + stops.length) % stops.length]?.focus()
    } else if (e.key === 'Enter' && e.target === field.current) {
      e.preventDefault()
      paste(key)
    } else if (e.target !== field.current && e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      field.current?.focus()
    }
  }

  const ask = plan ? 'Paste your plan key or API key' : `Paste your ${name} key`
  const note = (text: ReactNode) => <p className="ws-connect-note">{text}</p>
  const signInPart = (
    <div data-connect-plan>
      {busy === 'plan' ? <>
        <p className="ws-connect-note" role="status">{signIn?.text}</p>
        {signIn?.url && <MenuItem className="ws-model-row" icon={<RiArrowRightUpLine size={14} />} label="Open the sign-in page" onSelect={() => void ctl.host.openExternal?.(signIn.url!)} />}
        <MenuItem className="ws-model-row ws-connect-button" label="Cancel" onSelect={cancelPlan} />
      </> : <>
        {login && note(`${login === 'gemini' ? 'Use your Google AI plan or a free Google account' : `Use your ${name} subscription`}. You log in on ${loginName}’s page in your browser.`)}
        <MenuItem className="ws-model-row ws-connect-button" label={login ? `Log in with ${loginName}` : `Sign in with your ${planName} plan`} onSelect={() => void startPlan()} />
      </>}
    </div>
  )
  return (
    <div ref={box} className="contents" data-connect-model={maker} data-popover-waits onKeyDown={onKeyDown}
      onPaste={(e) => {
        const value = e.clipboardData.getData('text')
        if (!value.trim()) return
        e.preventDefault()
        setPasting(true)
        paste(value)
      }}>
      <div className="ws-connect">
      <MenuItem className="ws-model-row" icon={<RiArrowLeftSLine size={14} />} label="All models" onSelect={back} />
      <div className="ws-connect-name">
        <BrandIcon mark={modelMark(row.brain, row.model.id)} size={14} />
        <span className="truncate">{row.model.label}</span>
      </div>
      {plan && !login && <>
        {note(`Use your ${name} subscription. It has its own key: copy it from your plan page and paste it here.`)}
        <div data-plan-page><MenuItem className="ws-model-row ws-connect-button" icon={<RiArrowRightUpLine size={14} />} label="Get your plan key" onSelect={() => void ctl.host.openExternal?.(plan.page)} /></div>
      </>}
      {login && signInPart}
      {useFound && (
        <div data-connect-found>
          {note(<>Found {/^[AO]/.test(name) ? 'an' : 'a'} {name} key on this computer<span className="ws-connect-source">{found.source}</span></>)}
          <MenuItem className="ws-model-row ws-connect-button" label={<span data-connect-use>{busy === 'key' ? 'Checking the key…' : 'Use it'}</span>}
            onSelect={() => void connect(() => ctl.host.connectFoundApiKey?.(maker))} />
        </div>
      )}
      {account && signInPart}
      {useFound ? (
        <MenuItem className="ws-model-row" icon={<RiKey2Line size={14} />} label="Paste another key" onSelect={() => setPasting(true)} />
      ) : <>
        {account || login && !plan ? note('Or use an API key') : login && note('Or paste a plan key or an API key')}
        <label className="ws-skill-search ws-picker-search ws-connect-field sidebar-hover-row" data-bad={error ? '' : undefined}>
          <RiKey2Line size={14} aria-hidden />
          <input ref={field} data-connect-field type="password" aria-label={ask} placeholder={ask}
            value={key} readOnly={busy === 'key'} aria-invalid={!!error} spellCheck={false} autoComplete="off"
            onChange={(e) => { setKey(e.target.value); setError(undefined) }} />
        </label>
        {key && busy !== 'key' && !error && <MenuItem className="ws-model-row ws-connect-button" label="Connect" onSelect={() => paste(key)} />}
      </>}
      {error && <p role="alert" className="ws-connect-note is-error">{error}</p>}
      {busy === 'key' && !useFound && <p role="status" className="ws-connect-note">Checking the key…</p>}
      {!error && busy !== 'key' && note(plan
        ? `Your plan works in your own chats. An API key bills your ${name} account for what you use. Both are saved securely on this computer.`
        : `A key bills your ${name} account for what you use. It is saved securely on this computer.`)}
      {noPlanNote(maker) && !error && busy !== 'key' && <div data-connect-no-plan={maker}>{note(noPlanNote(maker))}</div>}
      {login && plan && <MenuItem className="ws-model-row" icon={<RiArrowRightUpLine size={14} />} label="Get your plan key" onSelect={() => void ctl.host.openExternal?.(plan.page)} />}
      {!useFound && <MenuItem className="ws-model-row" icon={<RiArrowRightUpLine size={14} />} label={plan ? 'Get an API key' : 'Get a key'}
        onSelect={() => void ctl.host.openExternal?.(providerInfo(maker)!.keyUrl)} />}
      </div>
      {foot}
    </div>
  )
}
