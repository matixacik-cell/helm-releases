/**
 * The task monitor's simple view (when it opened by itself): one job as a short timeline. What is done, the step it is on, what comes next.
 * From the plan the AI made for this job, else from the job's own steps grouped by what they do.
 */
import { clipWords, liveTitle } from '@shared/step-titles'
import type { StepState } from '../../components/ui/step-rail/StepRail'
import { visibleItems } from '../../lib/chat-window'
import { skillOfStep, skillRowTitle } from '../../lib/skill-names'
import { rollupLabel } from '../../lib/step-rollup'
import { isSubagent, jobStart, waitingApproval } from '../../lib/timeline'
import { quietShort, quietWho, writingLabel } from '../../lib/live-status'
import type { Chat, TimelineItem, ToolStep } from '../../types'
import { toolFamily } from './model'
import { stepTitle } from './titles'
import type { PlanItem } from './types'

/** Rows on screen at most, the folded line and "N more steps" included. */
export const STEPS_ROWS = 6
/** More finished steps than this fold into one line. */
export const DONE_SHOWN = 3
/** The monitor opens by itself for a plan this long, or a job this long with this many steps. */
export const PLAN_MIN = 3
export const JOB_MIN_MS = 20_000
export const JOB_MIN_STEPS = 5
const TITLE_MAX = 60

/** Between two steps the list stays on the one that just ended for this long, so it does not flicker. */
const HOLD_MS = 2_000

/** What it is doing this very moment, and since when: a long step always has a clock that moves. */
export interface Doing {
  title: string
  since?: number
}

export interface StepsRow {
  id: string
  state: StepState
  title: string
  startedAt?: number
  /** Under the plan's current step: what it is doing for it right now. */
  doing?: Doing
}

export interface Job {
  /** The user's message that started it. */
  id: string
  startedAt?: number
  steps: ToolStep[]
  /** The plan the AI made for this job (never one left over from an earlier job). */
  plan: PlanItem[]
  /** Only while it runs. */
  doing?: Doing
  running: boolean
  /** It ended by itself: not stopped, not failed. */
  finished: boolean
}

export function jobOf(chat: Chat): Job | undefined {
  const items = visibleItems(chat)
  const start = jobStart(items)
  if (!start) return undefined
  const turn = items.slice(items.indexOf(start) + 1)
  const steps = turn.flatMap((i) => (i.kind === 'tools' ? i.steps : []))
  return {
    id: start.id,
    ...(start.at !== undefined ? { startedAt: start.at } : {}),
    steps,
    plan: chat.monitor?.planJob === start.id ? (chat.monitor.plan ?? []) : [],
    ...(chat.running ? { doing: doingNow(chat, turn, steps, start.at) } : {}),
    running: chat.running,
    finished: !chat.running && turn.findLast((i: TimelineItem) => i.kind === 'worked' || i.kind === 'stopped' || i.kind === 'error')?.kind === 'worked'
  }
}

function doingNow(chat: Chat, turn: readonly TimelineItem[], steps: readonly ToolStep[], startedAt: number | undefined): Doing {
  if (waitingApproval(chat)) return { title: 'Waiting for your OK' }
  const step = steps.findLast((s) => s.status === 'running')
  if (step) return { title: nowTitle(step), ...(step.startedAt !== undefined ? { since: step.startedAt } : {}) }
  if (chat.waiting) return { title: quietShort(chat.waiting, quietWho(chat.brain)), since: chat.waiting.since }
  if (chat.activity?.writing) return { title: writingLabel(chat.activity.writing) }
  const last = turn.findLast((i) => i.kind === 'tools' || (i.kind === 'text' && !!i.text.trim()))
  if (last?.kind === 'text' && !last.done) return { title: 'Writing the answer' }
  const since = chat.activity?.thinkingSince ?? steps.at(-1)?.endedAt ?? startedAt
  return { title: 'Thinking', ...(since !== undefined ? { since } : {}) }
}

/** When this job is long enough for the panel to open by itself (epoch ms), or undefined: not with what it did so far. */
export function opensAt(job: Job): number | undefined {
  if (!job.running) return undefined
  if (job.plan.length >= PLAN_MIN) return 0
  return job.steps.length >= JOB_MIN_STEPS && job.startedAt !== undefined ? job.startedAt + JOB_MIN_MS : undefined
}

export function stepsRows(job: Job, now = Date.now()): StepsRow[] {
  return job.plan.length ? planRows(job) : groupRows(job, now)
}

const doingRow = (d: Doing): StepsRow => ({ id: 'doing', state: 'running', title: clipWords(d.title, TITLE_MAX), ...(d.since !== undefined ? { startedAt: d.since } : {}) })

const foldedRow = (n: number): StepsRow => ({ id: 'folded', state: 'done', title: `${n} ${n === 1 ? 'step' : 'steps'} done` })

// A job that ended well finished the step it was on; one that was stopped or failed did not.
const planState = (p: PlanItem, job: Job): StepState => (p.status !== 'in_progress' ? p.status : job.running ? 'running' : job.finished ? 'done' : 'started')

export function planProgressOf(job: Job): { done: number; total: number } | undefined {
  return job.plan.length ? { done: job.plan.filter((p) => planState(p, job) === 'done').length, total: job.plan.length } : undefined
}

function planRows(job: Job): StepsRow[] {
  const rows = job.plan.map((p): StepsRow => ({ id: p.id, state: planState(p, job), title: p.text }))
  const done = rows.filter((r) => r.state === 'done')
  const current = rows.filter((r) => r.state === 'running' || r.state === 'started')
  if (job.doing) {
    // The latest one it began is the one it works on; a plan with none marked still says what goes on.
    const at = current.at(-1)
    if (at) at.doing = job.doing
    else current.push(doingRow(job.doing))
  }
  const rest = [...current, ...rows.filter((r) => r.state === 'pending')]
  // The job is over: its last steps, ticked.
  if (!rest.length) return done.length <= STEPS_ROWS ? done : [foldedRow(done.length - STEPS_ROWS + 1), ...done.slice(1 - STEPS_ROWS)]
  const shown = [...(done.length > DONE_SHOWN ? [foldedRow(done.length)] : done), ...rest]
  if (shown.length <= STEPS_ROWS) return shown
  const more = shown.length - STEPS_ROWS + 1
  return [...shown.slice(0, STEPS_ROWS - 1), { id: 'more', state: 'pending', title: `${more} more steps` }]
}

interface Group {
  key: string
  label: string
  steps: ToolStep[]
}

function groupRows(job: Job, now: number): StepsRow[] {
  const groups: Group[] = []
  for (const s of job.steps) {
    const skill = skillOfStep(s)
    const family = toolFamily(s)
    // Reading and searching are one thing to the user: looking around.
    const key = skill ? `skill:${skill}` : family.key === 'search' ? 'read' : family.key
    const last = groups.at(-1)
    if (last?.key === key) last.steps.push(s)
    else groups.push({ key, label: family.label, steps: [s] })
  }
  const { doing } = job
  const last = job.steps.at(-1)
  const held = doing?.title === 'Thinking' && last?.endedAt !== undefined && now - last.endedAt < HOLD_MS
  const current: StepsRow[] = []
  const over: { row: StepsRow; steps: number }[] = []
  groups.forEach((g, i) => {
    const id = g.steps[0]!.id
    const live = g.steps.findLast((s) => s.status === 'running') ?? (held && i === groups.length - 1 ? last : undefined)
    if (live) return void current.push({ ...doingRow({ title: nowTitle(live), ...(live.startedAt !== undefined ? { since: live.startedAt } : {}) }), id })
    const state = g.steps.at(-1)!.status === 'stopped' ? 'stopped' : g.steps.every((s) => s.status === 'failed') ? 'failed' : 'done'
    over.push({ row: { id, state, title: clipWords(doneTitle(g), TITLE_MAX) }, steps: g.steps.length })
  })
  if (doing && !current.length) current.push(doingRow(doing))
  // What runs is never folded away, however long ago it began.
  const shown = Math.max(0, DONE_SHOWN + 1 - current.length)
  const folded = over.slice(0, Math.max(0, over.length - shown)).reduce((n, o) => n + o.steps, 0)
  return [...(folded ? [foldedRow(folded)] : []), ...over.slice(over.length - Math.min(shown, over.length)).map((o) => o.row), ...current.slice(1 - STEPS_ROWS)]
}

function nowTitle(s: ToolStep): string {
  const skill = skillOfStep(s)
  return skill ? skillRowTitle(skill, true) : liveTitle(stepTitle(s))
}

function doneTitle({ steps, key, label }: Group): string {
  const skill = skillOfStep(steps[0]!)
  if (skill) return skillRowTitle(skill, false)
  const titles = new Set(steps.map(stepTitle))
  if (titles.size === 1) return [...titles][0]!
  if (key === 'browser') return `Used the browser ${steps.length} times`
  if (key === 'web') return `Looked at ${steps.length} web pages`
  if (isSubagent(steps[0]!)) return `Asked other AIs ${steps.length} times`
  if (steps[0]!.kind === 'other') return `Used ${label} ${steps.length} times`
  return rollupLabel(steps)
}
