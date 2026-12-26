/** Provider tabs and models for the composer and Dots. */
import { noPlanNote, planOfMaker } from '@shared/api-key-providers'
import { billsKey, needsOwnPick } from '@shared/providers'
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, CreditCard, KeyRound, LogIn, Search, Settings2 } from 'lucide-react'
import type { BrainId } from '@shared/engine'
import { openRouterSearchable, searchOpenRouter, type ModelChoice, type ModelOption } from '@shared/models'
import { pickerProviderOf, pickerTabs, type PickerProviderId, type PickerTab, type ModelVia } from '@shared/model-picker'
import { enableClaudeLogin } from '../lib/claude-login'
import { useController } from '../state/controller'
import { BrandIcon, modelMark, providerMark } from './ui/BrandIcon'
import { Menu, MenuItem, MenuLabel } from './ui/Menu'
import { Tooltip } from './ui/Tooltip'
import { cx } from './ui/cx'
import { PASTE_API_KEY } from './settings/PasteApiKey'
import { ExtLink } from './settings/ProviderSettings'

const pickerMark = (id: PickerProviderId) => id === 'github' ? 'github' : providerMark(id)

export function ModelPickerMenu({ workspace, ...props }: Omit<ComponentProps<typeof Menu>, 'label' | 'width' | 'height' | 'className'> & { workspace?: boolean }) {
  // The workspace look: its own picker (WorkspaceModelPicker), 360 wide with its own header strip; its height leaves the list seven rows between the search field and the two foot rows.
  if (workspace) return <Menu {...props} label="Model" width={360} exact height={468.5} className="model-picker-menu ws-picker-menu" />
  return <Menu {...props} label="Model" width={392} height={400} className="model-picker-menu" />
}

interface PickerProps {
  brain: BrainId
  choice: ModelChoice
  brains: readonly BrainId[]
  excludePersonalKeys?: boolean
  onPick: (brain: BrainId, model: string) => void
  /** Opens Settings > Subscriptions at a row (Your own API's address and model live there). */
  onSettings: (target: string) => void
}

export function ModelPicker(props: PickerProps) {
  return <ProviderPicker {...props} />
}

function ProviderPicker(props: PickerProps) {
  const ctl = useController()
  const tabs = pickerTabs(ctl.brains, props.brains, props.choice.model).filter((tab) => tab.connected || !tab.provider.more).map(tab => {
    if (!props.excludePersonalKeys) return tab
    const rows = tab.rows.filter(row => !needsOwnPick(ctl.brains, row.model.id))
    return { ...tab, rows, connected: rows.length > 0 }
  }).filter(tab => !props.excludePersonalKeys || tab.connected)
  const [{ current, previous }, setSelection] = useState<{ current: PickerProviderId; previous: PickerProviderId | null }>(
    () => ({ current: pickerProviderOf(props.brain, props.choice.model), previous: null })
  )
  const shown = tabs.some((tab) => tab.provider.id === current) ? current : (tabs[0]?.provider.id ?? 'custom')
  const select = (id: PickerProviderId) => setSelection((state) =>
    id === state.current ? state : { current: id, previous: state.current }
  )
  useEffect(() => {
    if (!previous) return
    const timeout = setTimeout(() => setSelection({ current, previous: null }), 150)
    return () => clearTimeout(timeout)
  }, [current, previous])

  return (
    <>
      <div role="tablist" aria-label="AI provider" className="scroll-quiet flex shrink-0 gap-[3px] overflow-x-auto px-[4px] py-[2px]" data-provider-tabs>
        {tabs.map((tab) => (
          <ProviderButton key={tab.provider.id} tab={tab} on={tab.provider.id === shown} onPick={() => select(tab.provider.id)} />
        ))}
      </div>
      <div className="relative min-h-0 flex-1">
        {tabs.filter(({ provider }) => provider.id === shown || provider.id === previous).map((tab) => {
          const active = tab.provider.id === shown
          return (
            <div key={tab.provider.id} className="model-picker-pane absolute inset-0 flex min-h-0 flex-col" data-active={active ? '' : undefined}
              data-entering={active && previous ? '' : undefined} inert={!active} aria-hidden={!active}>
              <MenuLabel>
                <span className="flex items-center gap-[6px]" data-provider-heading={active ? '' : undefined}>
                  <span className="text-fg2">{tab.provider.label}</span>
                  <span>{tabStatus(tab)}</span>
                </span>
              </MenuLabel>
              <ProviderBody tab={tab} active={active} brain={props.brain} choice={props.choice} onPick={props.onPick} onSettings={props.onSettings} />
            </div>
          )
        })}
      </div>
      {!props.excludePersonalKeys && <div className="shrink-0 border-t border-line2 pt-[4px]">
        <MenuItem icon={<KeyRound size={15} strokeWidth={1.6} />} label="Add a model with an API key" onSelect={() => props.onSettings(PASTE_API_KEY)} />
      </div>}
    </>
  )
}

function tabStatus(t: PickerTab): string {
  if (!t.connected) return 'Not connected'
  if (t.provider.id === 'custom') return 'Your server'
  const vias = new Set(t.rows.map((r) => r.via))
  return vias.size === 2 ? 'Subscription and API' : vias.has('subscription') ? 'On your subscription' : 'On your API key'
}

/**
 * A provider tab: it switches on click or the arrow keys only. Hovering only highlights (a hover that switched the
 * provider read as the model changing under the pointer).
 */
function ProviderButton({ tab, on, onPick }: { tab: PickerTab; on: boolean; onPick: () => void }) {
  const label = `${tab.provider.label}${tab.connected ? '' : ' (not connected)'}`
  return (
    <Tooltip label={label} side="top" delay={250}>
      <button
        type="button"
        role="tab"
        aria-selected={on}
        aria-label={label}
        data-provider={tab.provider.id}
        data-connected={tab.connected || undefined}
        onClick={onPick}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          e.stopPropagation()
          const all = [...(e.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])]
          const i = all.indexOf(e.currentTarget)
          const next = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length]
          next?.focus()
          next?.click()
        }}
        className={cx(
          'relative grid h-[38px] min-w-[35px] flex-1 place-items-center rounded-[8px] outline-offset-[-2px] focus-visible:outline focus-visible:outline-focus',
          on ? 'bg-(--item-selected) text-fg' : 'text-fg3 hover:text-fg2'
        )}
      >
        <BrandIcon mark={pickerMark(tab.provider.id)} size={16} />
        {tab.connected && <span aria-hidden data-connected-mark className="absolute top-[6px] right-[7px] h-[5px] w-[5px] rounded-full bg-fg2" />}
      </button>
    </Tooltip>
  )
}

function ViaTag({ via }: { via: ModelVia }) {
  return (
    <span data-via={via} className="mt-[2px] w-[82px] shrink-0 pr-[4px] text-right text-[12px] leading-[16px] text-fg3">
      {via === 'subscription' ? 'Subscription' : 'API key'}
    </span>
  )
}

/** The active model stays alongside the newest ones, even after folding. */
function ProviderModels<T extends { brain: BrainId; model: ModelOption }>({ rows, brain, choice, children }: {
  rows: readonly T[]
  brain: BrainId
  choice: ModelChoice
  children: (row: T) => ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const extra = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (expanded) extra.current?.querySelector('[data-menu-item]')?.scrollIntoView?.({ block: 'nearest' })
  }, [expanded])
  const isOlder = (r: T) => r.model.older && !(r.brain === brain && r.model.id === choice.model)
  const older = rows.filter(isOlder)
  if (!older.length) return rows.map(children)
  const Chevron = expanded ? ChevronDown : ChevronRight
  return (
    <>
      {rows.filter((r) => !isOlder(r)).map(children)}
      <MenuItem
        className="model-picker-row"
        icon={<Chevron size={14} aria-hidden />}
        label="Older models"
        expanded={expanded}
        onSelect={() => setExpanded(!expanded)}
      />
      {expanded && <div ref={extra}>{older.map(children)}</div>}
    </>
  )
}

function ProviderBody({ tab, active, brain, choice, onPick, onSettings }: { tab: PickerTab; active: boolean; brain: BrainId; choice: ModelChoice; onPick: (brain: BrainId, model: string) => void; onSettings: (target: string) => void }) {
  const ctl = useController()
  const [orQuery, setOrQuery] = useState('')
  const isOR = tab.provider.id === 'openrouter'
  const searching = isOR && tab.connected && orQuery.trim() !== ''
  const rows = searching ? searchOpenRouter(orQuery).map((m) => ({ brain: 'deepseek' as BrainId, model: m, via: 'api' as ModelVia })) : tab.rows
  return (
    <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]" data-model-list={active ? '' : undefined}>
      {!tab.connected && <ConnectBox tab={tab} onSettings={onSettings} />}
      {isOR && tab.connected && openRouterSearchable() && (
        <label className="mx-[4px] mb-[2px] flex h-[30px] items-center gap-[7px] rounded-[8px] bg-app px-[8px] text-fg3 focus-within:border-line3">
          <Search size={13} strokeWidth={1.6} aria-hidden />
          <input
            data-openrouter-search
            aria-label="Search all OpenRouter models"
            placeholder="Search all OpenRouter models"
            value={orQuery}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setOrQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg4"
          />
        </label>
      )}
      {searching && rows.length === 0 && <div className="px-[9px] py-[6px] text-[12.5px] text-fg4">No OpenRouter model matches "{orQuery.trim()}".</div>}
      {tab.connected && <ProviderModels rows={rows} brain={brain} choice={choice}>
        {({ brain: b, model: m, via }) => {
          const mh = ctl.health[b]?.models?.[m.id] ?? ctl.health[b]
          const down = !!mh && !mh.ok
          return (
            <MenuItem
              key={`${b}:${m.id}`}
              className="model-picker-row"
              icon={<BrandIcon mark={modelMark(b, m.id, ctl.brains?.served?.[m.id])} size={15} />}
              label={
                <span className="flex min-w-0 items-center gap-[8px]">
                  <span className="truncate">{m.label}</span>
                  {down && <span className="text-[12px] text-red">Offline</span>}
                </span>
              }
              hint={down ? (mh.detail ?? 'Tinihero cannot reach it right now') : m.hint}
              trailing={via === 'subscription' || billsKey(ctl.brains, m.id) ? <ViaTag via={via} /> : undefined}
              selected={brain === b && choice.model === m.id}
              onSelect={() => onPick(b, m.id)}
            />
          )
        }}
      </ProviderModels>}
      {!tab.connected && tab.preview.length > 0 && (
        <div data-preview-models>
          {tab.preview.map((m) => (
            <MenuItem key={m.id} className="model-picker-row" icon={<BrandIcon mark={pickerMark(tab.provider.id)} size={15} mono />} label={m.label} hint={m.hint} disabled />
          ))}
        </div>
      )}
      {tab.provider.id === 'custom' && tab.connected && (
        <MenuItem icon={<Settings2 size={15} strokeWidth={1.5} />} label="Change your server" hint="Address, key and model in Settings" onSelect={() => onSettings('key-custom')} />
      )}
    </div>
  )
}

/** Sign in with a subscription or open the shared API key field. */
function ConnectBox({ tab, onSettings }: { tab: PickerTab; onSettings: (target: string) => void }) {
  const ctl = useController()
  const p = tab.provider
  const [loginNote, setLoginNote] = useState<string | null>(null)
  const [subBusy, setSubBusy] = useState(false)
  const [subUrl, setSubUrl] = useState<string | null>(null)
  /** Claude has a brain of its own, and the same kind of login. */
  const loginId = p.sub ?? (p.id === 'anthropic' ? 'claude' as const : undefined)
  const login = async () => {
    if (!loginId) return
    // The vendor's official program (installed if missing), its own sign-in page.
    setSubBusy(true)
    setSubUrl(null)
    setLoginNote('Starting…')
    const off = ctl.host.onSubscriptionProgress?.((pr) => {
      if (pr.id !== loginId) return
      setLoginNote(pr.text)
      if (pr.url) setSubUrl(pr.url)
    })
    try {
      if (loginId === 'claude') await enableClaudeLogin(ctl)
      await ctl.host.connectSubscription?.(loginId)
      setLoginNote(null)
      await ctl.refreshBrains(true)
      ctl.refreshHealth()
    } catch (e) {
      setLoginNote(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : String(e))
    } finally {
      off?.()
      setSubBusy(false)
      setSubUrl(null)
    }
  }
  if (p.id === 'custom') {
    return (
      <div className="flex flex-col gap-[6px] px-[6px] pt-[2px] pb-[6px]" data-connect-box>
        <p className="px-[3px] text-[12.5px] leading-[17px] text-fg3">Any server that speaks the OpenAI API: LM Studio, Ollama or a company gateway.</p>
        <ConnectButton id="server" icon={<Settings2 size={14} strokeWidth={1.6} />} label="Add your server" onClick={() => onSettings('key-custom')} />
      </div>
    )
  }
  const sub = tab.subscription
  const plan = planOfMaker(p.id)
  // Why a copy of the program on this computer was passed over (a too-old Codex in the ChatGPT app).
  const subWhere = p.sub ? ctl.brains?.subscriptions?.[p.sub]?.where ?? null : null
  return (
    <div className="flex flex-col gap-[6px] px-[6px] pt-[2px] pb-[6px]" data-connect-box>
      <div className="flex gap-[6px]">
        {sub !== 'none' && (
          <ConnectButton
            id="subscription"
            icon={<LogIn size={14} strokeWidth={1.6} />}
            label={p.sub === 'kimi' ? 'Log in with Kimi' : 'Log in with subscription'}
            sub={sub === 'soon' ? 'Coming soon' : p.subscription ?? undefined}
            disabled={sub === 'soon' || subBusy}
            onClick={() => void login()}
          />
        )}
        {sub === 'none' && plan && (
          <ConnectButton id="plan" icon={<CreditCard size={14} strokeWidth={1.6} />} label="Use your subscription" sub={`Key from your ${p.label} plan`} onClick={() => onSettings(`key-${plan.id}`)} />
        )}
        <ConnectButton id="key" icon={<KeyRound size={14} strokeWidth={1.6} />} label="Use API key" sub={p.id === 'openrouter' ? 'Some models are free' : 'Billed per use'} onClick={() => onSettings(PASTE_API_KEY)} />
      </div>
      {noPlanNote(p.id) && <p className="px-[3px] text-[12.5px] leading-[17px] text-fg3" data-no-plan={p.id}>{noPlanNote(p.id)}</p>}
      {!loginNote && subWhere && (
        <p className="px-[3px] text-[12.5px] leading-[17px] text-fg3" data-sub-where>
          {subWhere}
        </p>
      )}
      {loginNote && (
        <div className="flex items-center gap-[8px] px-[3px] text-[12.5px] leading-[17px] text-fg3" data-login-note>
          <span className="flex-1">
            {loginNote}
            {subBusy && subUrl && (
              <>
                {' '}
                <ExtLink url={subUrl}>Open the sign-in page</ExtLink>
              </>
            )}
          </span>
          {subBusy ? (
            <button type="button" onClick={() => loginId && void ctl.host.cancelSubscription?.(loginId)} className="shrink-0 rounded-[6px] border border-line2 px-[8px] py-[2px] text-[12px] text-fg2">
              Cancel
            </button>
          ) : (
          <button type="button" onClick={() => void login()} className="shrink-0 rounded-[6px] border border-line2 px-[8px] py-[2px] text-[12px] text-fg2">
            Try again
          </button>
          )}
        </div>
      )}
    </div>
  )
}

function ConnectButton({ id, icon, label, sub, disabled, onClick }: { id: string; icon: React.ReactNode; label: string; sub?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-connect={id}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        'flex min-w-0 flex-1 flex-col items-start gap-[1px] rounded-[8px] border px-[9px] py-[7px] text-left',
        'border-line2 bg-app',
        'disabled:cursor-default disabled:opacity-50'
      )}
    >
      <span className="flex items-center gap-[6px] text-[12.5px] leading-[18px] whitespace-nowrap text-fg">
        <span className="text-fg2">{icon}</span>
        {label}
      </span>
      {sub && <span className="text-[11.5px] leading-[15px] text-fg3">{sub}</span>}
    </button>
  )
}

