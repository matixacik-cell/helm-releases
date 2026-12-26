/** Provider connection controls shared by Subscriptions, setup and the model picker. */
import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { providerInfo, type BrainSetup, type ProviderId } from '@shared/providers'
import { subscriptionInfo, type SubscriptionId, type SubscriptionProgress, type SubscriptionState } from '@shared/subscriptions'
import { useController } from '../../state/controller'
import { BrandIcon, providerMark, subscriptionMark } from '../ui/BrandIcon'
import { isWin } from '../../lib/platform'
import { FOCUS_EVENT } from './SettingsNav'
import { useSettings, useSystemInfo } from './SettingsView'
import { Button, PathText, Row, StatusText, Switch, TextField } from './ui'

export function openSubscriptionSetting(ctl: ReturnType<typeof useController>, id: string) {
  ctl.dispatch({ type: 'settings/open', page: 'subscriptions' })
  setTimeout(() => window.dispatchEvent(new CustomEvent(FOCUS_EVENT, { detail: id })), 60)
}

export const GIT_WINDOWS_URL = 'https://git-scm.com/download/win'

export const plainError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : String(e))

/** Claude Code's state on this computer, in one plain line. */
export function claudeLine(b: BrainSetup | null): { ok: boolean | null; text: string } {
  if (!b) return { ok: null, text: 'Checking…' }
  const c = b.claude
  if (isWin() && !b.gitBash) return { ok: false, text: 'Claude Code on Windows needs Git for Windows (Git Bash).' }
  if (!c.path) return { ok: null, text: 'Use your Claude Pro or Max plan.' }
  if (c.auth === 'apiKey') return { ok: null, text: 'Claude models use your API key now. Log in to use your Claude Pro or Max plan.' }
  if (!c.loggedIn) return { ok: null, text: 'Use your Claude Pro or Max plan.' }
  if (c.authMethod && c.authMethod !== 'claude.ai') return { ok: false, text: `Signed in with "${c.authMethod}", not a Claude Pro or Max login.` }
  return { ok: true, text: `Ready on your Claude login${c.version ? ` · ${c.version}` : ''}` }
}

/** A small link-styled button that opens a page in the real browser. */
export function ExtLink({ url, children }: { url: string; children: React.ReactNode }) {
  const { host } = useController()
  return (
    <button
      type="button"
      onClick={() => void host.openExternal?.(url)}
      className="inline-flex items-center gap-[4px] rounded-[4px] text-action underline-offset-2 hover:underline focus-visible:underline"
    >
      {children}
      <ExternalLink size={12} strokeWidth={1.6} />
    </button>
  )
}

export function useKeySaver(provider: ProviderId) {
  const ctl = useController()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean | null; detail: string } | null>(null)
  useEffect(() => {
    setKey('')
    setResult(null)
  }, [provider])
  const test = async () => {
    setResult({ ok: null, detail: 'Testing…' })
    try {
      const r = await ctl.host.testBrain?.(provider)
      setResult(r ? { ok: r.ok, detail: r.detail } : { ok: false, detail: 'Not available here.' })
    } catch (e) {
      setResult({ ok: false, detail: plainError(e) })
    }
  }
  const save = async () => {
    const value = key.trim()
    if (!value) return
    setBusy(true)
    try {
      setKey('')
      await ctl.host.setBrainKey?.(provider, value)
      await test()
    } catch (e) {
      setResult({ ok: false, detail: plainError(e) })
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    setBusy(true)
    try {
      await ctl.host.setBrainKey?.(provider, '')
      setResult(null)
    } catch (e) {
      setResult({ ok: false, detail: plainError(e) })
    } finally {
      setBusy(false)
    }
  }
  return { key, setKey, busy, result, save, test, remove }
}

/** What a subscription row says: its state in one line (null ok = neutral). */
function subscriptionLine(id: SubscriptionId, st: SubscriptionState | undefined, progress: SubscriptionProgress | null): { ok: boolean | null; text: string } {
  const info = subscriptionInfo(id)!
  if (progress && progress.step !== 'done') return { ok: progress.step === 'error' ? false : null, text: progress.text }
  if (!st) return { ok: null, text: 'Checking…' }
  if (st.connected) {
    // A one-word plan id ("plus") reads "Plus plan"; a full name from the program ("Google AI Pro · Trial") stays as it is.
    const plan = !st.plan ? '' : /^[a-z0-9_-]+$/i.test(st.plan) ? `${st.plan.charAt(0).toUpperCase()}${st.plan.slice(1)} plan` : st.plan
    if (st.account) return { ok: true, text: `Connected as ${st.account}${plan ? ` · ${plan}` : ''}` }
    return { ok: true, text: plan ? `Connected · ${plan}` : `Connected to your ${info.label} plan` }
  }
  if (st.problem) return { ok: false, text: st.problem }
  return { ok: null, text: `Use your ${info.plans}.` }
}

/** "Connect subscription": the vendor's official program, signed in with its own login page. */
export function SubscriptionSettings({ id, inCard, onBusy }: { id: SubscriptionId; /** In its maker's own card: the name and logo are above it. */ inCard?: boolean; /** A login is running, or over (the welcome's Hero thinks along). */ onBusy?: (on: boolean) => void }) {
  const ctl = useController()
  const info = subscriptionInfo(id)!
  const st = ctl.brains?.subscriptions?.[id]
  const [progress, setProgress] = useState<SubscriptionProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const tellBusy = useRef(onBusy)
  tellBusy.current = onBusy
  useEffect(() => tellBusy.current?.(busy), [busy])
  useEffect(() => ctl.host.onSubscriptionProgress?.((p) => p.id === id && setProgress(p)), [ctl.host, id])
  const connect = async () => {
    setBusy(true)
    setNote(null)
    setProgress({ id, step: 'install', text: 'Starting…' })
    try {
      await ctl.host.connectSubscription?.(id)
      setProgress(null)
      await ctl.refreshBrains()
      ctl.refreshHealth()
    } catch (e) {
      setProgress({ id, step: 'error', text: plainError(e) })
    } finally {
      setBusy(false)
    }
  }
  const disconnect = async () => {
    setBusy(true)
    try {
      const st = await ctl.host.disconnectSubscription?.(id)
      setNote(st?.note ?? null)
      setProgress(null)
      await ctl.refreshBrains()
      ctl.refreshHealth()
    } catch (e) {
      setProgress({ id, step: 'error', text: plainError(e) })
    } finally {
      setBusy(false)
    }
  }
  const line = subscriptionLine(id, st, busy || progress?.step === 'error' ? progress : null)
  return (
    <Row
      id={`sub-${id}`}
      card={!!inCard}
      label={inCard ? 'Subscription' :
        <span className="flex items-center gap-[9px]">
          <span className="grid h-[22px] w-[22px] place-items-center rounded-[6px] border border-line2 bg-app text-fg2">
            <BrandIcon mark={subscriptionMark(id)} size={13} />
          </span>
          {info.label} subscription
        </span>
      }
      hint={
        <>
          <StatusText ok={line.ok} card={!!inCard}>{line.text}</StatusText>
          {!busy && st?.where && (
            <div className="mt-[2px]" data-sub-where>
              {st.where}
            </div>
          )}
          {busy && progress?.url && (
            <div className="mt-[2px]">
              <ExtLink url={progress.url}>Open the sign-in page</ExtLink>
            </div>
          )}
          {!busy && note && <div className="mt-[2px]">{note}</div>}
        </>
      }
    >
      {busy ? (
        <Button tone="ghost" onClick={() => void ctl.host.cancelSubscription?.(id)}>
          Cancel
        </Button>
      ) : st?.connected ? (
        <Button tone="ghost" onClick={() => void disconnect()}>
          Disconnect
        </Button>
      ) : (
        <Button tone="primary" onClick={() => void connect()} disabled={!ctl.host.connectSubscription}>
          {id === 'kimi' ? 'Log in with Kimi' : 'Connect subscription'}
        </Button>
      )}
    </Row>
  )
}

function ProviderLabel({ provider, text }: { provider: ProviderId | 'gate'; text?: string }) {
  const label = text ?? (provider === 'gate' ? 'DeepSeek (private server)' : (providerInfo(provider)?.label ?? provider))
  return (
    <span className="flex items-center gap-[9px]">
      <span className="grid h-[22px] w-[22px] place-items-center rounded-[6px] border border-line2 bg-app text-fg2">
        <BrandIcon mark={providerMark(provider)} size={13} />
      </span>
      {label}
    </span>
  )
}

/** "Other (OpenAI-compatible)": a local or hosted server (LM Studio, Ollama, a company proxy...). */
export function CustomSettings() {
  const ctl = useController()
  const [s, update] = useSettings()
  const c = s.brains.custom
  const [url, setUrl] = useState(c?.baseUrl ?? '')
  const [model, setModelName] = useState(c?.model ?? '')
  const k = useKeySaver('custom')
  const dirty = url.trim() !== (c?.baseUrl ?? '') || model.trim() !== (c?.model ?? '')
  const saveServer = () => {
    const u = url.trim().replace(/\/+$/, '')
    if (u && !/^https?:\/\/\S+$/i.test(u)) return ctl.showToast('The address starts with http:// or https://')
    const next = { ...s, brains: { ...s.brains, custom: u && model.trim() ? { baseUrl: u, model: model.trim(), ...(c?.images ? { images: true } : {}) } : null } }
    update(() => next)
    // Saved at once (not with the usual short delay): Test and the model picker need it now.
    void ctl.host.saveSettings?.(next).then(() => ctl.refreshBrains())
    ctl.showToast(u && model.trim() ? 'Saved your server.' : 'Removed your server.')
  }
  // Pictures (pasted screenshots, browser and computer-use screenshots) reach the model only when this is on.
  const setImages = (on: boolean) => {
    if (!c) return
    const { images: _old, ...rest } = c
    const next = { ...s, brains: { ...s.brains, custom: on ? { ...rest, images: true } : rest } }
    update(() => next)
    void ctl.host.saveSettings?.(next).then(() => ctl.refreshBrains())
  }
  return (
    <Row
      id="key-custom"
      stack
      label={<ProviderLabel provider="custom" text="Your server" />}
      hint={
        k.result ? (
          <StatusText ok={k.result.ok}>{k.result.detail}</StatusText>
        ) : (
          'Any server that speaks the OpenAI API: LM Studio, Ollama, vLLM or a company gateway.'
        )
      }
    >
      <div className="flex w-full flex-col gap-[8px]">
      <div className="flex w-full flex-wrap items-center gap-[8px]">
        <TextField aria-label="Server address" placeholder="http://localhost:11434/v1" value={url} spellCheck={false} onChange={(e) => setUrl(e.target.value)} className="w-[250px] font-mono text-[12px]" />
        <TextField aria-label="Model name" placeholder="Model name" value={model} spellCheck={false} onChange={(e) => setModelName(e.target.value)} className="w-[160px]" />
        <Button onClick={saveServer} disabled={!dirty}>
          Save
        </Button>
        {c && (
          <Button onClick={() => void k.test()} disabled={k.result?.ok === null}>
            Check
          </Button>
        )}
      </div>
      {c && (
        <div className="flex w-full items-center gap-[8px]">
          <TextField
            type="password"
            aria-label="Server key"
            placeholder={ctl.brains?.keyTails?.custom ? '••••' + ctl.brains.keyTails.custom : 'Key (only if the server needs one)'}
            value={k.key}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => k.setKey(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void k.save()}
            className="w-[250px]"
          />
          <Button onClick={() => void k.save()} disabled={k.busy || !k.key.trim()}>
            {ctl.brains?.keyTails?.custom ? 'Replace' : 'Add key'}
          </Button>
          {ctl.brains?.keyTails?.custom && <Button tone="ghost" disabled={k.busy} onClick={() => void k.remove()}>Remove</Button>}
        </div>
      )}
      {c && (
        <div className="flex w-full items-center gap-[10px]" data-setting="custom-images">
          <Switch label="Can see images" checked={c.images === true} onChange={setImages} />
          <span className="text-[13px] leading-[19px] text-fg3">
            <span className="text-fg">Can see images.</span> Turn on for a vision model, so it gets your screenshots and pasted images.
          </span>
        </div>
      )}
      </div>
    </Row>
  )
}

/** Only on a computer where the private DeepSeek server is configured (its .env has the token). */
export function GateSettings() {
  const ctl = useController()
  const [info, , setInfo] = useSystemInfo()
  const [gate, setGate] = useState<string | null>(null)
  const [token, setToken] = useState('')
  const [test, setTest] = useState<{ ok: boolean | null; detail: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const value = gate ?? info?.gateUrl ?? ''
  const runTest = async () => {
    setTest({ ok: null, detail: 'Testing…' })
    try {
      const r = await ctl.host.testGate?.()
      setTest(r ? { ok: r.ok, detail: r.detail } : { ok: false, detail: 'Not available here.' })
      ctl.refreshHealth()
    } catch (err) {
      setTest({ ok: false, detail: plainError(err) })
    }
  }
  const save = async (what: 'url' | 'token') => {
    setBusy(true)
    try {
      const i = what === 'url' ? await ctl.host.setGateUrl?.(value.trim()) : await ctl.host.setGateToken?.(token)
      if (i) setInfo(i)
      if (what === 'url') setGate(null)
      else setToken('')
      await runTest()
    } catch (err) {
      ctl.showToast(plainError(err))
    } finally {
      setBusy(false)
    }
  }
  if (!info || !(info.tokenSet || ctl.brains?.gate)) return null
  return (
    <>
      <Row id="deepseek-status" label={<ProviderLabel provider="gate" />} hint={<StatusText ok={test?.ok ?? null}>{test?.detail ?? 'Press Test to check it.'}</StatusText>}>
        <Button onClick={() => void runTest()} disabled={test?.ok === null}>
          Test connection
        </Button>
      </Row>
      <Row id="gate-url" label="Address">
        <TextField aria-label="Server address" value={value} onChange={(e) => setGate(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save('url')} spellCheck={false} className="w-[250px] font-mono text-[12px]" />
        <Button onClick={() => void save('url')} disabled={busy || gate === null || gate.trim() === info.gateUrl}>
          Save
        </Button>
      </Row>
      <Row id="gate-token" label="Key" hint={<span>{info.tokenSet ? 'Set.' : <span className="text-red">Not set.</span>} Saved encrypted on this computer. Tinihero never shows it again.</span>}>
        <TextField type="password" aria-label="New server key" placeholder="Paste a new key" value={token} autoComplete="off" spellCheck={false} onChange={(e) => setToken(e.target.value)} className="w-[170px]" />
        <Button onClick={() => void save('token')} disabled={busy || !token.trim()}>
          Save key
        </Button>
      </Row>
    </>
  )
}
