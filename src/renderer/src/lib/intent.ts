/**
 * The composer's intent chip (the "Sites" chip) and the automation fill-in
 * sentence ("I want an automation that runs every [day] at [9:00] to [work]").
 *
 * An intent adds ONE short hidden line in front of the message the brain gets
 * (both brains, the same line). The user's bubble shows the chip + the user's text,
 * never the line. Pure: no React, so the tests and the controller share it.
 */
import { clock, parseTime, type Schedule } from '@shared/automations'

export type ComposerIntent = 'sites' | 'automation' | 'instructions' | 'knowledge'

export const INTENTS: readonly ComposerIntent[] = ['sites', 'automation', 'instructions', 'knowledge']

export function isIntent(v: unknown): v is ComposerIntent {
  return v === 'sites' || v === 'automation' || v === 'instructions' || v === 'knowledge'
}

/** A saved intent this version knows. An older chat or draft can hold one that is gone: then it is a plain message. */
export function availableIntent(intent: string | null | undefined): ComposerIntent | null {
  return isIntent(intent) ? intent : null
}

/** The chip's word (its icon is the page's own nav icon, see components/composer/IntentChip). */
export const INTENT_LABEL: Record<ComposerIntent, string> = {
  sites: 'Sites',
  automation: 'Automation',
  instructions: 'Instructions',
  knowledge: 'Tell Tinihero'
}

/** The hidden line each intent adds (kept short: the brains already know the tools). */
export const INTENT_LINE: Record<ComposerIntent, string> = {
  sites:
    '(Tinihero: the user picked Sites. Build this as a website: in this folder if it is empty or already this site, otherwise in a new subfolder. Start it with the Tinihero Sites tool (site_start, or `helm-sites start` in the shell) and open its address in the built-in browser so they can see it.)',
  automation:
    '(Tinihero: the user wants a scheduled automation. Propose it with the propose_automation tool (name, prompt, schedule, and folder if it should work in one) so they can check and save it; do not do the work now. Ask at most one short question first, only if the work is unclear.)',
  instructions:
    "(Tinihero: help them set up their Tinihero instructions; the current ones are your system prompt above, so improve them. Ask at most 5 short questions, ONE per message: who they are and what they build, how they like answers, how careful to be, what to always or never do. Then call propose_instructions with sections about/talk/work/safety/other, short bullets, under 400 words (Pi: `helm-automation propose-instructions`, one JSON object on stdin).)",
  knowledge: knowledgeLine('the knowledge base they name')
}

function knowledgeLine(where: string): string {
  return `(Tinihero: the user opened Tell Tinihero. They will say what they have; save it to ${where} with knowledge_add (\`helm-knowledge add\` in the shell), then say in one line what was saved.)`
}

/** The text the brain gets: the intent's hidden line, a blank line, then the user's message. */
export function withIntent(text: string, intent: ComposerIntent | null | undefined, bases: readonly string[] = []): string {
  const active = availableIntent(intent)
  if (!active) return text
  const line = active === 'knowledge' && bases.length ? knowledgeLine(`the knowledge base ${bases.map((b) => `"${b}"`).join(' or ')}`) : INTENT_LINE[active]
  return `${line}\n\n${text}`
}

/* ---------------------------------------------------------------- the sentence */

export type Interval = 'hour' | 'day' | 'weekday' | 'week' | 'month'

export const INTERVALS: readonly { id: Interval; label: string }[] = [
  { id: 'hour', label: 'hour' },
  { id: 'day', label: 'day' },
  { id: 'weekday', label: 'weekday' },
  { id: 'week', label: 'week' },
  { id: 'month', label: 'month' }
]

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

/** The times the time chip's menu offers: every hour from 6:00 to 22:00. */
export const TIME_CHOICES: readonly string[] = Array.from({ length: 17 }, (_, i) => `${i + 6}:00`)

export type SentenceWork =
  /** One of the automation templates: the blank shows its name, the message carries its prompt. */
  | { kind: 'template'; name: string; prompt: string }
  /** "Describe the work": the blank became text the user types. */
  | { kind: 'text'; text: string }

export interface AutomationSentence {
  interval: Interval | null
  /** "9:00" (24-hour, like the Automations page); used for day / weekday / week / month. */
  time: string
  /** 0 = Sunday ... 6 = Saturday; used for week. */
  weekday: number
  work: SentenceWork | null
}

export function emptySentence(): AutomationSentence {
  return { interval: null, time: '9:00', weekday: 1, work: null }
}

/** Day, weekday, week and month also need a time; every hour does not. */
export function needsTime(i: Interval | null): boolean {
  return i === 'day' || i === 'weekday' || i === 'week' || i === 'month'
}

/** "9:00" for a valid time, else null. */
export function cleanTime(t: string): string | null {
  const p = parseTime(t.trim())
  return p ? clock(p.h, p.m) : null
}

/** What is still missing, in words for the quiet hint; null = ready to send. */
export function sentenceProblem(s: AutomationSentence): string | null {
  if (!s.interval && !workFilled(s.work)) return 'Pick how often it runs and what it should do'
  if (!s.interval) return 'Pick how often it runs'
  if (needsTime(s.interval) && !cleanTime(s.time)) return 'Pick a time'
  if (!workFilled(s.work)) return s.work?.kind === 'text' ? 'Describe the work' : 'Pick what it should do'
  return null
}

function workFilled(w: SentenceWork | null): boolean {
  if (!w) return false
  return w.kind === 'template' ? true : w.text.trim().length > 0
}

/** "every day at 9:00", "every hour", "every week on Monday at 9:00", "every month on the 1st at 9:00". */
export function intervalWords(s: AutomationSentence): string {
  const at = cleanTime(s.time) ?? s.time
  switch (s.interval) {
    case null:
      return 'every …'
    case 'hour':
      return 'every hour'
    case 'day':
      return `every day at ${at}`
    case 'weekday':
      return `every weekday at ${at}`
    case 'week':
      return `every week on ${WEEKDAYS[s.weekday] ?? 'Monday'} at ${at}`
    case 'month':
      return `every month on the 1st at ${at}`
  }
}

/** The schedule the sentence means, in the Automations data model. */
export function sentenceSchedule(s: AutomationSentence): Schedule | null {
  const t = cleanTime(s.time)
  const p = t ? parseTime(t) : null
  switch (s.interval) {
    case null:
      return null
    case 'hour':
      return { kind: 'hours', every: 1 }
    case 'day':
      return t ? { kind: 'daily', time: t } : null
    case 'weekday':
      return t ? { kind: 'weekdays', time: t } : null
    case 'week':
      return t ? { kind: 'weekly', days: [s.weekday], time: t } : null
    case 'month':
      return p ? { kind: 'cron', expr: `${p.m} ${p.h} 1 * *` } : null
  }
}

/**
 * The message the user sends (and sees in the user's bubble): the sentence in words, and for a
 * template its full instructions on the next lines, so the brain gets the details.
 */
export function sentenceText(s: AutomationSentence): string {
  const w = s.work
  const what = !w ? '…' : w.kind === 'template' ? w.name : w.text.trim() || '…'
  const line = `I want an automation that runs ${intervalWords(s)} to: ${what}`
  if (w?.kind === 'template') return `${line}\n\nWhat each run does:\n\n${w.prompt}`
  return line
}

/**
 * The sentence from what the user already put in the New automation form ("Rather talk it
 * through?"): its schedule becomes the interval/time, a template stays a template,
 * anything typed becomes the described work. Blanks stay blank.
 */
export function sentenceFromForm(
  form: { name?: string; prompt?: string; schedule?: Schedule | null },
  templates: readonly { name: string; prompt: string }[] = []
): AutomationSentence {
  const s = emptySentence()
  const sch = form.schedule
  if (sch) {
    if (sch.kind === 'hours' && sch.every === 1) s.interval = 'hour'
    else if (sch.kind === 'daily') Object.assign(s, { interval: 'day', time: sch.time })
    else if (sch.kind === 'weekdays') Object.assign(s, { interval: 'weekday', time: sch.time })
    else if (sch.kind === 'weekly' && sch.days.length === 1) Object.assign(s, { interval: 'week', time: sch.time, weekday: sch.days[0] })
    else if (sch.kind === 'weekly' && sch.days.length === 7) Object.assign(s, { interval: 'day', time: sch.time })
  }
  const name = form.name?.trim() ?? ''
  const prompt = form.prompt?.trim() ?? ''
  const tpl = templates.find((t) => t.name === name && t.prompt.trim() === prompt)
  if (tpl) s.work = { kind: 'template', name: tpl.name, prompt: tpl.prompt }
  else if (name || prompt) s.work = { kind: 'text', text: name && prompt ? `${name}: ${prompt}` : name || prompt }
  return s
}
