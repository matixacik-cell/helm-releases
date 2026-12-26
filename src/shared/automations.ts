/**
 * Automations (scheduled tasks): the shared data model, the schedule
 * math (local wall-clock time, DST-safe), plain-English schedule labels and the
 * IPC contract. Pure: no Node or DOM imports, so main, renderer and tests share it.
 *
 * Every schedule becomes a `CalendarSpec` (like a cron line): the minutes, hours,
 * days of month, months and weekdays it fires on, in the computer's own time zone.
 * Runs happen on "slots" (the exact minutes the spec matches). A slot runs at most
 * once (`Automation.lastSlot`), so the OS scheduler, Helm's own timer and the
 * catch-up at launch never double up.
 */
import type { AccessMode, BrainId, EngineEvent } from './engine'

/* ---------------------------------------------------------------- data */

export type Schedule =
  /** Every N minutes, on the clock (N divides 60: :00, :15, :30...). */
  | { kind: 'minutes'; every: number }
  /** Every N hours on the hour (N divides 24). */
  | { kind: 'hours'; every: number }
  | { kind: 'daily'; time: string }
  /** Monday to Friday. */
  | { kind: 'weekdays'; time: string }
  /** days: 0 = Sunday ... 6 = Saturday. */
  | { kind: 'weekly'; days: number[]; time: string }
  /** Five fields: minute hour day-of-month month day-of-week. */
  | { kind: 'cron'; expr: string }

export const MINUTE_STEPS = [1, 2, 5, 10, 15, 20, 30] as const
export const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12] as const

export interface Automation {
  id: string
  name: string
  /** What the AI is asked to do on every run. */
  prompt: string
  /** The folder it works in; null = no folder (Helm makes a fresh chat folder per run). */
  workspace: string | null
  brain: BrainId
  model: string
  effort: string
  access: AccessMode
  schedule: Schedule
  notify: { finished: boolean; needsYou: boolean }
  enabled: boolean
  /** Its icon (from its template or guessed from its words); missing on older ones. */
  icon?: AutomationIcon
  createdAt: number
  updatedAt: number
  /** The newest slot (epoch ms) already handled: never run twice. */
  lastSlot?: number
  /** A dot's schedule (shared/dots.ts): each run is a turn in that dot's own chat, not a new task. */
  dot?: string
}

/** What the editor sends (id missing = a new automation). */
export type AutomationInput = Omit<Automation, 'id' | 'createdAt' | 'updatedAt' | 'lastSlot' | 'enabled'> & { id?: string; enabled?: boolean }

export type RunStatus = 'queued' | 'running' | 'needs-you' | 'done' | 'failed' | 'stopped'
export type RunTrigger = 'schedule' | 'catch-up' | 'manual'

export interface AutomationRun {
  id: string
  automationId: string
  /** The automation's name when it ran. */
  name: string
  trigger: RunTrigger
  status: RunStatus
  queuedAt: number
  startedAt?: number
  endedAt?: number
  /** The Helm task this run is (a normal chat). */
  chatId?: string
  dir?: string
  /** The scheduled minute it ran for (schedule / catch-up). */
  slot?: number
  /** The AI's last words (shortened). */
  summary?: string
  error?: string
  /** Ran while Helm's window was closed (the OS started Helm for it). */
  headless?: boolean
}

export const isActive = (s: RunStatus): boolean => s === 'queued' || s === 'running' || s === 'needs-you'

export type WakeStatus =
  | {
      kind: 'mac'
      /** The user turned "Wake my Mac" on. */
      enabled: boolean
      /** The one wake time Helm would set now (null = no automation has a fixed time). */
      best: WakeTime | null
      /** What is set on the Mac now (from the last change Helm made). */
      applied: WakeTime | null
    }
  | { kind: 'windows'; wakeTimers: 'on' | 'off' | 'important' | 'unknown' }
  | { kind: 'none' }

/** macOS allows ONE repeating wake: days as pmset letters (MTWRFSU) + "HH:MM". */
export interface WakeTime {
  days: string
  time: string
  /** "Weekdays at 7:59" */
  label: string
  /** The automations this wake time is for. */
  covers: string[]
}

export interface SchedulerStatus {
  /** Who starts runs while Helm is closed. 'in-app' = only while Helm runs (dev builds). */
  kind: 'launchd' | 'task-scheduler' | 'in-app'
  /** Automations registered with the OS right now. */
  registered: number
  /** Plain-English problems from the last sync ('' list = fine). */
  problems: string[]
  syncedAt: number | null
}

export interface AutomationsState {
  automations: Automation[]
  /** Newest first. */
  runs: AutomationRun[]
  scheduler: SchedulerStatus
  wake: WakeStatus
  platform: string
}

/** A run's Helm task, as the window creates it. */
export interface RunChatSeed {
  chatId: string
  title: string
  brain: BrainId
  access: AccessMode
  model: string
  effort: string
  dir: string
  prompt: string
  createdAt: number
  automation: { id: string; runId: string; name: string }
}

/** An engine event with when it happened (a replayed task keeps its real timings). */
export type TimedEvent = EngineEvent & { at: number }

/** Main -> window: show this run as a task (events so far; live ones follow on the chat channel). */
export interface AdoptRun {
  run: AutomationRun
  seed: RunChatSeed
  events: TimedEvent[]
}

export const AUTOMATIONS_IPC = {
  /** invoke() -> AutomationsState */
  list: 'helm:automations:list',
  /** invoke(AutomationInput) -> Automation */
  save: 'helm:automations:save',
  /** invoke(id) -> void (its OS entry goes too) */
  remove: 'helm:automations:remove',
  /** invoke({ id, enabled }) -> Automation */
  setEnabled: 'helm:automations:set-enabled',
  /** invoke(id) -> AutomationRun ("Run now") */
  runNow: 'helm:automations:run-now',
  /** invoke(runId) -> void */
  stopRun: 'helm:automations:stop-run',
  /** invoke() -> AutomationsState ("Repair automations": re-sync every OS entry) */
  repair: 'helm:automations:repair',
  /** invoke(enabled) -> AutomationsState (Mac: the system asks for the admin password) */
  setWake: 'helm:automations:set-wake',
  /** send(knownRunIds): the window is ready; main pushes `adopt` for runs it does not have */
  hello: 'helm:automations:hello',
  /** invoke(runId) -> void (its task was deleted: never adopt it again) */
  dismiss: 'helm:automations:dismiss',
  /** push: AutomationsState */
  changed: 'helm:automations:changed',
  /** push: AdoptRun */
  adopt: 'helm:automations:adopt'
} as const

export interface AutomationsApi {
  list(): Promise<AutomationsState>
  save(input: AutomationInput): Promise<Automation>
  remove(id: string): Promise<void>
  setEnabled(id: string, enabled: boolean): Promise<Automation>
  runNow(id: string): Promise<AutomationRun>
  stopRun(runId: string): Promise<void>
  repair(): Promise<AutomationsState>
  setWake(enabled: boolean): Promise<AutomationsState>
  hello(knownRunIds: string[]): void
  dismiss(runId: string): Promise<void>
  onChanged(listener: (state: AutomationsState) => void): () => void
  onAdopt(listener: (adopt: AdoptRun) => void): () => void
}

/** The argument the OS scheduler starts Helm with. */
export const RUN_ARG = '--run-automation'

/** `--run-automation <id>` / `--run-automation=<id>` in an argv, or null. */
export function runArg(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === RUN_ARG) return cleanId(argv[i + 1])
    if (a.startsWith(`${RUN_ARG}=`)) return cleanId(a.slice(RUN_ARG.length + 1))
  }
  return null
}
const cleanId = (v: string | undefined): string | null => (v && /^[a-z0-9_-]{1,64}$/i.test(v) ? v : null)

/* ---------------------------------------------------------------- calendar spec */

export interface CalendarSpec {
  minutes: number[]
  hours: number[]
  /** null = every day of the month. */
  dom: number[] | null
  /** 1-12; null = every month. */
  months: number[] | null
  /** 0-6 (Sunday = 0); null = every weekday. */
  dow: number[] | null
}

const range = (a: number, b: number, step = 1): number[] => {
  const out: number[] = []
  for (let i = a; i <= b; i += step) out.push(i)
  return out
}

export function parseTime(t: string): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  return h <= 23 && min <= 59 ? { h, m: min } : null
}

/** One cron field -> sorted values (null = "*"). Throws a plain-English Error. */
function cronField(src: string, lo: number, hi: number, name: string, map?: Record<string, number>): number[] | null {
  if (src === '*' || src === '?') return null
  const out = new Set<number>()
  for (const part of src.split(',')) {
    const [base, stepRaw] = part.split('/')
    const step = stepRaw === undefined ? 1 : Number(stepRaw)
    if (!Number.isInteger(step) || step < 1) throw new Error(`The ${name} part "${part}" has a bad step.`)
    const val = (s: string) => {
      const v = map?.[s.toLowerCase()] ?? Number(s)
      if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`The ${name} part "${part}" is outside ${lo}-${hi}.`)
      return v
    }
    let a: number
    let b: number
    if (base === '*' || base === undefined) {
      a = lo
      b = hi
    } else if (base.includes('-')) {
      const [x, y] = base.split('-')
      a = val(x ?? '')
      b = val(y ?? '')
      if (b < a) throw new Error(`The ${name} part "${part}" goes backwards.`)
    } else {
      a = val(base)
      b = stepRaw === undefined ? a : hi
    }
    for (let i = a; i <= b; i += step) out.add(i)
  }
  return [...out].sort((x, y) => x - y)
}

const DOW_NAMES: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }
const MONTH_NAMES: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }

export function parseCron(expr: string): CalendarSpec {
  const f = String(expr ?? '').trim().split(/\s+/)
  if (f.length !== 5) throw new Error('A cron line has 5 parts: minute hour day month weekday (e.g. "0 8 * * 1-5").')
  const minutes = cronField(f[0]!, 0, 59, 'minute') ?? range(0, 59)
  const hours = cronField(f[1]!, 0, 23, 'hour') ?? range(0, 23)
  const dom = cronField(f[2]!, 1, 31, 'day')
  const months = cronField(f[3]!, 1, 12, 'month', MONTH_NAMES)
  // 7 = Sunday too.
  const dowAll = cronField(f[4]!, 0, 7, 'weekday', DOW_NAMES)
  const dowRaw = dowAll ? [...new Set(dowAll.map((d) => (d === 7 ? 0 : d)))].sort((a, b) => a - b) : null
  const dow = dowRaw && dowRaw.length === 7 ? null : dowRaw
  return { minutes, hours, dom: dom && dom.length === 31 ? null : dom, months: months && months.length === 12 ? null : months, dow }
}

/** Any schedule -> its calendar spec. Throws a plain-English Error for a bad one. */
export function specOf(s: Schedule): CalendarSpec {
  switch (s.kind) {
    case 'minutes': {
      if (!(MINUTE_STEPS as readonly number[]).includes(s.every)) throw new Error('Pick every 1, 2, 5, 10, 15, 20 or 30 minutes.')
      return { minutes: range(0, 59, s.every), hours: range(0, 23), dom: null, months: null, dow: null }
    }
    case 'hours': {
      if (!(HOUR_STEPS as readonly number[]).includes(s.every)) throw new Error('Pick every 1, 2, 3, 4, 6, 8 or 12 hours.')
      return { minutes: [0], hours: range(0, 23, s.every), dom: null, months: null, dow: null }
    }
    case 'daily':
    case 'weekdays':
    case 'weekly': {
      const t = parseTime(s.time)
      if (!t) throw new Error('Pick a time like 8:00.')
      const dow = s.kind === 'daily' ? null : s.kind === 'weekdays' ? [1, 2, 3, 4, 5] : [...new Set(s.days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort()
      if (dow && dow.length === 0) throw new Error('Pick at least one day.')
      return { minutes: [t.m], hours: [t.h], dom: null, months: null, dow: dow && dow.length === 7 ? null : dow }
    }
    case 'cron':
      return parseCron(s.expr)
  }
}

/** null = fine, else what is wrong (for the editor). */
export function scheduleProblem(s: Schedule): string | null {
  try {
    specOf(s)
    return null
  } catch (e) {
    return e instanceof Error ? e.message : 'That schedule does not work.'
  }
}

/** Cron's rule: when BOTH day-of-month and weekday are limited, either one matching is enough. */
function dayMatches(spec: CalendarSpec, y: number, mo: number, d: number): boolean {
  if (spec.months && !spec.months.includes(mo + 1)) return false
  const wd = new Date(y, mo, d).getDay()
  if (spec.dom && spec.dow) return spec.dom.includes(d) || spec.dow.includes(wd)
  if (spec.dom) return spec.dom.includes(d)
  if (spec.dow) return spec.dow.includes(wd)
  return true
}

/**
 * The slots of one local day, ascending, in epoch ms. DST:
 * - a wall time that does not exist (spring forward) is skipped, except for a
 *   schedule with ONE time a day (daily/weekly), which runs right after the gap;
 * - a wall time that happens twice (fall back) runs once (the first one).
 */
export function slotsOfDay(spec: CalendarSpec, y: number, mo: number, d: number): number[] {
  if (!dayMatches(spec, y, mo, d)) return []
  const single = spec.hours.length * spec.minutes.length === 1
  const out: number[] = []
  for (const h of spec.hours) {
    for (const m of spec.minutes) {
      const at = new Date(y, mo, d, h, m)
      const exists = at.getHours() === h && at.getMinutes() === m && at.getDate() === d
      if (exists || (single && at.getDate() === d)) out.push(at.getTime())
    }
  }
  return [...new Set(out)].sort((a, b) => a - b)
}

const DAY_LIMIT = 366 * 5

/** The first slot strictly after `after` (null = never, e.g. Feb 30). */
export function nextSlot(schedule: Schedule | CalendarSpec, after: number): number | null {
  const spec = 'kind' in schedule ? specOf(schedule) : schedule
  const start = new Date(after)
  for (let i = 0; i < DAY_LIMIT; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
    for (const t of slotsOfDay(spec, day.getFullYear(), day.getMonth(), day.getDate())) if (t > after) return t
  }
  return null
}

/** The newest slot at or before `at` (null = none in the last years). */
export function latestSlot(schedule: Schedule | CalendarSpec, at: number): number | null {
  const spec = 'kind' in schedule ? specOf(schedule) : schedule
  const start = new Date(at)
  for (let i = 0; i < DAY_LIMIT; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() - i)
    const slots = slotsOfDay(spec, day.getFullYear(), day.getMonth(), day.getDate())
    for (let k = slots.length - 1; k >= 0; k--) if (slots[k]! <= at) return slots[k]!
  }
  return null
}

/* ---------------------------------------------------------------- words */

const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "8:00" / "14:30" (24-hour, like the user's Mac's clock in the captures). */
export function clock(h: number, m: number): string {
  return `${h}:${String(m).padStart(2, '0')}`
}

function timeWords(t: string): string {
  const p = parseTime(t)
  return p ? clock(p.h, p.m) : t
}

/** "Every weekday at 8:00", "Every 15 minutes", "Mon, Wed and Fri at 9:30". */
export function describeSchedule(s: Schedule): string {
  switch (s.kind) {
    case 'minutes':
      return s.every === 1 ? 'Every minute' : `Every ${s.every} minutes`
    case 'hours':
      return s.every === 1 ? 'Every hour' : `Every ${s.every} hours`
    case 'daily':
      return `Every day at ${timeWords(s.time)}`
    case 'weekdays':
      return `Every weekday at ${timeWords(s.time)}`
    case 'weekly': {
      const days = [...new Set(s.days)].sort()
      if (days.length === 7) return `Every day at ${timeWords(s.time)}`
      if (days.length === 1) return `Every ${DAY_LONG[days[0]!]} at ${timeWords(s.time)}`
      const names = days.map((d) => DAY_SHORT[d]!)
      return `${names.slice(0, -1).join(', ')} and ${names.at(-1)} at ${timeWords(s.time)}`
    }
    case 'cron':
      return `Cron: ${s.expr.trim()}`
  }
}

/** Short form for tight spots (template pills): "Weekdays at 8:00", "Daily at 9:00", "Mondays at 10:00". */
export function shortSchedule(s: Schedule): string {
  switch (s.kind) {
    case 'daily':
      return `Daily at ${timeWords(s.time)}`
    case 'weekdays':
      return `Weekdays at ${timeWords(s.time)}`
    case 'weekly': {
      const days = [...new Set(s.days)].sort()
      if (days.length === 1) return `${DAY_LONG[days[0]!]}s at ${timeWords(s.time)}`
      return describeSchedule(s)
    }
    default:
      return describeSchedule(s)
  }
}

/** "Today 8:00", "Tomorrow 8:00", "Mon 8:00", "12 Nov 8:00". */
export function whenWords(at: number, now: number): string {
  const d = new Date(at)
  const n = new Date(now)
  const dayDiff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime()) / 86_400_000)
  const t = clock(d.getHours(), d.getMinutes())
  if (dayDiff === 0) return `Today ${t}`
  if (dayDiff === 1) return `Tomorrow ${t}`
  if (dayDiff === -1) return `Yesterday ${t}`
  if (dayDiff > 1 && dayDiff < 7) return `${DAY_SHORT[d.getDay()]} ${t}`
  return `${d.getDate()} ${d.toLocaleString('en', { month: 'short' })} ${t}`
}

/* ---------------------------------------------------------------- validation */

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {})
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')

export function normalizeSchedule(raw: unknown): Schedule {
  const r = obj(raw)
  const time = parseTime(str(r.time, 8)) ? str(r.time, 8).trim() : '8:00'
  switch (r.kind) {
    case 'minutes':
      return { kind: 'minutes', every: (MINUTE_STEPS as readonly number[]).includes(Number(r.every)) ? Number(r.every) : 15 }
    case 'hours':
      return { kind: 'hours', every: (HOUR_STEPS as readonly number[]).includes(Number(r.every)) ? Number(r.every) : 1 }
    case 'daily':
      return { kind: 'daily', time }
    case 'weekly': {
      const days = Array.isArray(r.days) ? [...new Set(r.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [1]
      return { kind: 'weekly', days: days.length ? days : [1], time }
    }
    case 'cron':
      return { kind: 'cron', expr: str(r.expr, 200).trim() || '0 8 * * 1-5' }
    default:
      return { kind: 'weekdays', time }
  }
}

/** Editor input -> a clean input. Throws a plain-English Error for what must be fixed. */
export function validateInput(raw: unknown): AutomationInput {
  const r = obj(raw)
  const name = str(r.name, 80).replace(/[\r\n]+/g, ' ').trim()
  const prompt = str(r.prompt, 20_000).trim()
  if (!name) throw new Error('Give the automation a name.')
  if (!prompt) throw new Error('Tell the AI what to do on each run.')
  const schedule = normalizeSchedule(r.schedule)
  const problem = scheduleProblem(schedule)
  if (problem) throw new Error(problem)
  const ws = typeof r.workspace === 'string' && r.workspace.trim() ? r.workspace.trim() : null
  const n = obj(r.notify)
  return {
    ...(typeof r.id === 'string' && r.id ? { id: r.id } : {}),
    name,
    prompt,
    workspace: ws,
    brain: r.brain === 'deepseek' || r.brain === 'cli' ? r.brain : 'claude',
    model: str(r.model, 200),
    effort: str(r.effort, 40),
    access: r.access === 'ask' ? 'ask' : 'full',
    schedule,
    notify: { finished: n.finished !== false, needsYou: n.needsYou !== false },
    ...(isAutomationIcon(r.icon) ? { icon: r.icon } : {}),
    ...(typeof r.enabled === 'boolean' ? { enabled: r.enabled } : {}),
    ...(typeof r.dot === 'string' && r.dot ? { dot: r.dot.slice(0, 80) } : {})
  }
}

/** What the AI is told in front of the prompt on every run. */
export function runPreface(name: string): string {
  return `(Note from Tinihero: this is a scheduled automation run named "${name}". Nobody is watching right now, so do the whole task without asking questions. End with a short summary of what you did and what you found.)`
}


/* ---------------------------------------------------------------- icons */

/**
 * The icons an automation can wear (lucide names; the renderer maps each to its
 * component in features/automations/icons.tsx). Templates each own one; the rest
 * are spares so a page of automations never shows the same icon twice.
 */
export const AUTOMATION_ICONS = [
  'scan-search',
  'git-commit-horizontal',
  'contact',
  'package',
  'search-check',
  'shield-check',
  'hard-drive',
  'rocket',
  'calendar-clock',
  'mail',
  'file-text',
  'bell-ring',
  'chart-line',
  'image',
  'bug',
  'database',
  'link',
  'clipboard-list'
] as const
export type AutomationIcon = (typeof AUTOMATION_ICONS)[number]

export const isAutomationIcon = (v: unknown): v is AutomationIcon => typeof v === 'string' && (AUTOMATION_ICONS as readonly string[]).includes(v)

const ICON_WORDS: [RegExp, AutomationIcon][] = [
  [/\bseo\b|meta (tag|description)|search (engine|result)/i, 'search-check'],
  [/\bssl\b|uptime|certificate|\bdown\b/i, 'shield-check'],
  [/\bgit\b|commit/i, 'git-commit-horizontal'],
  [/\blead|prospect|contact/i, 'contact'],
  [/depend|package|npm|outdated/i, 'package'],
  [/backup|disk|space|storage/i, 'hard-drive'],
  [/shipp?ed|recap|release/i, 'rocket'],
  [/\bemail|inbox|outreach/i, 'mail'],
  [/broken|link|site|page|website/i, 'scan-search'],
  [/report|summary|summari[sz]e/i, 'file-text'],
  [/bug|error|crash/i, 'bug'],
  [/analytics|traffic|chart|stats/i, 'chart-line'],
  [/image|photo|picture/i, 'image'],
  [/database|supabase|table/i, 'database']
]

/** A fitting icon for an automation from its words (the AI's proposals carry none). */
export function guessIcon(name: string, prompt = ''): AutomationIcon {
  for (const [re, icon] of ICON_WORDS) if (re.test(name)) return icon
  for (const [re, icon] of ICON_WORDS) if (re.test(prompt.slice(0, 400))) return icon
  return 'calendar-clock'
}

/**
 * One icon per row with no repeats among siblings: each keeps its own icon (or
 * its guess) when no earlier row has it; the rest take spares nobody wants.
 * Only a list longer than every icon there is repeats.
 */
export function distinctIcons(items: readonly { icon?: string; name: string; prompt?: string }[]): AutomationIcon[] {
  const wants = items.map((it) => (isAutomationIcon(it.icon) ? it.icon : guessIcon(it.name, it.prompt)))
  const used = new Set<AutomationIcon>()
  const out: (AutomationIcon | undefined)[] = wants.map((w) => (used.has(w) ? undefined : (used.add(w), w)))
  const wanted = new Set(wants)
  const spares = [...AUTOMATION_ICONS.filter((i) => !wanted.has(i)), ...AUTOMATION_ICONS.filter((i) => wanted.has(i) && !used.has(i))]
  let k = 0
  return out.map((icon, i) => icon ?? spares[k++] ?? AUTOMATION_ICONS[i % AUTOMATION_ICONS.length]!)
}

/* ---------------------------------------------------------------- templates */

export interface AutomationTemplate {
  /** Stable id (data attributes, tests). */
  id: string
  name: string
  icon: AutomationIcon
  /** Two lines on the template card. */
  description: string
  /** One line on the empty state's idea cards. */
  hint: string
  /** A full handoff: Goal, Context, Steps, Done when, Never. */
  prompt: string
  schedule: Schedule
}

/**
 * What the empty "New automation" prompt box shows (a placeholder, never real text):
 * the shape of a good handoff.
 */
export const PROMPT_PLACEHOLDER = `#Goal
What should Tinihero get done each time?

#Context
Which folder, which sites, who it is for, what matters.

#Steps
1. ...
2. ...

#Done when
What a finished run hands you.

#Never
What it must not touch.`

const handoff = (p: { goal: string; context: string; steps: string[]; done: string; never: string }): string =>
  [
    `## Goal\n${p.goal}`,
    `## Context\n${p.context}`,
    `## Steps\n${p.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
    `## Done when\n${p.done}`,
    `## Never\n${p.never}`
  ].join('\n\n')

/** Starters (the Templates tab; the first four are the empty state's ideas). */
export const TEMPLATES: AutomationTemplate[] = [
  {
    id: 'site-check',
    name: 'Morning site check',
    icon: 'scan-search',
    hint: 'Check my sites every morning and report broken links',
    description: 'Opens every page of your sites, follows the links and lists anything broken before your day starts.',
    schedule: { kind: 'weekdays', time: '8:00' },
    prompt: handoff({
      goal: 'Find anything broken on my websites before a client does.',
      context:
        'The sites are the ones in this folder (look for a README, package.json "homepage", vercel.json, netlify.toml or a sites list). If you cannot tell which live addresses to check, say so at the top of your report and check what you can.',
      steps: [
        'Make the list of live sites to check (address + which project it belongs to).',
        'For each site, open the home page and every page linked from the menu and footer.',
        'Follow every link on those pages and note any that fail (404, 500, timeouts, links to localhost).',
        'Note missing images and errors in the browser console.',
        'Write the report: one short section per site, worst problems first, each with the page and what is wrong.'
      ],
      done: 'A short report with every broken thing and where it is, or "All good" per site.',
      never: 'Change files, deploy, fill in forms or log in anywhere. This is read only.'
    })
  },
  {
    id: 'git-yesterday',
    name: 'Yesterday in git',
    icon: 'git-commit-horizontal',
    hint: "Summarise yesterday's git changes",
    description: 'A plain-English recap of what changed in this project in the last day, and what looks risky.',
    schedule: { kind: 'daily', time: '9:00' },
    prompt: handoff({
      goal: 'Tell me in plain English what changed in this project in the last 24 hours.',
      context: 'This folder is a git project. I am not a programmer, so explain changes by what they do for the site or app, not by code.',
      steps: [
        'Read the git log of the last 24 hours on every local branch.',
        'Look at the diffs of those commits.',
        'Group the changes by what they do (pages, look, fixes, setup).',
        'Point out anything that looks risky: deleted files, changed keys or settings, big rewrites, no tests.'
      ],
      done: 'A short summary: what changed, why it seems to have changed, and a "Watch out" list (empty is fine). If nothing changed, say so in one line.',
      never: 'Commit, push, switch branches or change any file. Read only.'
    })
  },
  {
    id: 'lead-cleanup',
    name: 'Lead list cleanup',
    icon: 'contact',
    hint: 'Daily lead list cleanup',
    description: 'Removes duplicate leads and fixes obvious typos in emails and phone numbers, with a changelog.',
    schedule: { kind: 'daily', time: '7:30' },
    prompt: handoff({
      goal: 'Keep my lead lists clean so outreach never goes to a duplicate or a broken email.',
      context: 'The lead lists are the CSV or spreadsheet files in this folder. Each row is one business. Keep every column and the column order exactly as they are.',
      steps: [
        'Find the lead list files and make a backup copy of each one next to it (name-backup-YYYY-MM-DD.csv) before touching it.',
        'Remove exact duplicate rows, and rows with the same email or the same phone number (keep the most complete one).',
        'Fix obvious typos: spaces in emails, "gmial.com" style domains, phone numbers in mixed formats.',
        'Leave anything you are not sure about as it is and list it instead.'
      ],
      done: 'The cleaned files, plus a changelog at the end of your answer: how many rows removed, what was fixed, and what needs my eyes.',
      never: 'Delete a file, send any email or message, or invent data that is not there.'
    })
  },
  {
    id: 'dependency-check',
    name: 'Weekly dependency check',
    icon: 'package',
    hint: 'Every Monday, list outdated packages',
    description: 'Lists outdated or unsafe packages in this project, most important first, without installing anything.',
    schedule: { kind: 'weekly', days: [1], time: '10:00' },
    prompt: handoff({
      goal: 'Know which packages in this project are out of date or unsafe, so updates happen on purpose.',
      context: 'This folder is a web project (usually Next.js or React with npm). I decide what to update; you only report.',
      steps: [
        'Run the read-only checks: npm outdated and npm audit (or the matching ones for pnpm / yarn).',
        'Sort what you find: security problems first, then big version jumps, then small updates.',
        'For each one, say in plain words what it is for and how risky the update looks.'
      ],
      done: 'A short list, most important first, with one line each. "Everything is up to date" is a fine answer.',
      never: 'Install, update or remove anything, or change package.json or the lock file.'
    })
  },
  {
    id: 'seo-basics',
    name: 'Weekly SEO basics',
    icon: 'search-check',
    hint: 'Check titles, descriptions and images on my live sites',
    description: 'Checks the live sites for missing page titles, meta descriptions, alt text and broken images.',
    schedule: { kind: 'weekly', days: [2], time: '9:00' },
    prompt: handoff({
      goal: 'Catch the simple SEO mistakes on my live sites that cost clients search traffic.',
      context:
        'The sites are the ones in this folder (README, package.json "homepage", vercel.json or a sites list). Check the live addresses, not the code. Plain-English findings, because the client may read them too.',
      steps: [
        'Make the list of live sites and their main pages (home, services, about, contact).',
        'For each page check: a page title (not empty, not the same on every page, under about 60 characters), a meta description, one main heading.',
        'Check images: none broken, each with alt text.',
        'Check the site has a sitemap.xml and a robots.txt that does not block everything.'
      ],
      done: 'One short section per site: what is missing or wrong, page by page, easiest fixes first.',
      never: 'Change files or deploy. Read only.'
    })
  },
  {
    id: 'uptime-ssl',
    name: 'Uptime and SSL check',
    icon: 'shield-check',
    hint: 'Make sure every site is up and its certificate is fine',
    description: 'Checks every live site answers and its SSL certificate is not about to run out.',
    schedule: { kind: 'hours', every: 6 },
    prompt: handoff({
      goal: 'Know straight away when a site I run is down or its security certificate is about to expire.',
      context: 'The sites are the ones in this folder (README, package.json "homepage", vercel.json or a sites list). Use only quick requests, a few per site.',
      steps: [
        'Make the list of live addresses.',
        'Open each one and note the status (works, slow over 3 seconds, error, does not answer).',
        'Read each site certificate expiry date and note any that runs out within 14 days.'
      ],
      done: 'One line per site: up or down, response time, days until the certificate runs out. Problems first. If everything is fine, say "All sites up" in one line.',
      never: 'Change files, deploy, or send many requests to a site.'
    })
  },
  {
    id: 'disk-backups',
    name: 'Space and backups reminder',
    icon: 'hard-drive',
    hint: 'A weekly look at free space and backups',
    description: 'Looks at free disk space and when the last backups ran, and tells you before it becomes a problem.',
    schedule: { kind: 'weekly', days: [5], time: '16:00' },
    prompt: handoff({
      goal: 'Never run out of disk space or find out too late that backups stopped.',
      context: 'This is my work computer. Projects live in this folder. I want a calm weekly heads-up, not a cleanup.',
      steps: [
        'Check how much free space the main disk has.',
        'Find the biggest folders in this folder (node_modules, .next, build output and old downloads are the usual ones).',
        'Check when the last backup ran (Time Machine on a Mac, File History on Windows) if you can see it.',
        'Suggest what could be cleared safely, biggest first.'
      ],
      done: 'Free space, the 5 biggest folders, the last backup date, and a short "safe to clear" list.',
      never: 'Delete, move or empty anything. Suggestions only.'
    })
  },
  {
    id: 'shipped-recap',
    name: 'What did I ship',
    icon: 'rocket',
    hint: 'A Friday recap of everything shipped this week',
    description: 'A friendly Friday recap of what you shipped this week across your projects, ready to send a client.',
    schedule: { kind: 'weekly', days: [5], time: '17:00' },
    prompt: handoff({
      goal: 'A short recap of what I shipped this week that I can reuse in a client update.',
      context: 'This folder holds my projects (each a git project). Write for a client who is not technical: results, not code.',
      steps: [
        'For each project, read the git log of the last 7 days.',
        'Group the work into results a client would care about (new page, faster site, fixed form, new feature).',
        'Leave out tiny chores (formatting, version bumps).'
      ],
      done: 'A recap per project: 3 to 6 bullets each, then one line on what is next if the commits hint at it.',
      never: 'Commit, push, send the recap anywhere or change files.'
    })
  }
]

/** What "Use template" fills the editor with (the open workspace and the default model come from the editor). */
export function templateInput(t: AutomationTemplate, workspace?: string | null): Partial<AutomationInput> {
  return {
    name: t.name,
    prompt: t.prompt,
    schedule: t.schedule,
    icon: t.icon,
    ...(workspace !== undefined ? { workspace } : {})
  }
}

/* ---------------------------------------------------------------- the AI's proposal */

/**
 * What the AI hands over with `propose_automation` (Claude: MCP tool; Pi:
 * `helm-automation propose`). Nothing is created: the chat shows a proposal card
 * and the user clicks Create automation (or Edit first).
 */
export interface AutomationProposal {
  name: string
  prompt: string
  schedule: Schedule
  /** Absolute folder it works in; missing = the chat's own folder decides. */
  folder?: string
}

const SCHEDULE_KINDS: readonly Schedule['kind'][] = ['minutes', 'hours', 'daily', 'weekdays', 'weekly', 'cron']

/** The AI's arguments -> a clean proposal. Throws a plain-English Error the AI can act on. */
export function validateProposal(raw: unknown): AutomationProposal {
  const r = obj(raw)
  const name = (typeof r.name === 'string' ? r.name : '').replace(/[\r\n]+/g, ' ').trim()
  const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : ''
  if (!name) throw new Error('name is missing: give the automation a short name (like "Morning site check").')
  if (name.length > 80) throw new Error('name is too long: keep it under 80 characters.')
  if (!prompt) throw new Error('prompt is missing: write what the AI should do on each run.')
  if (prompt.length > 20_000) throw new Error('prompt is too long: keep it under 20,000 characters.')
  const s = obj(r.schedule)
  if (!SCHEDULE_KINDS.includes(s.kind as Schedule['kind'])) {
    throw new Error(`schedule.kind must be one of ${SCHEDULE_KINDS.join(', ')} (e.g. {"kind":"weekdays","time":"8:00"}).`)
  }
  let schedule: Schedule
  switch (s.kind as Schedule['kind']) {
    case 'minutes':
    case 'hours':
      schedule = { kind: s.kind as 'minutes' | 'hours', every: Number(s.every) }
      break
    case 'daily':
    case 'weekdays':
      schedule = { kind: s.kind as 'daily' | 'weekdays', time: String(s.time ?? '').trim() }
      break
    case 'weekly':
      if (!Array.isArray(s.days)) throw new Error('schedule.days must be a list of weekdays, 0 = Sunday ... 6 = Saturday (e.g. [1] = Monday).')
      if (s.days.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6)) throw new Error('schedule.days only takes 0 (Sunday) to 6 (Saturday).')
      schedule = { kind: 'weekly', days: [...new Set(s.days as number[])].sort((a, b) => a - b), time: String(s.time ?? '').trim() }
      break
    case 'cron':
      schedule = { kind: 'cron', expr: String(s.expr ?? '').trim() }
      break
  }
  const problem = scheduleProblem(schedule)
  if (problem) throw new Error(`schedule: ${problem}`)
  const folder = typeof r.folder === 'string' && r.folder.trim() ? r.folder.trim() : undefined
  if (folder && !/^(\/|~\/|[A-Za-z]:[\\/]|\\\\)/.test(folder)) throw new Error('folder must be a full path (like /Users/me/sites/client), or leave it out to use this chat’s folder.')
  return { name, prompt, schedule, ...(folder ? { folder } : {}) }
}

/** The line the tool's answer ends with; Helm reads the proposal back from it (engines' mappers). */
export const PROPOSAL_MARKER = '[helm-automation-proposal]'

/** The tool's answer: plain words for the AI, then the marker line for Helm. */
export function proposalReply(p: AutomationProposal, now = Date.now()): string {
  let next: number | null = null
  try {
    next = nextSlot(p.schedule, now)
  } catch {
    next = null
  }
  return [
    `Shown to the user as an automation card: "${p.name}", ${describeSchedule(p.schedule).toLowerCase()}${next !== null ? ` (first run ${whenWords(next, now)})` : ''}.`,
    'Nothing is created yet: the user clicks Create automation on the card, or Edit first. Do not create it any other way and do not call this again for the same idea. Tell them in one short line what it will do.',
    `${PROPOSAL_MARKER} ${JSON.stringify(p)}`
  ].join('\n')
}

/** A tool answer -> the proposal it carries (the last marker line), or undefined. */
export function parseProposalReply(text: string): AutomationProposal | undefined {
  const lines = text.replace(/\r/g, '').split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim()
    if (!l.startsWith(PROPOSAL_MARKER)) continue
    try {
      return validateProposal(JSON.parse(l.slice(PROPOSAL_MARKER.length)))
    } catch {
      return undefined
    }
  }
  return undefined
}
