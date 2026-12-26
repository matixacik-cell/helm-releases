/**
 * The Codex layout's icon rail (far left, 52 wide): Home (a blue dot when a chat has an
 * answer the user has not read), Automations, Extensions, "..." (every other Helm page,
 * plus Edit sidebar menu), a short line, then the pages the user keeps on the rail
 * (settings.sidebar: Sites, Together, Knowledge by default). At the foot: updates,
 * token activity and the user's avatar (the settings menu).
 * Sizes: 36pt circles on a 44pt pitch.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { ArrowDownToLine, CalendarCheck, Gauge, House, LayoutGrid, MoreHorizontal, Plus, RefreshCw, SquarePen } from 'lucide-react'
import { usageKeys } from '@shared/providers'
import { ApiKeyUsage } from './ApiKeyUsage'
import { useController } from '../../state/controller'
import { needsYouChats } from '../../state/store'
import { navLayout, type NavInfo } from '../../features/nav'
import { useDesktopMode } from './mode'
import { RailButton, RAIL_ICON } from './Controls'
import { useOpenPage } from '../../features/open'
import type { FeatureKey } from '../../features/keys'
import { EditSidebarSheet, useNavAction, useNavShortcuts } from '../sidebar/SidebarNav'
import { SidebarFooter } from '../sidebar/SidebarFooter'
import { AUTO_UPDATES_ENABLED } from '@shared/edition'
import { useUpdateState } from '../UpdateToast'
import { checkForUpdates } from '../../lib/updates'
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu'
import { Tooltip } from '../ui/Tooltip'
import { cx } from '../ui/cx'
import type { NavItemId } from '@shared/settings'
import { dayTotal, localDay, shortTokens, type TokenActivity } from '@shared/token-activity'
import { ACCOUNT_LABELS } from '@shared/subscription-accounts'
import { AccountIcon, AccountStatus, UsageBar, programName, useSubscriptionAccounts } from '../../features/subscriptions/accounts'

/** Always on the rail, above the line (Codex: Home, Space, Scheduled, Customize). */
const FIXED: readonly NavItemId[] = ['automations', 'skills']

/** The rail area that is open now: its name is the sidebar's big title. */
export type RailArea = 'home' | FeatureKey

export function useRailArea(): RailArea {
  const { state, ui } = useController()
  if (state.settingsPage || !ui.page) return 'home'
  return ui.page === 'friend-chat' ? 'together' : ui.page
}

export function Rail() {
  const ctl = useController()
  const { state } = ctl
  useNavShortcuts()
  const area = useRailArea()
  const openPage = useOpenPage()
  const act = useNavAction()
  const { shown, more } = navLayout(state.settings.sidebar)
  const pinned = shown.filter((i) => !FIXED.includes(i.id))
  const extra = more.filter((i) => !FIXED.includes(i.id))
  const [menu, setMenu] = useState(false)
  const [editing, setEditing] = useState(false)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  // A finished answer the user has not read anywhere (the sidebar shows which one with its own dot).
  const unread = Object.values(state.chats).some((c) => c.needsYou && c.id !== state.selectedChatId) || needsYouChats(state).length > 0

  const { openHome } = useDesktopMode()

  return (
    <nav aria-label="Tinihero areas" data-rail className="relative flex h-full w-[52px] shrink-0 flex-col items-center bg-frame pt-[87px] pb-[4.5px]">
      {/* Codex's faint line between the rail and the sidebar, below the title bar. */}
      <div aria-hidden className="pointer-events-none absolute top-[87px] right-0 bottom-0 w-px bg-line" />
      <RailButton label="Home" selected={area === 'home'} onClick={openHome} data-rail-item="home">
        <House {...RAIL_ICON} />
        {unread && <span aria-label="Unread answers" data-rail-unread className="absolute top-[3px] right-[3px] h-[9px] w-[9px] rounded-full bg-unread" />}
      </RailButton>
      <RailButton label="Automations" selected={area === 'automations'} onClick={() => openPage('automations')} data-rail-item="automations">
        <CalendarCheck {...RAIL_ICON} />
      </RailButton>
      <RailButton label="Extensions" selected={area === 'skills'} onClick={() => openPage('skills')} data-rail-item="skills">
        <LayoutGrid {...RAIL_ICON} />
      </RailButton>
      <RailButton ref={moreRef} label="More" selected={menu} onClick={() => setMenu((o) => !o)} aria-haspopup="menu" aria-expanded={menu} data-rail-item="more">
        <MoreHorizontal {...RAIL_ICON} />
      </RailButton>
      <Menu open={menu} onClose={() => setMenu(false)} anchor={moreRef} side="right" width={214} label="More">
        {extra.map((item) => (
          <MenuItem
            key={item.id}
            icon={<item.icon size={15} strokeWidth={1.5} />}
            label={item.label}
            onSelect={() => {
              setMenu(false)
              if (item.page) openPage(item.page)
              else act(item)
            }}
          />
        ))}
        {extra.length > 0 && <MenuSeparator />}
        <MenuItem
          icon={<SquarePen size={15} strokeWidth={1.5} />}
          label="Edit sidebar menu"
          onSelect={() => {
            setMenu(false)
            setEditing(true)
          }}
        />
      </Menu>
      <EditSidebarSheet open={editing} onClose={() => setEditing(false)} />
      {pinned.length > 0 && <div className="mt-[4.5px] mb-[4px] h-px w-[24px] shrink-0 bg-line2" />}
      {pinned.map((item) => (
        <PinnedButton key={item.id} item={item} selected={!!item.page && area === item.page} onClick={() => item.page ? openPage(item.page) : act(item)} />
      ))}
      <div className="flex-1" />
      {AUTO_UPDATES_ENABLED && <UpdateButton />}
      <UsageButton />
      <SidebarFooter variant="rail" />
    </nav>
  )
}

function PinnedButton({ item, selected, onClick }: { item: NavInfo; selected: boolean; onClick: () => void }) {
  return (
    <RailButton label={item.label} selected={selected} onClick={onClick} data-rail-item={item.id}>
      <item.icon {...RAIL_ICON} />
    </RailButton>
  )
}

/** Codex's white download circle when an update is waiting; otherwise a quiet "Check for updates". */
function UpdateButton() {
  const update = useUpdateState()
  const { showToast } = useController()
  const ready = update.state === 'ready' && !!update.version
  const busy = update.state === 'downloading'
  return (
    <Tooltip label={ready ? `Restart to update to Tinihero ${update.version}` : busy ? 'Downloading an update…' : 'Check for updates'} side="right">
      <button
        type="button"
        aria-label={ready ? 'Restart to update' : 'Check for updates'}
        data-rail-item="update"
        onClick={() => {
          if (ready) void window.helm?.update?.install().catch(() => undefined)
          else void checkForUpdates(showToast)
        }}
        className="own-hover no-drag group grid h-[44px] w-[44px] place-items-center"
      >
        <span
          className={cx(
            'grid h-[24px] w-[24px] place-items-center own-hover rounded-full',
            ready || busy ? 'bg-fg text-app group-hover:bg-fg2' : 'bg-ink/[0.08] text-fg2 group-hover:bg-ink/[0.14] group-hover:text-fg'
          )}
        >
          <ArrowDownToLine size={14} strokeWidth={1.8} />
        </span>
      </button>
    </Tooltip>
  )
}

/** Plan windows and Helm's local token totals. */
function UsageButton() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement | null>(null)
  return (
    <>
      <RailButton ref={ref} label="Usage" selected={open} onClick={() => setOpen((o) => !o)} aria-haspopup="dialog" aria-expanded={open} data-rail-item="activity" data-rail-usage>
        <Gauge {...RAIL_ICON} />
      </RailButton>
      <UsagePanel open={open} onClose={() => setOpen(false)} anchor={ref} side="right" />
    </>
  )
}

/** Subscription limits and token totals: the rail's Usage button, and the outline look's sidebar foot. */
export function UsagePanel({ open, onClose, anchor, side, point }: {
  open: boolean
  onClose: () => void
  anchor: RefObject<HTMLElement | null>
  /** Open at this window point instead (the floating dock's button is outside the window). */
  point?: { x: number; y: number } | null
  side: 'right' | 'top'
}) {
  const { host, dispatch, brains } = useController()
  const setOpen = (o: boolean) => { if (!o) onClose() }
  const { view, refresh, refreshing, error } = useSubscriptionAccounts(open)
  const [activity, setActivity] = useState<TokenActivity | null>(null)
  useEffect(() => {
    if (!open) return
    let live = true
    void host.tokenActivity?.get().then((a) => live && setActivity(a)).catch(() => {})
    const off = host.tokenActivity?.onChange((a) => live && setActivity(a))
    return () => {
      live = false
      off?.()
    }
  }, [open, host])
  const sum = (days: number) => {
    if (!activity) return null
    let n = 0
    for (let i = 0; i < days; i++) n += dayTotal(activity.days[localDay(Date.now() - i * 86_400_000)])
    return n
  }
  const rows: [string, number | null][] = [
    ['Today', sum(1)],
    ['7 days', sum(7)],
    ['30 days', sum(30)]
  ]
  const updated = view?.updatedAt ? Math.max(0, Math.floor((Date.now() - view.updatedAt) / 60_000)) : null
  return (
    <>
      <Menu open={open} onClose={onClose} anchor={anchor} point={point ?? null} side={side} align={side === 'top' ? 'end' : undefined} label="Usage" width={340} interactive>
        <div data-subscription-usage className="flex max-h-[min(780px,calc(100vh-25px))] min-h-0 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center gap-[8px] px-[8px] py-[8px]">
            <h2 className="flex-1 text-[16px] font-semibold text-fg">Usage</h2>
            <span className="text-[11px] text-fg3">{refreshing ? 'Refreshing…' : updated !== null ? `Updated ${updated}m ago` : ''}</span>
            <Tooltip label="Refresh usage">
              <button type="button" aria-label="Refresh usage" onClick={() => void refresh()} disabled={refreshing} className="grid size-[27px] place-items-center rounded-[7px] text-fg3 hover:text-fg disabled:opacity-50">
                <RefreshCw size={16} strokeWidth={1.6} />
              </button>
            </Tooltip>
          </div>
          <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain px-[8px]">
            {error && <div role="alert" className="px-[4px] py-[6px] text-[12px] text-err">{error}</div>}
            {view?.accounts.map((a, index, accounts) => (
              <section key={a.id} data-usage-account={a.id} className="border-t border-line2 px-[3px] py-[8px] first:border-t-0">
                <div className="mb-[5px] grid grid-cols-[27px_minmax(0,1fr)_auto_24px] items-center gap-[8px]">
                  <AccountIcon provider={a.provider} />
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium leading-[16px] text-fg">{programName(a.provider)}</div>
                    {a.email && <div className="truncate text-[11px] leading-[15px] text-fg3" title={a.email}>{a.email}</div>}
                  </div>
                  <AccountStatus account={a} />
                  {accounts[index - 1]?.provider !== a.provider && (
                    <Tooltip label={`Add ${ACCOUNT_LABELS[a.provider]} account`}>
                      <button type="button" aria-label={`Add ${ACCOUNT_LABELS[a.provider]} account`} className="grid size-[24px] shrink-0 place-items-center rounded-[6px] text-fg3 hover:text-fg"
                        onClick={() => { setOpen(false); dispatch({ type: 'settings/open', page: 'subscriptions', subscriptionAdd: a.provider }) }}>
                        <Plus size={14} strokeWidth={1.6} />
                      </button>
                    </Tooltip>
                  )}
                </div>
                {(a.provider !== 'claude' || a.fiveHour) && <UsageBar window={a.fiveHour} label="5h" title="Five-hour limit" compact />}
                {(a.provider !== 'claude' || a.weekly) && <UsageBar window={a.weekly} label="7d" title="Weekly limit" compact />}
                {a.modelWeeks?.map((w) => <UsageBar key={w.model} window={w} label={`7d ${w.model}`} title={`Weekly ${w.model} limit`} compact />)}
              </section>
            ))}
            <ApiKeyUsage setup={brains} />
            {!view?.accounts.length && !usageKeys(brains).length && <div className="px-[4px] pb-[10px] text-[12px] text-fg3">{view || !host.subscriptionAccounts ? 'No subscription accounts' : 'Checking accounts…'}</div>}
          </div>
          <div className="shrink-0 border-t border-line2 px-[7px] pt-[6px]">
            <div className="flex justify-between gap-[6px] px-[5px] py-[3px] text-[11px] text-fg3" aria-label="Tokens used">
              {rows.map(([label, n]) => (
                <div key={label} data-usage-row title={`Tokens used · ${label}`}>{label} <span className="ml-[2px] tabular-nums text-fg2">{n === null ? '—' : shortTokens(n)}</span></div>
              ))}
            </div>
            <div className="flex justify-between gap-2">
              <button type="button" className="rounded-[6px] px-[8px] py-[4px] text-[13px] text-fg2 hover:text-fg"
                onClick={() => { setOpen(false); dispatch({ type: 'settings/open', page: 'profile' }) }}>Token activity</button>
              <button type="button" className="rounded-[6px] px-[8px] py-[4px] text-[13px] text-fg2 hover:text-fg"
                onClick={() => { setOpen(false); dispatch({ type: 'settings/open', page: 'subscriptions' }) }}>All subscriptions</button>
            </div>
          </div>
        </div>
      </Menu>
    </>
  )
}
