
/**
 * Dots, design preview: the small pieces every dot screen shares. The dot's character
 * (Helm's own avatars), its status in words (never a dot of color), its apps as tiles,
 * its AI as a chip, and the ask card: what exactly it wants to send, to whom, with
 * Don't send / Edit / Send.
 */
import { useEffect, useRef, useState } from 'react'
import { CalendarDays, Check, ChevronDown, Clock, GitPullRequest, Globe, Mail, X, type LucideIcon } from 'lucide-react'
import { WATCH_EVERY_CHOICES, everyWords } from '@shared/dots'
import { Menu, MenuItem } from '../../components/ui/Menu'
import { Blob } from '../../components/dots/Blob'
import type { BlobState } from '@shared/blob'
import { ActivityShimmer } from '../../components/ui/ActivityShimmer'
import { BrandIcon, modelMark } from '../../components/ui/BrandIcon'
import { Button } from '../../components/settings/ui'
import { cx } from '../../components/ui/cx'
import { Tile } from '../connectors/tiles'
import { holdWorkingLine } from '../../lib/working-line'
import { DOT_APPS, type Dot, type DotAsk, type DotStatus, type TriggerKind } from './data'
import { servedTitle } from '@shared/served-model'
import { useController } from '../../state/controller'
import { dotsAreRemote } from './remote'
import { answerAsk, setWatchEvery } from './store'

/** "every 5 minutes ▾": how often a watcher checks, changed in place. */
export function EveryPicker({ dotId, watchId, every }: { dotId: string; watchId: string; every: number }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const choices = [...new Set([...WATCH_EVERY_CHOICES, every])].sort((a, b) => a - b)
  return (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="-mx-[4px] inline-flex h-[20px] items-center gap-[3px] rounded-[6px] px-[4px] text-[12px] text-fg3 hover:text-fg" data-dot-every={watchId}>
        {everyWords(every)}
        <ChevronDown size={11} strokeWidth={1.8} />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={anchor} label="How often it checks" width={200}>
        {choices.map((m) => (
          <MenuItem
            key={m}
            label={`Check ${everyWords(m)}`}
            selected={m === every}
            onSelect={() => {
              setOpen(false)
              setWatchEvery(dotId, watchId, m)
            }}
          />
        ))}
      </Menu>
    </>
  )
}

/** A Hero's figure: looking around while it works, at rest when it stops. `hop` bumps = a hop. */
export function DotAvatar({ dot, size, live = true, state, hop, badge, looking, pointer, calm }: { dot: Pick<Dot, 'look' | 'status'> & { id?: string }; size: number; live?: boolean; state?: BlobState; hop?: number; badge?: 'you' | null; looking?: boolean; pointer?: { current: { x: number; y: number } | null }; calm?: boolean }) {
  return <Blob color={dot.look.color} shape={dot.look.body} size={size} seed={dot.id} state={state ?? (dot.status === 'working' ? 'thinking' : 'idle')} live={live} hop={hop} badge={badge} looking={looking} pointer={pointer} calm={calm} />
}

/** A list face works for at least this long, and a pause shorter than the second one does not stop it (ms). */
const WORK_HOLD_MS = 1200
const WORK_BRIDGE_MS = 200

export function SidebarDotAvatar({ dot, size, looking, pointer, wentWell = false }: {
  /** The last run ended by itself: it cheers. A stopped or failed one just puts the work down. */
  wentWell?: boolean
  dot: Pick<Dot, 'id' | 'look' | 'status'>
  size: number
  looking: boolean
  pointer: { current: { x: number; y: number } | null }
}) {
  const state = dot.status === 'working' ? 'thinking' : 'idle'
  const [shown, setShown] = useState<{ line: typeof state; since: number }>(() => ({ line: state, since: performance.now() }))
  useEffect(() => {
    if (shown.line === state) return
    // Let brief interruptions in a run pass without making the face settle and start over.
    const notBefore = performance.now() + (state === 'idle' ? WORK_BRIDGE_MS : 0)
    let timer: ReturnType<typeof setTimeout>
    const update = () => {
      const now = performance.now()
      const { held, wakeAt } = holdWorkingLine(shown, state, now, (face) => face, (a, b) => a === b, {
        min: WORK_HOLD_MS, notBefore
      })
      if (wakeAt !== undefined) timer = setTimeout(update, wakeAt - now)
      else if (held) setShown(held)
    }
    update()
    return () => clearTimeout(timer)
  }, [shown, state])
  const worked = useRef(false)
  if (shown.line === 'thinking') worked.current = true
  const done = shown.line === 'idle' && worked.current && dot.status === 'idle' && wentWell
  return <Blob color={dot.look.color} shape={dot.look.body} size={size} seed={dot.id} state={done ? 'done' : shown.line} sidebar looking={looking} pointer={pointer} />
}

export const STATUS_WORD: Record<DotStatus, string> = { working: 'Working', waiting: 'Needs you', idle: 'Idle', setup: 'Setting up' }

/** "Working · Fixing the contact form" / "Needs you · Send an email to Jess?" / "Idle · Next run tomorrow at 8:00". */
export function DotStatusLine({ dot, className, short }: { dot: Pick<Dot, 'status' | 'doing'>; className?: string; short?: boolean }) {
  const label = STATUS_WORD[dot.status]
  return (
    <span className={cx('flex min-w-0 items-center gap-[6px] text-[12.5px]', className)} data-dot-status={dot.status}>
      {dot.status === 'working' ? (
        <ActivityShimmer icon="running" size={12} text={short ? label : `${label} · ${dot.doing}`} />
      ) : (
        <>
          <span className={cx('shrink-0', dot.status === 'waiting' ? 'font-medium text-amber' : dot.status === 'setup' ? 'text-fg2' : 'text-fg3')}>{label}</span>
          {!short && (
            <>
              <span className="shrink-0 text-fg4">·</span>
              <span className="min-w-0 truncate text-fg3">{dot.doing}</span>
            </>
          )}
        </>
      )}
    </span>
  )
}

const GMAIL = 'M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z'

/** An app's tile: Gmail and Calendar drawn here, the rest from Extensions' own marks. */
export function DotAppTile({ app, size }: { app: string; size: number }) {
  const a = DOT_APPS.find((x) => x.id === app)
  if (!a) return null
  if (a.brand === 'gmail') {
    const inner = Math.round(size * 0.5)
    return (
      <span className={cx('grid shrink-0 place-items-center border border-line2 bg-app', size >= 40 ? 'rounded-[11px]' : 'rounded-[9px]')} style={{ width: size, height: size, color: '#EA4335' }} data-tile="brand">
        <svg width={inner} height={inner} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d={GMAIL} />
        </svg>
      </span>
    )
  }
  if (a.brand === 'calendar') return <Tile size={size} icon={CalendarDays} hueKey="calendar-blue" />
  return <Tile size={size} brand={a.brand} hueKey={a.id} />
}

/** A row of small app tiles that overlap a little, like a group of avatars. */
export function DotAppStack({ apps, size = 22 }: { apps: string[]; size?: number }) {
  return (
    <span className="flex items-center" aria-label={apps.map((a) => DOT_APPS.find((x) => x.id === a)?.name).join(', ')}>
      {apps.map((a, i) => (
        <span key={a} className={cx('rounded-[9px] bg-raised', i > 0 && '-ml-[5px]')} style={{ padding: 1.5 }}>
          <DotAppTile app={a} size={size} />
        </span>
      ))}
    </span>
  )
}

export function ModelChip({ dot, className }: { dot: Pick<Dot, 'brain' | 'model' | 'modelLabel'>; className?: string }) {
  const { brains } = useController()
  // The model its server says really answers, like the composer's.
  const served = !dot.model || dotsAreRemote() ? undefined : brains?.served?.[dot.model]
  return (
    <span className={cx('inline-flex h-[24px] items-center gap-[6px] rounded-[7px] border border-line2 px-[8px] text-[12px] text-fg2', className)} data-dot-model title={served ? servedTitle(dot.modelLabel, served) : undefined}>
      <BrandIcon mark={modelMark(dot.brain, dot.model, served)} size={13} />
      {dot.modelLabel}
    </span>
  )
}

export const TRIGGER_ICON: Record<TriggerKind, LucideIcon> = { schedule: Clock, email: Mail, github: GitPullRequest, site: Globe }

/** The card a dot puts in front of the user before anything leaves the user's accounts. */
export function DotAskCard({ ask, dot, className }: { ask: DotAsk; dot: Dot; className?: string }) {
  const [editing, setEditing] = useState(false)
  const [body, setBody] = useState(ask.body)
  const [all, setAll] = useState(false)
  const name = ask.to.split(' <')[0]
  if (ask.state !== 'waiting') {
    const sent = ask.state === 'sent'
    return (
      <div className={cx(className, 'flex items-center gap-[8px] px-[4px] text-[13px] text-fg3')} data-dot-ask={ask.state}>
        {sent ? <Check size={14} strokeWidth={1.6} className="shrink-0" /> : <X size={14} strokeWidth={1.6} className="shrink-0 text-red" />}
        <span className="shrink-0">{sent ? 'You sent' : 'Not sent'}</span>
        <span className="truncate text-fg2">
          the reply to {name} · {ask.subject}
        </span>
      </div>
    )
  }
  const long = body.split('\n').length > 5
  return (
    <div className={cx(className, 'fade-up overflow-hidden rounded-[14px] border border-line3 bg-raised')} role="group" aria-label={`${dot.name} asks: ${ask.title}`} data-dot-ask="waiting">
      <div className="px-[16px] pt-[14px]">
        <div className="flex items-center gap-[8px] text-[12.5px] text-fg3">
          <DotAvatar dot={dot} size={18} live={false} />
          <span className="min-w-0 truncate">
            <span className="font-medium text-fg2">{dot.name}</span> wants to send an email
          </span>
          <span className="ml-auto shrink-0 tabular-nums text-fg4">{ask.at}</span>
        </div>
        <div className="mt-[10px] grid grid-cols-[64px_1fr] gap-y-[5px] text-[13px] leading-[19px]">
          <span className="text-fg4">To</span>
          <span className="min-w-0 truncate text-fg">{ask.to}</span>
          <span className="text-fg4">Subject</span>
          <span className="min-w-0 truncate text-fg">{ask.subject}</span>
        </div>
        {editing ? (
          <textarea
            autoFocus
            value={body}
            onChange={(e) => setBody(e.target.value)}
            aria-label="Email text"
            rows={8}
            className="selectable mt-[12px] w-full resize-none rounded-[10px] border border-focus bg-app px-[12px] py-[10px] text-[13px] leading-[20px] text-fg"
            data-dot-ask-editor
          />
        ) : (
          <div className="relative mt-[12px]">
            <div className={cx('selectable overflow-hidden rounded-[10px] bg-ink/[0.045] px-[12px] py-[10px] text-[13px] leading-[20px] whitespace-pre-wrap text-fg2', !all && long && 'max-h-[112px]')}>{body}</div>
            {long && (
              <button type="button" onClick={() => setAll(!all)} className="mt-[4px] h-[24px] rounded-[6px] px-[6px] text-[12px] text-fg3 hover:text-fg2">
                {all ? 'Show less' : 'Show the whole email'}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="mt-[12px] flex items-center justify-between gap-[10px] border-t border-line2 px-[16px] py-[10px]">
        <span className="min-w-0 truncate text-[12px] text-fg3">Nothing is sent until you say so.</span>
        <div className="flex shrink-0 items-center gap-[8px]">
          <Button tone="ghost" onClick={() => answerAsk(ask.id, false)} data-dot-ask-deny>
            Don’t send
          </Button>
          <Button onClick={() => setEditing(!editing)} data-dot-ask-edit>
            {editing ? 'Done editing' : 'Edit'}
          </Button>
          <Button tone="primary" onClick={() => answerAsk(ask.id, true, body)} data-dot-ask-send>
            Send email
          </Button>
        </div>
      </div>
    </div>
  )
}
