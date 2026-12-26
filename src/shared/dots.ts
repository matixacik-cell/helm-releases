/**
 * Dots: helpers that work on their own. A dot is a normal
 * Helm chat with its own name and look, its own folder (`~/Helm/Dots/<slug>`: its job in
 * instructions.md, what it learned in notes/), its own AI, the connectors it may use, and what
 * starts it: the user's messages, schedules (Automations entries with `dot` set) and code watchers
 * (a site going down, a new GitHub issue or pull request, a new email from a client).
 *
 * A new dot is only a name and a look. Its AI then interviews the user and proposes the rest with
 * `propose_setup` (cards in the chat); each card the user confirms is saved at once.
 *
 * Pure: no Node or DOM imports. `scripts/gen-automation-tool.mjs` also strips this file into
 * the tool's bin folder (dots.gen.mjs), so keep it self-contained (type-only imports only).
 */
import type { BrainId } from './engine'
import type { Schedule } from './automations'

/* ---------------------------------------------------------------- data */

export type DotWatchKind = 'site' | 'github' | 'email'

/** Something code checks; the dot's AI only wakes when it finds something. */
export interface DotWatch {
  id: string
  kind: DotWatchKind
  /** site: the address; github: owner/repo; email: senders (addresses or @domains, comma separated). */
  target: string
  /** What the dot does when it fires ("Find the cause and fix it"). */
  task: string
  enabled: boolean
  /** Minutes between checks (WATCH_EVERY_DEFAULT when not set). */
  every?: number
  /** The old timer backing a report-only routine that moved to this trigger. */
  timerId?: string
  /** github: what counts. */
  github?: { issues: boolean; prs: boolean }
}

export interface DotWatchChange {
  enabled?: boolean
  every?: number
}

/** How often a watcher checks, in minutes: 5 unless the user or the dot picked another. */
export const WATCH_EVERY_DEFAULT = 5
export const WATCH_EVERY_CHOICES = [1, 5, 15, 30, 60] as const

/** Minutes from a card or a change: a whole number from 1 to 1440 (a day), else an error that says so. */
export function watchEvery(v: unknown): number {
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 1440) throw new Error('"every" is the minutes between checks: a whole number from 1 to 1440.')
  return n
}

/** "every minute" / "every 5 minutes" / "every hour" / "every 90 minutes". */
export function everyWords(minutes: number | undefined): string {
  const m = minutes ?? WATCH_EVERY_DEFAULT
  if (m === 1) return 'every minute'
  if (m % 60 === 0) return m === 60 ? 'every hour' : `every ${m / 60} hours`
  return `every ${m} minutes`
}

/** What the watcher code remembers between checks (main only, never shown raw). */
export interface DotWatchState {
  /** site: failures in a row, and whether it already fired for this outage. */
  fails?: number
  down?: boolean
  /** github: the highest issue/PR number seen; email: ids already seen. */
  seen?: number
  seenIds?: string[]
  lastCheck?: number
  lastHit?: number
  /** The last check's problem, in words (shown on the Schedules page). */
  problem?: string
}

/** Things a character can wear (drawn by components/together/wear.tsx and the iPhone's Character.swift). */
export const AVATAR_WEAR = ['glasses', 'shades', 'monocle', 'bowtie', 'beret', 'headphones', 'sprout', 'crown', 'bow'] as const
export type AvatarWear = (typeof AVATAR_WEAR)[number]
export const AVATAR_WEAR_LABEL: Record<AvatarWear, string> = {
  glasses: 'Glasses',
  shades: 'Shades',
  monocle: 'Monocle',
  bowtie: 'Bow tie',
  beret: 'Beret',
  headphones: 'Headphones',
  sprout: 'Sprout',
  crown: 'Crown',
  bow: 'Bow'
}
const WEAR_MAX = 3

/** What a look wears, cleaned: known things only, no repeats, at most 3, "+"-joined; undefined = nothing. */
export function toAvatarWear(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 80) return undefined
  const out: string[] = []
  for (const p of v.split('+')) {
    const w = p.trim()
    if ((AVATAR_WEAR as readonly string[]).includes(w) && !out.includes(w)) out.push(w)
  }
  return out.length ? out.slice(0, WEAR_MAX).join('+') : undefined
}

export interface DotLook {
  color: string
  shape: string
  /** What it wears, "+"-joined (`toAvatarWear`); none = absent. */
  extra?: string
  /** Its pixel character (`owl`, `heroes/ironhero`: dot-characters.ts); none = one picked from its look. */
  character?: string
  /** Its bot's shape, one of the 13 (`splat`: blob-shapes.ts); none = the circle. Separate from
   *  `shape`, which older looks set to their own shapes. */
  body?: string
}

/** A bot shape id (blob-shapes.ts BOT_SHAPES); unknown ones draw as the circle. */
const BODY_ID = /^[a-z0-9]{1,16}$/

/** dot-characters.ts `toCharacterId`, repeated here: this file stays self-contained. */
const CHARACTER_ID = /^[a-z0-9][a-z0-9-]{0,39}(\/[a-z0-9][a-z0-9-]{0,39})?$/

/** A look from outside (a window, a phone), cleaned; `prev` fills what is missing. */
export function toDotLook(raw: unknown, prev: DotLook = { color: 'sky', shape: 'cloud' }): DotLook {
  const l = obj(raw)
  const color = line(l.color, 20) || prev.color
  const shape = line(l.shape, 20) || prev.shape
  // A look without the field keeps what it wore; an empty one takes it off.
  const extra = 'extra' in l ? toAvatarWear(l.extra) : prev.extra
  const character = typeof l.character === 'string' && CHARACTER_ID.test(l.character) ? l.character : prev.character
  const body = typeof l.body === 'string' && BODY_ID.test(l.body) ? l.body : prev.body
  return { color, shape, ...(extra ? { extra } : {}), ...(character ? { character } : {}), ...(body ? { body } : {}) }
}

export interface Dot {
  id: string
  name: string
  look: DotLook
  /** One line: its job (the dot writes it with the job card; empty while new). */
  role: string
  brain: BrainId
  model: string
  /** Its owner picked this model for this Dot, knowing it bills an API key (dot-model.ts). Another model = no yes. */
  keyModel?: string
  effort: string
  /** The user kept or picked its AI (the AI card); before that the default runs the interview. */
  aiChosen: boolean
  /** Connector names it may use (Extensions > Connectors). Its own list: never the folder's. */
  connectors: string[]
  watches: DotWatch[]
  /** The folder it lives in (`~/Helm/Dots/<slug>`). */
  dir: string
  /** The interview is over (it said so with the done card, or the user skipped it). */
  setupDone: boolean
  /** Pinned: shown big at the top of the Dots home (Mac and iPhone). */
  pinned?: boolean
  primary?: true
  initiative?: DotInitiative[]
  /** User restored these timers or removed their event triggers. */
  keepTimers?: string[]
  /** The Mac sidebar's section it sits in; none = Unassigned. */
  group?: string
  /** Hidden from the Mac sidebar; still reachable from search. */
  hidden?: boolean
  /** Made by another dot (its id; dot_create): that dot may set it up later without the owner naming it. */
  createdBy?: string
  /** Added from the Bot Marketplace (its id in shared/bot-market.ts): its job and playbook came from there. */
  market?: string
  /** The one the first-run welcome made. */
  welcome?: true
  createdAt: number
  updatedAt: number
}

/** Helm's Claude model ids. An AI writes them many ways ("claude-haiku-5-5", "Claude Haiku 5.5"): each means its family. */
export const CLAUDE_IDS = ['fable', 'opus', 'sonnet', 'haiku'] as const
export function claudeModelId(model: string): string | undefined {
  const m = /(fable|opus|sonnet|haiku)/i.exec(model)
  return m?.[1]?.toLowerCase()
}

export const DOT_CHAT_PREFIX = 'dot_'
/** A group changed by the user's Undo (or a dot's tool): a new name, the members, or gone. */
export interface DotGroupEdit {
  id: string
  name?: string
  members?: string[]
  remove?: boolean
}

/**
 * What a dot made or changed with its tools (dots set up dots and groups), shown as a card in its
 * chat ("Created Harbor Bot", its face, Open, Undo). `undo` is what puts it back.
 */
export type DotMade =
  | { kind: 'dot'; id: string; name: string; look: DotLook; undo: { remove: string } }
  | { kind: 'update'; id: string; name: string; look: DotLook; what: string; undo: { name?: string; brain?: BrainId; model?: string; keyModel?: string; instructions?: string } }
  | { kind: 'group'; id: string; name: string; members: string[]; undo: { removeGroup: string } }
  | { kind: 'member'; id: string; name: string; members: string[]; what: string; undo: { members: string[] } }

export const dotChatId = (dotId: string): string => `${DOT_CHAT_PREFIX}${dotId}`
export const dotIdOfChat = (chatId: string): string | null => (chatId.startsWith(DOT_CHAT_PREFIX) ? chatId.slice(DOT_CHAT_PREFIX.length) : null)

/** One of its notes (notes/*.md) or its job (instructions.md), as the Memory panel shows them. */
export interface DotNote {
  /** File name relative to the dot's folder ("instructions.md", "notes/clients.md"). */
  file: string
  title: string
  text: string
  updatedAt: number
  /** Memory entries: the one line it replaced. */
  previously?: string
  /** Memory entries: a value that changes (re-checked before use; shown with its date). */
  changes?: boolean
  /** Owner profile entries: the Dot that saved it. */
  by?: string
}

/** A schedule of a dot, as the screens show it (the Automations entry behind it). */
export interface DotSchedule {
  automationId: string
  schedule: Schedule
  task: string
  enabled: boolean
  next: number | null
  last?: number
}

export interface DotView extends Dot {
  schedules: DotSchedule[]
  watchState: Record<string, DotWatchState>
}

/**
 * A group chat of dots. Its thread is drawn
 * from the members' own chats: every message a member got from the group, and its reply, carries the group's id.
 */
export interface DotGroup {
  id: string
  name: string
  /** Dot ids, in the order they joined. */
  members: string[]
  createdAt: number
  pinned?: boolean
}

export type DotGroupAction = 'pin' | 'unpin' | 'delete' | 'undo'
export const DOT_GROUP_UNDO_MS = 8000

/** "CEO + Harbor Research": a group's default name from its members' names. */
export function dotGroupDefaultName(names: readonly string[]): string {
  return names.filter(Boolean).join(' + ').slice(0, 60) || 'Group'
}

export interface DotsState {
  dots: DotView[]
  groups?: DotGroup[]
  /** Each dot has its own computer (the dots computer): its page offers Watch (shared/dot-screen.ts). */
  computers?: true
  localComputers?: true
}

export interface DotSource {
  /** Who sent it: another dot's id, or 'you'. */
  from: string
  /** A message from a group: drawn in that group's thread (with the reply). */
  group?: string
  /** What they said, as written (the group's thread shows this, not the wording the AI got). */
  said?: string
  /** One identity and posting time for all copies of a group post. */
  delivery?: { id: string; at: number }
}

/** A turn main started (message, schedule or watcher). */
export interface DotTurn extends Partial<DotSource> {
  dotId: string
  chatId: string
  /** The divider's words ("example.com stopped answering", "Mondays at 9:00"). */
  label: string
  /** What the AI was told. */
  text: string
  at: number
}

export function dotSourceOf({ from, group, said, delivery }: DotTurn): DotSource | undefined {
  return from ? { from, group, said, delivery } : undefined
}

export const DOTS_IPC = {
  list: 'helm:dots:list',
  create: 'helm:dots:create',
  update: 'helm:dots:update',
  remove: 'helm:dots:remove',
  apply: 'helm:dots:apply',
  setWatch: 'helm:dots:set-watch',
  removeWatch: 'helm:dots:remove-watch',
  notes: 'helm:dots:notes',
  saveNote: 'helm:dots:save-note',
  /** The user writes in a group: every member gets it at once (parallel replies). */
  groupSay: 'helm:dots:group-say',
  groupAction: 'helm:dots:group-action',
  /** Rename a group, set its members, or remove it (a dot-made card's Undo). */
  groupEdit: 'helm:dots:group-edit',
  /** main -> window */
  changed: 'helm:dots:changed',
  turn: 'helm:dots:turn',
  hello: 'helm:dots:hello'
} as const

export interface DotCreateInput {
  name: string
  look: DotLook
  /** The AI the interview runs on (the window's current pick); the AI card may change it later. */
  brain?: BrainId
  model?: string
  /** The owner picked `model` for this Dot and it bills an API key. */
  keyModel?: string
  effort?: string
  /** A Bot Marketplace id: main writes that bot's job and playbook into the new dot's folder. */
  market?: string
  /** Made by the first-run welcome: there is one, a second try gets the same one back (with the newest answers). */
  welcome?: true
}

export interface DotUpdateInput {
  id: string
  name?: string
  look?: DotLook
  brain?: BrainId
  model?: string
  /** The owner picked `model` for this Dot and it bills an API key. */
  keyModel?: string
  effort?: string
  connectors?: string[]
  setupDone?: boolean
  pinned?: boolean
  primary?: true
  /** A section name, or '' = Unassigned. */
  group?: string
  hidden?: boolean
}

/** A sidebar section name as saved (trimmed, at most 40 characters; empty = Unassigned). */
export function dotGroupName(v: unknown): string {
  return typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 40) : ''
}

/** One answered setup card: what main saves. */
export type DotInitiative = { id: string; at: number; dismissed?: true } & (
  | { kind: 'routine'; card: Extract<SetupCard, { kind: 'schedule' | 'watch' }>; added?: true }
  | { kind: 'app'; app: string; problem?: string }
  | { kind: 'offer'; text: string; accepted?: true }
  | { kind: 'attention'; dot: string; text: string }
  | { kind: 'moved'; timerId: string; watch: string; task: string; trigger: string }
  | { kind: 'report'; text: string }
)

export type DotInitiativeAction = 'accept' | 'dismiss' | 'reconnect' | 'restore'

export type DotApplyInput = { dotId: string } & (
  /** `keyModel`: an AI card the user pressed for a model that bills the user's API key (the card said so). */
  | { card: SetupCard; keyModel?: string }
  | { initiative: string; action: DotInitiativeAction }
  | { restoreWatch: string }
)

export interface DotApplyResult {
  dot: DotView
  /** One line for the chat's record ("Gmail added", "Mondays at 9:00"). */
  note: string
  /** An app card for a connector the user has not added yet: its name (the window offers Extensions > Connectors). */
  missing?: string
}

export interface DotsApi {
  list(): Promise<DotsState>
  create(input: DotCreateInput): Promise<DotView>
  update(input: DotUpdateInput): Promise<DotView>
  remove(id: string): Promise<void>
  /** A confirmed setup card: saved at once (an app added, a schedule or watcher made, its AI set, its job written). */
  apply(input: DotApplyInput): Promise<DotApplyResult>
  /** Pause or resume a watcher, or change how often it checks. */
  setWatch(dotId: string, watchId: string, change: DotWatchChange): Promise<DotView>
  removeWatch(dotId: string, watchId: string): Promise<DotView>
  notes(dotId: string): Promise<DotNote[]>
  saveNote(dotId: string, file: string, text: string): Promise<DotNote[]>
  /** The user writes in a group: each member hears it at once and answers in the group. */
  groupSay(groupId: string, text: string): Promise<void>
  groupAction(groupId: string, action: DotGroupAction): Promise<boolean>
  groupEdit(input: DotGroupEdit): Promise<void>
  hello(): void
  onChanged(listener: (s: DotsState) => void): () => void
  onTurn(listener: (t: DotTurn) => void): () => void
}

/* ---------------------------------------------------------------- setup cards (propose_setup) */

export type SetupCard =
  /** A question with suggested answers; the user picks one or types the user's own (sent as the user's message). */
  | { kind: 'question'; question: string; options: string[]; multi?: true }
  /** Its job in its own words: Save writes instructions.md. */
  | { kind: 'job'; role: string; text: string }
  /** Let it use a connector (Extensions > Connectors name, or a well-known app like "gmail"). */
  | { kind: 'app'; app: string; why: string }
  /** Run on a schedule (an Automations entry that starts a turn in this dot's chat). */
  | { kind: 'schedule'; schedule: Schedule; task: string; why: string }
  /** Code checks something; the AI wakes only on a hit. */
  | { kind: 'watch'; watch: DotWatchKind; target: string; task: string; why: string; every?: number }
  /** Which AI it runs on. */
  | { kind: 'ai'; brain: BrainId; model: string; why: string }
  /** The interview is over. */
  | { kind: 'done'; summary: string }

export interface SetupProposal {
  cards: SetupCard[]
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {})
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\r/g, '').trim().slice(0, max) : '')
const line = (v: unknown, max: number): string => text(v, max).replace(/\s*\n\s*/g, ' ')

const SCHEDULE_KINDS = ['minutes', 'hours', 'daily', 'weekdays', 'weekly', 'cron']
export const WATCH_KINDS: readonly DotWatchKind[] = ['site', 'github', 'email']

/** Only prose pauses. Preserve Markdown code, numeric ranges and pairs of proper names. */
export function dotProse(text: string): string {
  if (!/[—–]/.test(text)) return text
  return text.replace(/~~~[\s\S]*?(?:~~~|$)|```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|[ \t]+[—–][ \t]+/g, (part, at: number) => {
    if (!part.startsWith(' ') && !part.startsWith('\t')) return part
    const left = text.slice(0, at)
    const right = text.slice(at + part.length)
    if (/\d$/.test(left) && /^\d/.test(right)) return part
    if (/\b\p{Lu}[\p{L}.]*$/u.test(left) && /^\p{Lu}/u.test(right) &&
        !/^(?:I\b|I['’])/.test(right) && !/\b(?:Good|Great|Okay|Yes|No|Thanks|Perfect)$/.test(left)) return part
    return /[.!?,:]$/.test(left) ? ' ' : ', '
  })
}

/** One card from the AI's arguments; a plain-English Error says what to fix. */
export function validateSetupCard(raw: unknown): SetupCard {
  const r = obj(raw)
  switch (r.kind) {
    case 'question': {
      const question = dotProse(line(r.question, 200))
      const options = Array.isArray(r.options) ? r.options.map((o) => dotProse(line(o, 120))).filter(Boolean).slice(0, 6) : []
      if (!question) throw new Error('A question card needs "question".')
      if (options.length < 2) throw new Error('A question card needs 2 to 6 "options" (short suggested answers).')
      return { kind: 'question', question, options, ...(r.multi === true ? { multi: true as const } : {}) }
    }
    case 'job': {
      const role = line(r.role, 100)
      const body = text(r.text, 6000)
      if (!role || !body) throw new Error('A job card needs "role" (one line) and "text" (the job, as you will follow it).')
      return { kind: 'job', role, text: body }
    }
    case 'app': {
      const app = line(r.app, 80).toLowerCase()
      if (!app) throw new Error('An app card needs "app" (like "gmail" or "github").')
      return { kind: 'app', app, why: line(r.why, 200) }
    }
    case 'schedule': {
      const s = obj(r.schedule)
      if (!SCHEDULE_KINDS.includes(String(s.kind))) throw new Error('A schedule card needs "schedule", like {"kind":"weekly","days":[1],"time":"9:00"}.')
      const task = line(r.task, 200)
      if (!task) throw new Error('A schedule card needs "task": what you do on each run.')
      return { kind: 'schedule', schedule: s as unknown as Schedule, task, why: line(r.why, 200) }
    }
    case 'watch': {
      const watch = String(r.watch) as DotWatchKind
      if (!WATCH_KINDS.includes(watch)) throw new Error('A watch card needs "watch": "site", "github" or "email".')
      const target = line(r.target, 300)
      if (!target) throw new Error(watch === 'site' ? 'A site watch needs "target": the address.' : watch === 'github' ? 'A github watch needs "target": owner/repo.' : 'An email watch needs "target": the senders (addresses or @domains, comma separated).')
      if (watch === 'github' && !/^[\w.-]+\/[\w.-]+$/.test(target)) throw new Error('A github watch "target" is owner/repo, like "acme/website".')
      const task = line(r.task, 200)
      if (!task) throw new Error('A watch card needs "task": what you do when it fires.')
      return { kind: 'watch', watch, target, task, why: line(r.why, 200), ...(r.every === undefined || r.every === null ? {} : { every: watchEvery(r.every) }) }
    }
    case 'ai': {
      const brain = r.brain === 'deepseek' || r.brain === 'cli' ? r.brain : r.brain === 'claude' ? 'claude' : null
      if (!brain) throw new Error('An ai card needs "brain": "claude", "deepseek" or "cli".')
      const raw = line(r.model, 120)
      if (!raw) throw new Error('An ai card needs "model".')
      const model = brain === 'claude' ? claudeModelId(raw) : raw
      if (!model) throw new Error(`An ai card on claude needs "model": ${CLAUDE_IDS.join(', ')}.`)
      return { kind: 'ai', brain, model, why: line(r.why, 200) }
    }
    case 'done':
      return { kind: 'done', summary: line(r.summary, 300) }
    default:
      throw new Error('Each card needs "kind": question, job, app, schedule, watch, ai or done.')
  }
}

/** A whole setup fits in one call: job, a few apps, schedules and watchers, ai, done. */
export const MAX_SETUP_CARDS = 10

export function validateSetupProposal(raw: unknown): SetupProposal {
  const r = obj(raw)
  const list = Array.isArray(r.cards) ? r.cards : []
  if (!list.length) throw new Error(`Give "cards": a list of 1 to ${MAX_SETUP_CARDS} cards.`)
  if (list.length > MAX_SETUP_CARDS) throw new Error(`At most ${MAX_SETUP_CARDS} cards in one call.`)
  const cards = list.map(validateSetupCard)
  if (cards.some((c) => c.kind === 'question') && cards.length > 1) throw new Error('A question card goes alone: ask one question at a time.')
  return { cards }
}

/** The line the tool's answer ends with; the mappers read the cards back from it. */
export const SETUP_MARKER = '[helm-dot-setup]'

export function setupReply(p: SetupProposal): string {
  const q = p.cards.find((c) => c.kind === 'question')
  return [
    q
      ? 'Shown to the user as a question card with your suggested answers. End this turn with zero text. Your one short line belongs before the card only. No announcement, picking instructions or waiting message. Their answer comes as their next message. When it comes and you know enough, propose your WHOLE setup in ONE call (job, apps, schedules or watchers, ai, done); do not split it over several turns.'
      : `Shown to the user as ${p.cards.length === 1 ? 'a card' : `${p.cards.length} cards`} to confirm. Nothing is saved until they press a button. End this turn with zero text. Their answers come as their next message.`,
    `${SETUP_MARKER} ${JSON.stringify(p)}`
  ].join('\n')
}

/**
 * A dot's words as people read them: Helm's own tool markup never shows. The setup tool's answer
 * ends with `[helm-dot-setup] {...}` for the mappers (the card is drawn from the tool call); a model
 * that quotes or imitates it in its reply would put raw JSON in the chat. Each marker goes with the
 * rest of its line (a real line break, or a written `\n` when the model quoted the answer as JSON),
 * and so does a marker still being written at the very end.
 */
export function stripDotMarkup(text: string): string {
  if (!text.includes('[')) return text
  let out = text.replace(/(?:\\n)?\[helm-dot-[a-z-]*\][^\n]*?(?=\\n|\n|$)/g, '')
  // Being written: "[h", "[hel", ... "[helm-dot-set" at the very end (a lone "[" stays).
  const tail = /\[[a-z-]+$/.exec(out)?.[0]
  if (tail && (tail.length <= 10 ? '[helm-dot-'.startsWith(tail) : tail.startsWith('[helm-dot-'))) out = out.slice(0, out.length - tail.length)
  return out.replace(/(?:\\n)+(?="\])/g, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trimEnd()
}

export function parseSetupReply(raw: string): SetupProposal | undefined {
  const lines = raw.replace(/\r/g, '').split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim()
    if (!l.startsWith(SETUP_MARKER)) continue
    try {
      return validateSetupProposal(JSON.parse(l.slice(SETUP_MARKER.length)))
    } catch {
      return undefined
    }
  }
  return undefined
}

/* ---------------------------------------------------------------- words */

export function watchWords(w: Pick<DotWatch, 'kind' | 'target' | 'github'>): string {
  if (w.kind === 'site') return `${w.target.replace(/^https?:\/\//, '').replace(/\/$/, '')} goes down`
  if (w.kind === 'github') {
    const item = w.github?.issues === false ? 'pull request' : w.github?.prs === false ? 'issue' : 'issue or pull request'
    return `New ${item} in ${w.target}`
  }
  return `New email from ${w.target}`
}

export function slugOf(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'dot'
  )
}

/** `called`: what this edition calls it (DOT_NAME.dot; this file imports nothing). */
export function validateCreate(raw: unknown, called = 'Hero'): DotCreateInput {
  const r = obj(raw)
  const name = line(r.name, 32)
  if (!name) throw new Error(`Give the ${called} a name.`)
  const look = obj(r.look)
  const brain = r.brain === 'claude' || r.brain === 'deepseek' || r.brain === 'cli' ? r.brain : undefined
  return {
    name,
    look: toDotLook(look),
    ...(brain ? { brain } : {}),
    ...(brain && line(r.model, 200) ? { model: line(r.model, 200) } : {}),
    ...(brain === 'deepseek' && line(r.model, 200) && r.keyModel === line(r.model, 200) ? { keyModel: line(r.model, 200) } : {}),
    ...(brain && line(r.effort, 40) ? { effort: line(r.effort, 40) } : {}),
    ...(typeof r.market === 'string' && /^[a-z0-9-]{1,40}$/.test(r.market) ? { market: r.market } : {}),
    ...(r.welcome === true ? { welcome: true as const } : {})
  }
}
