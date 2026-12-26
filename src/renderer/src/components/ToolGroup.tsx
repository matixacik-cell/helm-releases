/**
 * Consecutive tool calls in one group.
 * While the turn runs: finished reads, searches and commands roll into one quiet line
 * ("Read 12 files, ran 3 commands", a click opens the list), edits and writes are code
 * cards, and the running step shows with its timer and, for a shell step, the real command
 * dim under it. The live line at the bottom of the chat has the rest (and "Details"). At
 * turn end the group folds to its one-line summary, and a click opens everything, code
 * included. Step titles are plain English ("Checked GitHub (a/b)"); the exact command
 * shows when a row is clicked open (monospace, dim) and in its tooltip.
 */
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useController } from '../state/controller'
import { workspaceLook } from '../lib/workspace-look'
import { ChevronDown, ChevronRight, CircleCheck, CircleMinus, CircleX, Command, FilePen, FilePlus2, FileText, Maximize2, MousePointer2, Search, SquareTerminal, Wrench } from 'lucide-react'
import type { ToolKind } from '@shared/engine'
import { liveTitle } from '@shared/step-titles'
import { isComputerGroup, isSubagentGroup, toolGroupLabel } from '../lib/timeline'
import { stepTitle } from '../features/monitor/titles'
import { formatSeconds } from '../lib/time'
import { useNow } from '../lib/use-now'
import type { ToolStep } from '../types'
import { cx } from './ui/cx'
import { longTextCut } from '../lib/long-text'
import { useFresh, useRowState } from '../lib/row-memory'
import { rollupLabel, stepSegments } from '../lib/step-rollup'
import { formatElapsed } from '../lib/time'
import { ShowAllLines } from './ui/ShowAllLines'
import { Shimmer } from './ui/Shimmer'
import { Collapse } from './ui/Collapse'
import { RunningCircle } from './ui/RunningCircle'
import { ActivityLine, activityIcon, stepLine, type ActivityLineState } from './ui/ChatActivity'
import { ActivityShimmer } from './ui/ActivityShimmer'
import { CodeCard } from './CodeCard'
import { SkillRow } from './SkillRow'
import { skillOfStep, skillRowTitle } from '../lib/skill-names'
import type { ChatPicture } from '../features/pictures/chat-pictures'
import { usePictureOpener } from '../features/pictures/context'

export { RunningCircle }

/** One quiet line icon per kind. */
export const KIND: Record<ToolKind, { icon: typeof FileText; noun: string }> = {
  read: { icon: FileText, noun: 'read a file' },
  search: { icon: Search, noun: 'search' },
  edit: { icon: FilePen, noun: 'edit a file' },
  write: { icon: FilePlus2, noun: 'write a file' },
  bash: { icon: SquareTerminal, noun: 'run a command' },
  computer: { icon: MousePointer2, noun: 'use your computer' },
  other: { icon: Wrench, noun: 'use a tool' }
}

/** Finished steps kept on screen under the current one while a turn runs. */
export const CALM_KEEP = 2
/** Computer use keeps more (Codex lists every step; a long run still folds its oldest ones). */
export const COMPUTER_KEEP = 5

/**
 * The calm running view: every running step + the last `keep` finished ones, in
 * order; the rest are "earlier steps" (one quiet line).
 */
export function calmSteps(steps: readonly ToolStep[], keep = CALM_KEEP): { visible: ToolStep[]; hidden: number } {
  const finished = steps.filter((s) => s.status !== 'running')
  const recent = new Set(finished.slice(Math.max(0, finished.length - keep)).map((s) => s.id))
  const visible = steps.filter((s) => s.status === 'running' || recent.has(s.id))
  return { visible, hidden: steps.length - visible.length }
}

/** A finished group opened with more steps than this shows its latest ones, with "+N earlier steps". */
export const MAX_STEPS_SHOWN = 60

/** The steps in the page once a group has finished. */
function shownSteps(steps: readonly ToolStep[], all: boolean): { visible: readonly ToolStep[]; hidden: number } {
  return all || steps.length <= MAX_STEPS_SHOWN ? { visible: steps, hidden: 0 } : { visible: steps.slice(-MAX_STEPS_SHOWN), hidden: steps.length - MAX_STEPS_SHOWN }
}

/** The app event that opens the task monitor panel. Its listener calls preventDefault() to claim it. */
export const OPEN_MONITOR_EVENT = 'helm:open-monitor'

/** Ask the task monitor to open; false = nobody listens (show the full list here instead). */
export function openMonitor(chatId: string | undefined): boolean {
  if (typeof window === 'undefined') return false
  const ev = new CustomEvent(OPEN_MONITOR_EVENT, { detail: { chatId }, cancelable: true })
  return !window.dispatchEvent(ev)
}

export function ToolGroup(props: {
  steps: ToolStep[]
  /** The chat it belongs to (for the task monitor's "Details"). */
  chatId?: string
  isLast: boolean
  chatRunning: boolean
  defaultOpen?: boolean
  /** Part of the turn that is running now: open with live step rows, folded the next time the chat opens. */
  live?: boolean
  startedAt?: number
  endedAt?: number
  /** Find in chat landed on a step in here: unfold, every step. */
  reveal?: boolean
  /** The running turn's newest code card, when it is in this group. */
  newestCode?: string | null
  activityRows?: boolean | undefined
  activityPaused?: boolean | undefined
}) {
  // Steps the user watched stay as they are when the turn ends: folding them would pull up the answer under them, and
  // so would closing their code card because a newer one opened further down (steady text, user).
  const watched = useRef(false)
  const openCode = useRef<string | null>(null)
  if (props.live) watched.current = true
  if (props.newestCode) openCode.current = props.newestCode
  if (isSubagentGroup(props.steps)) {
    return (
      <ol data-tool-group={props.live ? 'live' : 'done'} data-steps>
        {props.steps.map((step) => (
          <Step key={step.id} step={step} delay={0} enter={false} activityRow={!!props.activityRows} activityPaused={props.activityPaused} />
        ))}
      </ol>
    )
  }
  if (props.activityRows) return <ActivityGroup {...props} />
  const live = props.live || watched.current
  if (isComputerGroup(props.steps)) return <ComputerGroup steps={props.steps} live={live} defaultOpen={props.defaultOpen} reveal={props.reveal} activityRows={props.activityRows} activityPaused={props.activityPaused} />
  return <ToolSteps {...props} live={live} newestCode={openCode.current} />
}

/** The words a step shows on the activity line and in its list. */
function activityTitle(step: ToolStep): string {
  const skill = skillOfStep(step)
  const running = step.status === 'running'
  if (skill) return skillRowTitle(skill, running)
  return running ? liveTitle(stepTitle(step)) : stepTitle(step)
}

export function liveStepLine(step: ToolStep): ActivityLineState {
  return stepLine(step, activityTitle(step), true)
}

/** The quiet "Ran 5 steps" row that opens the full list. */
function ActivityGroup({ steps, reveal, activityPaused, defaultOpen }: Parameters<typeof ToolGroup>[0]) {
  const [open, setOpen] = useRowState('activity:open', defaultOpen ?? false)
  const fresh = useFresh('activity')
  useEffect(() => {
    if (reveal) setOpen(true)
  }, [reveal])
  const n = steps.length
  // The workspace look words it its own way; the count stays on the row for the monitor and the tests.
  const workspace = workspaceLook(useController().state.settings.appearance)
  const line = { key: 'fold', text: workspace ? 'Processed' : `Ran ${n} ${n === 1 ? 'step' : 'steps'}`, active: false, fold: { open, onToggle: () => setOpen(!open), data: { 'data-steps-toggle': String(n) } } }
  return (
    <div data-tool-group="done" data-activity-group>
      <ActivityLine line={line} enter={fresh} />
      <Collapse open={open}>
        <div className="pt-[4px] pb-[2px]">
          <ActivitySteps steps={steps} live={false} reveal={reveal} activityPaused={activityPaused} isLast={false} chatRunning={false} />
        </div>
      </Collapse>
    </div>
  )
}

function ActivitySteps({ steps, live, reveal, activityPaused }: Parameters<typeof ToolGroup>[0]) {
  const [showAll, setShowAll] = useRowState('activity:all', false)
  useEffect(() => {
    if (reveal) setShowAll(true)
  }, [reveal])
  const { visible, hidden } = shownSteps(steps, showAll)
  return (
    <ol data-tool-group={live ? 'live' : 'done'} data-steps>
      {hidden > 0 && (
        <li>
          <button type="button" className="activity-step rounded-[5px] px-[4px]" onClick={() => setShowAll(true)} data-earlier-steps={hidden}>
            +{hidden} earlier {hidden === 1 ? 'step' : 'steps'}
          </button>
        </li>
      )}
      {visible.map((step) =>
        step.code ? (
          <li key={step.id}>
            <CodeCard step={step} open={!!reveal} activityRow activityPaused={activityPaused} />
          </li>
        ) : (
          <Step key={step.id} step={step} delay={0} enter={false} activityRow activityPaused={activityPaused} />
        )
      )}
    </ol>
  )
}

/**
 * Helm using the computer (its "Used Codex" group): one small grey label
 * "Used computer", then one quiet row per step, a small glyph + plain words ("Looked at
 * Notes", "Clicked in Notes"). The live step reads in the present tense ("Clicking in
 * Notes") with Helm's working shimmer. No timer, no chevron box, no Details: Codex shows
 * none. While the turn runs: the current step + the last 5 ("+N earlier steps" above them); when
 * the turn ends it folds to "Used computer · 5 steps" (a click opens it again).
 */
export function ComputerGroup(props: { steps: ToolStep[]; live: boolean; defaultOpen?: boolean | undefined; reveal?: boolean | undefined; activityRows?: boolean | undefined; activityPaused?: boolean | undefined }) {
  const { steps, live } = props
  const [pinned, setPinned] = useRowState<boolean | null>('computer:pinned', props.defaultOpen ? true : null)
  const open = pinned ?? (live || !!props.activityRows)
  const [showAll, setShowAll] = useRowState('computer:all', false)
  useEffect(() => {
    if (!props.reveal) return
    setPinned(true)
    setShowAll(true)
  }, [props.reveal])
  const { visible, hidden } = live && !showAll && !props.activityRows ? calmSteps(steps, COMPUTER_KEEP) : shownSteps(steps, showAll)
  const atMount = useRef(open ? new Set(steps.map((s) => s.id)) : null)
  const failed = steps.filter((s) => s.status === 'failed').length
  const count = `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}${failed ? `, ${failed} failed` : ''}`
  return (
    <div data-tool-group={live ? 'live' : 'done'} data-computer-group>
      <button
        type="button"
        onClick={() => setPinned(!open)}
        aria-expanded={open}
        aria-label={`Used computer, ${count}`}
        className="flex h-[26px] items-center gap-[6px] rounded-[6px] [--hover-inset:0_-6px] text-left text-[13px] leading-[20px] text-fg4 hover:text-fg3"
      >
        <span>Used computer</span>
        {!open && <span className="tabular-nums">· {count}</span>}
      </button>
      <Collapse open={open}>
        <ol data-steps>
          {hidden > 0 && (
            <li className="flex h-[30px] items-center">
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="-ml-[4px] flex h-[22px] items-center rounded-[5px] px-[4px] text-[12.5px] text-fg4 hover:text-fg3"
                data-earlier-steps={hidden}
                aria-label={`Show ${hidden} earlier ${hidden === 1 ? 'step' : 'steps'}`}
              >
                <span className="tabular-nums">+{hidden} earlier {hidden === 1 ? 'step' : 'steps'}</span>
              </button>
            </li>
          )}
          {visible.map((s) => (
            <ComputerRow key={s.id} step={s} enter={!atMount.current?.has(s.id)} activityRow={props.activityRows} activityPaused={props.activityPaused} />
          ))}
        </ol>
      </Collapse>
    </div>
  )
}

function ComputerRow({ step, enter, activityRow, activityPaused }: { step: ToolStep; enter: boolean; activityRow?: boolean | undefined; activityPaused?: boolean | undefined }) {
  const title = stepTitle(step)
  const failed = step.status === 'failed'
  if (activityRow) return <Step step={step} enter={false} delay={0} activityRow activityPaused={activityPaused} />
  const row = 'flex h-[30px] min-w-0 items-center gap-[8px] text-[13px] leading-[20px]'
  const line = (
    <>
      <Command size={13} strokeWidth={1.6} className="shrink-0 text-fg4" aria-hidden />
      {step.status === 'running' ? (
        <span className="min-w-0 shrink truncate" data-step-title data-find-text>
          <Shimmer text={title} />
        </span>
      ) : (
        <span className={cx('min-w-0 shrink truncate', failed ? 'text-err' : step.status === 'stopped' ? 'text-fg4' : 'text-fg3')} data-step-title data-find-text>
          {title}
        </span>
      )}
      {failed && step.summary && <span className="min-w-0 truncate text-fg4">· {step.summary}</span>}
    </>
  )
  const picture = step.pictures?.[0]
  return (
    <li className={cx(enter && 'step-enter', picture ? 'min-w-0' : row)} data-step={step.status} data-step-id={step.id} data-computer-step title={failed && step.summary ? `${title}: ${step.summary}` : title}>
      {picture ? <PictureRow picture={picture} title={title} className={row}>{line}</PictureRow> : line}
    </li>
  )
}

/** The row of a step that took a picture: a click (or Enter) opens it in the chat's viewer, whose arrows have the rest. The list clips what sticks out, so its focus ring stays inside. */
function PictureRow({ picture, title, className, children }: { picture: ChatPicture; title: string; className: string; children: ReactNode }) {
  const open = usePictureOpener(picture.key)
  if (!open) return <div className={className}>{children}</div>
  return (
    <button type="button" onClick={open} data-picture-key={picture.key} aria-label={`${title}. Open the picture`} className={cx(className, 'group/step w-full rounded-[5px] text-left focus-visible:outline-offset-[-2px]')}>
      {children}
      <Maximize2 size={12} strokeWidth={1.75} aria-hidden className="ml-auto mr-[4px] shrink-0 text-fg4 opacity-0 transition-opacity duration-150 group-hover/step:opacity-100 group-focus-visible/step:opacity-100" />
    </button>
  )
}

function ToolSteps(props: Parameters<typeof ToolGroup>[0]) {
  const { steps, live = false } = props
  // null = folded once the turn is over; a click pins the user's choice.
  const [pinned, setPinned] = useRowState<boolean | null>('tools:pinned', props.defaultOpen ? true : null)
  const [showAll, setShowAll] = useRowState('tools:all', false)
  useEffect(() => {
    if (!props.reveal) return
    setPinned(true)
    setShowAll(true)
  }, [props.reveal])
  const open = live || (pinned ?? false)
  // A step can still run after the turn was told to end; its header keeps counting.
  const ticking = !live && steps.some((s) => s.status === 'running')
  const label = groupLabel(steps, ticking, props.startedAt, props.endedAt, useNow(ticking && props.startedAt !== undefined, 100))
  const failed = steps.some((s) => s.status === 'failed')
  const { visible, hidden } = shownSteps(steps, showAll)
  const openedWith = useRef(open ? 0 : steps.length)
  // Steps already there when the group came into the page just show (it may be back from off screen).
  const atMount = useRef(new Set(steps.map((s) => s.id)))
  const wasOpen = useRef(open)
  if (open && !wasOpen.current) openedWith.current = steps.length
  wasOpen.current = open

  return (
    <div data-tool-group={live ? 'live' : 'done'}>
      {!live && (
        <div className="flex items-center gap-[10px]">
          <button
            type="button"
            onClick={() => setPinned(!open)}
            aria-expanded={open}
            aria-label={`${label.text}, ${toolGroupLabel(steps).toLowerCase()}`}
            title={label.title ?? toolGroupLabel(steps)}
            className={cx('group flex min-h-[30px] items-center gap-[8px] rounded-[6px] [--hover-inset:0_-6px] py-[5px] text-left text-[13px] leading-[20px]', failed ? 'text-err' : 'text-fg3 hover:text-fg2')}
          >
            <span className="grid size-[20px] shrink-0 place-items-center rounded-[6px] text-fg3 group-hover:text-fg2">
              <ChevronDown size={16} strokeWidth={1.5} className="disclosure-chevron" data-open={open} />
            </span>
            <span className="tabular-nums">{label.text}</span>
          </button>
        </div>
      )}
      <Collapse open={open}>
        {live || !pinned ? (
          // Also while it folds at turn end: the rows must not swap under the fold.
          <div className="min-w-0" data-steps data-live-steps>
            {stepSegments(steps).map((seg) =>
              seg.kind === 'roll' ? (
                <RollUp key={seg.key} rollKey={seg.key} steps={seg.steps} reveal={!!props.reveal} />
              ) : seg.kind === 'skill' ? (
                <SkillRow key={seg.step.id} step={seg.step} name={seg.name} enter={!atMount.current.has(seg.step.id)} />
              ) : seg.kind === 'code' ? (
                <CodeCard key={seg.step.id} step={seg.step} open={seg.step.id === props.newestCode} enter={!atMount.current.has(seg.step.id)} />
              ) : (
                <LiveStep key={seg.step.id} step={seg.step} enter={!atMount.current.has(seg.step.id)} />
              )
            )}
          </div>
        ) : (
          <ol className="mt-[1px] ml-[10px] border-l border-line pl-[17px]" data-steps>
            {hidden > 0 && (
              <li className="flex h-[26px] items-center">
                <button
                  type="button"
                  onClick={() => setShowAll(true)}
                  className="-ml-[4px] flex h-[22px] items-center gap-[6px] rounded-[5px] px-[4px] text-[12.5px] text-fg4 hover:text-fg3"
                  data-earlier-steps={hidden}
                  aria-label={`Show ${hidden} earlier ${hidden === 1 ? 'step' : 'steps'}`}
                >
                  <span className="tabular-nums">+{hidden} earlier {hidden === 1 ? 'step' : 'steps'}</span>
                </button>
              </li>
            )}
            {visible.map((s, i) =>
              skillOfStep(s) ? (
                <li key={s.id} className="min-w-0">
                  <SkillRow step={s} name={skillOfStep(s)!} />
                </li>
              ) : s.code ? (
                <li key={s.id} className="min-w-0">
                  <CodeCard step={s} open />
                </li>
              ) : (
                <Step key={s.id} step={s} enter={false} delay={i < openedWith.current ? Math.min(i, 8) * 28 : 0} />
              )
            )}
          </ol>
        )}
      </Collapse>
    </div>
  )
}

/** Finished steps as one quiet line ("Read 12 files, ran 3 commands"); a click opens the list. */
function RollUp({ rollKey, steps, reveal }: { rollKey: string; steps: ToolStep[]; reveal: boolean }) {
  const [open, setOpen] = useRowState(`roll:${rollKey}:open`, false)
  useEffect(() => {
    if (reveal) setOpen(true)
  }, [reveal])
  const label = rollupLabel(steps)
  return (
    <div className="min-w-0" data-rollup={steps.length}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="group/roll -ml-[4px] flex h-[26px] min-w-0 items-center gap-[6px] rounded-[5px] pr-[6px] pl-[4px] text-left text-[13px] leading-[20px] text-fg3 hover:text-fg2"
      >
        <ChevronRight size={12} strokeWidth={1.75} aria-hidden className={cx('shrink-0 text-fg4 transition-transform duration-[120ms] ease-out', open && 'rotate-90')} />
        <span className="min-w-0 truncate tabular-nums">{label}</span>
      </button>
      <Collapse open={open}>
        <ol className="mt-[1px] mb-[3px] ml-[5px] border-l border-line pl-[12px]">
          {steps.map((s) => (
            <Step key={s.id} step={s} enter={false} delay={0} />
          ))}
        </ol>
      </Collapse>
    </div>
  )
}

/** The step running right now: its title shimmers, its timer counts, a shell step shows the real command dim under it. */
function LiveStep({ step, enter }: { step: ToolStep; enter: boolean }) {
  const now = useNow(true, 1000)
  const command = step.kind === 'bash' ? step.detail : undefined
  return (
    <div className={cx(enter && 'step-enter', 'min-w-0')} data-step={step.status} data-step-id={step.id} data-live-step>
      <div className="flex h-[26px] min-w-0 items-center gap-[7px] text-[13px] leading-[20px]" title={step.title}>
        <RunningCircle />
        <span className="min-w-0 shrink truncate" data-step-title data-find-text>
          <Shimmer text={liveTitle(step.title)} />
        </span>
        {step.startedAt !== undefined && <span className="shrink-0 text-fg4 tabular-nums">· {formatElapsed(now - step.startedAt)}</span>}
      </div>
      {command && (
        <div className="selectable mb-[4px] ml-[20px] line-clamp-2 font-mono text-[11.5px] leading-[17px] break-all text-fg4" title={command.slice(0, TOOLTIP_CHARS)} data-find-skip data-live-command>
          $ {command}
        </div>
      )}
    </div>
  )
}

/**
 * The running header: "Running · 0s", "Running · 1s"...
 * while it works, then "Ran 1 tool" / "Ran 4 tools, 1 failed". How long it took
 * stays in the tooltip ("Took 13.4s").
 */
export function groupLabel(
  steps: readonly ToolStep[],
  live: boolean,
  startedAt: number | undefined,
  endedAt: number | undefined,
  now: number
): { text: string; title?: string } {
  if (startedAt === undefined) return { text: toolGroupLabel(steps) }
  const running = live || steps.some((s) => s.status === 'running')
  if (running) return { text: `Running · ${Math.max(0, Math.floor((now - startedAt) / 1000))}s` }
  const end = endedAt ?? Math.max(startedAt, ...steps.map((s) => s.endedAt ?? startedAt))
  const text = toolGroupLabel(steps)
  // No real duration (replayed or instant steps): no "Took 0.0s".
  if (end - startedAt < 100) return { text }
  return { text, title: `${text}. Took ${formatSeconds(end - startedAt)}` }
}

/** The output row is one truncated line: no need to hand the browser all 45 KB of it. */
const OUTPUT_LINE_CHARS = 400
const TOOLTIP_CHARS = 600

/** Kinds whose result line is short and useful on the row itself ("42 lines", "+3 -1", "3 files"). */
const INLINE_SUMMARY = new Set<ToolStep['kind']>(['read', 'edit', 'write', 'search'])

/**
 * The step row: status glyph, a plain-English title and, for files, "· 42 lines".
 * A click opens the exact command (or path) underneath in a dim monospace box,
 * with the first line of its output.
 */
function Step({ step, delay, enter, activityRow, activityPaused }: { step: ToolStep; delay: number; enter: boolean; activityRow?: boolean; activityPaused?: boolean | undefined }) {
  const failed = step.status === 'failed'
  const inline = failed || INLINE_SUMMARY.has(step.kind) ? step.summary : undefined
  const exact = step.detail && step.detail !== step.title ? step.detail : undefined
  const output = !inline && step.summary ? step.summary : undefined
  const picture = step.pictures?.[0]
  const expandable = !picture && (!!exact || !!output)
  const [open, setOpen] = useRowState(`step:${step.id}:open`, false)
  const [allExact, setAllExact] = useRowState(`step:${step.id}:all`, false)
  const cut = useMemo(() => (exact ? longTextCut(exact) : null), [exact])
  // A step that finished while on screen gets the ring -> check; one that was already done just shows its check.
  const sawRunning = useRef(step.status === 'running')
  useEffect(() => {
    if (step.status === 'running') sawRunning.current = true
  }, [step.status])
  const skill = activityRow ? skillOfStep(step) : undefined
  const running = step.status === 'running'
  const active = running && !activityPaused
  const title = activityRow ? activityTitle(step) : step.title
  const icon = activityRow && !failed && step.status !== 'stopped' ? activityIcon(step) : undefined
  const rowClass = cx('flex min-w-0 items-center', activityRow ? 'activity-step' : 'h-[26px] gap-[7px] text-[13px] leading-[20px]')
  const line = (
    <>
      {!icon && <StepStatus status={step.status} animate={!activityRow && sawRunning.current} />}
      <span className={cx('min-w-0 shrink truncate', failed ? 'text-err' : !activityRow && !running && 'text-fg2')} data-step-title data-find-text>
        {activityRow ? <ActivityShimmer text={title} icon={icon} active={active} /> : running ? <Shimmer text={title} /> : title}
      </span>
      {inline && (
        <>
          <span className="shrink-0 text-fg4" aria-hidden>
            ·
          </span>
          <span className="selectable min-w-0 truncate text-fg3">{inline}</span>
        </>
      )}
    </>
  )
  return (
    <li className={cx(enter && 'step-enter', 'min-w-0')} style={delay ? { animationDelay: `${delay}ms` } : undefined} data-step={step.status} data-step-id={step.id} data-live-step={activityRow && running ? '' : undefined} data-skill-row={skill} data-computer-step={activityRow && step.kind === 'computer' ? '' : undefined}>
      {picture ? (
        <PictureRow picture={picture} title={title} className={rowClass}>{line}</PictureRow>
      ) : expandable ? (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          title={exact ? exact.slice(0, TOOLTIP_CHARS) : step.title}
          className={cx(rowClass, 'group/step -ml-[4px] w-[calc(100%+4px)] rounded-[5px] pl-[4px] text-left')}
        >
          {line}
          <ChevronDown
            size={12}
            strokeWidth={1.75}
            aria-hidden
            className={cx('ml-auto mr-[4px] shrink-0 text-fg4 opacity-0 transition-[opacity,transform] duration-150 group-hover/step:opacity-100', open && 'rotate-180 opacity-100')}
          />
        </button>
      ) : (
        <div className={rowClass} title={title}>
          {line}
        </div>
      )}
      <Collapse open={open}>
        <div className="mt-[1px] mb-[5px] ml-[20px] rounded-[6px] border border-line bg-ink/[0.03] px-[9px] py-[6px]" data-step-exact>
          {exact && <pre className="selectable max-h-[160px] overflow-auto font-mono text-[11.5px] leading-[17px] break-all whitespace-pre-wrap text-fg3">{cut && !allExact ? exact.slice(0, cut.at) : exact}</pre>}
          {cut && !allExact && <ShowAllLines lines={cut.lines} onClick={() => setAllExact(true)} />}
          {output && <div className={cx('selectable truncate font-mono text-[11.5px] leading-[17px] text-fg4', exact && 'mt-[4px]')}>→ {output.slice(0, OUTPUT_LINE_CHARS)}</div>}
        </div>
      </Collapse>
    </li>
  )
}

function StepStatus({ status, animate }: { status: ToolStep['status']; animate: boolean }) {
  const cls = 'shrink-0'
  switch (status) {
    case 'running':
      return <RunningCircle />
    case 'ok':
      return <CircleCheck size={13} strokeWidth={1.6} className={cx(cls, 'text-success', animate && 'check-in')} aria-label="Done" />
    case 'failed':
      return <CircleX size={13} strokeWidth={1.6} className={cx(cls, 'text-red')} aria-label="Failed" />
    case 'stopped':
      return <CircleMinus size={13} strokeWidth={1.6} className={cx(cls, 'text-fg4')} aria-label="Stopped" />
  }
}
