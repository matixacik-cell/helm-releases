/**
 * Automations and templates as cards, for Helm's workspace look (the design's task cards):
 * the switch and the buttons on top, the name and what it does, then the schedule and the next run.
 */
import { useMemo, useRef, useState } from 'react'
import { ArrowUpDown, ChevronDown, Clock, MoreHorizontal, Play } from 'lucide-react'
import { describeSchedule, isActive, nextSlot, shortSchedule, TEMPLATES, whenWords, type Automation, type AutomationRun, type AutomationTemplate, type RunStatus } from '@shared/automations'
import { Button, Switch } from '../../components/settings/ui'
import { IconButton } from '../../components/ui/IconButton'
import { Menu, MenuItem, MenuSeparator } from '../../components/ui/Menu'
import { Shimmer } from '../../components/ui/Shimmer'
import { cx } from '../../components/ui/cx'
import { useNow } from '../../lib/use-now'
import { useController } from '../../state/controller'
import { IconTile } from './icons'

const STATUS: Record<RunStatus, { label: string; cls: string }> = {
  queued: { label: 'Waiting', cls: 'text-fg3' },
  running: { label: 'Running', cls: 'text-fg2' },
  'needs-you': { label: 'Needs you', cls: 'text-amber' },
  done: { label: 'Done', cls: 'text-fg2' },
  failed: { label: 'Failed', cls: 'text-red' },
  stopped: { label: 'Stopped', cls: 'text-fg3' }
}

export function StatusWord({ status }: { status: RunStatus }) {
  const s = STATUS[status]
  if (status === 'running' || status === 'queued') return <Shimmer text={s.label} className={cx('text-[12.5px]', s.cls)} />
  return <span className={cx('text-[12.5px] font-medium', s.cls)}>{s.label}</span>
}

export interface AutomationActions {
  onEdit: () => void
  onRunNow: () => void
  onToggle: (on: boolean) => void
  onDelete: () => void
}

/** The newest run, whether it is going, its chat and the next time: what a row and a card both say. */
export function useAutomationFacts(a: Automation, runs: AutomationRun[]) {
  const { state } = useController()
  const now = useNow(true, 30_000)
  const last = runs.find((r) => r.automationId === a.id)
  const next = useMemo(() => {
    try {
      return a.enabled ? nextSlot(a.schedule, now) : null
    } catch {
      return null
    }
  }, [a, now])
  const chat = last?.chatId && state.chats[last.chatId]?.archivedAt === undefined ? state.chats[last.chatId] : undefined
  return { now, last, active: !!last && isActive(last.status), next, chat }
}

/** The "..." button of one automation and its menu. */
export function AutomationMenu({ a, active, onOpenLast, onEdit, onRunNow, onToggle, onDelete }: AutomationActions & { a: Automation; active: boolean; onOpenLast?: (() => void) | undefined }) {
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const more = useRef<HTMLButtonElement | null>(null)
  return (
    <>
      <IconButton ref={more} label={`${a.name} options`} active={open} onClick={() => setOpen((m) => !m)}>
        <MoreHorizontal size={16} strokeWidth={1.5} />
      </IconButton>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false)
          setConfirm(false)
        }}
        anchor={more}
        align="end"
        width={220}
        label={`${a.name} options`}
      >
        {onOpenLast && <MenuItem label="Open last run" onSelect={() => (setOpen(false), onOpenLast())} />}
        <MenuItem label="Edit…" onSelect={() => (setOpen(false), onEdit())} />
        <MenuItem label="Run now" disabled={active} onSelect={() => (setOpen(false), onRunNow())} />
        <MenuItem label={a.enabled ? 'Pause' : 'Turn on'} onSelect={() => (setOpen(false), onToggle(!a.enabled))} />
        <MenuSeparator />
        {confirm ? (
          <MenuItem danger label="Delete it for good" hint="Its finished tasks stay in the sidebar" onSelect={() => (setOpen(false), onDelete())} />
        ) : (
          <MenuItem danger label="Delete…" onSelect={() => setConfirm(true)} />
        )}
      </Menu>
    </>
  )
}

export function AutomationCard({ a, runs, ...on }: AutomationActions & { a: Automation; runs: AutomationRun[] }) {
  const { openChat } = useController()
  const { now, last, active, next, chat } = useAutomationFacts(a, runs)
  // What is going on now, or went wrong, comes before the next time.
  const status = last && last.status !== 'done' && last.status !== 'stopped' ? last.status : null
  return (
    <article className="sidebar-hover-row sidebar-hover-hold ws-page-card" data-automation={a.name}>
      <div className="ws-page-card-top">
        <Switch label={`${a.name} on`} checked={a.enabled} onChange={on.onToggle} />
        <span className="flex items-center gap-[2px]">
          <IconButton label={active ? 'Running' : 'Run now'} disabled={active} onClick={on.onRunNow} data-run-now={a.name}>
            <Play size={14} strokeWidth={1.6} />
          </IconButton>
          <AutomationMenu a={a} active={active} onOpenLast={chat && (() => openChat(chat.id))} {...on} />
        </span>
      </div>
      <button type="button" onClick={on.onEdit} className="ws-page-card-main" aria-label={`Edit ${a.name}`}>
        <h3>{a.name}</h3>
        <p>{a.prompt}</p>
      </button>
      <div className="ws-page-card-foot">
        <span className="ws-page-card-pill" title={describeSchedule(a.schedule)}>
          <Clock size={14} strokeWidth={1.5} />
          {shortSchedule(a.schedule)}
        </span>
        <span className="ws-page-card-side">{status ? <StatusWord status={status} /> : next !== null ? `Next ${whenWords(next, now).replace(/^(Today|Tomorrow)/, (w) => w.toLowerCase())}` : a.enabled ? null : 'Paused'}</span>
      </div>
    </article>
  )
}

export function TemplateCards({ onUse }: { onUse: (t: AutomationTemplate) => void }) {
  return (
    <div className="ws-page-cards" data-templates>
      {TEMPLATES.map((t) => (
        <article key={t.id} className="ws-page-card" data-template-card={t.id}>
          <div className="ws-page-card-top"><IconTile icon={t.icon} size="sm" /></div>
          <div className="ws-page-card-main">
            <h3>{t.name}</h3>
            <p>{t.description}</p>
          </div>
          <div className="ws-page-card-foot">
            <span className="ws-page-card-pill" title={`Recommended: ${describeSchedule(t.schedule)}`}>
              <Clock size={14} strokeWidth={1.5} />
              {shortSchedule(t.schedule)}
            </span>
            <Button tone="ghost" className="h-[28px] border border-line2" onClick={() => onUse(t)} data-use-template={t.id}>Use</Button>
          </div>
        </article>
      ))}
    </div>
  )
}

export type SortBy = 'newest' | 'oldest' | 'next'
const SORTS: readonly { id: SortBy; label: string }[] = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'next', label: 'Next run first' }
]

export function SortButton({ value, onChange }: { value: SortBy; onChange: (by: SortBy) => void }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement | null>(null)
  return (
    <>
      <button ref={button} type="button" className="ws-page-sort" aria-haspopup="menu" aria-expanded={open} aria-label="Sort automations" onClick={() => setOpen((o) => !o)} data-automations-sort>
        <ArrowUpDown strokeWidth={1.5} />
        {SORTS.find((s) => s.id === value)!.label}
        <ChevronDown strokeWidth={1.5} />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={button} align="end" width={180} label="Sort automations">
        {SORTS.map((s) => <MenuItem key={s.id} label={s.label} selected={s.id === value} onSelect={() => (setOpen(false), onChange(s.id))} />)}
      </Menu>
    </>
  )
}

export function sortAutomations(list: readonly Automation[], by: SortBy, now: number): Automation[] {
  if (by !== 'next') return [...list].sort((a, b) => (by === 'newest' ? b.createdAt - a.createdAt : a.createdAt - b.createdAt))
  const next = (a: Automation) => {
    try {
      return (a.enabled && nextSlot(a.schedule, now)) || Infinity
    } catch {
      return Infinity
    }
  }
  const at = new Map(list.map((a) => [a.id, next(a)]))
  return [...list].sort((a, b) => (at.get(a.id)! === at.get(b.id)! ? 0 : at.get(a.id)! - at.get(b.id)!))
}
