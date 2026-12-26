/** One AI of the welcome: its name, its state and the one button that connects it. The page and the set-up chat share it. */
import { useState, type FormEvent, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import { API_KEY_PROVIDERS, MAKER_PLANS, apiKeyProvider, detectApiKeyProvider, keyMakerName, type ApiKeyProvider } from '@shared/api-key-providers'
import type { LocalServerId } from '@shared/local-servers'
import type { LoginId, SubscriptionProgress } from '@shared/subscriptions'
import { isWin } from '../../lib/platform'
import { useLogin } from '../../lib/use-login'
import { useController } from '../../state/controller'
import { GIT_WINDOWS_URL, plainError } from '../settings/ProviderSettings'
import { Button, Select, TextField } from '../settings/ui'
import { BrandIcon, providerMark } from '../ui/BrandIcon'
import { cx } from '../ui/cx'
import { isConnected, isLooking, keyFound, keyMaker, localOf, loginOf, sourceLook, stopUsing, useScanState, type SourceId } from './sources'

export const LIST = 'overflow-hidden divide-y divide-line2 rounded-[16px] border border-line2 bg-app'
const WIDE = 'min-w-[76px]'

/** `lead` = the one thing to do here: its button stands out. */
export function SourceRow({ id, lead }: { id: SourceId; lead?: boolean }) {
  const { brains } = useController()
  if (isConnected(brains, id)) return <Connected id={id} />
  const login = loginOf(id)
  if (login) return <LoginRow id={login} lead={lead} />
  const local = localOf(id)
  if (local) return <LocalRow id={local} />
  return id === 'server' ? <ServerRow /> : <KeyRow id={id} lead={lead} />
}

function Shell({ id, state, page, under, children }: { id: SourceId | 'any'; /** The only small words a row may have: a state. */ state?: string | undefined; /** The state is a way to this page. */ page?: string | undefined; under?: ReactNode; children?: ReactNode }) {
  const { host } = useController()
  const { name, mark } = id === 'any' ? { name: 'Paste an API key', mark: null } : sourceLook(id)
  return (
    <div data-source={id} data-chat-row={id}>
      <div className="welcome-row flex items-center gap-[14px] pr-[12px] pl-[18px]">
        <BrandIcon mark={mark} size={20} />
        <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium text-fg">{name}</span>
        {state && <span className="shrink-0 text-[13px] text-fg3" role="status">
          {page ? <button type="button" title="Open the login page" className="rounded-[3px] underline decoration-line3 underline-offset-[3px] hover:text-fg" onClick={() => void host.openExternal?.(page)} data-login-page>{state}</button> : state}
        </span>}
        {children}
      </div>
      {under && <div className="flex flex-col gap-[8px] pr-[12px] pb-[12px] pl-[52px]">{under}</div>}
    </div>
  )
}
const Problem = ({ children }: { children: ReactNode }) => <p role="alert" className="text-[13px] leading-[18px] text-red">{children}</p>

function Connected({ id }: { id: SourceId }) {
  const ctl = useController()
  const { name } = sourceLook(id)
  return (
    <Shell id={id}>
      <span className="flex items-center gap-[6px] text-[13px] text-fg2" data-source-connected><Check size={15} strokeWidth={2} className="text-action" aria-hidden />Connected</span>
      <button type="button" aria-label={`Stop using ${name}`} title="Stop using" onClick={() => void stopUsing(ctl, id)} className="grid size-[28px] place-items-center rounded-[8px] text-fg4 hover:text-fg"><X size={14} strokeWidth={1.7} aria-hidden /></button>
    </Shell>
  )
}

/** What a login is doing, in a word or two. */
function doing(p: SubscriptionProgress | null): string {
  if (!p) return 'Starting'
  if (p.step === 'install') return p.percent === undefined ? 'Downloading' : `Downloading ${Math.round(p.percent)}%`
  const code = /\bcode ([A-Z0-9]+(?:-[A-Z0-9]+)*)\b/.exec(p.text)?.[1]
  return code ? `Code ${code}` : 'Finish in your browser'
}

function LoginRow({ id, lead }: { id: LoginId; lead: boolean | undefined }) {
  const { brains, host } = useController()
  const looking = isLooking(useScanState(), id)
  const { busy, progress, error, login, cancel, sendCode } = useLogin(id)
  const [code, setCode] = useState('')
  const send = (e: FormEvent) => {
    e.preventDefault()
    if (code.trim()) sendCode(code.trim())
    setCode('')
  }
  if (busy) return (
    <Shell id={id} state={doing(progress)} page={progress?.step === 'signin' ? progress.url : undefined} under={progress?.step === 'signin' && progress.code && <>
        {/whole code/.test(progress.text) && <Problem>{progress.text}</Problem>}
        <form className="flex gap-[8px]" data-login-code onSubmit={send}>
          <TextField aria-label="Code from Claude’s page" placeholder="Paste the code from the page" value={code} autoComplete="off" spellCheck={false} onChange={(e) => setCode(e.target.value)} className="h-[34px] min-w-0 flex-1" />
          {code.trim() && <Button type="submit" className="h-[34px]">Continue</Button>}
        </form>
      </>}>
      <Button className={WIDE} onClick={cancel}>Cancel</Button>
    </Shell>
  )
  if (looking) return <Shell id={id}><Checking /></Shell>
  if (id === 'claude' && isWin() && brains && !brains.gitBash) return <Shell id={id} state="Needs Git for Windows"><Button className={WIDE} onClick={() => void host.openExternal?.(GIT_WINDOWS_URL)}>Get it</Button></Shell>
  const again = brains?.stopped?.includes(id)
  return (
    <Shell id={id} under={error && <Problem>{error}</Problem>}>
      <Button tone={lead ? 'primary' : undefined} className={WIDE} onClick={() => void login()} data-source-connect>{error ? 'Try again' : again ? 'Use it' : 'Log in'}</Button>
    </Shell>
  )
}
const Checking = () => <span className={cx(WIDE, 'text-center text-[13px] text-fg4')} role="status">Checking</span>

function KeyRow({ id, lead }: { id: SourceId; lead: boolean | undefined }) {
  const { host } = useController()
  const maker = keyMaker(id)!
  const found = keyFound(useScanState(), id)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // The one way a found key is ever used: this click.
  const use = async () => {
    setBusy(true)
    setError('')
    const r = await host.connectFoundApiKey?.(maker).catch(() => undefined)
    setBusy(false)
    if (!r?.ok) setError(r?.detail ?? 'That key did not work. Try again.')
  }
  if (found && !open) return (
    <Shell id={id} state={busy ? undefined : 'Key found'} under={error && <Problem>{error}</Problem>}>
      {busy ? <Checking /> : <Button tone={lead ? 'primary' : undefined} className={WIDE} onClick={() => void (error ? setOpen(true) : use())} data-source-use>{error ? 'Add key' : 'Use it'}</Button>}
    </Shell>
  )
  return (
    <Shell id={id} under={open && <KeyField maker={maker} />}>
      <Button tone={lead && !open ? 'primary' : undefined} className={WIDE} onClick={() => setOpen((o) => !o)} aria-expanded={open} data-source-connect>{open ? 'Cancel' : 'Add key'}</Button>
    </Shell>
  )
}

/** Where a maker shows its keys (its plan's own page when it sells one). */
const KEY_PAGES: Partial<Record<ApiKeyProvider, string>> = {
  deepseek: 'https://platform.deepseek.com/api_keys',
  openrouter: 'https://openrouter.ai/keys',
  zai: 'https://z.ai/manage-apikey/apikey-list',
  ...Object.fromEntries(MAKER_PLANS.map((p) => [p.maker, p.page]))
}

/** The only place a key goes: straight to main, which checks it for free and locks it away. Never into a message. */
export function KeyField({ maker }: { maker?: ApiKeyProvider | undefined }) {
  const { host } = useController()
  const [key, setKey] = useState('')
  const [picked, setPicked] = useState<ApiKeyProvider | ''>('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const clean = key.trim()
  const to = maker ?? detectApiKeyProvider(clean) ?? (picked || undefined)
  const page = maker && KEY_PAGES[maker]
  const add = async (e: FormEvent) => {
    e.preventDefault()
    if (!clean || !to || busy) return
    setBusy(true)
    setError('')
    setKey('')
    const r = await host.connectApiKey?.(to, clean).catch(() => undefined)
    setBusy(false)
    if (r?.ok) setPicked('')
    else setError(r?.detail ?? 'That key did not work. Paste it again.')
  }
  return (
    <form onSubmit={(e) => void add(e)} className="flex flex-col gap-[8px]" data-key-field>
      <div className="flex gap-[8px]">
        <TextField type="password" autoFocus autoComplete="off" spellCheck={false} disabled={busy} aria-label={maker ? `${keyMakerName(maker)} key` : 'API key'} placeholder="Paste your key" value={key} onChange={(e) => setKey(e.target.value)} className="h-[34px] min-w-0 flex-1" />
        <Button type="submit" tone="primary" className={cx(WIDE, 'h-[34px]')} disabled={busy || !clean || !to}>{busy ? 'Checking' : 'Add'}</Button>
      </div>
      {clean && !maker && !detectApiKeyProvider(clean) && (
        <Select label="Who made this key?" value={picked} width={225} onChange={setPicked}
          options={[{ id: '' as const, label: 'Who made this key?' }, ...API_KEY_PROVIDERS.map(({ id }) => ({ id, label: apiKeyProvider(id)!.label, icon: <BrandIcon mark={providerMark(id)} size={14} /> }))]} />
      )}
      {error && <Problem>{error}</Problem>}
      {page && <button type="button" className="self-start rounded-[3px] text-[13px] text-fg2 underline underline-offset-2 hover:text-fg" onClick={() => void host.openExternal?.(page)}>Get a key</button>}
    </form>
  )
}

/** Any maker's key, by its look or by asking who made it. */
export function AnyKeyRow({ open: start = false }: { open?: boolean }) {
  const [open, setOpen] = useState(start)
  return (
    <Shell id="any" under={open && <KeyField />}>
      <Button className={WIDE} onClick={() => setOpen((o) => !o)} aria-expanded={open} data-source-connect>{open ? 'Cancel' : 'Paste'}</Button>
    </Shell>
  )
}

const LOCAL_PAGES: Record<LocalServerId, { get: string; models: string }> = {
  ollama: { get: 'https://ollama.com/download', models: 'https://ollama.com/library' },
  lmstudio: { get: 'https://lmstudio.ai/download', models: 'https://lmstudio.ai/models' }
}
function LocalRow({ id }: { id: LocalServerId }) {
  const { brains, host } = useController()
  const looking = isLooking(useScanState(), id)
  const here = brains?.local?.[id]
  if (looking) return <Shell id={id}><Checking /></Shell>
  if (here?.off) return <Shell id={id}><Button className={WIDE} onClick={() => void host.useAi?.(id, true)} data-source-use>Use it</Button></Shell>
  return (
    <Shell id={id} state={here ? 'No models yet' : 'Not running'}>
      <Button className={WIDE} onClick={() => void host.openExternal?.(LOCAL_PAGES[id][here ? 'models' : 'get'])}>{here ? 'Get one' : 'Get it'}</Button>
    </Shell>
  )
}

/** Any other server that speaks the OpenAI language. It counts only after it answered. */
function ServerRow() {
  const ctl = useController()
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [model, setModel] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const connect = async (e: FormEvent) => {
    e.preventDefault()
    const baseUrl = url.trim().replace(/\/+$/, '')
    if (!/^https?:\/\/\S+$/i.test(baseUrl)) return setError('The address starts with http:// or https://')
    setBusy(true)
    setError('')
    const { host } = ctl
    try {
      // It is saved once it answered.
      const answer = await host.testBrain?.('custom', key.trim(), baseUrl)
      if (!answer?.ok) throw new Error(answer?.detail ?? 'That server did not answer.')
      if (key.trim()) await host.setBrainKey?.('custom', key.trim())
      const { settings } = ctl.state
      const next = { ...settings, brains: { ...settings.brains, custom: { baseUrl, model: model.trim() } } }
      ctl.dispatch({ type: 'settings/set', settings: next })
      await host.saveSettings?.(next)
      await ctl.refreshBrains()
    } catch (err) {
      setError(plainError(err))
      setBusy(false)
    }
  }
  return (
    <Shell id="server" under={open && (
      <form onSubmit={(e) => void connect(e)} className="grid grid-cols-2 gap-[8px]">
        <TextField autoFocus aria-label="Server address" placeholder="http://127.0.0.1:8080/v1" value={url} spellCheck={false} onChange={(e) => setUrl(e.target.value)} className="col-span-2 h-[34px]" />
        <TextField aria-label="Model name" placeholder="Model name" value={model} spellCheck={false} onChange={(e) => setModel(e.target.value)} className="h-[34px]" />
        <TextField type="password" aria-label="Server key" placeholder="Key, if it has one" value={key} autoComplete="off" spellCheck={false} onChange={(e) => setKey(e.target.value)} className="h-[34px]" />
        {error && <div className="col-span-2"><Problem>{error}</Problem></div>}
        <Button type="submit" tone="primary" className={cx(WIDE, 'h-[34px] justify-self-start')} disabled={busy || !url.trim() || !model.trim()}>{busy ? 'Checking' : 'Connect'}</Button>
      </form>
    )}>
      <Button className={WIDE} onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? 'Cancel' : 'Add'}</Button>
    </Shell>
  )
}
