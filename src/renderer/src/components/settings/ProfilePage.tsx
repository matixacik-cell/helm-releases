/**
 * Settings > Profile:
 * a big avatar (photo, or initials in a picked shape and color), name, a one-line
 * bio and Edit; stat cards that count up when the page opens; a year of
 * activity as a GitHub-style heatmap of tokens across every model (month +
 * weekday labels, 5-step legend, per-provider totals on hover, today outlined);
 * and the workspaces the user uses most. Stats are
 * counted from the chats on this computer, tokens from the history files
 * (src/main/token-activity). Reduce motion = numbers and cells appear at once.
 */
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { Camera, FileDiff, Flame, FolderOpen, ListTodo, CalendarDays, Trophy, type LucideProps } from 'lucide-react'
import type { HelmSettings } from '@shared/settings'
import { MODELS } from '@shared/models'
import { useController } from '../../state/controller'
import { computeStats, dayKey, type HelmStats } from '../../lib/stats'
import { dayTotal, familiesOf, shortTokens, tokenLevel, tokenTip, type TokenActivity } from '@shared/token-activity'
import { Avatar } from '../Avatar'
import { AvatarPickerSheet } from '../together/AvatarPicker'
import { BrandIcon, modelMark } from '../ui/BrandIcon'
import { ALL_FAMILIES } from '@shared/model-family'
import type { BrandMark } from '../ui/brandMarkPaths'
import { WorkspaceGlyph } from '../WorkspaceIcon'
import { cx } from '../ui/cx'
import { Button, TextField } from './ui'
import { useSettings } from './SettingsView'
import { Accent } from '../ui/Accent'
import { workspaceLook } from '../../lib/workspace-look'
import { WorkspaceProfile } from './WorkspaceProfile'

/* ------------------------------------------------------------------ page */

function useTokenActivity(): TokenActivity | null {
  const { host } = useController()
  const [activity, setActivity] = useState<TokenActivity | null>(null)
  useEffect(() => {
    let live = true
    void host.tokenActivity
      ?.get()
      .then((a) => {
        if (live) setActivity(a)
      })
      .catch(() => undefined)
    const off = host.tokenActivity?.onChange(setActivity)
    return () => {
      live = false
      off?.()
    }
  }, [host])
  return activity
}

export function ProfilePage() {
  const { state } = useController()
  const tokens = useTokenActivity()
  const stats = useMemo(() => computeStats(Object.values(state.chats)), [state.chats])
  if (workspaceLook(state.settings.appearance)) return <WorkspaceProfile stats={stats} tokens={tokens} />
  return (
    <div className="settings-page mx-auto w-full max-w-[860px] px-[32px] pt-[30px] pb-[72px]" data-settings-page="Profile">
      <Header />
      <div className="mt-[30px] flex flex-col gap-[30px]">
        <section className="settings-group" data-setting="profile-stats">
          <StatGrid stats={stats} />
        </section>
        <section className="settings-group">
          <h2 className="mb-[12px] px-[4px] text-[13.5px] text-fg3">Activity</h2>
          <Heatmap activity={tokens} />
        </section>
        <section className="settings-group">
          <h2 className="mb-[12px] px-[4px] text-[13.5px] text-fg3">Top workspaces</h2>
          <TopWorkspaces stats={stats} />
        </section>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ header + edit */

function Header() {
  const [s, update] = useSettings()
  const p = s.profile
  const [editing, setEditing] = useState(false)
  const [picking, setPicking] = useState(false)
  return (
    <div data-setting="profile-name">
      <div className="flex items-start gap-[20px]">
        <button type="button" onClick={() => setPicking(true)} aria-label="Change your character" className="shrink-0 rounded-[20px]" data-avatar-edit>
          <Avatar size={76} radius={20} fontSize={30} className="font-display" />
        </button>
        <div className="min-w-0 flex-1 pt-[6px]">
          <h1 className="truncate font-display text-[26px] leading-[34px] font-medium tracking-[-0.018em] text-fg">
            <Accent where="profile">{p.name || 'You'}</Accent>
          </h1>
          <p className={cx('mt-[3px] truncate text-[14px] leading-[20px]', p.bio ? 'text-fg2' : 'text-fg4')}>{p.bio || 'Add a line about you'}</p>
        </div>
        <Button className="mt-[8px]" onClick={() => setEditing((e) => !e)} aria-expanded={editing} data-profile-edit>
          {editing ? 'Done' : 'Edit'}
        </Button>
      </div>
      {editing && <EditCard settings={s} update={update} onDone={() => setEditing(false)} />}
      {picking && <AvatarPickerSheet onClose={() => setPicking(false)} />}
    </div>
  )
}

export function EditCard({ settings, update, onDone }: { settings: HelmSettings; update: (fn: (s: HelmSettings) => HelmSettings) => void; onDone: () => void }) {
  const ctl = useController()
  const p = settings.profile
  const [name, setName] = useState(p.name)
  const [bio, setBio] = useState(p.bio)
  const setProfile = (patch: Partial<HelmSettings['profile']>) => update((x) => ({ ...x, profile: { ...x.profile, ...patch } }))
  const saveText = () => setProfile({ name: name.trim().slice(0, 60), bio: bio.trim().slice(0, 120) })
  const upload = async () => {
    const [file] = (await ctl.host.pickFiles?.().catch(() => [])) ?? []
    if (!file) return
    const url = await ctl.host.avatarFromFile?.(file).catch(() => null)
    if (url) setProfile({ photo: url })
    else ctl.showToast('That file is not a picture Tinihero can use.')
  }
  return (
    <div className="card-enter mt-[18px] rounded-[14px] border border-line2 bg-raised p-[18px]" data-profile-editor>
      <div className="grid grid-cols-2 gap-[14px]">
        <label className="flex flex-col gap-[6px]">
          <span className="text-[12.5px] text-fg3">Name</span>
          <TextField aria-label="Your name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={saveText} onKeyDown={(e) => e.key === 'Enter' && saveText()} />
        </label>
        <label className="flex flex-col gap-[6px]">
          <span className="text-[12.5px] text-fg3">About you (one line)</span>
          <TextField aria-label="Your bio" value={bio} maxLength={120} placeholder="Builds websites for local shops" onChange={(e) => setBio(e.target.value)} onBlur={saveText} onKeyDown={(e) => e.key === 'Enter' && saveText()} />
        </label>
      </div>
      <div className="mt-[16px] flex items-center justify-end gap-[16px]">
        <div className="flex gap-[8px]">
          {p.photo && (
            <Button tone="ghost" onClick={() => setProfile({ photo: '' })}>
              Remove photo
            </Button>
          )}
          <Button onClick={() => void upload()} data-profile-photo>
            <Camera size={14} strokeWidth={1.6} />
            {p.photo ? 'Change photo' : 'Upload photo'}
          </Button>
          <Button
            tone="primary"
            onClick={() => {
              saveText()
              onDone()
            }}
          >
            Done
          </Button>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ stats */

export function StatGrid({ stats }: { stats: HelmStats }) {
  const top = stats.topModel
  const model = top ? (MODELS[top.brain].models.find((m) => m.id === top.model)?.label ?? top.model ?? MODELS[top.brain].models[0]?.label ?? '') : ''
  return (
    <div className="grid grid-cols-4 gap-[10px]">
      <Stat icon={ListTodo} label="Tasks" value={stats.chats} />
      <Stat icon={CalendarDays} label="Active days" value={stats.activeDays} />
      <Stat icon={Flame} label="Current streak" accent value={stats.streak} unit={stats.streak === 1 ? 'day' : 'days'} />
      <Stat icon={Trophy} label="Longest streak" value={stats.longestStreak} unit={stats.longestStreak === 1 ? 'day' : 'days'} />
      <Stat icon={FileDiff} label="Files changed" value={stats.filesChanged} />
      <div className="col-span-2 flex flex-col justify-between rounded-[12px] border border-line2 bg-raised px-[16px] py-[14px]" data-stat="Most-used model">
        <span className="text-[12.5px] text-fg3">Most-used model</span>
        {top ? (
          <span className="mt-[8px] flex min-w-0 items-center gap-[9px]">
            <BrandIcon mark={modelMark(top.brain, top.model)} size={20} className="text-fg" />
            <span className="truncate font-display text-[19px] leading-[26px] font-medium text-fg">{model}</span>
            <span className="ml-auto shrink-0 text-[12.5px] text-fg3 tabular-nums">{top.messages.toLocaleString('en-US')} messages</span>
          </span>
        ) : (
          <span className="mt-[8px] text-[14px] text-fg4">None yet</span>
        )}
      </div>
    </div>
  )
}

function Stat({ icon: Icon, label, value, unit, accent }: { icon: ComponentType<LucideProps>; label: string; value: number; unit?: string; accent?: boolean }) {
  // Shown at once (opening a page is instant; no count-up).
  const n = value
  return (
    <div className="flex flex-col rounded-[12px] border border-line2 bg-raised px-[16px] py-[14px]" data-stat={label} data-value={value}>
      <span className="flex items-center gap-[6px] text-[12.5px] text-fg3">
        <Icon size={13} strokeWidth={1.6} className="text-fg4" />
        {label}
      </span>
      <span className="mt-[8px] flex items-baseline gap-[5px]">
        <span className="font-display text-[28px] leading-[32px] font-medium tracking-[-0.02em] text-fg tabular-nums">{accent && n > 0 ? <Accent where="profile">{n.toLocaleString('en-US')}</Accent> : n.toLocaleString('en-US')}</span>
        {unit && <span className="text-[12.5px] text-fg4">{unit}</span>}
      </span>
    </div>
  )
}

/* ------------------------------------------------------------------ heatmap */

const WEEKS = 53
const CELL = 11
const GAP = 3
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LEVELS = ['bg-ink/[0.06]', 'bg-action/30', 'bg-action/50', 'bg-action/75', 'bg-action'] as const

interface Cell {
  key: string
  date: Date
  n: number
  future: boolean
}

export function heatmapWeeks(perDay: Map<string, number>, today = new Date()): Cell[][] {
  const end = new Date(today)
  end.setHours(12, 0, 0, 0)
  // Columns start on Monday; the last column holds this week.
  const start = new Date(end)
  start.setDate(start.getDate() - ((end.getDay() + 6) % 7) - (WEEKS - 1) * 7)
  const weeks: Cell[][] = []
  for (let w = 0; w < WEEKS; w++) {
    const col: Cell[] = []
    for (let d = 0; d < 7; d++) {
      const date = new Date(start)
      date.setDate(start.getDate() + w * 7 + d)
      const key = dayKey(date.getTime())
      col.push({ key, date, n: perDay.get(key) ?? 0, future: date > end })
    }
    weeks.push(col)
  }
  return weeks
}

const TIP_WIDTH = 184
const TIP_DATE = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
/** Each family's mark in the tooltip (shared/model-family.ts): the same list as the model marks. */
const ACTIVITY_MARKS: Partial<Record<string, BrandMark>> = Object.fromEntries(ALL_FAMILIES.map((f) => [f.name, f.mark]))

export function Heatmap({ activity }: { activity: TokenActivity | null }) {
  const days = activity?.days
  const perDay = useMemo(() => new Map(Object.entries(days ?? {}).map(([k, models]) => [k, dayTotal(models)])), [days])
  const all = useMemo(() => heatmapWeeks(perDay), [perDay])
  // The year on the grid: its total, and its days with tokens for the color steps.
  const shown = useMemo(() => all.flat().filter((c) => !c.future && c.n > 0).map((c) => c.n), [all])
  const sorted = useMemo(() => [...shown].sort((a, b) => a - b), [shown])
  const total = shown.reduce((a, b) => a + b, 0)
  // A narrow window shows the most recent weeks that fit (never a sideways scroll).
  const [fit, setFit] = useState(WEEKS)
  const box = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setFit(Math.max(10, Math.min(WEEKS, Math.floor((el.clientWidth - 30 + GAP) / (CELL + GAP))))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const weeks = all.slice(all.length - fit)
  const todayKey = dayKey(Date.now())
  const [tip, setTip] = useState<{ cell: Cell; x: number; y: number } | null>(null)
  const tipModels = tip ? days?.[tip.cell.key] : undefined
  const tipProviders = familiesOf(tipModels)
  const tipDate = tip ? TIP_DATE.format(tip.cell.date) : ''
  const show = (c: Cell, el: HTMLElement) => {
    const b = box.current?.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    if (!b) return
    // Keep the popover inside the heatmap's horizontal bounds.
    const half = Math.min(TIP_WIDTH, b.width) / 2
    const x = Math.min(Math.max(r.left - b.left + r.width / 2, half), b.width - half)
    setTip({ cell: c, x, y: r.top - b.top })
  }
  return (
    <div className="rounded-[14px] border border-line2 bg-raised px-[20px] pt-[16px] pb-[14px]">
      <div ref={box} className="relative pt-[30px] -mt-[30px]" onMouseLeave={() => setTip(null)}>
        <div className="flex w-max flex-col" aria-label="Tokens per day, last 12 months" role="img">
          {/* Month labels over the first column of each month. */}
          <div className="ml-[30px] flex h-[18px] text-[11.5px] text-fg4" style={{ gap: GAP }}>
            {weeks.map((col, i) => {
              const first = col.find((c) => c.date.getDate() <= 7 && c.date.getDay() === 1)
              return (
                <span key={i} className="relative" style={{ width: CELL }}>
                  {first && i < weeks.length - 2 && <span className="absolute left-0 whitespace-nowrap">{MONTHS[first.date.getMonth()]}</span>}
                </span>
              )
            })}
          </div>
          <div className="flex">
            <div className="flex w-[30px] shrink-0 flex-col text-[11px] leading-[11px] text-fg4" style={{ gap: GAP }}>
              {['Mon', '', 'Wed', '', 'Fri', '', ''].map((d, i) => (
                <span key={i} style={{ height: CELL }}>
                  {d}
                </span>
              ))}
            </div>
            <div className="flex" style={{ gap: GAP }} data-heatmap>
              {weeks.map((col, w) => (
                <div key={w} className="flex flex-col" style={{ gap: GAP }}>
                  {col.map((c) =>
                    c.future ? (
                      <span key={c.key} style={{ width: CELL, height: CELL }} />
                    ) : (
                      <span
                        key={c.key}
                        data-day={c.key}
                        data-level={tokenLevel(c.n, sorted)}
                        onMouseEnter={(e) => show(c, e.currentTarget)}
                        className={cx(
                          'own-hover rounded-[3px] hover:brightness-125',
                          LEVELS[tokenLevel(c.n, sorted)],
                          c.key === todayKey && 'outline outline-1 outline-offset-1 outline-fg2'
                        )}
                        style={{ width: CELL, height: CELL }}
                      />
                    )
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
        {tip && (
          <div
            role="tooltip"
            aria-label={tokenTip(tipDate, tipModels)}
            className="pointer-events-none absolute z-10 max-w-full -translate-x-1/2 -translate-y-full rounded-[10px] border border-line3 bg-pop px-[12px] py-[8px] text-[13px] text-fg tabular-nums shadow-lg"
            style={{ left: tip.x, top: tip.y - 6, width: TIP_WIDTH }}
            data-heatmap-tip
          >
            <time dateTime={tip.cell.key} className="block text-[12px] text-fg3">
              {tipDate}
            </time>
            {tipProviders.length ? (
              <dl className="mt-[4px] space-y-[3px]">
                {tipProviders.map(({ family, tokens }) => (
                  <div key={family} data-heatmap-provider={family} className="flex items-center justify-between gap-[12px]">
                    <dt className="flex items-center gap-[7px]">
                      <BrandIcon mark={ACTIVITY_MARKS[family] ?? null} size={14} />
                      {family}
                    </dt>
                    <dd className="text-right">{shortTokens(tokens)}</dd>
                  </div>
                ))}
                {tipProviders.length > 1 && (
                  <div data-heatmap-tip-total className="flex items-center justify-between gap-[12px] border-t border-line2 pt-[4px]">
                    <dt className="text-fg3">Total</dt>
                    <dd className="text-right">{shortTokens(dayTotal(tipModels))}</dd>
                  </div>
                )}
              </dl>
            ) : (
              <p className="mt-[4px]">No tokens</p>
            )}
          </div>
        )}
      </div>
      <div className="mt-[10px] flex items-center justify-between pl-[30px] text-[12px] text-fg4">
        <span className="tabular-nums" data-heatmap-total>
          {total === 0 && (activity === null || activity.scanning) ? 'Counting your tokens…' : `${shortTokens(total)} tokens in the last year`}
        </span>
        <span className="flex items-center gap-[4px]" aria-label="Less to more">
          Less
          {LEVELS.map((l) => (
            <span key={l} className={cx('rounded-[3px]', l)} style={{ width: CELL, height: CELL }} />
          ))}
          More
        </span>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ top workspaces */

export function TopWorkspaces({ stats }: { stats: HelmStats }) {
  const { state } = useController()
  const rows = stats.topWorkspaces.slice(0, 5)
  const max = Math.max(1, ...rows.map((r) => r.messages))
  if (rows.length === 0) {
    return <div className="rounded-[14px] border border-dashed border-line3 px-[18px] py-[22px] text-center text-[13px] text-fg4">Your busiest workspaces show here after your first task.</div>
  }
  return (
    <div className="overflow-hidden rounded-[14px] border border-line2 bg-raised px-[18px] [&>*+*]:border-t [&>*+*]:border-dashed [&>*+*]:border-line2" data-top-workspaces>
      {rows.map((r) => {
        const project = r.projectId ? state.projects.find((p) => p.id === r.projectId) : undefined
        return <WorkspaceBar key={r.projectId ?? 'none'} name={project?.name ?? (r.projectId ? 'Removed workspace' : 'Tasks without a folder')} project={project} messages={r.messages} share={r.messages / max} />
      })}
    </div>
  )
}

function WorkspaceBar({ name, project, messages, share }: { name: string; project: Parameters<typeof WorkspaceGlyph>[0]['project'] | undefined; messages: number; share: number }) {
  const w = share
  return (
    <div className="flex h-[46px] items-center gap-[12px]">
      <span className="flex w-[16px] shrink-0 justify-center text-fg3">{project ? <WorkspaceGlyph project={project} /> : <FolderOpen size={15} strokeWidth={1.5} />}</span>
      <span className="w-[200px] shrink-0 truncate text-[13.5px] text-fg">{name}</span>
      <span className="h-[5px] min-w-0 flex-1 overflow-hidden rounded-[3px] bg-ink/[0.06]">
        <span className="block h-full rounded-[3px] bg-action/70 transition-[width] duration-700 ease-[var(--ease-out-quint)]" style={{ width: `${Math.max(2, w * 100)}%` }} />
      </span>
      <span className="w-[92px] shrink-0 text-right text-[12.5px] text-fg3 tabular-nums">
        {messages.toLocaleString('en-US')} {messages === 1 ? 'message' : 'messages'}
      </span>
    </div>
  )
}
