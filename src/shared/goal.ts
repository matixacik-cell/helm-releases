/**
 * Goal mode ("keep going until it's done"): the data, the brain's verdict and the
 * rules for what happens after each turn. Pure (no React, Node or DOM): the store,
 * the controller, the Dynamic Island, the task monitor and FakeEngine all share it.
 *
 * Every turn of a goal ends with a small block the user never sees:
 *   <goal-verdict>
 *   status: not done
 *   why: The login page has no tests yet.
 *   next: Write the login tests.
 *   </goal-verdict>
 */

export const GOAL_DEFAULT_LIMIT = 20
export const GOAL_MIN_LIMIT = 1
export const GOAL_MAX_LIMIT = 100
/** How many more turns "Keep going" gives a goal that hit its limit. */
export const GOAL_KEEP_GOING_TURNS = 20
/** The tag the brain ends each turn with. */
export const GOAL_TAG = 'goal-verdict'
/** The timeline text of a quiet "keep going" turn (never drawn as a bubble). */
export const GOAL_CONTINUE_TEXT = 'Continue toward the goal'
/** Turns in a row that must change nothing and say the same thing before the loop guard pauses. */
export const GOAL_LOOP_TURNS = 3
/** Two turns "say the same thing" when this share of their words match. */
export const GOAL_SAME_THRESHOLD = 0.85

export type GoalStatus = 'running' | 'paused' | 'reached' | 'stopped'
/** Why a goal is paused: the user pressed Pause, Esc/Stop on one turn, the limit, the loop guard, an error, an open Plan card, Helm
* restarted. */
export type GoalPause = 'user' | 'turn-stopped' | 'limit' | 'loop' | 'error' | 'plan' | 'restart'

export interface GoalVerdict {
  done: boolean
  why: string
  next: string
}

/** What one turn did, for the loop guard. */
export interface GoalTurnMemo {
  files: boolean
  said: string
}

export interface Goal {
  text: string
  /** The hidden safety limit, in turns (Keep going can take it past GOAL_MAX_LIMIT). */
  limit: number
  /** Turns used so far, the running one included. */
  turn: number
  status: GoalStatus
  reason?: GoalPause
  /** Pause was pressed mid-turn: this turn finishes, then the goal pauses. */
  pauseAfterTurn?: boolean
  /** The running turn's verdict, once the brain has written it. */
  verdict?: GoalVerdict
  /** The latest verdict (the Goal reached card, the bar's tooltip). */
  last?: GoalVerdict
  /** The latest turns, newest last (at most GOAL_LOOP_TURNS). */
  recent: GoalTurnMemo[]
  startedAt: number
  endedAt?: number
  /** The clock: active time already banked (absent on goals from before the clock). */
  activeMs?: number
  /** The clock: when the current active stretch began. Absent = stopped (paused or ended). */
  activeSince?: number
  /** The timeline item of the message that started it (edit and resend). */
  startItem: string
  /** The chat's epoch when the brain was last told the goal (a new epoch has forgotten it). */
  toldEpoch: number
  /** Edited since the brain last heard it: the next turn tells it. */
  edited?: boolean
}

export const clampLimit = (n: number, max: number = GOAL_MAX_LIMIT): number => {
  const v = Number.isFinite(n) ? Math.round(n) : GOAL_DEFAULT_LIMIT
  return Math.min(Math.max(v, GOAL_MIN_LIMIT), Math.max(max, GOAL_MIN_LIMIT))
}

export function startGoal(text: string, limit: number, at: number, startItem: string, epoch: number): Goal {
  return { text: text.trim(), limit: clampLimit(limit), turn: 1, status: 'running', recent: [], startedAt: at, startItem, toldEpoch: epoch, activeMs: 0, activeSince: at }
}

/** Still in play: the bar shows, the loop may send more turns. */
export const goalActive = (g: Goal | undefined): g is Goal => !!g && (g.status === 'running' || g.status === 'paused')

/** Used up its turns: the only way on is Keep going (GOAL_KEEP_GOING_TURNS more). */
export const goalAtLimit = (g: Goal): boolean => g.turn >= g.limit

/* ------------------------------------------------------------------ the clock */

/** How long the goal has been active: paused time and time Helm was closed never count. */
export function goalElapsed(goal: Goal, now: number): number {
  return (goal.activeMs ?? 0) + (goal.activeSince === undefined ? 0 : Math.max(0, now - goal.activeSince))
}

/** "2s", "1m 4s", "2h 21m". */
export function goalClockLabel(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000))
  if (secs < 60) return `${secs}s`
  const m = Math.floor(secs / 60)
  if (m < 60) return `${m}m ${secs % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

function stopClock<G extends Goal>(goal: G, now: number): G {
  if (goal.activeSince === undefined) return goal
  const { activeSince: _since, ...rest } = goal
  return { ...rest, activeMs: goalElapsed(goal, now) } as G
}

/* ------------------------------------------------------------------ the brain's verdict */

/** "done" / "not done" and their usual variations; null = could not tell. */
function statusOf(raw: string): boolean | null {
  const t = raw
    .toLowerCase()
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // The instructions copied back ("done OR not done") decide nothing.
  if (/\bor\b/.test(t)) return null
  if (/^(not\b|no\b|incomplete|unfinished|in progress|ongoing|continuing|working|partial|pending)/.test(t)) return false
  if (/^(done|complete|completed|finished|met|reached|achieved|success|yes)\b/.test(t)) return true
  return null
}

const LINE_KEY = /^[\s>*_`#-]*(status|verdict|why|reason|next)[\s*_`]*[:=][\s*_`]*(.*?)[\s*_`]*$/i

function fromBody(body: string, statusAttr?: string): GoalVerdict | null {
  let status: boolean | null = statusAttr !== undefined ? statusOf(statusAttr) : null
  let why = ''
  let next = ''
  const free: string[] = []
  for (const line of body.split(/\r?\n/)) {
    const m = LINE_KEY.exec(line)
    if (!m) {
      if (line.trim()) free.push(line.trim())
      continue
    }
    const key = m[1]!.toLowerCase()
    const value = m[2]!.trim()
    if (key === 'status' || key === 'verdict') status ??= statusOf(value)
    else if (key === 'next') next = value
    else why = value
  }
  // No "status:" line: a block that starts with the word itself ("done. all pages built").
  if (status === null && free.length) {
    status = statusOf(free[0]!)
    if (status !== null && !why) why = free.join(' ').replace(/^(?:not[ -]done|done|complete[d]?|finished)[\s.,:;-]*/i, '')
  } else if (!why && free.length) why = free.join(' ')
  return status === null ? null : { done: status, why: why.trim(), next: next.trim() }
}

const BLOCK = new RegExp(`<${GOAL_TAG}\\b([^>]*)>([\\s\\S]*?)(?:</${GOAL_TAG}\\s*>|$)`, 'gi')
const STATUS_ATTR = /status\s*=\s*["']?([^"'>]+)/i
const PLAIN_LINE = /^[\s>*_`#-]*goal[ -]?verdict[\s*_`]*[:=-]?[\s*_`]*(.+?)[\s*_`]*$/i

/** The turn's verdict from its text (the last one written wins); null = it did not give one. */
export function parseVerdict(text: string): GoalVerdict | null {
  const blocks = [...text.matchAll(BLOCK)]
  const last = blocks.at(-1)
  if (last) {
    const v = fromBody(last[2] ?? '', STATUS_ATTR.exec(last[1] ?? '')?.[1])
    if (v) return v
  }
  // A brain that dropped the tags but kept the idea: "Goal verdict: done - all pages built".
  const plain = plainLine(text)
  if (!plain) return null
  const m = plain.match
  const done = statusOf(m)
  if (done === null) return null
  const nextAt = /\bnext\s*:/i.exec(m)
  const why = (nextAt ? m.slice(0, nextAt.index) : m).replace(/^(?:not[ -]done|done|complete[d]?|finished)[\s.,:;-]*/i, '').trim()
  return { done, why, next: nextAt ? m.slice(nextAt.index + nextAt[0].length).trim() : '' }
}

/** The "Goal verdict: ..." line near the end of a reply, if any. */
function plainLine(text: string): { index: number; match: string } | null {
  const lines = text.split('\n')
  let seen = 0
  for (let i = lines.length - 1; i >= 0 && seen < 3; i--) {
    if (!lines[i]!.trim()) continue
    seen++
    const m = PLAIN_LINE.exec(lines[i]!)
    if (m) return { index: i, match: m[1]! }
  }
  return null
}

const FENCED_BLOCK = new RegExp('(^|\\n)[ \\t]*```[a-z]*[ \\t]*\\n\\s*<' + GOAL_TAG + '\\b[\\s\\S]*?</' + GOAL_TAG + '\\s*>\\s*(?:\\n[ \\t]*```[ \\t]*)?(?=\\n|$)', 'gi')
const OPEN_FENCE = new RegExp('(^|\\n)[ \\t]*```[a-z]*[ \\t]*\\n\\s*<' + GOAL_TAG + '\\b[\\s\\S]*$', 'i')

/** The reply without its verdict block(s). */
export function stripVerdict(text: string): string {
  return text.replace(FENCED_BLOCK, '$1').replace(OPEN_FENCE, '$1').replace(BLOCK, '').trimEnd()
}

/** While it streams: also hide the start of a tag still being written ("<goal-ver"). */
export function visibleGoalText(raw: string): string {
  const clean = stripVerdict(raw)
  const tag = `<${GOAL_TAG}`
  for (let n = Math.min(tag.length, clean.length); n > 0; n--) {
    if (clean.slice(-n).toLowerCase() === tag.slice(0, n)) return clean.slice(0, -n).trimEnd()
  }
  return clean
}

/** A finished message: what the user sees, and the verdict in it (if any). */
export function splitVerdict(text: string): { text: string; verdict: GoalVerdict | null } {
  const verdict = parseVerdict(text)
  let shown = stripVerdict(text)
  // The tagless form: its line goes too.
  const plain = verdict ? plainLine(shown) : null
  if (plain) shown = shown.split('\n').filter((_, i) => i !== plain.index).join('\n').trimEnd()
  return { text: shown, verdict }
}

/* ------------------------------------------------------------------ the loop guard */

const words = (s: string): string[] => s.toLowerCase().match(/[a-z0-9]+/g) ?? []

/** Do two turns say the same thing? Order and punctuation do not count. */
export function saysSame(a: string, b: string): boolean {
  const x = new Set(words(a))
  const y = new Set(words(b))
  if (x.size === 0 && y.size === 0) return true
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return both / (x.size + y.size - both) >= GOAL_SAME_THRESHOLD
}

/** The last GOAL_LOOP_TURNS turns changed no files and all said the same thing. */
export function isLooping(recent: readonly GoalTurnMemo[]): boolean {
  if (recent.length < GOAL_LOOP_TURNS) return false
  const last = recent.slice(-GOAL_LOOP_TURNS)
  return last.every((t, i) => !t.files && (i === 0 || saysSame(last[i - 1]!.said, t.said)))
}

/* ------------------------------------------------------------------ after each turn */

export interface GoalTurnResult {
  reason: 'complete' | 'cancelled' | 'error'
  /** The turn changed files. */
  files: boolean
  /** What it said (its last answer). */
  said: string
  /** The turn ended with a Plan card waiting on the user. */
  planOpen: boolean
}

/** Pause now, for this reason: the clock stops at `now`. */
export function goalHold(g: Goal, reason: GoalPause, now: number): Goal {
  return { ...stopClock(g, now), status: 'paused', reason }
}

/**
 * The goal after a turn ends. Only a running goal changes: `status` stays 'running'
 * when one more quiet turn should go out.
 */
export function goalAfterTurn(goal: Goal, t: GoalTurnResult, now: number): Goal {
  if (goal.status !== 'running') {
    if (!goal.verdict && !goal.pauseAfterTurn) return goal
    const { verdict: _v, pauseAfterTurn: _p, ...rest } = goal
    return rest
  }
  const { verdict, pauseAfterTurn, ...base } = goal
  if (t.reason === 'cancelled') return goalHold(base, pauseAfterTurn ? 'user' : 'turn-stopped', now)
  if (t.reason === 'error') return goalHold(base, 'error', now)
  if (verdict?.done) return { ...stopClock(base, now), status: 'reached', last: verdict, endedAt: now }
  // A missing verdict counts as "not done"; the turn still counts.
  const said = verdict ? `${verdict.why} ${verdict.next}` : t.said
  const next: Goal = { ...base, ...(verdict ? { last: verdict } : {}), recent: [...base.recent, { files: t.files, said: said.slice(0, 600) }].slice(-GOAL_LOOP_TURNS) }
  if (t.planOpen) return goalHold(next, 'plan', now)
  if (isLooping(next.recent)) return goalHold(next, 'loop', now)
  if (goalAtLimit(next)) return goalHold(next, 'limit', now)
  if (pauseAfterTurn) return goalHold(next, 'user', now)
  return next
}

/** Pause. Mid-turn the running turn finishes first (the clock runs until it does); Esc interrupts it, Stop ends the goal. */
export function goalPause(goal: Goal, running: boolean, now: number): Goal {
  if (goal.status !== 'running') return goal
  return running ? { ...goal, pauseAfterTurn: true } : goalHold(goal, 'user', now)
}

/** "Keep going" while the running turn was about to pause. */
export function goalKeepGoing(goal: Goal): Goal {
  if (!goal.pauseAfterTurn) return goal
  const { pauseAfterTurn: _p, ...rest } = goal
  return rest
}

/** Resume a paused goal, optionally with more turns. The clock restarts; the loop guard starts counting afresh. */
export function goalResume(goal: Goal, add: number, now: number): Goal {
  if (goal.status !== 'paused') return goal
  const limit = add > 0 ? Math.max(goal.limit, goal.turn) + add : goal.limit
  if (goal.turn >= limit) return goal
  const { reason: _r, ...rest } = goal
  return { ...rest, status: 'running', limit, recent: [], activeSince: now }
}

/** Edit the words: applies from the next turn. */
export function goalEdit(goal: Goal, text: string): Goal {
  const t = text.trim() || goal.text
  return { ...goal, text: t, ...(t !== goal.text ? { edited: true } : {}) }
}

export function goalStop(goal: Goal, now: number): Goal {
  const { verdict: _v, pauseAfterTurn: _p, reason: _r, ...rest } = stopClock(goal, now)
  return { ...rest, status: 'stopped', endedAt: now }
}

/* ------------------------------------------------------------------ what the brain is told */

/** The hidden line in front of the goal's first message (like the intent chip's). */
export function goalLine(limit: number): string {
  return [
    `(Tinihero: the user set this message as a GOAL. Work on it over as many turns as it needs, at most ${limit}; after each turn Tinihero sends "Continue" by itself.`,
    'Do not stop to ask the user questions: make the best choice and say what you chose.',
    'Say done only after you checked the result yourself (run it, read it back, run the tests). If you are not sure, it is not done.',
    `End EVERY reply in this task with this block and nothing after it. The user never sees it, so never mention it:`,
    `<${GOAL_TAG}>`,
    'status: done OR not done',
    'why: one short line on where it stands',
    'next: one short line on what you do next ("nothing" when done)',
    `</${GOAL_TAG}>)`
  ].join('\n')
}

/** The message a quiet "keep going" turn sends. `retell`: this brain has not heard the goal (new conversation). */
export function goalContinueMessage(goal: Goal, turn: number, retell: boolean): string {
  const keepGoing = `Continue toward the goal (turn ${turn} of ${goal.limit}). End with the <${GOAL_TAG}> block.`
  if (retell) return `${goalLine(goal.limit)}\n\nThe goal: ${goal.text}\n\n${keepGoing}`
  if (goal.edited) return `(Tinihero: the user changed the goal. The goal is now: ${goal.text})\n\n${keepGoing}`
  return keepGoing
}

/** Told with the next message after a goal ends, so the brain drops the block. */
export const GOAL_OVER_NOTE = `(Note from Tinihero: the goal is over. Stop adding the <${GOAL_TAG}> block.)`

/* ------------------------------------------------------------------ in words */

const turns = (n: number) => `${n} ${n === 1 ? 'turn' : 'turns'}`
const limitWords = (n: number) => `Paused after ${n} ${n === 1 ? 'round' : 'rounds'} to save your usage`

/** A paused goal in one line (the chat's marker, the monitor, the island, Needs you, notifications). */
export function goalPauseLabel(goal: Goal): string {
  switch (goal.reason) {
    case 'limit':
      return limitWords(goal.limit)
    case 'turn-stopped':
      return 'Paused: you stopped this turn'
    case 'loop':
      return 'Paused: it stopped making progress'
    case 'error':
      return 'Paused: the AI hit a problem'
    case 'plan':
      return 'Paused: a plan is waiting for you'
    case 'restart':
      return 'Paused when Tinihero closed'
    default:
      return 'Paused'
  }
}

/** Why the bar is paused, under its main row. null = the user's own Pause, the bar's words already say it. */
export function goalPauseNote(goal: Goal): string | null {
  switch (goal.reason) {
    case 'limit':
      return limitWords(goal.limit)
    case 'turn-stopped':
      return 'You stopped this turn'
    case 'loop':
      return GOAL_LOOP_WHY
    case 'error':
      return 'The AI hit a problem'
    case 'plan':
      return 'A plan is waiting for you'
    case 'restart':
      return 'Tinihero closed while this was running'
    default:
      return null
  }
}

/** One short line for the monitor, the island and Needs you. Never a turn count while it runs. */
export function goalStatusLine(goal: Goal): string {
  switch (goal.status) {
    case 'running':
      return goal.pauseAfterTurn ? 'Pausing after this turn' : 'Goal running'
    case 'paused':
      return goalPauseLabel(goal)
    case 'reached':
      return `Goal reached in ${turns(goal.turn)}`
    case 'stopped':
      return `Goal stopped at turn ${goal.turn}`
  }
}

/** The loop guard's reason, in words. */
export const GOAL_LOOP_WHY = `The last ${GOAL_LOOP_TURNS} turns changed no files and said the same thing.`

/** The notification for a goal that just ended or needs the user (one per outcome); null = nothing to say. */
export function goalNotice(goal: Goal): { key: string; body: string } | null {
  if (goal.status === 'reached') return { key: `reached:${goal.turn}`, body: goal.last?.why ? `Goal reached: ${goal.last.why}` : `Goal reached in ${turns(goal.turn)}` }
  if (goal.status !== 'paused' || goal.reason === 'user' || goal.reason === 'turn-stopped' || goal.reason === 'restart') return null
  return { key: `paused:${goal.reason}:${goal.turn}`, body: goal.reason === 'loop' ? `Goal paused. ${GOAL_LOOP_WHY}` : goalPauseLabel(goal) }
}
