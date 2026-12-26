/**
 * The short card before installing a connector: what it does, who made it,
 * source and licence, what it can reach, the exact version; then one Install. After Install it shows
 * the sign-in waiting state, Sign in, or that it was added. Keys are typed here and go straight to main.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Check, ExternalLink, KeyRound, Plus, ShieldCheck, X } from 'lucide-react'
import type { ConnectorInfo, InstallResult } from '@shared/connectors'
import { hostOf, missingProgramLine, pinnedLabel, PROGRAM_NEEDS, reachLine, type MarketEntry, type MarketKey } from '@shared/mcp-market'
import { useController } from '../../state/controller'
import { Button, TextField } from '../../components/settings/ui'
import { RunningCircle } from '../../components/ui/RunningCircle'
import { cx } from '../../components/ui/cx'
import type { Icon } from '../../lib/distinct-icons'
import { connectorsApi } from './api'
import { entryState } from './custom'
import { EntryTile, Verified } from './rows'


export function EntrySheet(props: {
  entry: MarketEntry
  icon?: Icon
  gh: boolean
  programs: Record<'npx' | 'uvx' | 'docker', boolean>
  helm: ConnectorInfo[]
  signing: ReadonlySet<string>
  signError: Record<string, string>
  onClose: () => void
  onInstalled: (name: string, signIn: boolean) => void | Promise<void>
  onSignIn: (name: string) => void
  onCancelSignIn: (name: string) => void
  onSaveKeys: (name: string, values: Record<string, string>) => void | Promise<void>
}) {
  const ctl = useController()
  const e = props.entry
  const { state, installed } = entryState(e, props.helm, props.signing)
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<InstallResult | null>(null)
  useEscape(props.onClose)
  const missing = e.program && !props.programs[e.program.runner] ? e.program.runner : null
  const usesGh = e.remote?.auth === 'gh' && props.gh
  const keys: MarketKey[] = usesGh ? [] : (e.keys ?? [])
  const needed = keys.filter((k) => k.required !== false)
  const ready = needed.every((k) => values[k.name]?.trim())
  const name = installed?.name
  const error = name ? props.signError[name] : undefined

  const install = async () => {
    const a = connectorsApi()
    if (!a) return
    setBusy(true)
    setProblem(null)
    const r = await a.install({ id: e.id, keys: values }).catch(() => ({ ok: false as const, reason: 'failed' as const, detail: 'Tinihero could not add it.' }))
    setBusy(false)
    setValues({})
    if (r.ok) await props.onInstalled(r.name, r.signIn)
    else setProblem(r)
  }

  return (
    <aside
      role="dialog"
      aria-label={`${e.title} details`}
      data-market-sheet={e.id}
      data-market-state={state}
      className="ux-side-in fixed top-[48px] right-[8px] bottom-[8px] z-[30] flex w-[392px] flex-col overflow-hidden rounded-[12px] border border-line3 bg-pop"
    >
      <div className="flex items-start gap-[12px] border-b border-line px-[18px] pt-[18px] pb-[16px]">
        <EntryTile entry={e} icon={props.icon} size={48} />
        <div className="min-w-0 flex-1">
          <h2 className="flex min-w-0 items-center gap-[6px] text-[16px] leading-[22px] font-medium text-fg">
            <span className="truncate">{e.title}</span>
            {e.featured && <Verified />}
          </h2>
          <p className="mt-[2px] truncate text-[12.5px] text-fg3">
            By {e.publisher}
            {e.featured ? ' · Picked by Tinihero' : ' · From GitHub’s MCP Registry'}
          </p>
        </div>
        <button type="button" aria-label="Close" onClick={props.onClose} className="rounded-[6px] p-[5px] text-fg3 hover:text-fg">
          <X size={15} strokeWidth={1.6} />
        </button>
      </div>

      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[18px] py-[16px]">
        <SheetSection title="What it does">
          <p className="text-[13px] leading-[20px] text-fg2 selectable">{e.description}</p>
        </SheetSection>
        <SheetSection title="What it can reach">
          <div className="flex gap-[9px] rounded-[9px] border border-line2 bg-app px-[11px] py-[9px]" data-market-reach>
            <ShieldCheck size={15} strokeWidth={1.6} className="mt-[2px] shrink-0 text-fg3" />
            <p className="text-[12.5px] leading-[19px] text-fg2">{reachLine(e)}</p>
          </div>
          {missing && (
            <p className="mt-[8px] text-[12.5px] leading-[18px] text-red" data-market-missing={missing}>
              {missingProgramLine(missing)}
            </p>
          )}
        </SheetSection>
        <dl className="mb-[20px] grid grid-cols-[88px_1fr] gap-x-[12px] gap-y-[9px] text-[12.5px] leading-[18px]">
          <dt className="text-fg4">Made by</dt>
          <dd className="min-w-0 truncate text-fg2">{e.publisher}</dd>
          <dt className="text-fg4">Source</dt>
          <dd className="min-w-0">
            {e.source ? (
              <button
                type="button"
                onClick={() => void ctl.host.openExternal?.(e.source)}
                className="inline-flex max-w-full items-center gap-[5px] truncate text-link hover:underline"
                data-market-source
              >
                <span className="truncate">{hostOf(e.source)}{safePath(e.source)}</span>
                <ExternalLink size={11} strokeWidth={1.8} className="shrink-0" />
              </button>
            ) : (
              <span className="text-fg3">Not given</span>
            )}
          </dd>
          <dt className="text-fg4">Licence</dt>
          <dd className="min-w-0 text-fg2">{e.licence}</dd>
          <dt className="text-fg4">{e.program ? 'Runs' : 'Address'}</dt>
          <dd className="min-w-0">
            <code className="block rounded-[6px] border border-line2 bg-app px-[7px] py-[3px] font-mono text-[11.5px] leading-[17px] break-all text-fg selectable" data-market-pinned>
              {pinnedLabel(e)}
            </code>
          </dd>
          {e.program && (
            <>
              <dt className="text-fg4">Version</dt>
              <dd className="text-fg2 tabular-nums">{e.program.version}, pinned</dd>
            </>
          )}
        </dl>

        {state === 'add' && usesGh && (
          <SheetSection title="Sign-in">
            <p className="text-[12.5px] leading-[18px] text-fg3" data-market-gh>
              Uses the GitHub sign-in of the gh program on this computer. No token needed.
            </p>
          </SheetSection>
        )}
        {state === 'add' && keys.length > 0 && (
          <SheetSection title={keys.length === 1 ? 'Key' : 'Keys'}>
            <KeyFields keys={keys} values={values} onChange={setValues} note={e.remote?.auth === 'gh' ? 'The gh program is not signed in here, so paste a GitHub token instead.' : undefined} />
          </SheetSection>
        )}
        {installed && state !== 'add' && (installed.helm?.keyNames.length ?? 0) > 0 && (
          <SheetSection title="Change a key">
            <KeyFields keys={e.keys ?? []} values={values} onChange={setValues} />
            <div className="mt-[8px] flex justify-end">
              <Button tone="ghost" disabled={!Object.values(values).some((v) => v.trim())} onClick={() => void Promise.resolve(props.onSaveKeys(installed.name, values)).then(() => setValues({}))}>
                Save key
              </Button>
            </div>
          </SheetSection>
        )}
        {problem && !problem.ok && problem.reason !== 'missing-program' && (
          <p className="text-[12.5px] leading-[18px] text-red" data-market-problem>
            {problem.reason === 'needs-keys' ? `Paste ${problem.keys.map((k) => k.label).join(' and ')} first.` : problem.detail}
          </p>
        )}
        {problem && !problem.ok && problem.reason === 'missing-program' && (
          <p className="text-[12.5px] leading-[18px] text-red" data-market-problem>
            {missingProgramLine(problem.runner)}
          </p>
        )}
      </div>

      <div className="border-t border-line px-[18px] py-[14px]" data-market-footer={state}>
        {state === 'add' && (
          <div className="flex items-center gap-[12px]">
            <p className="min-w-0 flex-1 text-[12px] leading-[17px] text-fg3">
              {missing ? `Install ${PROGRAM_NEEDS[missing].program} first.` : e.remote?.auth === 'oauth' ? 'Next, you sign in on its own page.' : 'It is switched on for new tasks.'}
            </p>
            <Button tone="primary" disabled={busy || !!missing || !ready} onClick={() => void install()} data-market-install>
              {busy ? <RunningCircle className="text-action-ink" /> : <Plus size={14} strokeWidth={1.8} />}
              Install
            </Button>
          </div>
        )}
        {state === 'signing-in' && name && (
          <div className="flex items-center gap-[12px]" data-market-waiting>
            <RunningCircle className="shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] text-fg">Waiting for you to sign in</div>
              <div className="truncate text-[12px] text-fg3">Finish on {e.remote ? hostOf(e.remote.url).replace(/^(mcp|api|bindings)\./, '') : e.title} in your browser.</div>
            </div>
            <Button tone="ghost" onClick={() => props.onCancelSignIn(name)} data-market-cancel>
              Cancel
            </Button>
          </div>
        )}
        {state === 'sign-in' && name && (
          <div className="flex items-center gap-[12px]">
            <p className={cx('min-w-0 flex-1 text-[12px] leading-[17px]', error ? 'text-red' : 'text-fg3')}>{error ?? 'Added. Sign in so the AI can use it.'}</p>
            <Button tone="primary" onClick={() => props.onSignIn(name)} data-market-sign-in>
              Sign in
            </Button>
          </div>
        )}
        {state === 'added' && (
          <div className="flex items-center gap-[10px]">
            <Check size={15} strokeWidth={1.8} className="shrink-0 text-success" />
            <p className="min-w-0 flex-1 text-[12.5px] text-fg2" data-market-added>
              Added{installed?.helm?.via === 'gh' ? ' with your gh sign-in' : ''}. Switch it on or off in Yours.
            </p>
          </div>
        )}
      </div>
    </aside>
  )
}

const safePath = (url: string) => {
  try {
    const p = new URL(url).pathname.replace(/\/$/, '')
    return p.length > 36 ? `${p.slice(0, 35)}…` : p
  } catch {
    return ''
  }
}

export function KeyFields({ keys, values, onChange, note }: { keys: MarketKey[]; values: Record<string, string>; onChange: (v: Record<string, string>) => void; note?: string }) {
  const ctl = useController()
  return (
    <div className="flex flex-col gap-[10px]">
      {note && <p className="text-[12.5px] leading-[18px] text-fg3">{note}</p>}
      {keys.map((k) => (
        <label key={k.name} className="flex flex-col gap-[5px]">
          <span className="flex items-center gap-[6px] text-[12.5px] text-fg2">
            <KeyRound size={12} strokeWidth={1.7} className="text-fg4" />
            {k.label}
            {k.required === false && <span className="text-fg4">(optional)</span>}
          </span>
          <TextField
            type={k.secret === false ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            value={values[k.name] ?? ''}
            onChange={(ev) => onChange({ ...values, [k.name]: ev.target.value })}
            placeholder="Paste it here"
            aria-label={k.label}
            data-market-key={k.name}
          />
          {k.url && (
            <button type="button" onClick={() => void ctl.host.openExternal?.(k.url!)} className="self-start text-[12px] text-link hover:underline">
              Where to get it: {hostOf(k.url)}
            </button>
          )}
        </label>
      ))}
      <p className="text-[12px] leading-[17px] text-fg4">Tinihero keeps it in a private file on this computer and never shows it again.</p>
    </div>
  )
}

export function SheetSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-[20px] last:mb-0">
      <h3 className="mb-[7px] text-[12px] font-medium tracking-[0.01em] text-fg4">{title}</h3>
      {children}
    </section>
  )
}

export function useEscape(onClose: () => void) {
  useEffect(() => {
    const on = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || ev.defaultPrevented || document.querySelector('[role="menu"]')) return
      ev.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [onClose])
}
