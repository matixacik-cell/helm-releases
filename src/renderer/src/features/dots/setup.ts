/**
 * Dots, design preview: how a new dot sets itself up. The user only gives it a name and a look
 * (NewDotSheet); then the dot interviews the user in its own chat, one step at a time: what its job is, which apps it
 * needs, when it runs, which AI it uses. Each step is a card the user answers with one press (Connect / Confirm /
 * Keep, or Change / Not now), and what the user confirms shows up at once in the chat's side panel.
 *
 * FAKE: one script (an invoice chaser) whatever the user answers. The real dot writes these
 * questions itself and saves what the user confirms.
 */
import type { TimelineItem } from '../../types'
import { DOT_APPS, NOW, type Dot, type DotTrigger } from './data'

/** One step of the interview: 0 = its job, 1 = apps, 2 = when it runs, 3 = its AI, 4 = done. */
export type SetupStep = 0 | 1 | 2 | 3 | 4
export const SETUP_STEPS = 4

export type Answer = 'yes' | 'no'

export interface DotSetup {
  step: SetupStep
  /** The user's answer to "What should I do?" (a suggestion the user picked or the user's own words). */
  job?: string
  /** Card id -> the user's answer. */
  answers: Record<string, Answer>
  /** The schedule it proposes, after a Change. */
  schedule: string
}

export type SetupCard =
  | { id: string; kind: 'question'; title: string; hint: string; options: string[] }
  | { id: string; kind: 'app'; app: string; why: string }
  | { id: string; kind: 'trigger'; trigger: Omit<DotTrigger, 'on'>; ask: string; why: string; change?: boolean }
  | { id: string; kind: 'ai'; why: string }

/** The suggested first answers (what the old templates row was). */
export const JOB_SUGGESTIONS = ['Answer client emails', 'Keep my site up', 'Find new leads', 'Write me a morning brief', 'Chase unpaid invoices']

export const SCHEDULE_CHOICES = ['Mondays at 9:00', 'Weekdays at 8:00', 'Fridays at 16:00', 'The 1st of each month at 9:00']

/** Still interviewing the user (a finished setup stays, so its chat keeps the whole talk). */
export function inSetup(dot: Pick<Dot, 'setup' | 'real'>): boolean {
  if (dot.real) return !dot.real.setupDone
  return !!dot.setup && dot.setup.step < 4
}

export function newSetup(): DotSetup {
  return { step: 0, answers: {}, schedule: SCHEDULE_CHOICES[0]! }
}

/** The cards of one step. */
export function cardsOf(step: SetupStep, setup: DotSetup): SetupCard[] {
  switch (step) {
    case 0:
      return [{ id: 'job', kind: 'question', title: 'What should I do?', hint: 'Pick one to start. I’ll ask a few more things after.', options: JOB_SUGGESTIONS }]
    case 1:
      return [
        { id: 'app-stripe', kind: 'app', app: 'stripe', why: 'To see which invoices are late. I can read them, never charge anyone.' },
        { id: 'app-gmail', kind: 'app', app: 'gmail', why: 'To draft reminders and see replies. Sending always asks you first.' }
      ]
    case 2:
      return [
        {
          id: 'when-schedule',
          kind: 'trigger',
          change: true,
          ask: `Run ${setup.schedule.replace(/^The /, 'on the ')}?`,
          trigger: { id: 't-schedule', kind: 'schedule', title: 'Chase late invoices', when: setup.schedule, detail: 'Stripe invoices more than 14 days late', next: nextOf(setup.schedule) },
          why: 'Check Stripe for invoices more than 14 days late and draft a reminder for each.'
        },
        {
          id: 'when-replies',
          kind: 'trigger',
          ask: 'Watch for replies from clients?',
          trigger: { id: 't-replies', kind: 'email', title: 'Mark it answered, tell you if they asked something', when: 'A client replies to a reminder', detail: 'Replies to my reminders only', next: 'Watching' },
          why: 'When a client answers a reminder, I mark the invoice and tell you if they asked something.'
        }
      ]
    case 3:
      return [{ id: 'ai', kind: 'ai', why: 'Careful with money and tone, and quick enough for a weekly job. Runs on your Claude subscription.' }]
    default:
      return []
  }
}

function nextOf(schedule: string): string {
  if (schedule.startsWith('Mondays')) return 'Monday 9:00'
  if (schedule.startsWith('Weekdays')) return 'Tomorrow 8:00'
  if (schedule.startsWith('Fridays')) return 'Tomorrow 16:00'
  return 'Jan 1 9:00'
}

/** Every card of this step answered (the job step: the user said what it should do). */
export function stepDone(setup: DotSetup): boolean {
  if (setup.step === 0) return setup.job !== undefined
  const cards = cardsOf(setup.step, setup)
  return cards.length > 0 && cards.every((c) => setup.answers[c.id])
}

/** What a finished step leaves in the chat: one quiet line, its answers side by side. */
function recordOf(step: SetupStep, setup: DotSetup, modelLabel: string): string[] {
  return cardsOf(step, setup).map((c) => {
    const yes = setup.answers[c.id] === 'yes'
    if (c.kind === 'app') {
      const a = DOT_APPS.find((x) => x.id === c.app)!
      return yes ? `Connected ${a.name}` : `Skipped ${a.name}`
    }
    if (c.kind === 'trigger') return yes ? (c.trigger.kind === 'schedule' ? `Runs ${c.trigger.when.replace(/^The /, 'on the ')}` : 'Watches for client replies') : `Not now: ${c.ask.replace(/\?$/, '').toLowerCase()}`
    if (c.kind === 'ai') return `Runs on ${modelLabel}`
    return ''
  })
}

const SAYS: Record<Exclude<SetupStep, 0>, string> = {
  1: 'An invoice chaser, nice. A few quick things so I get it right.\n\nFirst, I need to **see your invoices** and **write to clients from your email**. I only draft: nothing goes out until you press Send.',
  2: 'Thanks. Now, when should I check?\n\nOnce a week is plenty for invoices this late. I can also watch for client replies, so I stop chasing anyone who already paid or wrote back.',
  3: 'Last thing: which AI I run on. I’d suggest **Claude Sonnet 5.5**. You can change it any time.',
  4: 'All set. My first run is **Monday at 9:00**.\n\nI wrote my job down in Memory (`job.md`), so you can read it or change it any time. I’ll always ask before I send an email, post anything or spend money.'
}

/** The chat so far: its hello, the user's answer, then per finished step its records and its next message. */
export function setupTimeline(dot: Pick<Dot, 'name' | 'modelLabel'>, setup: DotSetup): TimelineItem[] {
  const t0 = NOW - 4 * 60_000
  const items: TimelineItem[] = [{ kind: 'text', id: 'hello', done: true, text: `Hi, I’m ${dot.name}. What did you set me up for?` }]
  if (setup.job === undefined) return items
  items.push({ kind: 'user', id: 'u-job', at: t0, text: setup.job })
  for (let s = 1 as SetupStep; s <= setup.step; s = (s + 1) as SetupStep) {
    const record = s > 1 ? recordOf((s - 1) as SetupStep, setup, dot.modelLabel) : []
    if (record.length) items.push({ kind: 'marker', id: `rec-${s}`, label: record.join(' · ') })
    items.push({ kind: 'text', id: `say-${s}`, done: true, text: SAYS[s as Exclude<SetupStep, 0>] })
  }
  return items
}

/** The job, as the dot writes it into its notes once set up. */
export function jobNote(setup: DotSetup): string {
  const apps = cardsOf(1, setup).filter((c) => setup.answers[c.id] === 'yes').map((c) => (c.kind === 'app' ? DOT_APPS.find((a) => a.id === c.app)!.name : ''))
  return `# My job\n\n${setup.job ?? ''}\n\n- Runs ${setup.schedule.replace(/^The /, 'on the ')}: Stripe invoices more than 14 days late get a friendly reminder in your voice.\n- Uses: ${apps.join(', ') || 'no apps yet'}.\n- Always ask before sending an email, posting or spending.\n`
}
