import { useCallback, useEffect, useRef, useState } from 'react'
import { ACCOUNT_LABELS, resetTime, type AccountProvider, type SubscriptionAccountAction, type SubscriptionAccountsView, type UsageWindow } from '@shared/subscription-accounts'
import { useController } from '../../state/controller'
import { BrandIcon, subscriptionMark } from '../../components/ui/BrandIcon'
import { Tooltip } from '../../components/ui/Tooltip'
import { cx } from '../../components/ui/cx'

export type AccountRow = SubscriptionAccountsView['accounts'][number]

/** Both views read the same provider snapshots from main and poll while visible. */
export function useSubscriptionAccounts(open: boolean) {
  const { host } = useController()
  const api = host.subscriptionAccounts
  const [view, setView] = useState<SubscriptionAccountsView>()
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const version = useRef(0)
  const pending = useRef(false)
  const refresh = useCallback(async (force = true) => {
    if (!api || pending.current) return
    const id = version.current
    pending.current = true
    if (force) setRefreshing(true)
    try {
      const result = await api.get(force)
      if (id === version.current) setView(result)
      if (force) setError('')
    } catch {
      if (force) setError('Could not refresh subscription usage.')
    } finally {
      pending.current = false
      if (force) setRefreshing(false)
    }
  }, [api])
  useEffect(() => {
    if (!open) return
    void refresh(false)
    const timer = setInterval(() => void refresh(false), 3_000)
    return () => clearInterval(timer)
  }, [open, refresh])

  const act = useCallback(async (action: SubscriptionAccountAction) => {
    if (!api) return
    version.current++
    setError('')
    try {
      setView(await api.act(action))
    } catch (e) {
      setError((e instanceof Error ? e.message : 'Something went wrong.').replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      version.current++
    }
  }, [api])
  return { view, refresh, refreshing, act, error, available: !!api }
}

export function AccountIcon({ provider }: { provider: AccountProvider }) {
  return (
    <span className="grid size-[27px] shrink-0 place-items-center rounded-[7px] bg-ink/[0.065] text-fg2">
      <BrandIcon mark={provider === 'claude' ? 'claude' : subscriptionMark(provider)} size={15} />
    </span>
  )
}

export const programName = (provider: AccountProvider) => provider === 'claude' ? 'Claude Code' : provider === 'chatgpt' ? 'Codex' : ACCOUNT_LABELS[provider]

export function accountStatus(account: AccountRow): string {
  const status = savedStatus(account)
  // The last saved result shows at once; its live check is still running (a small hint).
  return account.checking ? `${status} · checking…` : status
}

function savedStatus(account: AccountRow): string {
  if (!account.connected) return 'Signed out'
  if (account.outUntil === null) return 'Plan limit reached'
  if (account.outUntil !== undefined) return `Out until ${resetTime(account.outUntil)}`
  if (account.inUse) return 'In use'
  return account.enabled ? 'Ready' : 'Off'
}

export function AccountStatus({ account }: { account: AccountRow }) {
  const out = account.outUntil !== undefined
  return (
    <span data-account-status className={cx('whitespace-nowrap text-[11px] leading-[16px]', out ? 'text-amber' : 'text-fg3', account.inUse && !out && 'font-medium text-fg')}>
      {accountStatus(account)}
    </span>
  )
}

export function relativeReset(at: number, full = false): string {
  const mins = Math.max(0, Math.ceil((at - Date.now()) / 60_000))
  const days = Math.floor(mins / 1440)
  const hours = Math.floor((mins % 1440) / 60)
  const small = mins % 60
  if (full) {
    if (days) return `${days} ${days === 1 ? 'day' : 'days'}${hours ? ` ${hours} hr` : ''}`
    return `${hours ? `${hours} hr ` : ''}${small} min`
  }
  if (days) return `${days}d${hours ? ` ${hours}h` : ''}`
  if (hours) return `${hours}h${small ? ` ${small}m` : ''}`
  return `${small}m`
}

/** `relativeReset` in whole words, for a screen reader: "5 days 7 hours". */
export function spokenReset(at: number): string {
  const units: Record<string, string> = { d: 'day', h: 'hour', m: 'minute' }
  return relativeReset(at).replace(/(\d+)([dhm])/g, (_, n: string, u: string) => `${n} ${units[u]}${n === '1' ? '' : 's'}`)
}

export function UsageBar({ window, label, title, compact, remaining }: { window?: UsageWindow; label: string; title: string; compact?: boolean; remaining?: boolean }) {
  const used = window?.used
  const shown = used === undefined ? undefined : remaining ? Math.max(0, 100 - used) : used
  const reset = window?.resetsAt
  const color = (used ?? 0) >= 95 ? 'bg-red' : (used ?? 0) >= 75 ? 'bg-amber' : 'bg-action'
  const detail = `${title}${reset ? ` · Resets in ${relativeReset(reset, true)}` : window ? '' : ' · Usage unavailable'}`
  const bar = (
    <span className="block h-[5px] min-w-[35px] overflow-hidden rounded-full bg-ink/[0.11]" aria-hidden>
      <span className={cx('block h-full rounded-full transition-[width] duration-200 ease-[var(--ease-out-quint)]', color)}
        style={{ width: `${Math.max(0, Math.min(100, shown ?? 0))}%` }} />
    </span>
  )
  return (
    <Tooltip label={detail} side="top">
      <div
        role={used === undefined ? undefined : "meter"}
        tabIndex={compact ? 0 : undefined}
        aria-label={detail}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={shown}
        aria-valuetext={remaining && shown !== undefined ? `${Math.floor(shown)}% left` : undefined}
        data-subscription-window={label}
        className={cx('min-w-0 text-[11px] leading-[15px] tabular-nums text-fg3', compact ? 'sidebar-hover-row grid grid-cols-[52px_minmax(35px,1fr)_35px_51px] items-center gap-[8px] rounded px-[3px] py-[2px]' : 'grid gap-[4px]')}
      >
        {compact ? <>
          <span className="truncate">{label}</span>{bar}
          <span className="text-right font-medium text-fg2">{used === undefined ? '—' : `${Math.floor(used)}%`}</span>
          <span className="text-right">{reset ? relativeReset(reset) : ''}</span>
        </> : <>
          <span className="flex justify-between gap-2"><span className="truncate">{label}</span><span className="font-medium text-fg2">{shown === undefined ? '—' : `${Math.floor(shown)}%${remaining ? ' left' : ''}`}</span></span>
          {bar}
          <span className="min-h-[15px] truncate">{reset ? `resets ${resetTime(reset)}` : window ? '' : 'Usage unavailable'}</span>
        </>}
      </div>
    </Tooltip>
  )
}
