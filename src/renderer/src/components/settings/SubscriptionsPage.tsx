import { API_KEY_PROVIDERS, LEAD_MAKERS, apiKeyProvider, planOfMaker } from '@shared/api-key-providers'
import { DOT_NAME } from '@shared/edition'
import { useEffect, useRef, useState } from 'react'
import { ChevronRight, GripVertical, MoreHorizontal, Plus, Trash2 } from 'lucide-react'
import { ACCOUNT_LABELS, type AccountProvider, type AccountSignInProgress, type SubscriptionAccountAction } from '@shared/subscription-accounts'
import type { ProviderId } from '@shared/providers'
import type { SubscriptionId } from '@shared/subscriptions'
import { useController } from '../../state/controller'
import { AccountStatus, UsageBar, useSubscriptionAccounts, type AccountRow } from '../../features/subscriptions/accounts'
import { Menu, MenuItem } from '../ui/Menu'
import { BrandIcon, providerMark, subscriptionMark } from '../ui/BrandIcon'
import { cx } from '../ui/cx'
import { Button, Page, Row } from './ui'
import { PasteApiKey } from './PasteApiKey'
import { useSystemInfo } from './SettingsView'
import { ClaudeLoginRow } from './ClaudeLogin'
import { CustomSettings, GateSettings, SubscriptionSettings, claudeLine, openSubscriptionSetting } from './ProviderSettings'

const switchLabel = 'When a plan runs out, Tinihero moves to the next one'

interface ProviderCard {
  id: ProviderId | 'github' | 'gate' | 'xai'
  name: string
  accounts?: AccountProvider
  subscription?: SubscriptionId
  api?: ProviderId | 'gate'
}

const ACCOUNT_CARDS: readonly string[] = ['anthropic', 'openai', 'google', 'xai', 'openrouter']
const keyCards = (lead: boolean): ProviderCard[] => API_KEY_PROVIDERS
  .filter(({ id }) => !ACCOUNT_CARDS.includes(id) && (LEAD_MAKERS as readonly string[]).includes(id) === lead)
  .map(({ id, label }) => ({ id, name: label, api: id, ...(id === 'moonshotai' ? { subscription: 'kimi' as const } : {}) }))

const PROVIDERS: readonly ProviderCard[] = [
  ...keyCards(true),
  { id: 'anthropic', name: 'Claude', accounts: 'claude', api: 'anthropic' },
  { id: 'openai', name: 'ChatGPT', accounts: 'chatgpt', subscription: 'chatgpt', api: 'openai' },
  { id: 'google', name: 'Google AI', accounts: 'gemini', subscription: 'gemini', api: 'google' },
  { id: 'xai', name: 'xAI / Grok', api: 'xai' },
  { id: 'github', name: 'GitHub Copilot', subscription: 'copilot' },
  { id: 'openrouter', name: 'OpenRouter', api: 'openrouter' },
  ...keyCards(false),
  { id: 'custom', name: 'Your own server', api: 'custom' },
  { id: 'gate', name: 'Private DeepSeek server', api: 'gate' }
]

function planLabel(provider: string, plan?: string | null): string {
  if (!plan) return 'Subscription'
  const name = plan.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase())
  return name.toLowerCase().startsWith(provider.toLowerCase()) ? name : `${provider} ${name}`
}

export function SubscriptionsPage() {

  const ctl = useController()
  const [systemInfo] = useSystemInfo()
  const { view, act, error, available } = useSubscriptionAccounts(true)
  const [progress, setProgress] = useState<Partial<Record<AccountProvider, AccountSignInProgress>>>({})
  const [adding, setAdding] = useState<AccountProvider[]>([])
  const [drag, setDrag] = useState<string>()
  const [over, setOver] = useState<string>()
  useEffect(() => { void ctl.refreshBrains() }, [ctl.refreshBrains])
  useEffect(() => ctl.host.subscriptionAccounts?.onProgress((p) => setProgress((current) => ({ ...current, [p.provider]: p }))), [ctl.host])
  const add = async (provider: AccountProvider) => {
    setAdding((current) => [...current, provider])
    await act({ kind: 'add', provider })
    setAdding((current) => current.filter((p) => p !== provider))
    setProgress((current) => ({ ...current, [provider]: undefined }))
    await ctl.refreshBrains()
    ctl.refreshHealth()
  }
  const addRequest = ctl.state.subscriptionAdd
  const request = useRef<AccountProvider | undefined>(undefined)
  useEffect(() => {
    if (!addRequest) {
      request.current = undefined
      return
    }
    if (!available || request.current === addRequest) return
    request.current = addRequest
    ctl.dispatch({ type: 'settings/open', page: 'subscriptions' })
    void add(addRequest)
  }, [addRequest, available])

  const clearDrag = () => { setDrag(undefined); setOver(undefined) }
  const drop = (before: string | null) => {
    if (drag && drag !== before) void act({ kind: 'move', id: drag, before })
    clearDrag()
  }
  return (
    <Page title="Subscriptions" description="Manage the accounts and API keys you use in Tinihero." wide>
      <div className="space-y-[10px]">
        <PasteApiKey onAdvanced={() => openSubscriptionSetting(ctl, 'key-custom')} />
        {error && <p className="px-[16px] text-[13px] text-err" role="alert">{error}</p>}
        {PROVIDERS.filter((p) => p.id !== 'gate' || ctl.brains?.gate || systemInfo?.tokenSet).map((provider) => {
          const accountProvider = provider.accounts
          const rows = view?.accounts.filter((a) => a.provider === accountProvider) ?? []
          const signedIn = rows.filter((a) => a.connected)
          const status = provider.subscription && ctl.brains?.subscriptions?.[provider.subscription]
          const legacy = !accountProvider && status && status.connected ? status : null
          const hasKey = provider.api && provider.api !== 'gate' && ctl.brains?.keys.includes(provider.api)
          const grok = provider.id === 'xai' && !!ctl.brains?.keys.includes('openrouter') &&
            ctl.brains.openrouter?.models.some((m) => m.id.startsWith('x-ai/'))
          // A maker's monthly plan proves itself with a key of its own (Kimi, MiniMax, Qwen).
          const makerPlan = planOfMaker(provider.api)
          const keyMaker = provider.api && apiKeyProvider(provider.api)?.id
          const hasPlan = !!makerPlan && !!ctl.brains?.keys.includes(makerPlan.id)
          const subscription = signedIn.length > 0 || !!legacy || hasPlan
          const apiReady = provider.id === 'custom' ? !!ctl.brains?.custom : provider.id === 'gate' ? !!ctl.brains?.gate : !!hasKey
          const ready = signedIn.some((row) => row.inUse || (row.enabled && row.outUntil === undefined)) || !!legacy || hasPlan || apiReady || !!grok
          const connected = subscription || apiReady || grok || provider.id === 'gate'
          const connection = provider.id === 'xai' && !hasKey && grok ? 'Via OpenRouter' :
            subscription && hasKey ? 'Subscription and API key' :
            !connected && (accountProvider || makerPlan) && provider.api ? 'Subscription or API key' :
            subscription || (!hasKey && (accountProvider || provider.subscription)) ? 'Subscription' :
            provider.id === 'custom' || provider.id === 'gate' ? 'OpenAI-compatible API' : 'API key'
          const signingIn = accountProvider ? adding.includes(accountProvider) : false
          const signIn = accountProvider ? progress[accountProvider] : undefined
          // Not logged in to Claude: its login is the first thing in the card. After that it is one more setting.
          const claudeFirst = provider.id === 'anthropic' && !!ctl.brains && claudeLine(ctl.brains).ok !== true
          // Only cards with something to set have the fold.
          const details = !!provider.accounts && !!status && !!(status.where || status.problem)
          const hasSettings = (provider.id === 'anthropic' && !claudeFirst) || ['xai', 'github', 'custom', 'gate'].includes(provider.id) || details
          const dragHere = rows.some((a) => a.id === drag)
          // Saved accounts show at once; a provider whose live check still runs says so, not "Not connected".
          const summary = ready ? 'Ready' : connected ? 'Unavailable' : (accountProvider && available && (!view || view.checking?.includes(accountProvider))) || !ctl.brains ? 'Checking…' : 'Not connected'
          return (
            <section key={provider.id} aria-label={provider.name} data-subscription-provider={provider.id}
              data-provider-card={accountProvider ? `accounts-${accountProvider}` : provider.id}
              className="rounded-[12px] border border-line2 bg-raised">
              <header className="flex min-h-[68px] flex-wrap items-center gap-[10px] px-[16px] py-[12px]">
                <div className="grid size-[34px] shrink-0 place-items-center rounded-[8px] bg-ink/[0.065] text-fg2">
                  <BrandIcon mark={provider.id === 'github' ? subscriptionMark('copilot') : providerMark(provider.id)} size={19} />
                </div>
                <div className="min-w-[118px] flex-1">
                  <h2 className="truncate text-[15px] leading-[21px] font-semibold text-fg">{provider.name}</h2>
                  <p className="text-[12px] leading-[18px] text-fg3">{connection}</p>
                </div>
                <div className="ml-auto flex items-center gap-[8px]">
                  <span data-provider-status className={cx('whitespace-nowrap rounded-[6px] bg-ink/[0.05] px-[8px] py-[3px] text-[12px]', ready ? 'text-fg' : 'text-fg3')}>{summary}</span>
                  {accountProvider && (signingIn
                    ? <Button tone="ghost" onClick={() => void act({ kind: 'cancel', provider: accountProvider })}>Cancel sign-in</Button>
                    : claudeFirst && !rows.length ? null : <Button tone="ghost" data-add-account={accountProvider} onClick={() => void add(accountProvider)} disabled={!available}>
                      <Plus size={16} aria-hidden /> Add account
                    </Button>)}
                </div>
              </header>

              {!!rows.length && (
                <div className="mx-[16px] border-t border-line2 divide-y divide-line2">
                  {rows.map((row, i) => (
                    <SettingsAccount key={row.id} account={row} providerName={provider.name} position={i} rows={rows} act={act}
                      dragging={drag === row.id}
                      dropBefore={over === row.id}
                      onDrag={() => setDrag(row.id)}
                      onDragEnd={clearDrag}
                      onDragOver={dragHere ? () => setOver(row.id) : undefined}
                      onDrop={dragHere ? () => drop(row.id) : undefined}
                    />
                  ))}
                  {dragHere && <div className={cx('grid h-6 place-items-center text-[11px] text-fg3', over === 'end' && 'bg-ink/[0.08]')} onDragOver={(e) => { e.preventDefault(); setOver('end') }} onDrop={(e) => { e.preventDefault(); drop(null) }}>Drop at end</div>}
                </div>
              )}
              {legacy && provider.id === 'github' && <div className="mx-[16px] flex flex-wrap items-center gap-x-[10px] border-t border-line2 py-[10px] text-[13px]">
                <span className="text-fg">{planLabel(provider.name, legacy.plan)}</span>
                {legacy.account && <span className="truncate text-fg3">{legacy.account}</span>}
              </div>}
              {signingIn && <div className="mx-[16px] border-t border-line2">
                <Row label={signIn?.text ?? 'Opening sign-in…'} hint={signIn?.url && (
                  <button type="button" className="underline underline-offset-2 hover:text-fg" onClick={() => void ctl.host.openExternal?.(signIn.url!)}>Open sign-in page</button>
                )} />
              </div>}

              {claudeFirst && !signingIn && <ClaudeLoginRow id="claude-status" label="Subscription" card />}
              {provider.subscription === 'kimi' && <SubscriptionSettings id="kimi" inCard />}
              {keyMaker && <PasteApiKey provider={keyMaker} />}
              {hasSettings && <details className="subscription-provider-settings group border-t border-line2">
                <summary aria-label={`${provider.name} settings`} className="sidebar-hover-row flex min-h-[38px] cursor-pointer list-none items-center gap-[6px] rounded-b-[15px] px-[16px] text-[13px] text-fg2 focus-visible:outline focus-visible:outline-focus">
                  <ChevronRight size={14} className="text-fg3 transition-transform group-open:rotate-90" aria-hidden />
                  Settings
                </summary>
                <div className="mx-[16px] divide-y divide-line2">
                  {provider.id === 'anthropic' && <ClaudeLoginRow id="claude-status" label="Claude Code" />}
                  {provider.id === 'xai' && (
                    <Row id="grok-openrouter" label="Grok through OpenRouter" hint="Use your OpenRouter key to access Grok models.">
                      <Button onClick={() => openSubscriptionSetting(ctl, 'key-openrouter')}>OpenRouter settings</Button>
                    </Row>
                  )}
                  {provider.id === 'github' && provider.subscription && <SubscriptionSettings id={provider.subscription} />}
                  {details && status && (
                    <Row id={`sub-${provider.subscription}`} label="Connection details" hint={status.where ?? status.problem} />
                  )}
                  {provider.id === 'custom' ? <CustomSettings /> : provider.id === 'gate' ? <GateSettings /> : null}
                </div>
              </details>}
            </section>
          )
        })}
        <div className="rounded-[12px] border border-line2 bg-raised px-[16px]">
          <Row id="subscription-auto-switch" label={switchLabel}>
            <AccountSwitch label={switchLabel} on={view?.autoSwitch ?? true} disabled={!view} change={(enabled) => void act({ kind: 'auto', enabled })} />
          </Row>
        </div>
      </div>
    </Page>
  )
}

function AccountSwitch({ label, on, change, disabled }: { label: string; on: boolean; change: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-label={label} aria-checked={on} disabled={disabled} onClick={() => change(!on)}
      className={cx('relative h-[20px] w-[35px] shrink-0 rounded-full [transition:background-color_var(--hover-fade)] disabled:opacity-45', on ? 'bg-fg2 hover:bg-fg' : 'bg-ink/[0.17] hover:bg-ink/[0.26]')}>
      <span className={cx('absolute top-[2px] size-[16px] rounded-full bg-app transition-[left]', on ? 'left-[17px]' : 'left-[2px]')} />
    </button>
  )
}

function SettingsAccount({ account: row, providerName, position, rows, act, dragging, dropBefore, onDrag, onDragEnd, onDragOver, onDrop }: {
  account: AccountRow
  providerName: string
  position: number
  rows: AccountRow[]
  act: (action: SubscriptionAccountAction) => Promise<void>
  dragging: boolean
  dropBefore: boolean
  onDrag: () => void
  onDragEnd: () => void
  onDragOver?: () => void
  onDrop?: () => void
}) {
  const [menu, setMenu] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const name = row.email ?? (row.connected ? 'Email unavailable' : 'Signed out')
  const showFiveHour = row.provider !== 'claude' || !!row.fiveHour
  const showWeekly = row.provider !== 'claude' || !!row.weekly
  const move = (delta: number) => {
    if (position + delta < 0 || position + delta >= rows.length) return
    const before = rows[position + (delta < 0 ? -1 : 2)]?.id ?? null
    void act({ kind: 'move', id: row.id, before })
  }
  const menuAction = (action: () => void) => { setMenu(false); action() }
  return (
    <div data-subscription-account={row.id} className={cx('subscription-settings-account relative grid items-center gap-x-[12px] gap-y-[8px] py-[12px]', dragging && 'opacity-50', dropBefore && 'shadow-[inset_0_2px_0_var(--color-fg3)]')}
      onDragOver={onDragOver && ((e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; onDragOver() })}
      onDrop={onDrop && ((e) => { e.preventDefault(); onDrop() })}>
      <button type="button" draggable={rows.length > 1} disabled={rows.length < 2}
        aria-label={`Reorder ${name}. Use Up or Down to move.`}
        onDragStart={(e) => { e.dataTransfer.setData('text/plain', row.id); e.dataTransfer.effectAllowed = 'move'; onDrag() }} onDragEnd={onDragEnd}
        onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); move(e.key === 'ArrowUp' ? -1 : 1) } }}
        data-account-grip className="-ml-[5px] grid h-8 w-[20px] cursor-grab place-items-center rounded text-fg3 hover:text-fg active:cursor-grabbing disabled:opacity-30">
        <GripVertical size={16} aria-hidden />
      </button>
      <div data-account-identity className="min-w-0">
        <div className="truncate text-[13px] font-medium leading-[19px] text-fg">{planLabel(providerName, row.plan)}</div>
        <div className="flex flex-wrap items-center gap-x-[7px]">
          {row.email && <span className="min-w-0 truncate text-[12px] leading-[16px] text-fg3" title={name}>{name}</span>}
          <AccountStatus account={row} />
        </div>
      </div>
      {(showFiveHour || showWeekly) && <div data-account-shared-windows className="grid auto-cols-fr grid-flow-col gap-[12px]">
        {showFiveHour && <UsageBar window={row.fiveHour} label="5 hours" title="Five-hour limit" remaining />}
        {showWeekly && <UsageBar window={row.weekly} label="Weekly" title="Weekly limit" remaining />}
      </div>}
      <div data-account-actions className="flex items-center justify-end gap-[7px]">
        <AccountSwitch on={row.enabled} label={`Use ${name}`} change={(enabled) => void act({ kind: 'enable', id: row.id, enabled })} />
        <button type="button" ref={anchor} aria-label={`Options for ${name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}
          className="grid size-[28px] place-items-center rounded-[7px] text-fg3 hover:text-fg">
          <MoreHorizontal size={16} />
        </button>
      </div>
      {row.modelWeeks?.map((w) => <div key={w.model} data-account-model-window><UsageBar window={w} label={`Weekly · ${w.model}`} title={`Weekly ${w.model} limit`} remaining /></div>)}
      <Menu open={menu} onClose={() => setMenu(false)} anchor={anchor} align="end" label={`Options for ${name}`} width={160}>
        {rows.length > 1 && <MenuItem label="Move up" disabled={position === 0} onSelect={() => menuAction(() => move(-1))} />}
        {rows.length > 1 && <MenuItem label="Move down" disabled={position === rows.length - 1} onSelect={() => menuAction(() => move(1))} />}
        <MenuItem label="Remove account" icon={<Trash2 size={13} />} danger onSelect={() => menuAction(() => void act({ kind: 'remove', id: row.id }))} />
      </Menu>
    </div>
  )
}
