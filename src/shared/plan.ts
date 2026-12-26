/**
 * Plan mode helpers shared by the engines (the instruction) and the renderer
 * (reading a plan into the card's sections, and the file name for Save).
 * Pure, no Node or DOM imports.
 */

/** Put in front of a plan-mode message, for both brains. */
export const PLAN_INSTRUCTION = [
  '(Plan mode, from Tinihero: do NOT change any file and do not run anything that changes things yet.',
  'Look at what you need, then write a short plan in plain English for the user, who may not be a coder, with exactly these headings:',
  "## Goal, ## Files, ## Steps, ## Risks, ## How we'll check it.",
  'A few short lines each. The user will press Approve before anything is built.)'
].join(' ')

/** What Claude is told when its ExitPlanMode call is turned into Helm's plan card. */
export const PLAN_SHOWN_MESSAGE =
  'Tinihero showed your plan to the user as a plan card with Approve / Revise buttons. Do not build anything now. Reply with one short line and wait for their answer.'

/** What Claude is told when a planning turn tries a step that would change something. */
export const PLAN_ONLY_MESSAGE = 'This turn only plans. Read and search as needed, then show the plan.'

/** The message Approve sends (plan mode off again, the chat's own access mode). */
export const PLAN_APPROVED_MESSAGE = 'The user approved the plan. Build it now, step by step, then check it works the way the plan says.'

/** The text of a plan-mode message as the brain sees it. */
export function planPrompt(text: string): string {
  return `${PLAN_INSTRUCTION}\n\n${text}`
}

export type PlanSectionKey = 'goal' | 'files' | 'steps' | 'risks' | 'check' | 'other'

export interface PlanSection {
  key: PlanSectionKey
  /** The heading as the card shows it. */
  heading: string
  /** Markdown body. */
  body: string
}

export interface ParsedPlan {
  /** A `# Title` line, if the plan had one. */
  title?: string
  sections: PlanSection[]
}

const HEADINGS: [PlanSectionKey, RegExp, string][] = [
  ['goal', /^(goal|goals|objective|aim|what we('|’)ll build|summary|context)\b/i, 'Goal'],
  ['files', /^(files?|files to (change|touch|edit)|where)\b/i, 'Files'],
  ['check', /^(how we('|’)ll check|how (we|i)('|’)ll (check|test|verify)|check|checks|verification|verify|testing|test plan|how to check)\b/i, "How we'll check it"],
  ['steps', /^(steps?|plan|approach|implementation|how|what i('|’)ll do)\b/i, 'Steps'],
  ['risks', /^(risks?|risks? and|watch out|caveats?|concerns?)\b/i, 'Risks']
]

function classify(heading: string): { key: PlanSectionKey; label: string } {
  const h = heading.replace(/[*_`:]/g, '').trim()
  for (const [key, re, label] of HEADINGS) if (re.test(h)) return { key, label }
  return { key: 'other', label: h }
}

/**
 * Split a plan into its sections. Headings are markdown `#`..`####` lines or a
 * line that is only bold text (`**Goal:**`, `**Goal:** text on the same line`).
 * Text before the first heading becomes a Goal section (or the title).
 */
export function parsePlan(markdown: string): ParsedPlan {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out: ParsedPlan = { sections: [] }
  let current: { key: PlanSectionKey; heading: string; body: string[] } | null = null
  const intro: string[] = []
  const flush = () => {
    if (current) {
      const body = current.body.join('\n').trim()
      out.sections.push({ key: current.key, heading: current.heading, body })
    }
  }
  for (const line of lines) {
    const md = /^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line)
    const bold = /^\s*\*\*([^*]{2,60}?):?\*\*:?\s*(.*)$/.exec(line)
    if (md && md[1] === '#' && !out.title && out.sections.length === 0 && !current) {
      out.title = md[2]!.replace(/^plan:\s*/i, '').trim()
      continue
    }
    if (md || bold) {
      const raw = (md ? md[2] : bold![1])!.trim()
      const { key, label } = classify(raw)
      // A bold line that is not a known heading is ordinary text.
      if (bold && !md && key === 'other') {
        ;(current ? current.body : intro).push(line)
        continue
      }
      flush()
      current = { key, heading: label, body: [] }
      const rest = bold && !md ? bold[2]!.trim() : ''
      if (rest) current.body.push(rest)
      continue
    }
    ;(current ? current.body : intro).push(line)
  }
  flush()
  const introText = intro.join('\n').trim()
  if (introText) {
    if (out.sections.some((s) => s.key === 'goal')) out.sections.unshift({ key: 'other', heading: '', body: introText })
    else out.sections.unshift({ key: 'goal', heading: 'Goal', body: introText })
  }
  out.sections = out.sections.filter((s) => s.body.length > 0)
  return out
}

/** One line for the card's header: the plan's title, else the first line of its goal. */
export function planHeadline(plan: ParsedPlan): string {
  if (plan.title) return plan.title
  const goal = plan.sections.find((s) => s.key === 'goal')?.body ?? plan.sections[0]?.body ?? ''
  const first = goal.split('\n').find((l) => l.trim())?.replace(/^[-*\d.\s]+/, '').replace(/[*_`]/g, '').trim() ?? ''
  return first.length > 90 ? `${first.slice(0, 89).trimEnd()}…` : first || 'Plan'
}

/** "Add a dark mode toggle" -> "add-a-dark-mode-toggle" (max 48 chars, never empty). */
export function planSlug(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return slug || 'plan'
}

/**
 * The steps of a plan's list, one markdown text each (nested lines stay with their step), or null when
 * the section is not just one list.
 */
export function planSteps(body: string): string[] | null {
  const steps: string[][] = []
  for (const line of body.split('\n')) {
    const item = /^(?:\d{1,3}[.)]|[-*+])\s+(.*)$/.exec(line)
    if (item) steps.push([item[1]!])
    else if (!line.trim() || /^\s{2,}/.test(line)) steps.at(-1)?.push(line)
    else return null
  }
  if (steps.length < 2) return null
  return steps.map(([first, ...rest]) => {
    const indent = Math.min(...rest.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length))
    return [first, ...rest.map((l) => l.slice(Number.isFinite(indent) ? indent : 0))].join('\n').trim()
  })
}
