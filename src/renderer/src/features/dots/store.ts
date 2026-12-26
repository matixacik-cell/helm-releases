/**
 * Dots: one small store for the screens (which dot screen is open, the dots, their notes).
 * Real dots come from main (shared/dots.ts) through DotsBridge and are drawn with their chats
 * (real.ts). Screenshot runs use the preview's fake dots instead (`setDotsPreview`), which live
 * only in memory.
 */
import { DOTS_COMPUTER_ENABLED, DOT_NAME } from '@shared/edition'
import { useMemo, useSyncExternalStore } from 'react'
import type { AvatarLook } from '@shared/avatar'
import type { BrainId } from '@shared/engine'
import type { DotNote as RealNote, DotUpdateInput, DotView, DotsApi } from '@shared/dots'
import { dotChatId, dotGroupName, dotIdOfChat, type DotGroup, type DotGroupAction } from '@shared/dots'
import { marketKickoff, type MarketBot } from '@shared/bot-market'
import { useController, type Controller } from '../../state/controller'
import type { Chat } from '../../types'
import { pendingSummary } from './setup-summary'
import { ASKS, DOT_APPS, DOTS, type Dot, type DotAsk, type DotNote, type DotTrigger } from './data'
import { toDot } from './real'
import { cardsOf, jobNote, newSetup, stepDone, type Answer, type DotSetup, type SetupStep } from './setup'
import { thisComputer } from '../../lib/platform'

export type DotsView =
  /** No dot named: the last one the user opened (homeDot). There is no roster page. */
  | { kind: 'home' }
  /** The Dots computer, live: every dot's own screen. */
  | { kind: 'computer' }
  | { kind: 'chat'; id: string; panel: 'activity' | 'memory' | null; note?: string }
  | { kind: 'schedule'; id: string }
  /** A group chat of dots: its thread, drawn from the members' chats. */
  | { kind: 'group'; id: string; members?: boolean }
  /** The Bot Marketplace: Helm's ready-made dots (BotMarket.tsx). */
  | { kind: 'market' }

export interface DotsState {
  preview: boolean
  view: DotsView
  dots: Dot[]
  asks: DotAsk[]
  /** The New dot sheet is open (name + look only; the dot asks the rest in its chat). */
  creating: boolean
  /** Main's dots (null until it answered). */
  real: DotView[] | null
  /** Each real dot's job and notes (read when its Memory panel opens). */
  notes: Record<string, RealNote[]>
  /** The dot whose look (name, character, color) is being changed. */
  editing: string | null
  /** Each dot has its own computer (the dots computer): its page offers Watch. */
  computers?: boolean
  /** Group chats of dots (main's dots.json). */
  groups: DotGroup[]
}

let state: DotsState = { preview: false, view: { kind: 'home' }, dots: DOTS, asks: ASKS, creating: false, real: null, notes: {}, editing: null, groups: [] }
const listeners = new Set<() => void>()

function set(next: Partial<DotsState>): void {
  state = { ...state, ...next }
  for (const l of listeners) l()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const useDotsView = () => useSyncExternalStore(subscribe, () => state.view)

/** The store, with `dots` built from main's dots and their chats (or the preview's fake ones). */
export function useDots(): DotsState {
  const s = useSyncExternalStore(subscribe, () => state)
  const { state: app } = useController()
  const dots = useMemo(() => (s.preview ? s.dots : (s.real ?? []).map((v) => toDot(v, app.chats[`dot_${v.id}`], s.notes[v.id]))), [s, app.chats])
  return useMemo(() => (s.preview ? s : { ...s, dots, asks: [] }), [s, dots])
}

export const dotsApi = (): DotsApi | undefined => (typeof window !== 'undefined' ? window.helm?.dots : undefined)

export function setRealDots(real: DotView[], computers?: boolean, groups?: DotGroup[]): void {
  set({ real, computers: computers === true, ...(groups ? groupListPatch(groups) : {}) })
}

function groupListPatch(groups: DotGroup[]): Partial<DotsState> {
  const { view } = state
  return view.kind === 'group' && !groups.some((g) => g.id === view.id)
    ? { groups, view: { kind: 'home' } }
    : { groups }
}

const previewDeletedGroups = new Map<string, DotGroup>()

export async function actOnGroup(id: string, action: DotGroupAction): Promise<boolean> {
  const api = dotsApi()
  if (api && !state.preview) return api.groupAction(id, action)
  const group = state.groups.find((g) => g.id === id)
  if (action === 'undo') {
    const deleted = previewDeletedGroups.get(id)
    if (!deleted) return false
    previewDeletedGroups.delete(id)
    set(groupListPatch([...state.groups, deleted]))
  } else if (!group) {
    return false
  } else if (action === 'delete') {
    previewDeletedGroups.set(id, group)
    set(groupListPatch(state.groups.filter((g) => g.id !== id)))
  } else {
    set(groupListPatch(state.groups.map((g) => g.id === id ? { ...g, pinned: action === 'pin' } : g)))
  }
  return true
}

/** The user writes in a group: every member gets it at once (main fires their turns in parallel). */
export async function sayInGroup(groupId: string, text: string): Promise<void> {
  await dotsApi()?.groupSay(groupId, text)
}

/** Scenarios: canned groups without main. */
export function setPreviewGroups(groups: DotGroup[]): void {
  previewDeletedGroups.clear()
  set({ groups })
}

export function realDot(id: string): DotView | undefined {
  return state.real?.find((d) => d.id === id)
}

/** Read a dot's job and notes from its folder. */
export async function loadNotes(dotId: string): Promise<void> {
  const notes = await dotsApi()?.notes(dotId)
  if (notes) set({ notes: { ...state.notes, [dotId]: notes } })
}

/**
 * What the bridge does for the screens (it has the controller): send into a dot's chat (made
 * first if it is new), a quiet trigger turn, or a model change.
 */
export interface DotRunner {
  send(v: DotView, text: string, trigger?: string, attachments?: string[]): void
}
let runner: DotRunner | null = null
export function registerDotRunner(r: DotRunner | null): void {
  runner = r
}
export function sendToDot(dotId: string, text: string, trigger?: string, attachments?: string[]): void {
  const v = realDot(dotId)
  if (v) runner?.send(v, text, trigger, attachments)
}

/** Setup answers already told (chat + its sets), so the window and a phone never tell them twice. */
const reported = new Set<string>()

/**
 * Once every open setup card of a dot's chat is answered (here or on the user's phone) and its turn is
 * over, the dot hears all the user's answers in one quiet message (setup-summary.ts).
 */
export function reportSetupAnswers(chat: Chat, dispatch: Controller['dispatch']): void {
  const dotId = dotIdOfChat(chat.id)
  if (!dotId || chat.running) return
  const summary = pendingSummary(chat.timeline)
  if (!summary) return
  const key = `${chat.id}\n${summary.itemIds.join(',')}`
  if (reported.has(key)) return
  reported.add(key)
  for (const id of summary.itemIds) dispatch({ type: 'chat/dot-setup-answer', id: chat.id, itemId: id, sent: true })
  if (summary.text) sendToDot(dotId, summary.text, summary.label)
}

export function dotsState(): DotsState {
  return state
}

/** Boot: the preview is on for the fake engine and screenshot runs only. */
export function setDotsPreview(on: boolean): void {
  set({ preview: on })
}

export function openDotsView(view: DotsView): void {
  if (!DOTS_COMPUTER_ENABLED && view.kind === 'computer') return
  if (view.kind === 'chat' || view.kind === 'schedule') rememberDot(view.id)
  set({ view })
}

const LAST_DOT_KEY = 'helm.desktop-dots.selected'

/** The dot the user opened last (kept across restarts): Dots mode opens straight into its chat. */
export function lastDotId(): string | null {
  try {
    return localStorage.getItem(LAST_DOT_KEY)
  } catch {
    return null
  }
}

function rememberDot(id: string): void {
  try {
    localStorage.setItem(LAST_DOT_KEY, id)
  } catch {
    // still right for this session
  }
}

/**
 * Which dot's chat Dots shows when nothing names one: the
 * one the user opened last, else the user's first pinned dot, else the first dot. None = no dots yet.
 */
export function homeDot(dots: readonly Dot[], last: string | null = lastDotId()): Dot | undefined {
  return dots.find((d) => d.id === last) ?? dots.find((d) => d.pinned) ?? dots[0]
}

export function dotById(id: string): Dot | undefined {
  return state.dots.find((d) => d.id === id)
}

export function waitingAsks(s: DotsState = state): DotAsk[] {
  return s.asks.filter((a) => a.state === 'waiting')
}

/** Send / Don't send: the dot hears the answer (here: its status changes). */
export function answerAsk(id: string, send: boolean, body?: string): void {
  const ask = state.asks.find((a) => a.id === id)
  if (!ask) return
  set({
    asks: state.asks.map((a) => (a.id === id ? { ...a, state: send ? 'sent' : 'denied', ...(body !== undefined ? { body } : {}) } : a)),
    dots: state.dots.map((d) =>
      d.id === ask.dotId ? { ...d, status: 'idle', doing: send ? `Sent the reply to ${ask.to.split(' <')[0]}` : 'Kept the draft, did not send' } : d
    )
  })
}

export async function saveNote(dotId: string, noteId: string, text: string): Promise<void> {
  if (!state.preview) {
    const notes = await dotsApi()?.saveNote(dotId, noteId, text)
    if (notes) set({ notes: { ...state.notes, [dotId]: notes } })
    return
  }
  set({
    dots: state.dots.map((d) =>
      d.id === dotId ? { ...d, notes: d.notes.map((n): DotNote => (n.id === noteId ? { ...n, text, by: 'you', updated: 'Just now' } : n)) } : d
    )
  })
}

export function addNote(dotId: string): string {
  if (!state.preview) {
    const taken = new Set((state.notes[dotId] ?? []).map((n) => n.file))
    let file = 'notes/new-note.md'
    for (let n = 2; taken.has(file); n++) file = `notes/new-note-${n}.md`
    set({ notes: { ...state.notes, [dotId]: [...(state.notes[dotId] ?? []), { file, title: 'new note', text: '# New note\n\n', updatedAt: Date.now() }] } })
    return file
  }
  const id = `n${Date.now().toString(36)}`
  set({
    dots: state.dots.map((d) =>
      d.id === dotId ? { ...d, notes: [...d.notes, { id, file: 'new-note.md', title: 'New note', text: '# New note\n\n', by: 'you', updated: 'Just now' }] } : d
    )
  })
  return id
}

export function setTrigger(dotId: string, triggerId: string, on: boolean): void {
  if (!state.preview) {
    const v = realDot(dotId)
    if (v?.watches.some((w) => w.id === triggerId)) void dotsApi()?.setWatch(dotId, triggerId, { enabled: on })
    else void window.helm?.automations?.setEnabled(triggerId, on)
    return
  }
  set({
    dots: state.dots.map((d) =>
      d.id === dotId ? { ...d, triggers: d.triggers.map((t): DotTrigger => (t.id === triggerId ? { ...t, on, next: on ? (t.kind === 'schedule' ? 'Next Monday 7:00' : 'Watching') : 'Paused' } : t)) } : d
    )
  })
}

/** How often one of its watchers checks (minutes). */
export function setWatchEvery(dotId: string, watchId: string, every: number): void {
  void dotsApi()?.setWatch(dotId, watchId, { every })
}

export function openEditLook(id: string): void {
  set({ editing: id })
}

export function closeEditLook(): void {
  set({ editing: null })
}

/** Its new name and character: main's dot, or the preview's. */
export async function saveLook(id: string, name: string, look: AvatarLook): Promise<void> {
  const api = dotsApi()
  if (state.preview || !api) {
    set({ dots: state.dots.map((d) => (d.id === id ? { ...d, name, look } : d)), editing: null })
    return
  }
  // Shown at once; main's answer (and its change event) then confirms it.
  setRealDots((state.real ?? []).map((d) => (d.id === id ? { ...d, name, look } : d)))
  set({ editing: null })
  await api.update({ id, name, look })
}

/** Pin a dot (big at the top of the Dots home) or unpin it. Main keeps it, so the phone shows the same. */
export async function setPinned(id: string, pinned: boolean): Promise<void> {
  const api = dotsApi()
  if (state.preview || !api) {
    set({ dots: state.dots.map((d) => (d.id === id ? { ...d, pinned } : d)) })
    return
  }
  setRealDots((state.real ?? []).map((d) => (d.id === id ? { ...d, pinned } : d)))
  await api.update({ id, pinned })
}

/** Change a dot here at once (main's copy or the preview's), then tell main. */
async function changeDot(id: string, patch: Partial<Pick<Dot, 'name' | 'group' | 'hidden'>>, update: Omit<DotUpdateInput, 'id'>): Promise<void> {
  const api = dotsApi()
  if (state.preview || !api) {
    set({ dots: state.dots.map((d) => (d.id === id ? { ...d, ...patch } : d)) })
    return
  }
  setRealDots((state.real ?? []).map((d) => (d.id === id ? { ...d, ...patch } : d)))
  await api.update({ id, ...update })
}

/** The preview's dots only: a real dot's unread mark is its chat's (chat/mark-unread). */
export function setPreviewUnread(id: string, unread: boolean): void {
  set({ dots: state.dots.map((d) => (d.id === id ? { ...d, unread: unread || undefined } : d)) })
}

/** Move a dot into a sidebar section ('' = Unassigned). Main keeps it. */
export function setDotGroup(id: string, group: string): Promise<void> {
  const g = dotGroupName(group)
  return changeDot(id, { group: g || undefined }, { group: g })
}

/** Hide a dot from the sidebar, or bring it back. */
export function setDotHidden(id: string, hidden: boolean): Promise<void> {
  return changeDot(id, { hidden: hidden || undefined }, { hidden })
}

export function renameDot(id: string, name: string): Promise<void> {
  const n = name.trim().slice(0, 32)
  if (!n) return Promise.resolve()
  return changeDot(id, { name: n }, { name: n })
}

/** Delete a dot: main forgets it (its folder of notes stays). The chat it had goes with it. */
export async function deleteDot(id: string): Promise<void> {
  const api = dotsApi()
  const was = lastDotId()
  if (state.preview || !api) set({ dots: state.dots.filter((d) => d.id !== id) })
  else {
    setRealDots((state.real ?? []).filter((d) => d.id !== id))
    await api.remove(id)
  }
  if (was === id) {
    const next = homeDot(dotsState().dots, null)
    openDotsView(next ? { kind: 'chat', id: next.id, panel: null } : { kind: 'home' })
  }
}

export function openNewDot(): void {
  set({ creating: true })
}

export function closeNewDot(): void {
  set({ creating: false })
}

/** A dot fresh from the sheet: a name and a look, nothing else yet. It asks the rest in its chat. */
export function blankDot(name: string, look: AvatarLook, setup: DotSetup = newSetup()): Dot {
  return {
    id: `dot-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'new'}`,
    name,
    look,
    role: 'Just made. Tell it what to do and it sets itself up.',
    instructions: '',
    brain: 'claude',
    model: 'sonnet',
    modelLabel: 'Claude Sonnet 5.5',
    status: 'setup',
    doing: 'Asking what its job is',
    apps: [],
    triggers: [],
    notes: [],
    runs: [],
    computer: { where: thisComputer(), state: 'asleep', showing: 'Asleep' },
    setup
  }
}

/** The kickoff turn: the new dot starts its interview (a quiet divider, not the user's bubble). */
import { SETUP_KICKOFF } from '@shared/dot-words'
export { SETUP_KICKOFF }

/** Create: the sheet closes and the new dot's chat opens with its first question. */
/** A new dot from the user's phone: made and its interview started, the Mac's screen left where it is. Its id. */
export async function createDotFromPhone(name: string, look: AvatarLook, ai?: { brain: BrainId; model: string; effort: string; keyModel?: string }): Promise<string> {
  const api = dotsApi()
  if (!api) throw new Error(`${DOT_NAME.Dots} are not running on this Mac.`)
  const v = await api.create({ name, look, ...(ai ? { brain: ai.brain, model: ai.model, effort: ai.effort, ...(ai.keyModel ? { keyModel: ai.keyModel } : {}) } : {}) })
  setRealDots([...(state.real ?? []).filter((d) => d.id !== v.id), v])
  runner?.send(v, SETUP_KICKOFF, `${name} is setting up`)
  return v.id
}

export async function createDot(name: string, look: AvatarLook, ai?: { brain: BrainId; model: string; effort: string; keyModel?: string }, panel: 'activity' | null = 'activity'): Promise<void> {
  if (!state.preview) {
    const api = dotsApi()
    if (!api) return
    const v = await api.create({ name, look, ...(ai ? { brain: ai.brain, model: ai.model, effort: ai.effort, ...(ai.keyModel ? { keyModel: ai.keyModel } : {}) } : {}) })
    set({ creating: false, real: [...(state.real ?? []).filter((d) => d.id !== v.id), v], view: { kind: 'chat', id: v.id, panel } })
    runner?.send(v, SETUP_KICKOFF, `${name} is setting up`)
    return
  }
  const dot = blankDot(name, look)
  const id = state.dots.some((d) => d.id === dot.id) ? `${dot.id}-${Date.now().toString(36)}` : dot.id
  set({ creating: false, dots: [...state.dots, { ...dot, id }], view: { kind: 'chat', id, panel } })
}

/** The Hero of the first-run welcome: made quietly (no interview, no screen change). Its id. */
export async function firstHero(name: string, look: AvatarLook, ai?: { brain: BrainId; model: string; effort: string; keyModel?: string }): Promise<string> {
  const api = dotsApi()
  if (state.preview || !api) {
    const { setup: _interview, ...blank } = blankDot(name, look)
    const dot: Dot = { ...blank, role: 'Ready when you are', doing: 'Ready', status: 'idle', ...(ai ? { brain: ai.brain, model: ai.model } : { model: '' }), real: { chatId: dotChatId(blank.id), dir: '', setupDone: true, connectors: [], effort: ai?.effort ?? '' } }
    set({ dots: [...state.dots.filter((d) => d.id !== dot.id), dot] })
    return dot.id
  }
  const v = await api.create({ name, look, welcome: true, ...ai })
  setRealDots([...(state.real ?? []).filter((d) => d.id !== v.id), v])
  return v.id
}

/**
 * Add a Bot Marketplace bot (BotMarket.tsx): main makes the dot with that bot's job and playbook, its chat opens and
 * it starts its getting-started interview (its first question card), like a new dot's SETUP_KICKOFF. Its id.
 */
export async function addMarketBot(bot: MarketBot, ai?: { brain: BrainId; model: string; effort: string; keyModel?: string }): Promise<string | null> {
  const look: AvatarLook = { color: bot.look.color, shape: 'circle', body: bot.look.body }
  if (!state.preview && state.real !== null) {
    const api = dotsApi()
    if (!api) return null
    const v = await api.create({ name: bot.name, look, market: bot.id, ...(ai ? { brain: ai.brain, model: ai.model, effort: ai.effort, ...(ai.keyModel ? { keyModel: ai.keyModel } : {}) } : {}) })
    set({ real: [...(state.real ?? []).filter((d) => d.id !== v.id), v], view: { kind: 'chat', id: v.id, panel: null } })
    runner?.send(v, marketKickoff(bot), `${v.name} is setting up`)
    return v.id
  }
  // Screenshot runs: a preview dot on chat `dot_<bot id>` (the scenario plays its first question there).
  const { setup: _interview, ...blank } = blankDot(bot.name, look)
  const dot: Dot = { ...blank, id: bot.id, role: bot.role, market: bot.id, doing: 'Setting up', real: { chatId: dotChatId(bot.id), dir: '', setupDone: false, connectors: [], effort: 'medium' } }
  set({ dots: [...state.dots.filter((d) => d.id !== dot.id), dot], view: { kind: 'chat', id: dot.id, panel: null } })
  return dot.id
}

/** Screenshot runs: a dot already part-way through its interview. */
/** Screenshots: Dots with no dot yet. */
export function clearPreviewDots(): void {
  set({ dots: [] })
}

export function seedDot(dot: Dot): void {
  set({ dots: [...state.dots.filter((d) => d.id !== dot.id), dot] })
}

const DOING: Record<SetupStep, string> = {
  0: 'Asking what its job is',
  1: 'Asking which apps it may use',
  2: 'Asking when it should run',
  3: 'Asking which AI to use',
  4: 'First run Monday at 9:00'
}

function updateSetup(dotId: string, change: (setup: DotSetup, dot: Dot) => { setup: DotSetup; dot?: Partial<Dot> }): void {
  set({
    dots: state.dots.map((d) => {
      if (d.id !== dotId || !d.setup) return d
      const r = change(d.setup, d)
      return { ...d, ...r.dot, setup: r.setup }
    })
  })
  const dot = state.dots.find((d) => d.id === dotId)
  // A finished step: a short pause (the dot "reads" the answers), then its next message.
  if (dot?.setup && stepDone(dot.setup)) window.setTimeout(() => advance(dotId), 650)
}

function advance(dotId: string): void {
  updateSetupNow(dotId, (setup) => {
    if (!stepDone(setup)) return { setup }
    const step = (setup.step + 1) as SetupStep
    if (step < 4) return { setup: { ...setup, step }, dot: { doing: DOING[step], ...(step === 1 && setup.job ? { role: roleOf(setup.job) } : {}) } }
    // Done: the dot is set up. Its job goes into its notes; the side panel already shows the rest.
    return {
      setup: { ...setup, step },
      dot: {
        status: 'idle',
        doing: DOING[4],
        instructions: jobNote(setup),
        notes: [{ id: 'job', file: 'job.md', title: 'My job', text: jobNote(setup), by: 'dot', updated: 'Just now' }],
      }
    }
  })
}

function updateSetupNow(dotId: string, change: (setup: DotSetup, dot: Dot) => { setup: DotSetup; dot?: Partial<Dot> }): void {
  set({
    dots: state.dots.map((d) => {
      if (d.id !== dotId || !d.setup) return d
      const r = change(d.setup, d)
      return { ...d, ...r.dot, setup: r.setup }
    })
  })
}

const roleOf = (job: string) => (/invoice/i.test(job) ? 'Chases unpaid invoices' : job.split(/(?<=[.!?])\s/)[0]!.slice(0, 80))

/** The user's answer to "What should I do?": a suggestion the user picked or the user's own words. */
export function answerJob(dotId: string, job: string): void {
  updateSetup(dotId, (setup) => ({ setup: { ...setup, job } }))
}

/** Connect / Confirm / Keep (yes) or Not now (no). A yes shows up in the side panel at once. */
export function answerCard(dotId: string, cardId: string, answer: Answer): void {
  updateSetup(dotId, (setup, dot) => {
    const card = cardsOf(setup.step, setup).find((c) => c.id === cardId)
    const next = { ...setup, answers: { ...setup.answers, [cardId]: answer } }
    if (!card || answer === 'no') return { setup: next }
    if (card.kind === 'app' && DOT_APPS.some((a) => a.id === card.app)) return { setup: next, dot: { apps: [...dot.apps.filter((a) => a !== card.app), card.app] } }
    if (card.kind === 'trigger') return { setup: next, dot: { triggers: [...dot.triggers.filter((t) => t.id !== card.trigger.id), { ...card.trigger, on: true }] } }
    return { setup: next }
  })
}

/** Change on the schedule card: it proposes the time the user picked instead. */
export function changeSchedule(dotId: string, schedule: string): void {
  updateSetup(dotId, (setup) => ({ setup: { ...setup, schedule } }))
}

/** Change on the AI card: the model the user picked from Helm's picker (then Keep). */
export function changeDotModel(dotId: string, brain: Dot['brain'], model: string, modelLabel: string): void {
  set({ dots: state.dots.map((d) => (d.id === dotId ? { ...d, brain, model, modelLabel } : d)) })
}
