/**
 * Dots in main: the list (`<userData>/dots.json`, per Helm profile = per account), each dot's
 * folder (`~/Helm/Dots/<slug>`: instructions.md = its job, notes/ = its memory), the setup cards
 * the user confirms (saved at once), its schedules (Automations entries with `dot` set: the same
 * engine, the same once-per-slot rule), its watchers (code polls, the AI wakes only on a hit)
 * and the turns those start.
 *
 * A dot's turn runs in its own chat (`dot_<id>`), which the window owns like any chat: main asks
 * the window to send the trigger (DOTS_IPC.turn) and waits for that chat's turn-done. The VM
 * runner later replaces `deliver` and nothing else.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { describeSchedule, nextSlot, type Automation, type RunTrigger } from '@shared/automations'
import type { ConnectorSelection } from '@shared/connectors'
import {
  DOTS_IPC,
  dotChatId,
  dotGroupDefaultName,
  DOT_GROUP_UNDO_MS,
  type DotGroup,
  dotGroupName,
  claudeModelId,
  dotIdOfChat,
  slugOf,
  toDotLook,
  validateCreate,
  validateSetupCard,
  watchWords,
  watchEvery,
  everyWords,
  WATCH_EVERY_DEFAULT,
  type Dot,
  type DotApplyResult,
  type DotNote,
  type DotSchedule,
  type DotTurn,
  type DotSource,
  type DotInitiative,
  type DotMade,
  type DotView,
  type DotWatch,
  type DotWatchState,
  type DotsState,
  type SetupCard
} from '@shared/dots'
import { BRAINS, type BrainId, type EmitEvent, type EngineEvent } from '@shared/engine'
import { DOT_TRIGGER_OPEN, isDotTrigger } from '@shared/dot-words'
import { DOT_NAME } from '@shared/edition'
import { dotNote, piDotNote } from './note'
import { isDeepSeekDotModel, personalProvider } from '@shared/providers'
import { BRAIN_READY, MODELS, PI_MODEL_PROVIDER, modelOption } from '@shared/models'
import { dotKeyModel, dotPlanProblem } from '@shared/dot-model'
import { DotMemory, OwnerMemory, memoryText } from './memory'
import { FORGET_MEMORY, IMPORT_DOT_MEMORY, memorySection, type DotMemoryContext, type DotMemorySaved } from '@shared/dot-memory'
import { stripDotPrivateWork } from '@shared/dot-private-work'
import { checkWatch, type WatchDeps, type WatchHit } from './watchers'
import { askedForGroup, createRefusal, GROUP_REFUSAL, recentAsk, type OwnerLine } from './ask-first'
import { MARKET_BOTS, marketBot, marketKickoff, playbookOf } from '@shared/bot-market'
import { addInitiative, initiativeId, reportWatch } from './initiative'

/** The slice of AutomationService dots use (its schedules). */
export interface DotAutomations {
  state(): { automations: Automation[]; runs: { automationId: string; startedAt?: number; endedAt?: number }[] }
  save(raw: unknown): Automation
  setEnabled?(id: string, enabled: boolean): Automation
  remove(id: string): Promise<void>
}

export interface DotServiceDeps {
  dataDir: string
  /** Where dot folders go (`~/Helm/Dots`; HELM_HOME in tests). */
  root(): string
  push(channel: string, payload: unknown): void
  automations(): DotAutomations | null
  /** Every connector name the user has (Helm's own + Claude Code's user scope), for app cards. */
  connectorNames(): Promise<string[]>
  watch: Omit<WatchDeps, 'now'>
  now?: () => number
  /** How often each watcher checks (default 5 minutes; HELM_DOTS_POLL_MS in tests). */
  pollMs?: number
  /** The window started no turn for a trigger within this long: give up on it (default 60 s). */
  startTimeoutMs?: number
  /** A trigger turn longer than this is let go (the run says so; default 60 minutes). */
  turnTimeoutMs?: number
  log?(line: string): void
  /** Each dot has its own computer (the dots computer, src/runner/computer/): its note says how to use it. */
  computer?: boolean
  owner?: () => string
  reconnect?(app: string, dot: string): Promise<void>
  /** A chat event (the quiet "Saved to memory" line in a dot's chat). */
  emit?: EmitEvent
  /** This Pi model is billed to one of the owner's API keys (default: every provider's but an own server's). */
  billsKey?(model: string): boolean
}

interface Stored {
  version: 1
  dots: Dot[]
  /** dot id -> watch id -> what the watcher remembers. */
  watchState: Record<string, Record<string, DotWatchState>>
  /** Group chats of dots. */
  groups?: DotGroup[]
}

const EMPTY: Stored = { version: 1, dots: [], watchState: {}, groups: [] }

/** Known apps by the words people (and AIs) use for them -> words in connector names. */
const APP_WORDS: Record<string, string[]> = {
  gmail: ['gmail', 'google-mail', 'mail'],
  email: ['gmail', 'mail', 'outlook'],
  github: ['github'],
  slack: ['slack'],
  calendar: ['calendar'],
  'google calendar': ['calendar'],
  notion: ['notion'],
  linear: ['linear'],
  vercel: ['vercel'],
  stripe: ['stripe'],
  supabase: ['supabase']
}

export function matchConnector(app: string, names: string[]): string | null {
  const a = app.toLowerCase().trim()
  const exact = names.find((n) => n.toLowerCase() === a)
  if (exact) return exact
  const words = APP_WORDS[a] ?? [a]
  for (const w of words) {
    const hit = names.find((n) => n.toLowerCase().replace(/[_\s]/g, '-').includes(w))
    if (hit) return hit
  }
  return null
}

/** Words of a dot's name as people and AIs write them ("CEO bot" = "ceo"). */
export const dotNameWords = (name: string): string =>
  name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\b(the|my|your|dot|hero|bot|agent)\b/g, ' ').replace(/\s+/g, ' ').trim()

/** New dots one dot may make per message of its owner (never a flood). */
export const DOTS_MADE_MAX = 5

/** Dot-to-dot hops per message of the user's (3 round trips), then the dots stop and report. */
export const DOT_HOPS_MAX = 6

/** A turn another dot (or a group) started: not something the owner typed to this dot. */
/** A note the app wrote, not the user's words (chats from before the rename still hold the old wording). */
const fromApp = (text: string): boolean => /^\(Note from (?:Tinihero|Helm):/.test(text)
const fromAnotherDot = (text: string): boolean => text.startsWith('(Message from ') || text.startsWith('(Group message in ')
const limitText = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text)

const NOTE_FILE = /^(instructions\.md|notes\/[\w .-]{1,80}\.md)$/

function waitForTurn<T>(waiters: Map<string, Set<(value: T) => void>>, chat: string, ms: number, timeout: T) {
  const pending = waiters.get(chat) ?? new Set<(value: T) => void>()
  let cancel = () => {}
  const result = new Promise<T>((resolve) => {
    const finish = (value: T) => {
      if (!pending.delete(finish)) return
      clearTimeout(timer)
      if (!pending.size && waiters.get(chat) === pending) waiters.delete(chat)
      resolve(value)
    }
    const timer = setTimeout(() => finish(timeout), ms)
    timer.unref?.()
    cancel = () => finish(timeout)
    pending.add(finish)
    waiters.set(chat, pending)
  })
  return { result, cancel }
}

type TurnResult = 'complete' | 'cancelled' | 'error' | 'timeout'

export class DotService {
  private data: Stored
  private readonly file: string
  private readonly now: () => number
  private timer: ReturnType<typeof setInterval> | null = null
  /** chat id -> waiters for its turn to end. */
  private readonly ends = new Map<string, Set<(reason: TurnResult) => void>>()
  /** chat id -> waiters for its next turn to start. */
  private readonly starts = new Map<string, Set<(started: boolean) => void>>()
  private readonly running = new Set<string>()
  /** chat id -> the memory entries its current turn was given (dot_memory used). */
  private readonly usedMemory = new Map<string, string[]>()
  /** chat id -> the running turn is the owner's own words (the user may fix or forget the user's own memory lines). */
  private readonly ownerTurns = new Set<string>()
  /** Dots whose old owner facts were moved to the shared profile this run. */
  private readonly lifted = new Set<string>()
  private readonly memoryRuns = new Map<string, { task: string; answer: string; lastStep: string; asked?: boolean }>()
  /** chat id -> its last turn's answer (a dot's reply to another dot goes back to the sender). */
  private readonly answers = new Map<string, string>()
  /** chat id -> how many dot-to-dot hops led to the turn running there (0 = the owner's own message). */
  private readonly hops = new Map<string, number>()
  /** chat id -> dots it made since its owner's last message (at most DOTS_MADE_MAX; never a flood). */
  private readonly madeThisTurn = new Map<string, number>()
  /** chat id -> what its owner last wrote to it (a dot may change the user's main dot only when the user named it). */
  private readonly ownerWords = new Map<string, string>()
  /** chat id -> the user's last few messages to it: what "this request" is when a dot makes a dot or a group
* (ask-first.ts). */
  private readonly ownerLines = new Map<string, OwnerLine[]>()
  /** One trigger at a time per dot, in order. */
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly checking = new Set<string>()
  private readonly offeredThisTurn = new Set<string>()
  private readonly reconnecting = new Set<string>()
  private stopped = false

  constructor(private readonly deps: DotServiceDeps) {
    this.file = join(deps.dataDir, 'dots.json')
    this.now = deps.now ?? Date.now
    this.data = this.load()

    const savedPrimary = this.primary()
    if (savedPrimary) {
      for (const dot of this.data.dots) if (dot !== savedPrimary) delete dot.primary
    } else if (this.data.dots.length) {
      this.choosePrimary()
      this.save()
    }
  }

  /* ---------------------------------------------------------- store */

  private load(): Stored {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Stored>
      return { version: 1, dots: Array.isArray(raw.dots) ? raw.dots : [], watchState: typeof raw.watchState === 'object' && raw.watchState ? raw.watchState : {}, groups: Array.isArray(raw.groups) ? raw.groups : [] }
    } catch {
      return structuredClone(EMPTY)
    }
  }

  private save(): void {
    mkdirSync(this.deps.dataDir, { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(this.data, null, 1))
    renameSync(tmp, this.file)
  }

  private changed(): void {
    this.save()
    if (!this.stopped) this.deps.push(DOTS_IPC.changed, this.state())
  }

  primary(): Dot | undefined {
    return this.data.dots.find((d) => d.primary)
  }

  private choosePrimary(choice?: Dot): void {
    const dot = choice ?? this.primary() ?? this.data.dots.find((d) => d.pinned && !d.hidden) ?? this.data.dots.find((d) => !d.hidden) ?? this.data.dots[0]
    for (const other of this.data.dots) {
      if (other === dot) {
        other.primary = true
        other.pinned = true
        delete other.hidden
      } else delete other.primary
    }
  }

  private require(id: string): Dot {
    const d = this.data.dots.find((x) => x.id === id)
    if (!d) throw new Error(`That ${DOT_NAME.dot} is gone.`)
    return d
  }

  /* ---------------------------------------------------------- reading */

  private schedulesOf(dotId: string): DotSchedule[] {
    const auto = this.deps.automations()?.state()
    if (!auto) return []
    const now = this.now()
    return auto.automations
      .filter((a) => a.dot === dotId && !this.get(dotId)?.watches.some((w) => w.timerId === a.id))
      .map((a) => {
        const last = auto.runs.find((r) => r.automationId === a.id)?.startedAt
        return { automationId: a.id, schedule: a.schedule, task: a.prompt, enabled: a.enabled, next: a.enabled ? nextSlot(a.schedule, now) : null, ...(last ? { last } : {}) }
      })
  }

  view(d: Dot): DotView {
    return { ...structuredClone(d), schedules: this.schedulesOf(d.id), watchState: structuredClone(this.data.watchState[d.id] ?? {}) }
  }

  state(): DotsState {
    return { dots: this.data.dots.map((d) => this.view(d)), groups: this.groups() }
  }

  /* ---------------------------------------------------------- dots talking to each other */

  /** Groups whose members all still exist (a deleted dot leaves its groups). */
  groups(): DotGroup[] {
    const ids = new Set(this.data.dots.map((d) => d.id))
    return (this.data.groups ?? []).map((g) => ({ ...g, members: g.members.filter((m) => ids.has(m)) })).filter((g) => g.members.length >= 2)
  }

  private readonly deletedGroups = new Map<string, { group: DotGroup; index: number; until: number }>()

  /** Group threads are views of members' turns. Change only the group record, so undo restores the same view. */
  groupAction(id: string, action: unknown): boolean {
    const now = this.now()
    for (const [key, deleted] of this.deletedGroups) if (deleted.until <= now) this.deletedGroups.delete(key)
    const groups = this.data.groups ?? []
    const index = groups.findIndex((g) => g.id === id)
    const group = groups[index]
    const next = [...groups]
    if (action === 'undo') {
      const deleted = this.deletedGroups.get(id)
      if (!deleted || group) return false
      next.splice(deleted.index, 0, deleted.group)
    } else if (action === 'delete') {
      if (!group) return false
      next.splice(index, 1)
    } else if (action === 'pin' || action === 'unpin') {
      if (!group) return false
      next[index] = { ...group, pinned: action === 'pin' }
    } else {
      throw new Error('Unknown group action.')
    }
    this.data.groups = next
    try {
      this.changed()
    } catch (error) {
      this.data.groups = groups
      throw error
    }
    if (action === 'delete' && group) this.deletedGroups.set(id, { group, index, until: now + DOT_GROUP_UNDO_MS })
    if (action === 'undo') this.deletedGroups.delete(id)
    return true
  }

  /**
   * A dot by its name as an AI writes it ("CEO bot", "the ceo", "outbound"), else by id: exact, then the name's
   * words without "bot"/"dot"/"the", then a name that starts with or holds those words. One clear match only.
   */
  findDot(name: string): Dot | undefined {
    const raw = name.trim()
    const byId = this.data.dots.find((d) => d.id === raw)
    if (byId) return byId
    const exact = this.data.dots.find((d) => d.name.toLowerCase() === raw.toLowerCase())
    if (exact) return exact
    const w = dotNameWords(raw)
    if (!w) return undefined
    const same = this.data.dots.filter((d) => dotNameWords(d.name) === w)
    if (same.length === 1) return same[0]
    const starts = this.data.dots.filter((d) => dotNameWords(d.name).startsWith(w) || w.startsWith(dotNameWords(d.name) + ' '))
    if (starts.length === 1) return starts[0]
    const holds = this.data.dots.filter((d) => dotNameWords(d.name).split(' ').includes(w.split(' ')[0]!))
    return holds.length === 1 ? holds[0] : undefined
  }

  /** What its owner wrote for the request now (the user's last few recent messages to this chat). */
  askOf(chatId: string): string {
    return recentAsk(this.ownerLines.get(chatId) ?? [], this.now())
  }

  /** A dot may make a NEW group only when its owner asked for one; an existing group with these members is fine. */
  groupFor(byId: string, memberIds: string[], name?: string): DotGroup {
    const members = [...new Set(memberIds)].filter((id) => !!this.get(id))
    const same = this.groups().find((g) => g.members.length === members.length && members.every((m) => g.members.includes(m)))
    const ask = this.askOf(dotChatId(this.require(byId).id))
    // "Plan the launch with Ceo and Harbor": the user named every other member (two or more) = the user asked for them together.
    const said = dotNameWords(ask).split(' ')
    const others = members.filter((m) => m !== byId)
    const namedAll = others.length >= 2 && others.every((m) => dotNameWords(this.get(m)!.name).split(' ').some((w) => w && said.includes(w)))
    if (!same && members.length >= 2 && !askedForGroup(ask) && !namedAll) throw new Error(GROUP_REFUSAL)
    return this.createGroup(memberIds, name)
  }

  /** The group with exactly these members, or a new one (CEO + Outbound Prospecting). */
  createGroup(memberIds: string[], name?: string): DotGroup {
    const members = [...new Set(memberIds)].filter((id) => !!this.get(id))
    if (members.length < 2) throw new Error(`A group needs at least two of your ${DOT_NAME.dots}.`)
    const same = this.groups().find((g) => g.members.length === members.length && members.every((m) => g.members.includes(m)))
    if (same) return same
    const group: DotGroup = { id: randomUUID().slice(0, 8), name: (name?.trim() || dotGroupDefaultName(members.map((m) => this.get(m)!.name))).slice(0, 60), members, createdAt: this.now() }
    this.data.groups = [...(this.data.groups ?? []), group]
    this.changed()
    return group
  }

  /**
   * A message to another dot: a turn in its own chat right away (its replies to others stay in that chat). Never
   * waits for the answer, so two dots writing to each other can never wait on each other.
   */
  message(fromId: string, toId: string, text: string, group?: DotGroup, reply = false, delivery?: DotSource['delivery']): void {
    const from = fromId === 'you' ? null : this.get(fromId)
    const to = this.get(toId)
    if (!to) throw new Error(`That ${DOT_NAME.dot} is gone.`)
    // A bot-to-bot exchange stops after a few hops per message of the user's (never endless ping-pong).
    const hop = from ? (this.hops.get(dotChatId(from.id)) ?? 0) + 1 : 0
    if (from && hop > DOT_HOPS_MAX) throw new Error(`You and the other ${DOT_NAME.dots} have gone back and forth ${DOT_HOPS_MAX} times for this request. Stop messaging and tell your owner what you have.`)
    const sender = from ? `${from.name}, another of the user’s ${DOT_NAME.dots}` : 'the user'
    const where = group ? `the group "${group.name}" (${group.members.map((m) => this.get(m)?.name).filter(Boolean).join(', ')} and the user)` : null
    const say = limitText(text, 4000)
    const fired = this.fire(to.id, {
      label: group ? `${from ? from.name : 'You'} in ${group.name}` : reply ? `Reply from ${from?.name ?? 'you'}` : `Message from ${from?.name ?? 'you'}`,
      text: where
        ? `(Group message in ${where}, from ${sender}:)\n\n${say}\n\n(Answer for the group: everyone in it reads your reply. Keep it short. Use your memory to help, but keep what your owner told you privately out of the group unless they ask for it here.)`
        : reply
          ? `(Message from ${sender}: its reply to your message.)\n\n${say}\n\n(Carry on with your owner's request. Use dot_message again only if you need more from ${from?.name}.)`
          : `(Message from ${sender}:)\n\n${say}\n\n(Answer in a few sentences. Tinihero sends your answer back to ${from?.name ?? 'them'} by itself.)`,
      hop,
      ...(group ? { group: group.id } : {}),
      ...(delivery ? { delivery } : {}),
      from: fromId,
      said: say
    })
    // Two-way: B's answer to A's message comes back into A's chat as a message from B.
    if (from && !group && !reply) {
      void fired.then((r) => {
        const answer = this.answers.get(dotChatId(to.id))
        if (r.reason === 'complete' && answer && this.get(from.id)) this.message(to.id, from.id, answer, undefined, true)
      }).catch(() => undefined)
    } else void fired.catch(() => undefined)
  }

  /* ---------------------------------------------------------- dots setting up dots */

  /**
   * A dot makes a new dot (dot_create): its name, look, job (instructions.md), AI and sidebar section, set up at once.
   * At most DOTS_MADE_MAX per message of the user's. Never deletes anything.
   */
  createFor(byId: string, o: { name: string; color?: string; shape?: string; instructions?: string; role?: string; model?: string; folder?: string; market?: string }): DotView {
    const by = this.require(byId)
    const chat = dotChatId(by.id)
    const made = this.madeThisTurn.get(chat) ?? 0
    if (made >= DOTS_MADE_MAX) throw new Error(`You already made ${DOTS_MADE_MAX} ${DOT_NAME.dots} for this request. Tell your owner what you made and ask before making more.`)
    if (o.market !== undefined) return this.marketFor(by, o.market, o.folder)
    // Ask first: no dot without a job its owner gave in this request, never a placeholder.
    const refusal = createRefusal(this.askOf(chat), [o.instructions ?? '', o.role ?? ''].join('\n'))
    if (refusal) throw new Error(refusal)
    const name = o.name.trim().slice(0, 32)
    if (!name) throw new Error(`Give the new ${DOT_NAME.dot} a name.`)
    if (this.findDot(name)?.name.toLowerCase() === name.toLowerCase()) throw new Error(`Your owner already has a ${DOT_NAME.dot} called ${name}.`)
    const v = this.create({ name, look: { color: o.color ?? 'sky', shape: 'circle', ...(o.shape ? { body: o.shape } : {}) }, ...(o.model?.trim() ? this.namedModel(o.model, by.brain) : { brain: by.brain, ...(by.model ? { model: by.model } : {}) }) })
    const d = this.require(v.id)
    d.createdBy = by.id
    d.setupDone = true
    d.aiChosen = true
    if (o.role) d.role = o.role.trim().slice(0, 160)
    const folder = dotGroupName(o.folder ?? '')
    if (folder && !/^unassigned$/i.test(folder)) d.group = folder
    if (o.instructions?.trim()) writeFileSync(join(d.dir, 'instructions.md'), `${o.instructions.trim().slice(0, 8000)}\n`)
    this.madeThisTurn.set(chat, made + 1)
    this.changed()
    return this.view(d)
  }

  /**
   * A dot adds a Bot Marketplace bot (dot_create with `market`). Ask first still holds: its owner must have named
   * that bot in this request. The new dot starts its own getting-started interview in its own chat at once.
   */
  private marketFor(by: Dot, id: string, folder?: string): DotView {
    const chat = dotChatId(by.id)
    const bot = marketBot(id)
    if (!bot) throw new Error(`No Bot Marketplace bot called ${JSON.stringify(id)}. The bots: ${MARKET_BOTS.map((b) => `${b.id} (${b.name})`).join(', ')}.`)
    const refusal = createRefusal(this.askOf(chat), `${bot.name}\n${bot.role}`)
    if (refusal) throw new Error(`Your owner has not asked for ${bot.name}. ${refusal}`)
    const v = this.create({ name: bot.name, look: { color: bot.look.color, shape: 'circle', body: bot.look.body }, brain: by.brain, ...(by.model ? { model: by.model } : {}), market: bot.id })
    const d = this.require(v.id)
    d.createdBy = by.id
    const section = dotGroupName(folder ?? '')
    if (section && !/^unassigned$/i.test(section)) d.group = section
    this.madeThisTurn.set(chat, (this.madeThisTurn.get(chat) ?? 0) + 1)
    this.changed()
    void this.fire(d.id, { label: `${d.name} is setting up`, text: marketKickoff(bot) }).catch(() => undefined)
    return this.view(d)
  }

  /**
   * A dot changes another dot's job, AI or name (dot_update): one it made, or one its owner named in the user's last
   * message. The user's main dot (the user's first) only when the user named it. Returns what it was, for Undo.
   */
  updateFor(byId: string, target: string, o: { name?: string; model?: string; instructions?: string }): { view: DotView; before: Extract<DotMade, { kind: 'update' }>['undo']; what: string } {
    const by = this.require(byId)
    const d = this.findDot(target)
    if (!d) throw new Error(`No ${DOT_NAME.dot} called ${JSON.stringify(target)}.`)
    if (d.id === by.id) throw new Error('Change your own job with dot_memory and dot_note, not dot_update.')
    const said = (this.ownerWords.get(dotChatId(by.id)) ?? '').toLowerCase()
    const named = dotNameWords(said).split(' ').some((w) => w && dotNameWords(d.name).split(' ').includes(w))
    const main = d.primary === true
    if (main && !named) throw new Error(`${d.name} is your owner's main ${DOT_NAME.dot}: change it only when your owner asks for it by name.`)
    if (d.createdBy !== by.id && !named) throw new Error(`You did not make ${d.name} and your owner did not ask about it: ask your owner first.`)
    const before: Extract<DotMade, { kind: 'update' }>['undo'] = {}
    const what: string[] = []
    // Checked before anything is written: a wrong name changes nothing.
    const ai = o.model?.trim() ? this.namedModel(o.model, d.brain) : undefined
    if (ai) this.refusePlan(ai)
    if (ai && this.billsKey(ai) && !(ai.model === d.model && dotKeyModel(d)))
      throw new Error(`${modelOption(ai.brain, ai.model).label} bills your owner's API key, so only they can choose it: in ${d.name}'s panel, under Its AI.`)
    const file = join(d.dir, 'instructions.md')
    if (o.instructions?.trim()) {
      before.instructions = existsSync(file) ? readFileSync(file, 'utf8') : ''
      writeFileSync(file, `${o.instructions.trim().slice(0, 8000)}\n`)
      what.push('its job')
    }
    if (ai) {
      Object.assign(before, { brain: d.brain, model: d.model, ...(d.keyModel ? { keyModel: d.keyModel } : {}) })
      this.setAi(d, ai)
      what.push('its AI')
    }
    if (o.name?.trim() && o.name.trim() !== d.name) {
      before.name = d.name
      d.name = o.name.trim().slice(0, 32)
      what.push('its name')
    }
    if (!what.length) throw new Error('Say what to change: instructions, model or name.')
    d.updatedAt = this.now()
    this.changed()
    return { view: this.view(d), before, what: what.join(' and ') }
  }

  /** The user's Undo on a dot-made card (or a dot's member change): rename, set members, or remove the group. */
  groupEdit(raw: unknown): void {
    const r = (typeof raw === 'object' && raw ? raw : {}) as Record<string, unknown>
    const groups = this.data.groups ?? []
    const g = groups.find((x) => x.id === String(r.id))
    if (!g) throw new Error('That group is gone.')
    if (r.remove === true) this.data.groups = groups.filter((x) => x.id !== g.id)
    else {
      if (typeof r.name === 'string' && r.name.trim()) g.name = r.name.trim().slice(0, 60)
      if (Array.isArray(r.members)) g.members = [...new Set(r.members.filter((m): m is string => typeof m === 'string' && !!this.get(m)))]
    }
    this.changed()
  }

  /** A group by its name or id, as an AI writes it. */
  findGroup(name: string): DotGroup | undefined {
    const n = name.trim().toLowerCase()
    return this.groups().find((g) => g.id === name) ?? this.groups().find((g) => g.name.toLowerCase() === n) ?? this.groups().find((g) => g.name.toLowerCase().includes(n))
  }

  /** Something said in a group (by the user, or by a member's tool): every other member hears it at once, in parallel.
* */
  groupSay(groupId: string, fromId: string, text: string): void {
    const group = this.groups().find((g) => g.id === groupId)
    if (!group) throw new Error('That group is gone.')
    const delivery = { id: randomUUID(), at: this.now() }
    for (const m of group.members) if (m !== fromId) this.message(fromId, m, text, group, false, delivery)
  }

  /** A name no dot has yet: the name itself, else "Name 2", "Name 3"... */
  private freeName(name: string): string {
    const taken = new Set(this.data.dots.map((d) => d.name.toLowerCase()))
    if (!taken.has(name.toLowerCase())) return name
    for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`.slice(0, 32)
  }

  get(id: string): Dot | undefined {
    return this.data.dots.find((d) => d.id === id)
  }

  /** The window asked (it just loaded): send the list. */
  hello(): void {
    this.deps.push(DOTS_IPC.changed, this.state())
  }

  /* ---------------------------------------------------------- editing */

  private publish(dot: Dot, card: DotInitiative): boolean {
    const cards = addInitiative(dot.initiative, card)
    if (!cards) return false
    dot.initiative = cards
    this.changed()
    return true
  }

  offer(dotId: string, raw: string | Extract<SetupCard, { kind: 'schedule' | 'watch' }>): boolean {
    const dot = this.require(dotId)
    if (!dot.primary || !dot.setupDone || !this.running.has(dotChatId(dotId)) || this.offeredThisTurn.has(dotId)) return false
    if (typeof raw === 'string') {
      const text = memoryText(raw, 360)
      if (!text) return false
      this.offeredThisTurn.add(dotId)
      return this.publish(dot, { kind: 'offer', id: initiativeId('offer', text), at: this.now(), text })
    }
    if (!memoryText(raw.task, 400)) return false
    this.offeredThisTurn.add(dotId)
    const { why: _reason, ...routine } = raw
    return this.publish(dot, { kind: 'routine', id: initiativeId('routine', JSON.stringify(routine)), at: this.now(), card: raw })
  }

  appNeedsSignIn(app: string): void {
    const primary = this.primary()
    if (!primary || !this.data.dots.some((dot) => dot.connectors.includes(app))) return
    this.publish(primary, { kind: 'app', id: initiativeId('app', app), at: this.now(), app })
  }

  appSignedIn(app: string): void {
    const id = initiativeId('app', app)
    let updated = false
    for (const dot of this.data.dots) {
      if (!dot.initiative?.some((card) => card.id === id)) continue
      dot.initiative = dot.initiative.filter((card) => card.id !== id)
      updated = true
    }
    if (updated) this.changed()
  }

  signInFailed(app: string, problem: string): void {
    const id = initiativeId('app', app)
    for (const dot of this.data.dots) {
      const item = dot.initiative?.find((card) => card.id === id)
      if (item?.kind !== 'app') continue
      item.problem = memoryText(problem, 160) || 'The sign-in did not finish.'
      this.changed()
    }
  }

  create(raw: unknown): DotView {
    const input = validateCreate(raw, DOT_NAME.dot)
    const bot = input.market ? marketBot(input.market) : undefined
    if (input.market && !bot) throw new Error('That bot is not in the Bot Marketplace.')
    this.refusePlan({ brain: input.brain ?? 'claude', model: input.model ?? '' })
    // The welcome started over after a crash or a reload: the Hero it already made, never a second one.
    const made = input.welcome && this.data.dots.find((d) => d.welcome)
    if (made) return this.update({ ...input, id: made.id })
    // A second copy of a marketplace bot gets a number ("Lead Finder 2"), so the sidebar tells them apart.
    if (bot) input.name = this.freeName(input.name)
    const now = this.now()
    const root = this.deps.root()
    const base = slugOf(input.name)
    let slug = base
    for (let n = 2; existsSync(join(root, slug)); n++) slug = `${base}-${n}`
    const dir = join(root, slug)
    mkdirSync(join(dir, 'notes'), { recursive: true })
    writeFileSync(join(dir, 'instructions.md'), bot ? `${bot.job}\n` : '')
    if (bot) writeFileSync(join(dir, 'notes', 'playbook.md'), playbookOf(bot))
    const dot: Dot = {
      id: randomUUID().slice(0, 12),
      name: input.name,
      look: input.look,
      role: bot?.role ?? '',
      brain: input.brain ?? 'claude',
      model: input.model ?? '',
      ...(input.keyModel ? { keyModel: input.keyModel } : {}),
      effort: input.effort ?? '',
      aiChosen: !!input.welcome && !!input.model,
      connectors: [],
      watches: [],
      dir,
      // Made in the welcome: it waits for the first message, no interview on top.
      setupDone: !!input.welcome,
      ...(bot ? { market: bot.id } : {}),
      ...(input.welcome ? { welcome: true as const } : {}),
      createdAt: now,
      updatedAt: now
    }
    this.data.dots.push(dot)
    if (!this.primary()) this.choosePrimary(dot)
    this.changed()
    return this.view(dot)
  }

  update(raw: unknown): DotView {
    const r = (typeof raw === 'object' && raw ? raw : {}) as Record<string, unknown>
    const d = this.require(String(r.id))
    if (typeof r.model === 'string') this.refusePlan({ brain: r.brain === 'claude' || r.brain === 'cli' || r.brain === 'deepseek' ? r.brain : d.brain, model: r.model })
    if (typeof r.name === 'string' && r.name.trim()) d.name = r.name.trim().slice(0, 32)
    if (typeof r.look === 'object' && r.look) {
      d.look = toDotLook(r.look, d.look)
    }
    this.setAi(d, {
      ...(r.brain === 'claude' || r.brain === 'deepseek' || r.brain === 'cli' ? { brain: r.brain } : {}),
      ...(typeof r.model === 'string' ? { model: r.model.slice(0, 200) } : {}),
      ...(typeof r.effort === 'string' ? { effort: r.effort.slice(0, 40) } : {}),
      keyModel: r.keyModel
    })
    if (Array.isArray(r.connectors)) d.connectors = [...new Set(r.connectors.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 200))]
    if (typeof r.setupDone === 'boolean') d.setupDone = r.setupDone
    if (r.pinned === true) d.pinned = true
    else if (r.pinned === false) delete d.pinned
    if (typeof r.group === 'string') {
      const g = dotGroupName(r.group)
      if (g) d.group = g
      else delete d.group
    }
    if (r.hidden === true) d.hidden = true
    else if (r.hidden === false) delete d.hidden
    if (r.primary === true) this.choosePrimary(d)
    d.updatedAt = this.now()
    this.changed()
    return this.view(d)
  }

  /** Its AI. The yes to bill a key belongs to one model: another model drops it, unless the user's pick brings a new
* one. */
  private setAi(d: Dot, ai: { brain?: BrainId; model?: string; effort?: string; keyModel?: unknown }): void {

    const was = `${d.brain} ${d.model}`
    if (ai.brain) d.brain = ai.brain
    if (ai.model !== undefined) d.model = ai.model
    if (ai.effort !== undefined) d.effort = ai.effort
    if (d.brain === 'deepseek' && d.model && ai.keyModel === d.model) d.keyModel = d.model
    else if (`${d.brain} ${d.model}` !== was) delete d.keyModel
  }

  /** A maker's monthly plan is for chats a person is in: no Dot takes one, whoever asks. */
  private refusePlan(ai: { brain: BrainId; model: string }): void {
    const problem = dotPlanProblem(ai)
    if (problem) throw new Error(problem)
  }

  private billsKey(ai: { brain: BrainId; model: string }): boolean {
    if (ai.brain !== 'deepseek') return false
    const provider = personalProvider(ai.model)
    return this.deps.billsKey?.(ai.model) ?? (!!provider && provider !== 'custom')
  }

  /** This Dot runs on a model that bills a key and its owner has not picked it for this Dot. */
  needsKeyPick(d: Dot): boolean {
    return this.billsKey(d) && !dotKeyModel(d)
  }

  /** A model as an AI writes it ("haiku", "DeepSeek V4.1 Flash", "deepseek/…") -> the real one with its brain, never a guess. */
  private namedModel(raw: string, prefer: BrainId): { brain: BrainId; model: string } {
    const want = raw.trim().toLowerCase()
    const brains = [prefer, ...BRAINS.map((b) => b.id).filter((b) => b !== prefer)]
    const ready = brains.filter((b) => b === prefer || BRAIN_READY[b])
    for (const brain of ready) {
      const hit = MODELS[brain].models.find((m) => [m.id, m.label, m.id.slice(m.id.indexOf('/') + 1)].some((x) => x.toLowerCase() === want))
      if (hit) return { brain, model: hit.id }
    }
    if (PI_MODEL_PROVIDER.has(raw.trim())) return { brain: 'deepseek', model: raw.trim() }
    const claude = want.includes('/') ? undefined : claudeModelId(raw)
    if (claude && ready.includes('claude')) return { brain: 'claude', model: claude }
    const names = ready.flatMap((b) => MODELS[b].models.filter((m) => !m.older && !this.billsKey({ brain: b, model: m.id }) && !dotPlanProblem({ brain: b, model: m.id })).map((m) => m.label)).slice(0, 12)
    throw new Error(`No model called ${JSON.stringify(raw.trim().slice(0, 80))} here. Leave model out to use the same one as you, or use one of: ${names.join(', ')}.`)
  }

  async remove(id: string): Promise<void> {
    this.lifted.delete(id)
    const d = this.get(id)
    if (!d) return
    const auto = this.deps.automations()
    for (const a of auto?.state().automations.filter((x) => x.dot === id) ?? []) await auto!.remove(a.id)
    // Its folder stays (its notes are the user's); only the dot goes.
    this.data.dots = this.data.dots.filter((x) => x.id !== id)
    if (d.primary) this.choosePrimary()
    delete this.data.watchState[id]
    this.offeredThisTurn.delete(id)
    this.changed()
  }

  /** A setup card the user confirmed: saved now. */
  async apply(raw: unknown): Promise<DotApplyResult> {
    const r = (typeof raw === 'object' && raw ? raw : {}) as Record<string, unknown>
    const d = this.require(String(r.dotId))
    if (typeof r.restoreWatch === 'string') return this.restoreTimer(d, r.restoreWatch)
    if (typeof r.initiative === 'string') return this.decide(d, r.initiative, r.action)
    const card = validateSetupCard(r.card)
    let note = ''
    let missing: string | undefined
    switch (card.kind) {
      case 'job':
        writeFileSync(join(d.dir, 'instructions.md'), `${card.text.trim()}\n`)
        d.role = card.role
        note = 'Job saved'
        break
      case 'app': {
        const name = matchConnector(card.app, await this.deps.connectorNames().catch(() => []))
        if (name) {
          if (!d.connectors.includes(name)) d.connectors.push(name)
          note = `${name} added`
        } else {
          missing = card.app
          note = `${card.app} is not added to Tinihero yet`
        }
        break
      }
      case 'schedule': {
        const auto = this.deps.automations()
        if (!auto) throw new Error('Schedules are not running in this Tinihero.')
        auto.save({ name: `${d.name}: ${card.task}`.slice(0, 80), prompt: card.task, workspace: d.dir, brain: d.brain, model: d.model, effort: d.effort, access: 'full', schedule: card.schedule, notify: { finished: false, needsYou: true }, dot: d.id })
        note = describeSchedule(card.schedule)
        break
      }
      case 'watch': {
        const w: DotWatch = { id: randomUUID().slice(0, 8), kind: card.watch, target: card.target, task: card.task, enabled: true, every: card.every ?? WATCH_EVERY_DEFAULT, ...(card.watch === 'github' ? { github: { issues: true, prs: true } } : {}) }
        d.watches.push(w)
        note = `${watchWords(w)}, checked ${everyWords(w.every)}`
        // The first check sets the baseline soon (nothing old ever wakes it).
        setTimeout(() => void this.checkOne(d.id, w.id), 1_000).unref?.()
        break
      }
      case 'ai':

        this.refusePlan(card)
        // An AI proposed it: money needs a yes from a screen that said so.
        if (this.billsKey(card) && r.keyModel !== card.model && !(card.model === d.model && dotKeyModel(d)))
          throw new Error('This model bills your API key. Choose it in Tinihero on your computer, or choose another one.')
        this.setAi(d, { brain: card.brain, model: card.model, keyModel: r.keyModel })
        d.aiChosen = true
        note = card.model
        break
      case 'done':
        d.setupDone = true
        note = 'Setup done'
        break
      case 'question':
        note = ''
        break
    }
    // Its job and its AI are what it needs to work: with both, setup is over even if the done card was never pressed.
    if (d.role && d.aiChosen) d.setupDone = true
    d.updatedAt = this.now()
    this.changed()
    return { dot: this.view(d), note, ...(missing ? { missing } : {}) }
  }

  private async decide(dot: Dot, id: string, action: unknown): Promise<DotApplyResult> {
    const item = dot.initiative?.find((card) => card.id === id)
    if (!item || item.dismissed) throw new Error('That suggestion is gone.')
    let note = ''
    if (action === 'dismiss') item.dismissed = true
    else if (action === 'restore' && item.kind === 'moved') return this.restoreTimer(dot, item.watch)
    else if (action === 'reconnect' && item.kind === 'app') {
      if (!this.deps.reconnect) throw new Error('Manage this app in Extensions → Connectors.')
      const { app } = item
      if (!this.reconnecting.has(app)) {
        const job = this.deps.reconnect(app, dot.id)
        this.reconnecting.add(app)
        void job.catch(() => this.signInFailed(app, 'The sign-in did not finish.')).finally(() => this.reconnecting.delete(app))
      }
      return { dot: this.view(dot), note: 'Sign-in started' }
    } else if (action === 'accept' && dot.primary && item.kind === 'routine' && !item.added) {
      item.added = true
      try {
        return await this.apply({ dotId: dot.id, card: item.card })
      } catch (e) {
        delete item.added
        throw e
      }
    } else if (action === 'accept' && dot.primary && item.kind === 'offer' && !item.accepted) {
      item.accepted = true
      note = 'Accepted'
      void this.fire(dot.id, { label: 'You accepted the offer', text: `(Note from Tinihero: your owner explicitly accepted the offer below. Do this task. The usual approvals apply.)\n\n${item.text}` })
    } else throw new Error('That action is no longer available.')
    this.changed()
    return { dot: this.view(dot), note }
  }

  setWatch(dotId: string, watchId: string, change: { enabled?: unknown; every?: unknown }): DotView {
    const d = this.require(dotId)
    const w = d.watches.find((x) => x.id === watchId)
    if (w && typeof change.enabled === 'boolean') w.enabled = change.enabled
    if (w && change.every !== undefined) w.every = watchEvery(change.every)
    d.updatedAt = this.now()
    this.changed()
    return this.view(d)
  }

  removeWatch(dotId: string, watchId: string): DotView {
    const d = this.require(dotId)
    const watch = d.watches.find((w) => w.id === watchId)
    if (watch?.timerId) this.unlinkTimer(d, watch)
    d.watches = d.watches.filter((x) => x.id !== watchId)
    if (this.data.watchState[dotId]) delete this.data.watchState[dotId]![watchId]
    this.changed()
    return this.view(d)
  }

  /** Every dot as stored, with its watchers' memory (moving them to the dots computer, remote.ts). */
  exportAll(): { dots: Dot[]; watchState: Record<string, Record<string, DotWatchState>> } {
    return { dots: structuredClone(this.data.dots), watchState: structuredClone(this.data.watchState) }
  }

  /**
   * Dots moved here from another computer (the dots computer, src/runner/import.ts): added as they
   * are, with their watchers' memory. A dot already here (same id) is left alone. The ids added.
   */
  adopt(dots: Dot[], watchState: Record<string, Record<string, DotWatchState>> = {}): string[] {
    const added: string[] = []
    let movedPrimary: Dot | undefined
    for (const d of dots) {
      if (this.get(d.id)) continue
      const copy = structuredClone(d)

      this.data.dots.push(copy)
      if (copy.primary) movedPrimary ??= copy
      if (watchState[d.id]) this.data.watchState[d.id] = structuredClone(watchState[d.id]!)
      added.push(d.id)
    }
    if (added.length) {
      this.choosePrimary(movedPrimary)
      this.changed()
    }
    return added
  }

  relinkTimers(dotId: string, ids: ReadonlyMap<string, string>): void {
    const dot = this.require(dotId)
    for (const watch of dot.watches) if (watch.timerId) watch.timerId = ids.get(watch.timerId) ?? watch.timerId
    for (const card of dot.initiative ?? []) if (card.kind === 'moved') card.timerId = ids.get(card.timerId) ?? card.timerId
    if (dot.keepTimers) dot.keepTimers = dot.keepTimers.map((id) => ids.get(id) ?? id)
    this.changed()
  }

  /* ---------------------------------------------------------- memory */

  notes(dotId: string): DotNote[] {
    const d = this.require(dotId)
    const out: DotNote[] = []
    const read = (file: string, title: string) => {
      const p = join(d.dir, file)
      try {
        out.push({ file, title, text: readFileSync(p, 'utf8'), updatedAt: statSync(p).mtimeMs })
      } catch {
        /* not there */
      }
    }
    read('instructions.md', 'Job')
    let names: string[] = []
    try {
      names = readdirSync(join(d.dir, 'notes')).filter((n) => n.endsWith('.md')).sort()
    } catch {
      names = []
    }
    for (const n of names) read(`notes/${n}`, basename(n, '.md').replace(/[-_]+/g, ' '))
    out.push(...this.memoryOf(d).notes())
    return out
  }

  saveNote(dotId: string, file: string, text: string): DotNote[] {
    const d = this.require(dotId)
    if (file === IMPORT_DOT_MEMORY) {
      if (!d.primary) throw new Error(`Memory imports go to the primary ${DOT_NAME.Dot}.`)
      this.memoryOf(d).import(text)
      return this.notes(d.id)
    }
    if (file === FORGET_MEMORY || memorySection(file)) {
      const memory = this.memoryOf(d)
      if (file === FORGET_MEMORY) memory.forget()
      else memory.edit(file, text)
      this.changed()
      return this.notes(dotId)
    }
    if (!NOTE_FILE.test(file) || file.includes('..')) throw new Error('Notes are instructions.md or notes/<name>.md.')
    mkdirSync(join(d.dir, 'notes'), { recursive: true })
    writeFileSync(join(d.dir, file), text.slice(0, 200_000))
    d.updatedAt = this.now()
    this.changed()
    return this.notes(dotId)
  }

  /* ---------------------------------------------------------- chats */

  /** The shared owner profile (every dot of this Helm profile reads it). */
  ownerMemory(): OwnerMemory {
    mkdirSync(this.deps.dataDir, { recursive: true })
    return new OwnerMemory(this.deps.dataDir, this.now)
  }

  /** A dot's own memory, with the owner profile. */
  memoryOf(dot: Dot): DotMemory {
    const owner = this.ownerMemory()
    // Owner facts saved by any dot before the shared profile existed join it once, so every dot knows them.
    for (const d of this.data.dots) {
      if (this.lifted.has(d.id)) continue
      this.lifted.add(d.id)
      try { new DotMemory(d.dir, this.now, owner).liftOwnerFacts(d.name) } catch { /* An old memory file stays as it is. */ }
    }
    return new DotMemory(dot.dir, this.now, owner)
  }

  /** What this message is given from memory (no model call), remembered for dot_memory used. */
  private memoryContext(chatId: string, dot: Dot, job: string, message: string): DotMemoryContext {
    const { core, lines, ids } = this.memoryOf(dot).context(message, job || dot.role)
    this.usedMemory.set(chatId, ids)
    return { core, lines }
  }

  /** The memory entries the current turn of this chat was given. */
  memoryUsed(chatId: string): string[] {
    return this.usedMemory.get(chatId) ?? []
  }

  /** The running turn of this chat is the owner's own message. */
  ownerTurn(chatId: string): boolean {
    return this.ownerTurns.has(chatId)
  }

  /** The quiet "Saved to memory" line in the dot's chat. */
  memorySaved(chatId: string, saved: DotMemorySaved): void {
    this.deps.emit?.({ type: 'dot-memory', chatId, id: randomUUID(), saved })
  }

  /** What a dot's brain starts with (ChatManager options.dots). */
  launch(chatId: string, brain: 'claude' | 'pi' | 'other' = 'claude', access?: { computer: boolean; terminal: boolean; desktop?: boolean; apps: string[] }): { id: string; note: string; selection: ConnectorSelection; key: string; setup?: boolean; keyModel?: string; memory?: (message: string) => DotMemoryContext } | undefined {
    const id = dotIdOfChat(chatId)
    const d = id ? this.get(id) : undefined
    if (!d) return undefined
    let job = ''
    try {
      job = readFileSync(join(d.dir, 'instructions.md'), 'utf8')
    } catch {
      job = ''
    }
    let notes: string[] = []
    try {
      notes = readdirSync(join(d.dir, 'notes')).filter((name) => NOTE_FILE.test(`notes/${name}`)).sort().map((name) => `notes/${name}`)
    } catch { /* No notes yet. */ }
    const schedules = this.schedulesOf(d.id)
      .filter((s) => s.enabled)
      .map((s) => `${describeSchedule(s.schedule)}: ${s.task}`)
    const others = this.data.dots.filter((x) => x.id !== d.id && !x.hidden).map((x) => x.name)
    const input = { job, notes, schedules, brain, owner: this.deps.owner?.(), others, ...access }
    // Names in both scopes: a connector is in one of them, the other finds nothing.
    const selection: ConnectorSelection = { helm: [...d.connectors], user: [...d.connectors], project: [] }
    // Memory rides in front of each message, never in the note: the note stays byte-stable (prompt caching) and
    // a memory change never restarts the brain.
    const memory = (message: string) => this.memoryContext(chatId, d, job, message)
    if (brain !== 'other') {
      const note = brain === 'pi' && isDeepSeekDotModel(d.model) ? piDotNote(d, input) : dotNote(d, input)
      // The user's yes for an API key travels with the start, so no screen (or phone, or schedule) has to repeat it.
      const keyModel = brain === 'pi' ? dotKeyModel(d) : undefined
      return { id: d.id, note, selection, setup: !d.setupDone, key: JSON.stringify([note, d.connectors, ...(keyModel ? [keyModel] : [])]), ...(keyModel ? { keyModel } : {}), memory }
    }
    // A subscription program takes no per-message block: its note carries the core once.
    const { core } = this.memoryOf(d).context('', job || d.role)
    const note = dotNote(d, { ...input, memory: core })
    return { id: d.id, note, selection, setup: !d.setupDone, key: JSON.stringify([note, d.connectors]) }
  }

  isDot(chatId: string): boolean {
    const id = dotIdOfChat(chatId)
    return !!id && !!this.get(id)
  }

  /** Every chat event (forwardChatEvent): a dot chat's turn ending frees its waiters. */
  record(e: EngineEvent): void {
    if (e.type === 'approval-request' || e.type === 'approval-done') {
      const source = dotIdOfChat(e.chatId)
      const dot = source ? this.get(source) : undefined
      const primary = this.primary()
      if (dot && primary && dot !== primary) {
        const id = initiativeId('attention', dot.id, e.requestId)
        if (e.type === 'approval-request') {
          this.publish(primary, { kind: 'attention', id, at: this.now(), dot: dot.id, text: `${dot.name} needs your approval.` })
        } else {
          const item = primary.initiative?.find((card) => card.id === id)
          if (item && !item.dismissed) { item.dismissed = true; this.changed() }
        }
      }
    }
    const run = this.memoryRuns.get(e.chatId)
    if (run && e.type === 'dot-setup' && e.proposal.cards.some((c) => c.kind === 'question')) run.asked = true
    if (run && !run.asked && e.type === 'message-done' && e.text) {
      const answer = stripDotPrivateWork(e.text)
      if (answer.trim()) run.answer = answer
    }
    if (run && e.type === 'tool-end' && e.ok) run.lastStep = e.summary ?? e.title ?? run.lastStep
    if (e.type !== 'turn-done' || !dotIdOfChat(e.chatId)) return
    this.memoryRuns.delete(e.chatId)
    this.ownerTurns.delete(e.chatId)
    if (run?.answer) this.answers.set(e.chatId, run.answer)
    else this.answers.delete(e.chatId)
    const dot = this.get(dotIdOfChat(e.chatId)!)
    if (dot && run) {
      try {
        const jobFile = join(dot.dir, 'instructions.md')
        const job = existsSync(jobFile) ? readFileSync(jobFile, 'utf8') : dot.role
        this.memoryOf(dot).record(run.task, run.answer || run.lastStep, e.reason, job || dot.role)
        if (!this.stopped) this.hello()
      } catch {
        this.deps.log?.(`A ${DOT_NAME.Dot}’s work log could not be saved.`)
      }
    }
    this.running.delete(e.chatId)
    const waiters = this.ends.get(e.chatId)
    this.ends.delete(e.chatId)
    for (const w of waiters ?? []) w(e.reason)
  }

  onTurnStart(chatId: string, text?: string): void {
    const id = dotIdOfChat(chatId)
    if (!id) return
    const dot = this.get(id)
    // The user's own words: a message to the dot, or the user's line in a group chat.
    const owner = !!text && !isDotTrigger(text) && !fromApp(text) && (!fromAnotherDot(text) || /^\(Group message in .*, from the user:\)/.test(text))
    if (owner) this.ownerTurns.add(chatId)
    else this.ownerTurns.delete(chatId)
    if (dot && text && !fromApp(text) && !fromAnotherDot(text)) {
      this.memoryRuns.set(chatId, { task: isDotTrigger(text) ? text.split('Your task:').at(-1)?.trim() ?? text : text, answer: '', lastStep: '' })
      this.rememberOwnerMessage(chatId, text)
    } else if (dot && text) {
      this.memoryRuns.set(chatId, { task: text.split('\n\n').at(-1) ?? text, answer: '', lastStep: '' })
    }
    // The user's own message starts a fresh exchange: the dots may talk again, make dots again, touch what the user names.
    if (text && !fromAnotherDot(text)) {
      this.hops.set(chatId, 0)
      this.madeThisTurn.set(chatId, 0)
      if (!isDotTrigger(text) && !fromApp(text)) {
        this.ownerWords.set(chatId, text)
        // A voice call's fixed preface is Helm's, not the user's words.
        const said = text.replace(/^\[Helm voice call[^\]]*\][^\n]*\n*/, '').slice(0, 2000)
        this.ownerLines.set(chatId, [...(this.ownerLines.get(chatId) ?? []), { text: said, at: this.now() }].slice(-8))
      }
    }
    this.running.add(chatId)
    this.offeredThisTurn.delete(id)
    const waiters = this.starts.get(chatId)
    this.starts.delete(chatId)
    for (const w of waiters ?? []) w(true)
  }

  rememberOwnerMessage(chatId: string, text: string): void {
    const id = dotIdOfChat(chatId)
    const dot = id ? this.get(id) : undefined
    if (!dot || isDotTrigger(text) || fromApp(text) || fromAnotherDot(text)) return
    try {
      for (const saved of this.memoryOf(dot).rememberCorrection(text)) this.memorySaved(chatId, saved)
    } catch { this.deps.log?.(`A ${DOT_NAME.Dot} preference could not be saved.`) }
  }

  /**
   * Run a trigger as a turn in the dot's chat (after any turn already running there), and
   * resolve when it ends.
   */
  fire(dotId: string, hit: WatchHit & Partial<DotSource> & { hop?: number }): Promise<{ reason: 'complete' | 'cancelled' | 'error'; error?: string }> {
    const prev = this.queues.get(dotId) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(() => this.deliver(dotId, hit)).finally(() => {
      if (this.queues.get(dotId) === next) this.queues.delete(dotId)
    })
    this.queues.set(dotId, next)
    return next
  }

  private async deliver(dotId: string, hit: WatchHit & Partial<DotSource> & { hop?: number }): Promise<{ reason: 'complete' | 'cancelled' | 'error'; error?: string }> {
    const d = this.get(dotId)
    if (!d) return { reason: 'error', error: `That ${DOT_NAME.dot} is gone.` }
    const chatId = dotChatId(dotId)
    const turnMs = this.deps.turnTimeoutMs ?? 60 * 60_000
    if (this.running.has(chatId) && await waitForTurn(this.ends, chatId, turnMs, 'timeout').result === 'timeout') {
      return { reason: 'error', error: 'The previous turn ran past an hour.' }
    }
    const started = waitForTurn(this.starts, chatId, this.deps.startTimeoutMs ?? 60_000, false)
    const ended = waitForTurn(this.ends, chatId, turnMs, 'timeout')
    this.hops.set(chatId, hit.hop ?? 0)
    const { group, from, said, delivery } = hit
    const turn: DotTurn = { dotId, chatId, label: hit.label, text: hit.text, at: this.now(), group, from, said, delivery }
    this.deps.log?.(`${DOT_NAME.dot} ${d.name}: ${hit.label}`)
    try {
      this.deps.push(DOTS_IPC.turn, turn)
      if (!(await started.result)) return { reason: 'error', error: 'Tinihero’s window did not start the turn (is Tinihero still open?).' }
      const reason = await ended.result
      return reason === 'timeout' ? { reason: 'error', error: 'The turn ran past an hour.' } : { reason }
    } finally {
      started.cancel()
      ended.cancel()
    }
  }

  /** A dot's schedule fired (AutomationService deps.runDot). */
  async runDot(a: Automation, trigger: RunTrigger): Promise<{ reason: 'complete' | 'cancelled' | 'error'; error?: string }> {
    const d = a.dot ? this.get(a.dot) : undefined
    if (!d) return { reason: 'error', error: `That ${DOT_NAME.dot} is gone.` }
    const linked = d.watches.find((w) => w.timerId === a.id)
    if (linked && trigger !== 'manual') {
      // Re-enabling the old schedule from Automations opts it out just like Move back.
      this.unlinkTimer(d, linked)
      this.changed()
    }
    const when = trigger === 'manual' ? 'Run now' : trigger === 'catch-up' ? `Missed run: ${describeSchedule(a.schedule)}` : describeSchedule(a.schedule)
    const result = await this.fire(d.id, {
      label: `${when} · ${a.prompt}`.slice(0, 120),
      text: `${DOT_TRIGGER_OPEN} your schedule, ${describeSchedule(a.schedule).toLowerCase()}. Do the task and briefly report what you did. The usual approvals still apply.)\n\nYour task: ${a.prompt}`
    })
    if (result.reason === 'complete' && trigger !== 'manual') await this.moveReportTimer(d, a)
    return result
  }

  private async moveReportTimer(dot: Dot, a: Automation): Promise<void> {
    const auto = this.deps.automations()
    const source = reportWatch(a.prompt)
    if (!auto?.setEnabled || !dot.primary || !source || dot.keepTimers?.includes(a.id) || dot.watches.some((w) => w.timerId === a.id)) return
    const watch: DotWatch = { ...source, id: randomUUID().slice(0, 8), timerId: a.id, task: a.prompt, enabled: true, every: WATCH_EVERY_DEFAULT }
    try {
      const { state } = await checkWatch(watch, {}, { ...this.deps.watch, now: this.now }, dot.connectors)
      const current = auto.state().automations.find((item) => item.id === a.id)
      if (state.problem || this.stopped || this.get(dot.id) !== dot || !dot.primary || !current?.enabled ||
        current.updatedAt !== a.updatedAt || current.prompt !== a.prompt || current.dot !== dot.id ||
        dot.keepTimers?.includes(a.id) || dot.watches.some((w) => w.timerId === a.id)) return
      const previousCards = dot.initiative
      const card: DotInitiative = { kind: 'moved', id: initiativeId('moved', a.id), at: this.now(), timerId: a.id, watch: watch.id, task: a.prompt, trigger: watchWords(watch) }
      dot.initiative = addInitiative(previousCards, card) ?? previousCards
      dot.watches.push(watch)
      ;(this.data.watchState[dot.id] ??= {})[watch.id] = state
      try {
        this.save()
        auto.setEnabled(a.id, false)
      } catch (e) {
        dot.initiative = previousCards
        dot.watches = dot.watches.filter((w) => w !== watch)
        delete this.data.watchState[dot.id]![watch.id]
        this.changed()
        throw e
      }
      if (!this.stopped) this.deps.push(DOTS_IPC.changed, this.state())
    } catch (e) {
      this.deps.log?.(`Could not move report routine ${a.id} to events: ${e instanceof Error ? e.message : 'unknown error'}`)
    }
  }

  private unlinkTimer(dot: Dot, watch: DotWatch): void {
    if (watch.timerId && !dot.keepTimers?.includes(watch.timerId)) (dot.keepTimers ??= []).push(watch.timerId)
    dot.watches = dot.watches.filter((w) => w !== watch)
    if (this.data.watchState[dot.id]) delete this.data.watchState[dot.id]![watch.id]
  }

  private restoreTimer(dot: Dot, watchId: string): DotApplyResult {
    const watch = dot.watches.find((w) => w.id === watchId)
    const auto = this.deps.automations()
    if (!watch?.timerId || !auto?.setEnabled || !auto.state().automations.some((a) => a.id === watch.timerId && a.dot === dot.id)) {
      throw new Error('That timer is gone.')
    }
    auto.setEnabled(watch.timerId, true)
    this.unlinkTimer(dot, watch)
    this.changed()
    return { dot: this.view(dot), note: 'Timer restored' }
  }

  /* ---------------------------------------------------------- watchers */

  start(): void {
    if (this.timer) return
    const every = Math.max(1_000, Math.min(this.deps.pollMs ?? 5 * 60_000, 60_000))
    this.timer = setInterval(() => void this.tick(), every)
    this.timer.unref?.()
    setTimeout(() => void this.tick(), 3_000).unref?.()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Every watcher whose time has come checks once (each on its own clock: `every` minutes; pollMs in tests). */
  async tick(): Promise<void> {
    const now = this.now()
    const due: [string, string][] = []
    for (const d of this.data.dots)
      for (const w of d.watches) {
        if (!w.enabled) continue
        const poll = this.deps.pollMs ?? (w.every ?? WATCH_EVERY_DEFAULT) * 60_000
        const last = this.data.watchState[d.id]?.[w.id]?.lastCheck ?? 0
        if (now - last >= poll - 500) due.push([d.id, w.id])
      }
    await Promise.all(due.map(([d, w]) => this.checkOne(d, w)))
  }

  /** One watcher checks now (a hit starts the dot's turn; the check never waits for it). */
  async checkOne(dotId: string, watchId: string): Promise<void> {
    const key = `${dotId}/${watchId}`
    if (this.checking.has(key) || this.stopped) return
    const d = this.get(dotId)
    const w = d?.watches.find((x) => x.id === watchId)
    if (!d || !w || !w.enabled) return
    this.checking.add(key)
    try {
      const before = this.data.watchState[dotId]?.[watchId] ?? {}
      const result = await checkWatch(w, before, { ...this.deps.watch, now: this.now }, d.connectors)
      if (this.get(dotId) !== d || !d.watches.includes(w) || !w.enabled) return
      ;(this.data.watchState[dotId] ??= {})[watchId] = result.state
      if (result.signedOut) this.appNeedsSignIn(result.signedOut)
      if (result.hit && w.timerId) {
        const text = memoryText(result.hit.label, 320) || 'New items were found by this report.'
        this.publish(d, { kind: 'report', id: initiativeId(w.id, String(result.state.lastHit)), at: this.now(), text })
        if (d.primary) {
          const offer = w.kind === 'email' ? `Summarize the new email from ${w.target}.` : `Summarize the new pull requests in ${w.target}.`
          this.publish(d, { kind: 'offer', id: initiativeId('watch-offer', w.id, String(result.state.lastHit)), at: this.now(), text: offer })
        }
      } else {
        this.changed()
        if (result.hit) void this.fire(dotId, result.hit)
      }
    } finally {
      this.checking.delete(key)
    }
  }
}
