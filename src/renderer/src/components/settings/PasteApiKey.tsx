import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, CircleAlert, KeyRound, LockKeyhole } from 'lucide-react'
import { API_KEY_PROVIDERS, apiKeyProvider, connectionId, detectApiKeyProvider, keyMakerName, makerPlan, noPlanNote, planOfMaker, type ApiKeyProvider, type KeyConnectionId, type MakerPlan } from '@shared/api-key-providers'
import { useController } from '../../state/controller'
import { BrandIcon, providerMark } from '../ui/BrandIcon'
import { cx } from '../ui/cx'
import { FOCUS_EVENT } from './SettingsNav'
import { Button, Select, TextField } from './ui'

export const PASTE_API_KEY = 'paste-api-key'

/** Where a maker's plan key is made. */
function PlanPage({ plan, children }: { plan: MakerPlan; children: string }) {
  const { host } = useController()
  return <button type="button" data-plan-key-page className="inline-flex items-center gap-[3px] rounded-[3px] text-left text-fg2 underline underline-offset-2 hover:text-fg" onClick={() => void host.openExternal?.(plan.page)}>{children} <ArrowUpRight size={13} aria-hidden /></button>
}

/** With `provider`: that maker's rows, its plan first. `planOnly` = just the plan's row, with the maker's name (first-run setup). */
export function PasteApiKey({ onAdvanced, provider, planOnly, onBusy }: { onAdvanced?: () => void; provider?: ApiKeyProvider; planOnly?: boolean; /** A key is being checked, or that is over. */ onBusy?: (on: boolean) => void }) {
  const ctl = useController()
  const input = useRef<HTMLInputElement>(null)
  const [key, setKey] = useState('')
  const [choice, setChoice] = useState<ApiKeyProvider | ''>('')
  const [editing, setEditing] = useState(false)
  const [verified, setVerified] = useState<string>()
  // Which of a maker's two rows (its plan, its API key) the last answer is about.
  const [about, setAbout] = useState<KeyConnectionId | undefined>(provider)
  const target = provider
  const [checking, setChecking] = useState<KeyConnectionId>()
  const [removing, setRemoving] = useState<KeyConnectionId>()
  const [error, setError] = useState<string>()
  const clean = key.trim()
  const detected = detectApiKeyProvider(clean)
  const selected = detected ?? target ?? (choice || undefined)
  const plan = planOfMaker(selected)
  const busy = !!(checking || removing)
  const tellBusy = useRef(onBusy)
  tellBusy.current = onBusy
  useEffect(() => tellBusy.current?.(!!checking), [checking])
  const saved = !!provider && ctl.brains?.keys.includes(provider)
  const name = provider && apiKeyProvider(provider)?.label

  useEffect(() => {
    if (provider) return
    const focus = (event: Event) => {
      if ((event as CustomEvent).detail === PASTE_API_KEY) input.current?.focus({ preventScroll: true })
    }
    window.addEventListener(FOCUS_EVENT, focus)
    return () => window.removeEventListener(FOCUS_EVENT, focus)
  }, [provider])

  async function connect(provider: ApiKeyProvider, value: string) {
    if (busy) return
    if (target && provider !== target) {
      setError(`Paste a ${apiKeyProvider(target)?.label} key here.`)
      return
    }
    setVerified(undefined)
    setChecking(provider)
    setError(undefined)
    setKey('')
    try {
      const result = await ctl.host.connectApiKey?.(provider, value)
      if (result?.ok) {
        const isPlan = !!makerPlan(result.connection.provider)
        setEditing(false)
        setAbout(result.connection.provider)
        setVerified(isPlan ? 'Plan connected. Its models are now in the model menu, marked Subscription.' : 'Key verified. Its models are now in the model menu, marked API key.')
        setChoice('')
      } else {
        setError(result?.detail ?? 'Tinihero couldn’t connect that key. Paste it again to retry.')
      }
    } catch {
      setError('Tinihero couldn’t connect that key. Paste it again to retry.')
    } finally {
      setChecking(undefined)
    }
  }

  async function remove(provider: KeyConnectionId) {
    setVerified(undefined)
    setAbout(provider)
    setRemoving(provider)
    setError(undefined)
    try {
      await ctl.host.removeApiKey?.(provider)
      if (target === provider) setEditing(false)
    } catch {
      setError('Tinihero couldn’t remove that key. Try again.')
    } finally {
      setRemoving(undefined)
    }
  }

  async function check(id: KeyConnectionId) {
    setChecking(id)
    setAbout(id)
    setError(undefined)
    setVerified(undefined)
    try {
      const result = await ctl.host.testBrain?.(id)
      if (result?.ok) setVerified(result.detail)
      else setError(result?.detail ?? 'Couldn’t check that key.')
    } catch { setError('Couldn’t check that key.') }
    finally { setChecking(undefined) }
  }

  // One row per way in: a maker's monthly plan (where this app may use one), then its API key. Either, or both.
  if (provider && !editing) return [plan?.id, planOnly ? undefined : provider].map((id) => {
    const at = id && connectionId(id)
    if (!at) return null
    const saved = !!ctl.brains?.keys.includes(at)
    const count = ctl.brains?.apiKeys?.find((k) => k.provider === at)?.models.length
    const ofPlan = makerPlan(at)
    const what = ofPlan ? `${keyMakerName(provider)} plan` : `${name} key`
    // Kimi's plan logs in on the row above this one. A plan key goes in through "Add key" too, and has a row once it is there.
    const second = ofPlan?.maker === 'moonshotai'
    if (second && !saved) return null
    const status = (about === at && verified) || (saved && count ? 'Connected · ' + count + (count === 1 ? ' model' : ' models') : '')
    const how = saved ? '' :
      ofPlan ? <>Your plan has its own key. Copy it from <PlanPage plan={ofPlan}>{`your ${keyMakerName(provider)} plan page`}</PlanPage></> :
      noPlanNote(provider) ?? 'Billed for what you use.'
    return (
      <div key={at} data-setting={'key-' + at} data-connected-key={saved ? at : undefined}
        className={cx('flex flex-wrap items-center gap-[8px] py-[10px] text-[13px]', !planOnly && 'px-[16px]')}>
        {planOnly && <span className="grid h-[22px] w-[22px] place-items-center rounded-[6px] border border-line2 bg-app text-fg2"><BrandIcon mark={providerMark(provider)} size={13} /></span>}
        <div className="min-w-[136px] flex-1">
          <span className="font-medium text-fg">{planOnly ? `${keyMakerName(provider)} subscription` : second ? 'Subscription key' : ofPlan ? 'Subscription' : 'API key'}</span>
          {saved && <span className="ml-[8px] font-mono text-fg2">••••{ctl.brains?.keyTails?.[at]}</span>}
          {error && about === at ? <p role="alert" className="text-red">{error}</p> :
            <p role="status" className="text-[12px] leading-[17px] text-fg3">{status || how}</p>}
        </div>
        {saved && <Button tone="ghost" aria-label={'Check ' + what} disabled={busy} onClick={() => void check(at)}>{checking === at ? 'Checking…' : 'Check'}</Button>}
        <Button tone={ofPlan && !saved ? 'primary' : 'ghost'} aria-label={(saved ? 'Replace ' : 'Add ') + what} disabled={busy}
          onClick={() => { setEditing(true); setError(undefined); setVerified(undefined) }}>{saved ? 'Replace' : !ofPlan ? 'Add key' : 'Add your plan'}</Button>
        {saved && <Button tone="ghost" aria-label={'Remove ' + what} disabled={busy} onClick={() => void remove(at)}>{removing === at ? 'Removing…' : 'Remove'}</Button>}
      </div>
    )
  })
  const shownAs = makerPlan(checking)?.maker ?? checking ?? detected
  const field = provider ? 'paste-key-' + provider : 'paste-key-input'
  return (
    <section data-setting={provider ? 'key-' + provider : PASTE_API_KEY} aria-labelledby={field + '-title'} className="mb-[24px] overflow-hidden rounded-[12px] border border-line2 bg-raised">
      <div className="px-[20px] pt-[19px] pb-[15px]">
        <div className="mb-[16px] flex items-center gap-[12px]">
          <span className="grid size-[38px] shrink-0 place-items-center rounded-[10px] bg-ink/[0.09] text-fg">
            <KeyRound size={19} strokeWidth={1.6} aria-hidden />
          </span>
          <div>
            <label id={field + '-title'} htmlFor={field} className="block text-[16px] leading-[22px] font-semibold text-fg">{target && plan ? `Your ${keyMakerName(target)} plan or API key` : target ? `${saved ? 'Replace' : 'Add'} ${name} key` : 'Paste an API key'}</label>
            <p className="text-[13px] leading-[19px] text-fg3">{target && plan ? `Paste either one. Tinihero asks ${keyMakerName(target)} which it is, for free, and keeps the two side by side.` : 'Tinihero checks the model list for free. Pick a model marked API key to use it.'}</p>
          </div>
        </div>
        <form onSubmit={(event) => { event.preventDefault(); if (clean && selected) void connect(selected, clean) }}>
          <div className="flex items-center gap-[8px]">
            <TextField ref={input} id={field} autoFocus={!!provider} type="password" autoComplete="off" spellCheck={false} aria-invalid={!!error}
              aria-describedby={error ? field + '-error' : undefined} disabled={busy}
              value={key} placeholder="Paste your key here" className={cx('h-[40px] flex-1 px-[12px]', error && 'border-red/50')}
              onChange={(event) => { setKey(event.currentTarget.value); setError(undefined); setVerified(undefined) }}
              onPaste={(event) => {
                const value = event.clipboardData.getData('text').trim()
                if (!value) return
                event.preventDefault()
                setError(undefined)
                const provider = detectApiKeyProvider(value) ?? target
                if (provider) void connect(provider, value)
                else { setKey(value); setChoice('') }
              }} />
            <Button type="submit" disabled={busy || !clean || !selected} className="h-[40px] gap-[7px] border border-line2 bg-fg px-[15px] text-app hover:bg-fg2 disabled:opacity-45">
              {checking ? 'Checking…' : 'Connect key'}
            </Button>
          </div>
          {clean && !detected && !target && (
            <div className="mt-[11px] flex flex-wrap items-center gap-x-[10px] gap-y-[6px] text-[13px] text-fg2">
              <span>Which provider made this key?</span>
              <Select label="API key provider" value={selected ?? ''} width={225}
                options={[...(!selected ? [{ id: '' as const, label: 'Choose a provider' }] : []), ...API_KEY_PROVIDERS.map(({ id, label }) => ({ id, label, icon: <BrandIcon mark={providerMark(id)} size={14} /> }))]}
                onChange={setChoice} />
            </div>
          )}
          {plan && (
            <div className="mt-[11px] flex text-[12px]"><PlanPage plan={plan}>Get your plan key</PlanPage></div>
          )}
          {(checking || (detected && !error)) && (
            <div role="status" className="mt-[10px] flex items-center gap-[7px] text-[13px] text-fg2">
              <BrandIcon mark={providerMark(shownAs!)} size={14} />
              {checking ? 'Checking the key…' : apiKeyProvider(shownAs!)?.label}
            </div>
          )}
          {error && <p id={field + '-error'} role="alert" className="mt-[10px] flex items-center gap-[7px] text-[13px] leading-[19px] text-red"><CircleAlert size={15} className="shrink-0" aria-hidden />{error}</p>}
          {verified && <p role="status" className="mt-[8px] text-[13px] text-fg2">{verified}</p>}
        </form>
        <div className="mt-[12px] flex flex-wrap items-center justify-between gap-x-[12px] gap-y-[5px] text-[12px] text-fg3">
          <span className="flex items-center gap-[6px]"><LockKeyhole size={13} strokeWidth={1.6} aria-hidden /> Saved securely on this computer</span>
          {target ? <Button tone="ghost" onClick={() => { setEditing(false); setKey(''); setError(undefined); setChoice('') }}>Cancel</Button> :
            onAdvanced && <button type="button" className="flex items-center gap-[4px] rounded-[3px] underline-offset-2 hover:text-fg hover:underline" onClick={onAdvanced}>Advanced: custom base URL <ArrowUpRight size={13} aria-hidden /></button>}
        </div>
      </div>
    </section>
  )
}
