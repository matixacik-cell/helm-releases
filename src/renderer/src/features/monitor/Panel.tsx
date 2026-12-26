/**
 * The task monitor (the right panel, opened by itself on a longer job (auto-open.ts), from the header's checklist icon
 * or ⌘I): what the task is, its plan, what is running, what it made, what it read.
 * Four collapsible sections; each part hides when it has nothing to show and can
 * be switched off in Settings > Task monitor. Built only from the chat's own data
 * (model.ts), so it is the same after a restart.
 */
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import { ScreenCard } from '../../components/ScreenCard'
import {
  ChevronRight,
  ExternalLink,
  FileDiff,
  FileText,
  FolderOpen,
  Globe,
  Link2,
  ListChecks,
  Monitor,
  Paperclip,
  Plus,
  Sparkles,
  Square,
  SquareTerminal,
  X
} from 'lucide-react'
import { setTitle, type TurnResult } from '@shared/artifacts'
import type { HelmSettings, MonitorSectionId } from '@shared/settings'
import type { MonitorProcess } from '@shared/ipc'
import type { SiteRun } from '@shared/sites'
import { SiteIcon } from '../../components/SourceChip'
import { hostOf } from '../../lib/sources'
import { isLocalUrl } from '../../lib/links'
import { askToOpenLink } from '../../components/OpenLinkDialog'
import { sitesApi, shortUrl } from '../sites/api'
import { allTabs, setActive, subscribeTabs, tabsVersion } from '../terminal/sessions'
import { setTerminalOpen } from '../terminal/store'
import { useController } from '../../state/controller'
import type { Chat } from '../../types'
import { IconButton } from '../../components/ui/IconButton'
import { Shimmer } from '../../components/ui/Shimmer'
import { Collapse } from '../../components/ui/Collapse'
import { FileGlyph } from '../../components/ui/FileGlyph'
import { fmt, ShowMore, useListLimit } from '../../components/ui/ListMore'
import { Counts } from '../../components/ChangesCard'
import { arrivals, linkFill, StepRail, StepRow, type StepState } from '../../components/ui/step-rail/StepRail'
import { fileUrl } from '../../components/ArtifactCard'
import { cx } from '../../components/ui/cx'
import { formatDuration, formatStepTime } from '../../lib/time'
import { useNow } from '../../lib/use-now'
import { fileManager } from '../../lib/platform'
import { shortcut } from '../../lib/keys'
import { buildMonitor, type MonitorFile, type MonitorModel, type MonitorPage, type MonitorReadFile, type MonitorStep } from './model'
import { openedByItself, useOpenOnLongJobs } from './auto-open'
import { planProgress } from './plan'
import { jobOf, planProgressOf, stepsRows } from './steps'
import { answerRecap, cleanRecap, recapNeed, recapPrompt } from './recap'
import type { AddedSource, PlanItem } from './types'
import { paneCount } from '../../lib/split-layout'

/** Steps of the latest turn shown (the newest); the rest fold into one line. */
export const STEPS_SHOWN = 60
/**
 * What the sections need from the app, as functions that never change: the sections are memoised
 * on their data, so a streamed frame (a new controller object every time) does not redraw them.
 */
interface MonitorActions {
  openFile(chatId: string, path: string): void
  reveal(path: string): void
  review(turnId: string): void
  openPage(chatId: string, url: string): void
  removeSource(chatId: string, sourceId: string): void
}

/** Width of the fixed panel. */
export const MONITOR_WIDTH = 304

/**
 * Is the panel open on this chat? The user's own choice per chat, else Settings' default (fixed mode only), else Helm
 * opened it for a longer job: then the side panel (browser, changes), when one is open, wins the room.
 */
export function monitorOpen(chat: Chat | null | undefined, s: HelmSettings['taskMonitor'], sidePanel = false): boolean {
  if (!chat) return false
  return chat.monitor?.open ?? (s.mode === 'fixed' && (s.showByDefault || (!sidePanel && openedByItself(chat))))
}

export const MONITOR_LABEL = () => `Task monitor (${shortcut('⌘I')})`

/** The fixed panel (a column right of the chat) or the floating one (over the chat). */
export function TaskMonitor({ floating }: { floating?: boolean }) {
  return floating ? <MonitorPlace floating /> : <FixedMonitor />
}

function FixedMonitor() {
  useOpenOnLongJobs()
  return <MonitorPlace />
}

function MonitorPlace({ floating }: { floating?: boolean }) {
  const ctl = useController()
  const { ui, selectedChat: chat, state, dispatch } = ctl
  const s = state.settings.taskMonitor
  // Split view: it floats over the focused pane and only when asked for (a fixed column would resize every pane).
  const multi = paneCount(state.panes) > 1
  const wanted = multi ? chat?.monitor?.open === true : monitorOpen(chat, s, !!ui.panel)
  const open = !ui.inbox && wanted && (multi || s.mode === 'floating') === !!floating
  const [shown, setShown] = useState<Chat | null>(open ? chat : null)
  useEffect(() => {
    if (open && chat) {
      setShown(chat)
      return
    }
    // Unmount after the slide closes (also when no transitionend comes: reduced motion, hidden runs).
    const t = setTimeout(() => setShown(null), 180)
    return () => clearTimeout(t)
  }, [open, chat])
  if (floating) {
    if (!open || !chat) return null
    return (
      <div className="monitor-float absolute top-[6px] right-[12px] bottom-[184px] z-30 flex w-[320px] max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-[12px] border border-line3 bg-pop" data-task-monitor="floating">
        <MonitorBody chat={chat} floating onClose={() => dispatch({ type: 'monitor/open', id: chat.id, open: false })} />
      </div>
    )
  }
  const body = open ? chat : shown
  const simple = !!body && !s.showByDefault && openedByItself(body)
  const close = () => body && dispatch({ type: 'monitor/open', id: body.id, open: false })
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape' || e.defaultPrevented || (e.target as HTMLElement).closest('input, textarea')) return
    e.preventDefault()
    e.stopPropagation()
    close()
  }
  return (
    <div
      className="relative h-full shrink-0 overflow-hidden desktop-panel-width"
      style={{ width: open ? MONITOR_WIDTH : 0 }}
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget && event.propertyName === 'width') setShown(null)
      }}
      inert={!open}
      aria-hidden={!open}
    >
      {body && (
        <aside className="absolute inset-y-0 left-0 flex flex-col border-l border-line2 bg-app outline-none" style={{ width: MONITOR_WIDTH }} aria-label="Task monitor" data-task-monitor="fixed" tabIndex={-1} onKeyDown={onKeyDown}>
          <MonitorBody key={simple ? body.id : 'full'} chat={body} simple={simple} onClose={close} />
        </aside>
      )}
    </div>
  )
}

const planKey = (id: string) => `plan:${id}`
const stepKey = (id: string) => `step:${id}`

/**
 * Which steps came while the panel was open on this chat. Those slide in; the ones already there when it
 * opened, or behind a folded section, do not.
 */
function useArrived(chatId: string, m: MonitorModel): (id: string) => boolean {
  const ids = [...m.plan.map((p) => planKey(p.id)), ...m.steps.map((s) => stepKey(s.id))]
  const seen = useRef({ chatId, ids: new Set(ids) })
  if (seen.current.chatId !== chatId) seen.current = { chatId, ids: new Set(ids) }
  useEffect(() => {
    seen.current = { chatId, ids: new Set(ids) }
  })
  return (id) => !seen.current.ids.has(id)
}

/** The sections the user opened in the simple view, where all of them start folded; null = the full view, folds as the user
* left them. */
const SimpleFolds = createContext<{ opened: readonly string[]; toggle: (id: string) => void } | null>(null)

/** `simple`: it opened by itself, so only the job's short timeline shows and every section waits folded under it. */
function MonitorBody({ chat, onClose, floating, simple = false }: { chat: Chat; onClose: () => void; floating?: boolean; simple?: boolean }) {
  const ctl = useController()
  const { state } = ctl
  const [opened, setOpened] = useState<readonly string[]>([])
  const folds = useMemo(() => (simple ? { opened, toggle: (id: string) => setOpened((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id])) } : null), [simple, opened])
  const sec = state.settings.taskMonitor.sections
  const now = useNow(chat.running, 1000)
  const m = useMemo(() => buildMonitor(chat, now), [chat, now])
  const isNew = useArrived(chat.id, m)
  // Nothing is asked for a section that waits folded: no polling, and no recap from the AI.
  const looks = (id: string) => !simple || opened.includes(id)
  const procs = useProcesses(chat, sec.processes && looks('activity'))
  const dir = ctl.dirOf(chat)
  const sites = useSiteRuns(dir, sec.processes)
  const terms = useTerminals(dir, sec.processes)
  useRecap(chat, sec.recap && looks('progress'))
  const ctlRef = useRef(ctl)
  ctlRef.current = ctl
  const act = useMemo<MonitorActions>(
    () => ({
      openFile: (chatId, p) => {
        const c = ctlRef.current
        if (BROWSER_VIEW.test(p) && c.host.openInBrowser) {
          c.setUi({ panel: 'browser' })
          void c.host.openInBrowser(chatId, fileUrl(p)).catch(() => c.showToast('The browser could not open that file.'))
          return
        }
        if (!c.host.monitor) return c.showToast('Opening files is not available here.')
        void c.host.monitor.openFile(p).catch((e: unknown) => c.showToast(cleanErr(e, 'That file is gone.')))
      },
      reveal: (p) => void ctlRef.current.host.revealFile?.(p).catch(() => ctlRef.current.showToast('That file is gone.')),
      review: (turnId) => ctlRef.current.review(turnId),
      openPage: (chatId, url) => {
        const c = ctlRef.current
        // A web page goes to the user's normal browser, after "Open link?". Local pages open in the browser panel.
        if (!isLocalUrl(url)) return void askToOpenLink(url)
        if (!c.host.openInBrowser) return c.showToast('The browser panel is not available here.')
        c.setUi({ panel: 'browser' })
        void c.host.openInBrowser(chatId, url).catch(() => c.showToast('The browser could not open that page.'))
      },
      removeSource: (chatId, sourceId) => ctlRef.current.dispatch({ type: 'monitor/remove-source', id: chatId, sourceId })
    }),
    []
  )

  const on = (k: MonitorSectionId) => sec[k]
  const recap = m.recap && m.recap.turns === m.turns ? m.recap : undefined
  const progress = (on('goal') && !!m.goal) || (on('plan') && m.plan.length > 0) || (on('recap') && !!recap)
  const background = procs.list.length > 0 || sites.length > 0 || terms.length > 0 || (!ctl.host.monitor && m.longCommands.length > 0)
  const activity =
    (on('processes') && background) || (on('tools') && (m.tools.length > 0 || m.skills.length > 0)) || (on('steps') && m.steps.length > 0) || (on('screen') && !!m.screen)
  const results = (on('files') && m.files.length > 0) || (on('artifacts') && m.artifacts.length > 0)
  const sources = on('pages') || on('sources')

  return (
    <SimpleFolds.Provider value={folds}>
      {/* Windows: the caption buttons sit over the rightmost header (fixed panel, no side panel right of it). */}
      <header className={cx('flex h-[40px] shrink-0 items-center justify-between border-b border-line pr-[8px] pl-[14px]', !floating && 'drag', !floating && !ctl.ui.panel && 'caption-pad')}>
        <span className="flex items-center gap-[8px] text-[13.5px] text-fg">
          <ListChecks size={15} strokeWidth={1.5} className="text-fg2" />
          Task monitor
        </span>
        <IconButton label="Close task monitor" size="sm" onClick={onClose}>
          <X size={15} strokeWidth={1.5} />
        </IconButton>
      </header>
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[10px] pt-[8px] pb-[24px]" data-monitor-chat={chat.id}>
        {simple && <JobNow chat={chat} now={now} />}
        {progress && (
          <Section id="progress" title="Progress" meta={on('plan') && m.plan.length ? `${planProgress(m.plan).done} of ${m.plan.length}` : undefined}>
            {on('goal') && m.goal && (
              <p className="px-[6px] pb-[6px] text-[13px] leading-[19px] text-fg" data-monitor="goal">
                {m.goal}
                {m.goalProgress && (
                  <span className="mt-[2px] block text-[12.5px] leading-[18px] text-fg3 tabular-nums" data-monitor="goal-progress">
                    {m.goalProgress}
                  </span>
                )}
              </p>
            )}
            {on('recap') && recap && <RecapCard text={recap.text} by={recap.by} />}
            {on('plan') && m.plan.length > 0 && <PlanList plan={m.plan} running={chat.running} now={now} isNew={isNew} />}
          </Section>
        )}
        {activity && (
          <Section id="activity" title="Activity" meta={chat.running ? 'Working' : undefined}>
            {on('processes') && background && <Background chat={chat} procs={procs} sites={sites} terms={terms} longCommands={m.longCommands} />}
            {on('tools') && (m.tools.length > 0 || m.skills.length > 0) && (
              <Part label="Tools this turn" data="tools">
                <div className="flex flex-wrap gap-[5px] px-[6px] pt-[2px] pb-[4px]">
                  {m.skills.map((k) => (
                    <Chip key={`skill:${k}`} icon={<Sparkles size={12} strokeWidth={1.6} />} label={k} />
                  ))}
                  {m.tools.map((t) => (
                    <Chip key={t.key} label={t.label} count={t.count} />
                  ))}
                </div>
              </Part>
            )}
            {on('steps') && m.steps.length > 0 && <StepList steps={m.steps} running={chat.running} now={now} isNew={isNew} />}
            {on('screen') && m.screen && (
              <Part label="Screen" data="screen">
                <div className="px-[6px] pt-[2px] pb-[6px]">
                  <ScreenCard shot={m.screen} />
                </div>
              </Part>
            )}
          </Section>
        )}
        {results && <Results chatId={chat.id} dir={dir} files={m.files} omitted={m.filesOmitted} artifacts={m.artifacts} artifactsShown={m.artifactsShown} showFiles={sec.files} showArtifacts={sec.artifacts} act={act} />}
        {sources && <Sources chatId={chat.id} pages={m.pages} readFiles={m.readFiles} added={m.added} showPages={sec.pages} showSources={sec.sources} act={act} />}
        {!progress && !activity && !results && !sources && (
          <p className="px-[8px] pt-[20px] text-center text-[12.5px] leading-[18px] text-fg4">The plan, what is running and what it makes show here once the task gets going.</p>
        )}
      </div>
    </SimpleFolds.Provider>
  )
}

/** The simple view: the task in a few words, then done, now and next (steps.ts). */
function JobNow({ chat, now }: { chat: Chat; now: number }) {
  const job = useMemo(() => jobOf(chat), [chat])
  if (!job) return null
  const rows = stepsRows(job, now)
  const states = rows.map((r) => r.state)
  const progress = planProgressOf(job)
  return (
    <div className="mb-[10px] border-b border-line px-[6px] pt-[4px] pb-[10px]" data-monitor="now">
      <p className="flex items-baseline gap-[8px] pb-[6px] text-[14px] leading-[20px] text-fg">
        <span className="min-w-0 flex-1 truncate font-medium" title={chat.title}>
          {chat.title}
        </span>
        {progress && (
          <span className="shrink-0 text-[12px] text-fg3 tabular-nums">
            {progress.done} of {progress.total}
          </span>
        )}
      </p>
      <StepRail>
        {rows.map((r, i) => (
          <StepRow
            key={r.id}
            state={r.state}
            name={r.title}
            wrap
            time={r.state === 'running' && r.startedAt !== undefined ? formatStepTime(now - r.startedAt, true) : undefined}
            link={linkFill(states, i, chat.running)}
          >
            {r.doing && (
              <span className="flex gap-[6px] text-[12.5px] leading-[18px] text-fg3 tabular-nums" data-monitor="doing">
                <span className="min-w-0 truncate" title={r.doing.title}>
                  {r.doing.title}
                </span>
                {r.doing.since !== undefined && <span className="shrink-0">{formatStepTime(now - r.doing.since, true)}</span>}
              </span>
            )}
          </StepRow>
        ))}
      </StepRail>
    </div>
  )
}

/* ------------------------------------------------------------------ sections */

function Section({ id, title, meta, action, children }: { id: string; title: string; meta?: string; action?: ReactNode; children: ReactNode }) {
  const { ui, setUi } = useController()
  const folds = useContext(SimpleFolds)
  const open = folds ? folds.opened.includes(id) : !ui.monitorCollapsed.includes(id)
  return (
    <section className="mb-[6px]" data-monitor-section={id}>
      <div className="group flex h-[30px] items-center gap-[2px]">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => (folds ? folds.toggle(id) : setUi((u) => ({ monitorCollapsed: open ? [...u.monitorCollapsed, id] : u.monitorCollapsed.filter((x) => x !== id) })))}
          className="flex h-full min-w-0 flex-1 items-center gap-[6px] rounded-[6px] px-[6px] text-left text-[12.5px] text-fg3 hover:text-fg2"
        >
          <ChevronRight size={13} strokeWidth={1.6} className={cx('shrink-0 transition-transform duration-200 ease-[var(--ease-out-quint)]', open && 'rotate-90')} />
          <span className="font-medium">{title}</span>
          {meta && <span className="ml-auto text-[12px] text-fg4 tabular-nums">{meta}</span>}
        </button>
        {action}
      </div>
      <Collapse open={open} className="pb-[4px]">
        {children}
      </Collapse>
    </section>
  )
}

function Part({ label, data, children }: { label: string; data: string; children: ReactNode }) {
  return (
    <div className="mt-[4px] mb-[6px]" data-monitor={data}>
      <div className="px-[6px] pb-[3px] text-[11.5px] text-fg4">{label}</div>
      {children}
    </div>
  )
}

function Row(props: {
  icon: ReactNode
  title: string
  sub?: string
  mono?: boolean
  shimmer?: boolean
  right?: ReactNode
  actions?: ReactNode
  onClick?: () => void
  hint?: string
  data?: string
}) {
  const body = (
    <>
      <span className="mt-[2px] flex h-[16px] w-[16px] shrink-0 items-center justify-center text-fg3">{props.icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cx('truncate text-[12.5px] leading-[19px] text-fg2', props.mono && 'font-mono text-[11px]')}>{props.shimmer ? <Shimmer text={props.title} /> : props.title}</span>
        {props.sub && <span className="truncate text-[11.5px] leading-[16px] text-fg4">{props.sub}</span>}
      </span>
      {props.right && <span className="mt-[2px] shrink-0 text-[11.5px] leading-[16px]">{props.right}</span>}
    </>
  )
  return (
    <div className="sidebar-hover-row group flex items-start rounded-[7px]" data-monitor-row={props.data}>
      {props.onClick ? (
        <button type="button" onClick={props.onClick} title={props.hint} className="flex min-w-0 flex-1 items-start gap-[8px] px-[6px] py-[4px] text-left">
          {body}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-start gap-[8px] px-[6px] py-[4px]">{body}</div>
      )}
      {props.actions && (
        <span className="absolute top-[2px] right-[4px] flex items-center gap-[1px] rounded-[6px] bg-app opacity-0 transition-opacity duration-150 group-has-[:focus-visible]:opacity-100 group-hover:opacity-100">
          {props.actions}
        </span>
      )}
    </div>
  )
}

function Chip({ label, count, icon }: { label: string; count?: number; icon?: ReactNode }) {
  return (
    <span className="inline-flex h-[22px] items-center gap-[5px] rounded-[6px] border border-line2 bg-raised px-[7px] text-[11.5px] text-fg2" data-monitor-chip={label}>
      {icon && <span className="text-fg3">{icon}</span>}
      {label}
      {count !== undefined && <span className="text-fg4 tabular-nums">{count}</span>}
    </span>
  )
}

/* ------------------------------------------------------------------ progress */

function RecapCard({ text, by }: { text: string; by: 'brain' | 'answer' }) {
  return (
    <div className="mx-[6px] mb-[8px] rounded-[9px] border border-line2 bg-raised px-[10px] py-[8px]" data-monitor="recap" data-recap-by={by}>
      <div className="pb-[3px] text-[11.5px] text-fg4">Where you left off</div>
      <p className="text-[12.5px] leading-[18px] text-fg2">{text}</p>
    </div>
  )
}

/** A plan item's place in the list. Something begun while nothing works on it only counts as started. */
const planState = (p: PlanItem, running: boolean): StepState => (p.status === 'in_progress' ? (running ? 'running' : 'started') : p.status)

function PlanList({ plan, running, now, isNew }: { plan: PlanItem[]; running: boolean; now: number; isNew: (id: string) => boolean }) {
  const states = plan.map((p) => planState(p, running))
  const enter = arrivals(plan.map((p) => planKey(p.id)), isNew)
  const live = running && states.some((s) => s !== 'done')
  return (
    <StepRail className="px-[5px]" data-monitor="plan">
      {plan.map((p, i) => (
        <StepRow
          key={p.id}
          data-plan-item={p.status}
          state={states[i]!}
          name={p.text}
          wrap
          time={
            states[i] === 'running' && p.startedAt !== undefined
              ? formatStepTime(now - p.startedAt, true)
              : p.status === 'done' && p.startedAt !== undefined && p.doneAt !== undefined && p.doneAt > p.startedAt
                ? formatStepTime(p.doneAt - p.startedAt)
                : undefined
          }
          link={linkFill(states, i, live)}
          enterDelay={enter[i]}
          nextEnterDelay={enter[i + 1]}
        />
      ))}
    </StepRail>
  )
}

/* ------------------------------------------------------------------ activity */

interface ProcState {
  list: (MonitorProcess & { ended?: boolean })[]
  stop: (pid: number) => void
}

/** The brain's running commands, polled while the panel shows them (every 3 s while it works). */
function useProcesses(chat: Chat, enabled: boolean): ProcState {
  const ctl = useController()
  const api = ctl.host.monitor
  const [list, setList] = useState<ProcState['list']>([])
  const live = list.some((p) => !p.ended)
  useEffect(() => setList([]), [chat.id])
  useEffect(() => {
    if (!api || !enabled || (!chat.running && !live)) return
    let stop = false
    const tick = async () => {
      const now = await api.processes(chat.id).catch(() => null)
      if (stop || !now) return
      setList((old) => {
        const ids = new Set(now.map((p) => p.pid))
        // A command that finished stays a moment, marked as ended.
        return [...now, ...old.filter((p) => !ids.has(p.pid)).map((p) => ({ ...p, ended: true }))].slice(0, 12)
      })
    }
    void tick()
    const t = setInterval(() => void tick(), 3000)
    return () => {
      stop = true
      clearInterval(t)
    }
  }, [api, enabled, chat.id, chat.running, live])
  return {
    list,
    stop: (pid) => {
      if (!api) return
      const p = list.find((x) => x.pid === pid)
      void api
        .stopProcess(chat.id, pid)
        .then((ok) => {
          ctl.showToast(ok ? `Stopped ${p?.command ?? 'it'}` : 'That command already ended.')
          setList((old) => old.map((x) => (x.pid === pid ? { ...x, ended: true } : x)))
        })
        .catch(() => ctl.showToast('Could not stop it.'))
    }
  }
}

/** Dev servers Sites runs for this task's folder (the AI starts them with helm-sites; the user can too). */
function useSiteRuns(dir: string | undefined, enabled: boolean): SiteRun[] {
  const api = sitesApi()
  const [runs, setRuns] = useState<Record<string, SiteRun>>({})
  useEffect(() => {
    if (!api || !enabled) return
    let alive = true
    void api
      .runs()
      .then((rs) => alive && setRuns(Object.fromEntries(rs.map((r) => [r.id, r]))))
      .catch(() => undefined)
    const off = api.onRun((r) => setRuns((m) => ({ ...m, [r.id]: r })))
    return () => {
      alive = false
      off()
    }
  }, [api, enabled])
  if (!dir) return []
  const inside = (id: string) => id === dir || id.startsWith(`${dir.replace(/[\\/]+$/, '')}/`) || id.startsWith(`${dir.replace(/[\\/]+$/, '')}\\`)
  return Object.values(runs).filter((r) => inside(r.id) && (r.status === 'running' || r.status === 'starting' || r.status === 'installing'))
}

/** The user's terminal tabs open in this task's folder. */
function useTerminals(dir: string | undefined, enabled: boolean): { id: string; title: string }[] {
  useSyncExternalStore(subscribeTabs, tabsVersion)
  if (!dir || !enabled) return []
  const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase()
  return allTabs()
    .filter((t) => !t.exited && norm(t.info.cwd) === norm(dir))
    .map((t) => ({ id: t.info.id, title: t.info.title }))
}

function Background({ chat, procs, sites, terms, longCommands }: { chat: Chat; procs: ProcState; sites: SiteRun[]; terms: { id: string; title: string }[]; longCommands: MonitorStep[] }) {
  const ctl = useController()
  const now = useNow(procs.list.some((p) => !p.ended) || sites.length > 0 || longCommands.length > 0, 1000)
  const api = sitesApi()
  // Without the process list (screenshots): the long-running commands of this turn (no Stop there).
  const rows = ctl.host.monitor
    ? procs.list.map((p) => ({ key: String(p.pid), command: p.command, ended: !!p.ended, ms: p.startedAt ? now - p.startedAt : undefined, stop: () => procs.stop(p.pid) }))
    : longCommands.map((s) => ({ key: s.id, command: s.detail ?? s.title, ended: false, ms: s.startedAt ? now - s.startedAt : undefined, stop: undefined }))
  return (
    <Part label="Running in the background" data="processes">
      {sites.map((r) => (
        <Row
          key={`site:${r.id}`}
          data="site"
          icon={<Globe size={14} strokeWidth={1.5} />}
          title={r.status === 'running' && r.url ? `Dev server · ${shortUrl(r.url)}` : 'Dev server'}
          sub={`${r.status === 'running' ? 'Running' : r.status === 'installing' ? 'Installing' : 'Starting'}${r.startedAt ? ` · ${formatDuration(now - r.startedAt)}` : ''} · ${r.by === 'ai' ? 'started by the AI' : 'started by you'}`}
          onClick={
            r.url && ctl.host.openInBrowser
              ? () => {
                  ctl.setUi({ panel: 'browser' })
                  void ctl.host.openInBrowser?.(chat.id, r.url!).catch(() => undefined)
                }
              : undefined
          }
          hint="Open it in the browser panel"
          actions={
            api ? (
              <IconButton
                label="Stop this dev server"
                size="sm"
                tooltipSide="top"
                onClick={() =>
                  void api
                    .stop(r.id)
                    .then(() => ctl.showToast('Stopped the dev server'))
                    .catch(() => ctl.showToast('Could not stop it.'))
                }
              >
                <Square size={12} strokeWidth={1.8} />
              </IconButton>
            ) : undefined
          }
        />
      ))}
      {terms.map((t) => (
        <Row
          key={`term:${t.id}`}
          data="terminal"
          icon={<SquareTerminal size={14} strokeWidth={1.5} />}
          title={`Terminal · ${t.title}`}
          sub="Open in this task's folder"
          onClick={() => {
            setActive(t.id)
            setTerminalOpen(true)
          }}
          hint="Show this terminal"
        />
      ))}
      {rows.map((r) => (
        <Row
          key={r.key}
          data="process"
          icon={<SquareTerminal size={14} strokeWidth={1.5} />}
          title={r.command}
          mono
          sub={r.ended ? 'Ended' : r.ms !== undefined ? `Running · ${formatDuration(r.ms)}` : 'Running'}
          actions={
            !r.ended && r.stop ? (
              <IconButton label="Stop this command" size="sm" tooltipSide="top" onClick={r.stop}>
                <Square size={12} strokeWidth={1.8} />
              </IconButton>
            ) : undefined
          }
        />
      ))}
    </Part>
  )
}

const stepState = (s: MonitorStep, running: boolean): StepState => (s.status === 'ok' ? 'done' : s.status === 'running' && !running ? 'started' : s.status)

function StepList({ steps, running, now, isNew }: { steps: MonitorStep[]; running: boolean; now: number; isNew: (id: string) => boolean }) {
  const [open, setOpen] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  // A long turn (hundreds of steps): the newest ones, the rest behind one line.
  const folded = all || steps.length <= STEPS_SHOWN ? 0 : steps.length - STEPS_SHOWN
  const shown = folded ? steps.slice(folded) : steps
  const states = shown.map((s) => stepState(s, running))
  const enter = arrivals(shown.map((s) => stepKey(s.id)), isNew)
  return (
    <Part label={`Steps this turn · ${steps.length}`} data="steps">
      {folded > 0 && (
        <button type="button" onClick={() => setAll(true)} className="flex h-[26px] items-center rounded-[6px] px-[6px] text-[12.5px] text-fg3 hover:text-fg" data-earlier-steps={folded}>
          {fmt(folded)} earlier {folded === 1 ? 'step' : 'steps'}
        </button>
      )}
      <StepRail className="px-[5px]">
        {shown.map((s, i) => {
          const ms = s.startedAt !== undefined ? (s.endedAt ?? (s.status === 'running' ? now : s.startedAt)) - s.startedAt : undefined
          const live = states[i] === 'running'
          const expanded = open === s.id
          const more = !!(s.detail || s.summary)
          return (
            <StepRow
              key={s.id}
              data-monitor-step={s.status}
              state={states[i]!}
              name={s.title}
              tip={s.detail ? `${s.title}\n${s.detail}` : s.title}
              time={ms !== undefined && (live || ms >= 100) ? formatStepTime(ms, live) : undefined}
              link={linkFill(states, i, running)}
              enterDelay={enter[i]}
              nextEnterDelay={enter[i + 1]}
              onPick={more ? () => setOpen(expanded ? null : s.id) : undefined}
              open={expanded}
            >
              {expanded && s.detail && <span className="block font-mono text-[11px] leading-[16px] break-all whitespace-pre-wrap text-fg4">{s.detail}</span>}
              {expanded && s.summary && <span className="block pt-[2px] text-[11.5px] leading-[16px] text-fg3">{s.summary}</span>}
            </StepRow>
          )
        })}
      </StepRail>
    </Part>
  )
}

/* ------------------------------------------------------------------ results */

const BROWSER_VIEW = /\.(html?|pdf|png|jpe?g|gif|webp|svg)$/i

/** Memoised on its data: a streamed frame changes the chat object, not these lists, so nothing here redraws. */
const Results = memo(function Results({ chatId, dir, files, omitted, artifacts, artifactsShown, showFiles, showArtifacts, act }: { chatId: string; dir: string | undefined; files: MonitorFile[]; omitted: number; artifacts: TurnResult<MonitorFile>[]; artifactsShown: number; showFiles: boolean; showArtifacts: boolean; act: MonitorActions }) {
  const abs = (f: { name: string }) => (dir ? `${dir.replace(/[\\/]+$/, '')}/${f.name}` : f.name)
  const fileList = useListLimit(files.length)
  const artifactList = useListLimit(artifacts.length, artifactsShown)
  const total = files.length + omitted
  // A list that was cut short lost files of its biggest folder.
  const biggest = Math.max(0, ...artifacts.map((result) => (result.kind === 'set' ? result.set.files.length : 0)))
  return (
    <Section id="results" title="Results" meta={total ? `${fmt(total)} ${total === 1 ? 'file' : 'files'}` : undefined}>
      {showArtifacts && artifacts.length > 0 && (
        <Part label="Made for you" data="artifacts">
          {artifacts.slice(0, artifactList.limit).map((result) => {
            if (result.kind === 'set') {
              const title = setTitle(result.set, omitted > 0 && result.set.files.length === biggest)
              return <Row key={result.key} data="artifact" icon={<FileGlyph name={result.set.files[0]!.name} size={14} />} title={title} sub="Opens the folder" onClick={() => act.reveal(abs(result.set.files[0]!))} hint={title} />
            }
            const f = result.file
            return <Row
              key={result.key}
              data="artifact"
              icon={<FileGlyph name={f.name} size={14} />}
              title={f.name.split(/[\\/]/).pop() ?? f.name}
              sub={BROWSER_VIEW.test(f.name) ? 'Opens in the browser panel' : 'Opens in its app'}
              onClick={() => act.openFile(chatId, abs(f))}
              hint={`Open ${f.name}`}
            />
          })}
          <ShowMore hidden={artifactList.hidden} onClick={artifactList.more} />
        </Part>
      )}
      {showFiles && files.length > 0 && (
        <Part label="Files changed" data="files">
          {files.slice(0, fileList.limit).map((f) => (
            <Row
              key={f.path}
              data="file"
              icon={<FileGlyph name={f.name} size={14} />}
              title={f.name}
              right={f.status === 'deleted' ? <span className="text-fg4">Deleted</span> : <Counts adds={f.adds} dels={f.dels} />}
              actions={
                <>
                  {f.status !== 'deleted' && (
                    <IconButton label="Open" size="sm" tooltipSide="top" onClick={() => act.openFile(chatId, abs(f))}>
                      <ExternalLink size={13} strokeWidth={1.6} />
                    </IconButton>
                  )}
                  {f.status !== 'deleted' && (
                    <IconButton label={`Show in ${fileManager()}`} size="sm" tooltipSide="top" onClick={() => act.reveal(abs(f))}>
                      <FolderOpen size={13} strokeWidth={1.6} />
                    </IconButton>
                  )}
                  <IconButton label="See the changes" size="sm" tooltipSide="top" onClick={() => act.review(f.turnId)}>
                    <FileDiff size={13} strokeWidth={1.6} />
                  </IconButton>
                </>
              }
            />
          ))}
          <ShowMore hidden={fileList.hidden} onClick={fileList.more} label="more files" />
          {omitted > 0 && fileList.hidden === 0 && (
            <div className="px-[6px] py-[4px] text-[12px] leading-[17px] text-fg4" data-files-omitted={omitted}>
              {fmt(omitted)} more {omitted === 1 ? 'file' : 'files'} from a big install or download {omitted === 1 ? 'is' : 'are'} not listed. Review on a turn shows every one.
            </div>
          )}
        </Part>
      )}
    </Section>
  )
})

/* ------------------------------------------------------------------ sources */

/** Local pages get the screen icon; the rest the site's own icon (fetched by main, a globe until then). */
function SiteChip({ url }: { url: string }) {
  const host = hostOf(url)
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(host) || /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(url)
  return (
    <span className="flex h-[16px] w-[16px] items-center justify-center rounded-[4px] border border-line2 bg-tile text-fg2" data-site-chip={host}>
      {local ? <Monitor size={10} strokeWidth={1.8} /> : <SiteIcon host={host} size={11} />}
    </span>
  )
}

/** Memoised like Results. The "+" form reads the controller itself, only while it is open. */
const Sources = memo(function Sources({ chatId, pages, readFiles, added, showPages, showSources, act }: { chatId: string; pages: MonitorPage[]; readFiles: MonitorReadFile[]; added: AddedSource[]; showPages: boolean; showSources: boolean; act: MonitorActions }) {
  const [adding, setAdding] = useState(false)
  const count = (showPages ? pages.length : 0) + (showSources ? readFiles.length + added.length : 0)
  const pageList = useListLimit(pages.length)
  const readList = useListLimit(readFiles.length)
  return (
    <Section
      id="sources"
      title="Sources"
      meta={count ? fmt(count) : undefined}
      action={
        showSources ? (
          <IconButton label="Add a source" size="sm" active={adding} onClick={() => setAdding((a) => !a)}>
            <Plus size={14} strokeWidth={1.6} />
          </IconButton>
        ) : undefined
      }
    >
      {adding && <AddSource chatId={chatId} onDone={() => setAdding(false)} />}
      {showPages && pages.length > 0 && (
        <Part label="Web pages" data="pages">
          {pages.slice(0, pageList.limit).map((p) => (
            <Row
              key={p.url}
              data="page"
              icon={<SiteChip url={p.url} />}
              title={p.label}
              sub={p.from === 'answer' ? `Cited in an answer · ${p.url}` : p.url}
              right={p.count > 1 ? <span className="text-fg4 tabular-nums">×{p.count}</span> : undefined}
              onClick={() => act.openPage(chatId, p.url)}
              hint={isLocalUrl(p.url) ? 'Open in the browser panel' : 'Open link'}
            />
          ))}
          <ShowMore hidden={pageList.hidden} onClick={pageList.more} label="more pages" />
        </Part>
      )}
      {showSources && added.length > 0 && (
        <Part label="Added by you" data="added">
          {added.map((a) => (
            <Row
              key={a.id}
              data="added"
              icon={a.kind === 'url' ? <Link2 size={14} strokeWidth={1.5} /> : <Paperclip size={14} strokeWidth={1.5} />}
              title={a.kind === 'url' ? a.value.replace(/^https?:\/\//, '') : (a.value.split(/[\\/]/).pop() ?? a.value)}
              sub={a.kind === 'file' ? a.value : undefined}
              onClick={a.kind === 'url' ? () => act.openPage(chatId, a.value) : () => act.reveal(a.value)}
              actions={
                <IconButton label="Remove this source" size="sm" tooltipSide="top" onClick={() => act.removeSource(chatId, a.id)}>
                  <X size={13} strokeWidth={1.6} />
                </IconButton>
              }
            />
          ))}
        </Part>
      )}
      {showSources && readFiles.length > 0 && (
        <Part label="Files read" data="read">
          {readFiles.slice(0, readList.limit).map((f) => (
            <Row
              key={f.path}
              data="read-file"
              icon={<FileText size={14} strokeWidth={1.5} />}
              title={f.name}
              sub={f.path}
              onClick={() => act.reveal(f.path)}
              hint={`Show in ${fileManager()}`}
            />
          ))}
          <ShowMore hidden={readList.hidden} onClick={readList.more} label="more files" />
        </Part>
      )}
      {!adding && count === 0 && <p className="px-[6px] pb-[4px] text-[12px] leading-[17px] text-fg4">Pages it opens and files it reads show here. Press + to give it a link or a file.</p>}
    </Section>
  )
})

/** A link is http(s) or a local address; returns the normalized URL or null. */
export function sourceUrl(text: string): string | null {
  const t = text.trim()
  if (!t || /\s/.test(t)) return null
  if (/^https?:\/\/[^/\s]+/i.test(t)) return t
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(t)) return `http://${t}`
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/\S*)?$/i.test(t)) return `https://${t}`
  return null
}

function AddSource({ chatId, onDone }: { chatId: string; onDone: () => void }) {
  const ctl = useController()
  const [value, setValue] = useState('')
  const input = useRef<HTMLInputElement | null>(null)
  useEffect(() => input.current?.focus(), [])
  const add = (kind: 'url' | 'file', v: string) => {
    ctl.dispatch({ type: 'monitor/add-source', id: chatId, source: { id: `src_${Date.now().toString(36)}`, kind, value: v, at: Date.now() } })
    ctl.showToast('Added. Tinihero tells the AI with your next message.')
    onDone()
  }
  const submit = () => {
    const url = sourceUrl(value)
    if (!url) return ctl.showToast('Paste a web address, like https://example.com')
    add('url', url)
  }
  return (
    <div className="mx-[6px] mb-[8px] rounded-[9px] border border-line2 bg-raised p-[6px]" data-monitor="add-source">
      <div className="flex items-center gap-[6px]">
        <Globe size={14} strokeWidth={1.5} className="ml-[3px] shrink-0 text-fg3" />
        <input
          ref={input}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
            if (e.key === 'Escape') onDone()
          }}
          placeholder="Paste a link"
          aria-label="Source link"
          className="h-[26px] min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-fg4"
        />
        <button
          type="button"
          onClick={submit}
          disabled={!value.trim()}
          className="h-[24px] shrink-0 rounded-[6px] bg-btn px-[9px] text-[12px] text-fg disabled:opacity-40"
        >
          Add
        </button>
      </div>
      {ctl.host.pickFiles && (
        <button
          type="button"
          onClick={() =>
            void ctl.host.pickFiles?.().then((files) => {
              for (const f of files) add('file', f)
            })
          }
          className="mt-[4px] flex h-[26px] w-full items-center gap-[6px] rounded-[6px] px-[4px] text-[12px] text-fg3 hover:text-fg2"
        >
          <Paperclip size={13} strokeWidth={1.6} />
          Choose a file…
        </button>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ recap */

const inFlight = new Set<string>()

/**
 * Opening a task the user has not touched for a while: make its recap once (cached on
 * the chat). One finished turn = its answer; more = one cheap call to its brain
 * (falls back to the answer when that fails or is not available).
 */
function useRecap(chat: Chat, enabled: boolean): void {
  const ctl = useController()
  const { dispatch, host } = ctl
  const need = enabled ? recapNeed(chat) : 'none'
  useEffect(() => {
    if (need === 'none' || inFlight.has(chat.id)) return
    if (need === 'answer' || !host.monitor) {
      dispatch({ type: 'monitor/recap', id: chat.id, recap: answerRecap(chat) })
      return
    }
    inFlight.add(chat.id)
    const turns = answerRecap(chat).turns
    void host.monitor
      .recap({ brain: chat.brain, ...(chat.model ? { model: chat.model } : {}), prompt: recapPrompt(chat) })
      .then((text) => {
        const clean = cleanRecap(text)
        dispatch({ type: 'monitor/recap', id: chat.id, recap: clean ? { text: clean, turns, at: Date.now(), by: 'brain' } : answerRecap(chat) })
      })
      .catch(() => dispatch({ type: 'monitor/recap', id: chat.id, recap: answerRecap(chat) }))
      .finally(() => inFlight.delete(chat.id))
    // Only when the chat or its need changes (not on every render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id, need])
}

function cleanErr(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || fallback : fallback
}
