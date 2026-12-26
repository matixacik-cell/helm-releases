/**
 * Settings > Profile in the workspace look: who the user is on top, four numbers of the year, the user's plan and
 * sign-out. The year's activity, the user's workspaces and the other counts open under "Activity".
 */
import { useMemo, useState } from 'react'
import { RiArrowDownSLine, RiBriefcaseLine, RiLogoutBoxRLine } from '@remixicon/react'
import { SUBSCRIPTIONS } from '@shared/subscriptions'
import { dayTotal, shortTokens, type TokenActivity } from '@shared/token-activity'
import { useController } from '../../state/controller'
import type { HelmStats } from '../../lib/stats'
import { Avatar } from '../Avatar'
import { AvatarPickerSheet } from '../together/AvatarPicker'
import { useSettings } from './SettingsView'
import { ChatActivity } from './ChatActivity'
import { EditCard, Heatmap, StatGrid, TopWorkspaces } from './ProfilePage'

const YEAR_MS = 365 * 86_400_000

/** A faint grid of dots behind the top of the page. */
export function ProfileDots() {
  return (
    <svg className="workspace-profile-dots" aria-hidden>
      <pattern id="profile-dots" width={8} height={8} patternUnits="userSpaceOnUse"><rect x={4.75} y={4.75} width={1} height={1} fill="currentColor" /></pattern>
      <rect width="100%" height="100%" fill="url(#profile-dots)" />
    </svg>
  )
}

export function WorkspaceProfile({ stats, tokens }: { stats: HelmStats; tokens: TokenActivity | null }) {
  const ctl = useController()
  const [settings, update] = useSettings()
  const p = settings.profile
  const [editing, setEditing] = useState(false)
  const [picking, setPicking] = useState(false)
  const [open, setOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const { year, peak } = useMemo(() => {
    const from = new Date(Date.now() - YEAR_MS).toISOString().slice(0, 10)
    const days = Object.entries(tokens?.days ?? {}).filter(([day]) => day >= from).map(([, models]) => dayTotal(models))
    return { year: days.reduce((a, b) => a + b, 0), peak: Math.max(0, ...days) }
  }, [tokens])
  // The subscription the user is signed in with (the first one): its account, its plan, its own sign-out.
  const sub = SUBSCRIPTIONS.find((s) => ctl.brains?.subscriptions?.[s.id]?.connected)
  const account = sub && ctl.brains?.subscriptions?.[sub.id]
  const plan = account?.plan ? account.plan[0]!.toUpperCase() + account.plan.slice(1) : sub ? sub.label : ctl.brains?.claude.loggedIn ? 'Claude' : 'None'
  const signOut = async () => {
    if (!sub) return
    setLeaving(true)
    try {
      const st = await ctl.host.disconnectSubscription?.(sub.id)
      if (st?.note) ctl.showToast(st.note)
      await ctl.refreshBrains()
      ctl.refreshHealth()
    } catch {
      ctl.showToast(`Tinihero could not sign out of ${sub.label}.`)
    } finally {
      setLeaving(false)
    }
  }
  const photo = async () => {
    const [file] = (await ctl.host.pickFiles?.().catch(() => [])) ?? []
    if (!file) return
    const url = await ctl.host.avatarFromFile?.(file).catch(() => null)
    if (url) update((s) => ({ ...s, profile: { ...s.profile, photo: url } }))
    else ctl.showToast('That file is not a picture Tinihero can use.')
  }
  const numbers: [string, string][] = [
    ['Past-year Tokens', shortTokens(year)],
    ['Daily Peak Tokens', shortTokens(peak)],
    ['Current streak', String(stats.streak)],
    ['Total active days', String(stats.activeDays)]
  ]
  return (
    <div className="workspace-profile" data-settings-page="Profile">
      <div data-setting="profile-name">
        <button type="button" className="own-hover workspace-profile-picture" onClick={() => setPicking(true)} aria-label="Change your character" data-avatar-edit>
          <Avatar size={96} radius={44} />
          <span aria-hidden data-picture-label>Edit</span>
        </button>
        <div className="workspace-profile-who">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-[8px]">
              <h1>{p.name || 'You'}</h1>
              {p.bio && (
                <span className="workspace-profile-bio">
                  <RiBriefcaseLine size={12} aria-hidden />
                  <span className="truncate">{p.bio}</span>
                </span>
              )}
            </div>
            <p>{account?.account ?? 'Add a line about you with Edit'}</p>
          </div>
          <div className="workspace-profile-actions">
            <button type="button" onClick={() => setEditing((e) => !e)} aria-expanded={editing} data-profile-edit>{editing ? 'Done' : 'Edit'}</button>
            <button type="button" onClick={() => void photo()}>Photo</button>
            <button type="button" onClick={() => setPicking(true)}>Avatar</button>
          </div>
        </div>
        {editing && <EditCard settings={settings} update={update} onDone={() => setEditing(false)} />}
        {picking && <AvatarPickerSheet onClose={() => setPicking(false)} />}
      </div>
      <section data-setting="profile-stats">
        <button type="button" className="workspace-profile-more" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-profile-activity>
          Activity <RiArrowDownSLine size={14} aria-hidden />
        </button>
        <div className="workspace-profile-numbers">
          {numbers.map(([label, value]) => (
            <div key={label} data-number={label}>
              <span>{value}</span>
              <span>{label}</span>
            </div>
          ))}
        </div>
        {open && (
          <div className="mt-[24px] flex flex-col gap-[24px]" data-profile-details>
            <Heatmap activity={tokens} />
            <ChatActivity chats={ctl.state.chats} />
            <StatGrid stats={stats} />
            <TopWorkspaces stats={stats} />
          </div>
        )}
      </section>
      <section>
        <h2>Account &amp; subscription</h2>
        <div className="workspace-profile-card">
          <div>
            <div className="min-w-0 flex-1">
              <span>Current plan</span>
              <span>The subscription plan for this account</span>
            </div>
            <button type="button" className="workspace-profile-plan" onClick={() => ctl.dispatch({ type: 'settings/open', page: 'subscriptions' })} title="Open Subscriptions">{plan}</button>
          </div>
          {sub && (
            <div>
              <div className="min-w-0 flex-1">
                <span>Sign out</span>
                <span>Remove credentials from this device. Local tasks and settings are kept.</span>
              </div>
              <button type="button" className="workspace-profile-out" disabled={leaving} onClick={() => void signOut()} aria-label={`Sign out of ${sub.label}`}>
                <RiLogoutBoxRLine size={14} aria-hidden /> Sign out
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
