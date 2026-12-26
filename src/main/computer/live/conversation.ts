import { asksNothing, brokeOff, choosing, dictatedWrite, findsForChange, itemStateGoal, joinedParts, reportsRequest, resumeQuestion, unfinished } from './utterance'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { EngineEvent } from '@shared/engine'
import type { VoiceEvent, VoiceLanguage, VoiceOwner } from '@shared/live-voice'
import { isFinal, type ComputerService, type PrivateNext, type PrivateResult, type VoiceJob } from '../service'
import { userFacingComputerText } from '../chat-output'
import { classify, looksLikeCardNumber, REFUSE_CARD, REFUSE_SECURE } from '../safety'
import { couldBeSecret, handsOver, HIDDEN, hidesBefore, isPrivateLine, KEPT_OUT, saysDone, signsInWithIt, talkAround, without, type Around } from '@shared/private-line'
import { browser } from './art'
import { emptyComposer } from './new-chats'
import { actionRecord, callRecord, excerpt, pilotHistory, privateInput, type Memory } from './call-memory'
import { decide, RequestLimit, type ActionDisposition, type FastModel } from './decision'
import { datedRows, rowsIn } from './dated-choices'
import { Jobs, plainReport, speakable, spokenLine, type Job } from './jobs'
import { prefix, retainsTarget, speechWords } from './speech-words'
import { SpeechTargets, type VoiceApps } from './spoken-target'
import { aheadPrompt, SecondHead, type Thinker } from './second-head'
import { clip, LaunchFailure, LiveHalt, USER_INPUT, type LiveState } from './session'
import { LiveReplies } from './replies'
import { LiveTrace } from './timing'
import type { RunInTerminal } from './terminal-run'
import { Desktop, FindViewOnly, MissingMark, WaitForWebFinal, creationCount, identity, parseTool, reversible, searchBox, uninstalledApp, type Tool } from './tools'
import { shared, view } from './view'
import { readTabs, tabContext, tabSnapshot, type TabSnapshot } from './tabs'
import { Ahead } from './ahead'
import { WaitForWindowFinal, windowTool, type WindowRef } from './window-tools'

import { describeWindows } from './window-batch'
import { namesAllWindows, namesNewShellWindow, namesWindowSet, WindowPlanError } from './window-authority'
import { answerRetry, drawsHere, hereRetry, missingCardRetry, overlayRetry, screenOnly, screenRequest, showRetry, upGuide } from './overlay'
import { keptPrivate } from '../held'
import { looseGuide, pictureAgain, pictureAhead, pictureFirst, pictureGuide, pictureLoose, pictureRequest } from './pictures'
import { asksForPhoto, nextPicture, picturePlacementPending, pictureRecipient, pictureToolIssue, pictureWork } from './picture-work'
import { Watch, Watcher, alike, notShown, watchGuide, WATCH_MOST } from './window-watch'
import { FrontView, shownFront } from './front-view'
import { controlWords, RequestSteps } from './request-steps'
import { SEVERAL } from '../eyes/finder'
import type { CallState } from './call-state'
import { changeLine } from '../overlay/handles'

const retries = new Map([['retryOverlay', overlayRetry], ['retryShow', showRetry], ['retryHere', hereRetry],
  ['retryAnswer', answerRetry], ['retryPicture', pictureFirst], ['retryCard', missingCardRetry], ['retryOpen', uninstalledApp]])

// The compact model view sorts controls by priority. Preserve the
// distinction between a page input and the browser's own toolbar.
function webFields(tree: string) {
  let page = -1
  const fields: string[] = []
  for (const row of tree.split('\n')) {
    if (!row.trim()) continue
    const depth = row.length - row.trimStart().length
    if (depth <= page) page = -1
    if (/^\s*e\d+ web(?:area)?\b/i.test(row)) page = depth
    const field = page >= 0 && /^\s*(e\d+) (?:textfield|combobox|searchfield)\b/i.exec(row)
    if (field) fields.push(field[1]!)
  }
  return fields.slice(0, 32)
}

interface Output {
  emit(e: EngineEvent): void
  /** held: fetched now, heard from release on. */
  say(text: string, language: VoiceLanguage, tail?: Promise<string>, held?: boolean): number
  release?(id: number): void
  quiet(id?: number): void
  activity(): void
  changed?(): void
}

interface ChatBridge {
  models?(chatId: string, apps: string[]): FastModel[]
  working(chatId: string): boolean
  cancel(chatId: string): void
  /** Whether the model picked in the chat can take over work. */
  connected?(picked: Pick<VoiceOwner, 'brain' | 'model'>): boolean
  /** A warm session of that model without tools, to think ahead. Undefined while the switch is off. */
  thinker?(chatId: string, picked: Pick<VoiceOwner, 'brain' | 'model'>): Thinker | undefined
}

const NO_MODEL = 'This needs a chat model and none is connected. You can connect one in Settings, under Subscriptions.'
// Once a call. After that the caller knows how it goes.
const passedOn = 'I’ll look into that and tell you.'

// A step on the Mac needs no words: the caller sees it. Only one that keeps
// them waiting gets a short line, never a title, an address or a list.
const SLOW_STEP_MS = 1000
const PROGRESS_MS = 2000
const speaksFor = new Set(['cancel', 'stop', 'retract', 'watch'])
const slowLine = (tool: Tool) => tool.kind === 'open' || tool.kind === 'blank' ? 'Opening ' + tool.app + '.' : 'One moment.'

// Results of a step that ran but did not get there, in Helm's own words.
const shortOf = /\btyped, but|\b(?:could not|nothing (?:typed|searched|changed))\b|^channel ready\./i

// The fast model gave no answer at all. The caller hears why this one takes longer.
const slower = 'My quick side isn’t answering right now, so this one takes a little longer. I’ll tell you when I have it.'

interface WebChoice {
  words: string
  line: string
  browser: string
  stage?: 'prepared' | 'submitted'
  tabs?: TabSnapshot
  last?: boolean
  left?: string
}

// A partial can propose one visible control, never authorize input. Only
// prepare a plain selection or an empty field. The normal desktop path
// still checks the live target and permissions at the final transcript.
function prepareInput(line: string, state: LiveState, apps: VoiceApps) {
  const tool = parseTool(line, apps)
  if (tool?.kind !== 'act' || tool.submit || !state.app || state.front !== state.app || state.closed ||
      /^\s*e\d+ (?:sheet|dialog|popover)\b/im.test(state.tree)) return false
  const a = tool.action
  const id = a.id ?? (a.do === 'type' ? state.focused : undefined)
  if (!id || !/^e\d+$/.test(id)) return false
  const row = state.tree.split('\n').find(r => r.trimStart().startsWith(id + ' '))?.trim()
  if (!row) return false
  if (a.do === 'type') {
    if (!a.text || /[\r\n]/.test(a.text) || !/^e\d+ (?:textarea|textfield|searchfield|combobox)\b/i.test(row) ||
        / = (?!""(?: |$))/.test(row)) return false
  } else if (a.do !== 'click' || !/^e\d+ (?:button|row|link|cell|tab) "(.+)"/i.test(row)) return false
  const label = row.split('"')[1]
  if (classify(a, { app: { name: state.app, bundleId: '' }, target: { label, value: row } })) return false
  return { line, state, literal: a.do === 'type' ? a.text : undefined }
}

// The user pauses inside a sentence. Scribe ends it after 600 ms of silence and its
// commit arrives up to 1.1 s after the user's last sound, so a pause up to this long
// is still the same breath.
const SAME_BREATH = 1500
const UNHEARD = '[not spoken]'
// The one line about passwords holds this long. Then a new sign-in hears it again.
const TOLD_MS = 180_000

class Turn implements Memory {
  words = ''
  truncated = false
  // Voice direction, independent of the words, target or kind of work.
  readonly phrasing = {
    length: 4 + Math.floor(Math.random() * 4),
    tone: ['friendly', 'relaxed', 'warm', 'direct', 'upbeat'][Math.floor(Math.random() * 5)]
  }
  actions: string[] = []
  did: string[] = []
  readonly results: string[] = []
  said: string[] = []
  result?: string
  // Cancelled background work, once per request.
  dropped?: boolean
  // Given the fields, the rules and the open windows before the first watch.
  shown?: boolean
  // Told once that nothing can follow the end of a watch by itself.
  promised?: boolean
  // Said once, also when the windows of a set are asked for one by one.
  toldWatch?: boolean
  /** No window shows what the user asked about, and she was told so. */
  doubted = false
  /** Her silence was looked at again, as work the user could mean is under way. */
  reviewedSilence = false
  /** A watch was set up and nothing else was tried since. */
  standing?: boolean
  final = false
  lastPartial?: number
  scheduled?: ReturnType<typeof setTimeout>
  request?: AbortController
  /** What the turn had to show when that request began. */
  shownBefore = 0
  get progress() {
    return this.steps.length + this.said.length + Number(!!this.ready) + Number(!!this.pending) + Number(!!this.deferredInput || !!this.deferredWeb)
  }
  ahead?: Ahead
  dropAhead() {
    this.ahead?.cancel()
    this.ahead = undefined
  }
  cancelRequest(reason: 1 | 2) {
    this.request?.abort(reason)
    this.request = undefined
    this.completion = this.continuation = undefined
  }
  // Compare only the latest rendering and the one being decided.
  tokens: string[] = []
  /** The user broke off in the middle. Nothing is done or said, and the user's next words go on from here. */
  open = false
  snapshot = ''
  sent: string[] = []
  /** Several windows were asked for. Their one report comes at the end. */
  batch = false

  matches(words: string | undefined) {
    if (words === undefined) return false
    if (this.words === words) return true
    const tokens = words === this.snapshot ? this.sent : speechWords(words)
    return tokens.length > 0 && tokens.length === this.tokens.length && prefix(tokens, this.tokens)
  }
  completion?: Promise<boolean>
  continuation?: Promise<boolean>
  requestedAt = 0
  batchStart?: number
  retryAt = 0
  errors = 0
  generation = 0
  observed?: Desktop
  /** The window in front, if the first step uses a row of it. */
  saw?: LiveState
  deferredInput?: { words: string; line: string; state: LiveState; literal?: string; left?: string; disposition?: ActionDisposition }
  deferredWeb?: WebChoice
  /** What the model wanted to look for before the user's last words. A hint for the next request, never a step. */
  began?: { words: string; line: string }
  pendingWeb?: WebChoice
  tabs?: TabSnapshot
  steps: string[] = []
  picturesBefore?: string[]
  pictureRecipientChecked = false
  pictureSourceApp?: string
  outcomes: string[] = []
  /** What started commands are called in this request, and in the ones after it. */
  started?: { now: string; later: string }
  // The last step went through. Confirmed means Helm also read back where it landed.
  ran = false
  confirmed = false
  /** It was a click. That is seldom the end of a request, and nothing loads that could look empty. */
  clicked = false
  /** Accepted click. Keep its old view and the request words used by earlier presses. */
  checkedClick?: { before: string; done: boolean; dated?: true; chooser?: true; followThrough?: true; oldControl?: true; spokenNext?: string }
  clickWords = new Set<string>()
  requestSteps?: RequestSteps
  /** What that click brought was looked at once more before giving the request away. */
  rechecked = false
  /** What the model said the previous action would leave for the next step. */
  stillToDo?: string
  resultDue?: 'reading' | 'search-input' | 'search' | 'writing'
  writtenText?: string
  search?: string
  siteSearch?: { app: string; query: string; host?: string }
  /** It read the screen since: what it found is not something the caller saw. */
  looked = false
  /** The caller heard something, saw a step happen, or a watch stands that the user is told about. */
  get answered() { return !this.resultDue && (!!this.said.length || this.ran && !this.looked || !!this.standing) }
  slow?: ReturnType<typeof setTimeout>
  desktop?: Promise<Desktop>
  released?: Promise<void>
  close?: () => void
  running?: Promise<void>
  blocked = false
  // Stopped for a reason the chat's model could not change either.
  kept = false
  windowFailed = false
  windowPlanErrors = 0
  windowQuestion?: { text: string; approval: boolean }
  previousLayout?: string[]
  private = false
  /** What was said just before these words, for judging a password. */
  around?: Around
  handoff = false
  earlyReply?: string
  // An answer to the words so far. It is only said once the user is done.
  ready?: { line: string; id?: number; tail?: Promise<string> }
  // What the user said before these words, as part of the same utterance.
  lead = ''
  /** The user's request before this one, if it still lacks something. */
  completes?: string
  clarification?: { request: string; completed: string[] }
  typedAfter = false
  /** She asked the user for a missing part. */
  /** The user was about to be asked where. This app, in front of the user, is where. */
  here?: string
  asked = false
  heard = false
  unheard = false
  // Something was sent, typed or stopped. New words cannot reopen it.
  closed = false
  aside?: string
  holdUntilFinal?: 'risk' | 'project'
  desktopProject?: string
  holdRechecked = false
  seen = new Set<string>()
  pending?: string
  pendingWords?: string
  opening?: string
  constructor(readonly trace: LiveTrace, readonly number: number) {}

  /** The picked model, started once the fast one could not go on. */
  second?: SecondHead
  /** The fast model passed. The steps come from the second head now. */
  led = false
  /** The second head needs the state as it is now. */
  stale = false
  /** What the last request to the fast model said, for both heads to go by. */
  state = ''

  get afterRead() {
    return !!this.observed?.state?.tree && this.steps.at(-1)?.split(' ')[0] === 'read'
  }
}

// A card is a security boundary. Only an unambiguous, final answer to the
// very card audible when this utterance began may grant or refuse access.
export function spokenAnswer(text: string) {
  if (/^(?:yes|yeah|yep|yup|ok(?:ay)?|sure|do it|go ahead|send it|please do|áno)(?:[, ]+please)?[.! ,]*$/iu.test(text)) return true
  if (/^(?:no|nope|don['’]?t|do not|cancel|stop|nie)(?:[, ]+thanks)?[.! ,]*$/iu.test(text)) return false
}

// Not a failure: what the model has to know before it calls watch again.
class Guide extends Error {}

export class Conversation {
  private turn?: Turn
  private last?: Turn
  private gap?: number
  // "So" or "um" on its own. It opens no turn and leads into the next words.
  private begun = ''
  private shown?: { id: number; messageId: string; gone?: boolean }
  private serial = 0
  private readonly active = new Set<Turn>()
  private owner?: Turn
  private inputFree = Promise.resolve()
  private readonly replies = new LiveReplies()
  private hearing = false
  private discard = false
  private disposed = false
  private eligible?: string
  private card?: { id: string; title: string; audio?: number; ready: boolean; turn?: Turn }
  private readonly waitingCards: NonNullable<Conversation['card']>[] = []
  private plan = false
  private picked: Pick<VoiceOwner, 'brain' | 'model'> = {}
  private modelTurn = false
  private muted = false
  /** The caller knows that passed-on work comes back by itself. */
  private passedOn = false
  private thinker?: { key: string; head?: Thinker }
  // A report waits for a pause: nobody speaking, no card and no request.
  private quietSince = 0
  private pause?: ReturnType<typeof setTimeout>
  private writing?: AbortController
  private telling?: { job: Job; id: number }
  private readonly bubbles = new Map<string, LiveTrace>()
  private readonly limit = new RequestLimit()
  private readonly models: FastModel[]
  private readonly recent: Memory[] = []
  private readonly notices = new Set<string>()
  private readonly opened: { turn: number; app: string }[] = []
  private history: ReturnType<typeof pilotHistory> = []
  private connected = false
  private lastTyped?: string
  private readonly lastWindows: WindowRef[]
  private overview?: Awaited<ReturnType<ComputerService['voiceOverview']>>
  // Only retain tab labels from permission-checked observations.
  private tabs?: TabSnapshot
  private refreshing?: Promise<void>
  private frontRevision = 0
  /** The window in front asks for a password or a code. */
  private signIn = false
  private seenFront = ''
  /** When the caller was told that passwords stay out of the chat. */
  private told = 0
  private obstacle = ''
  private speechStart?: number
  private readonly off: () => void
  private readonly watcher: Watcher
  private readonly front: FrontView
  private readonly speechTargets: SpeechTargets

  constructor(private readonly service: ComputerService, readonly chatId: string,
    readonly access: VoiceJob['access'], private readonly out: Output, private readonly apps: VoiceApps,
    private readonly chat?: ChatBridge, private readonly jobs = new Jobs(chatId)) {
    this.speechTargets = new SpeechTargets(apps)
    this.models = chat?.models?.(chatId, apps.names) ?? []
    this.modelTurn = !!jobs.running.length || !!chat?.working(chatId)
    this.lastWindows = service.windowGroup(chatId)
    // A reconnected call picks up the work it handed over before.
    this.serial = Math.max(0, ...jobs.list.map(j => j.number))
    for (const job of jobs.list) job.after = this.serial
    if (jobs.running.length) service.voiceModel(chatId, this)
    else if (this.modelTurn) jobs.typed = true
    const stopInput = service.onUserInput(input => {
      if (input.chatId === chatId) this.takeover()
    })
    const stopApprovals = service.speakApprovals(this)
    this.off = () => { stopInput(); stopApprovals() }
    const host = service.watchHost()
    this.watcher = new Watcher(host, () => jobs.watches.map(j => j.watch!),
      () => !this.hearing && !this.active.size && !this.card, (watch, outcome) => {
        const job = jobs.watches.find(j => j.watch === watch)
        if (!job) return
        jobs.ended(job, outcome)
        job.after = this.heardTurns
        job.trace.mark('job_ended')
        this.out.activity()
        this.settle()
      })
    this.follow = async (turn, tool, app) => {
      const work = [...jobs.waiting, ...jobs.running, ...jobs.terminals].filter(j => j.number !== turn.number || j.terminal)
      const own = work.map(j => excerpt(j.words, 80))
      if (!turn.shown) {
        turn.shown = true
        throw new Guide(watchGuide(await host.windows(app, this.lastWindows).catch(() => undefined), own))
      }
      // Window text only ever becomes a spoken line. Nothing starts from it.
      // Words about her own work mean that work, unless the user named a window.
      const named = !!tool.app && turn.words.toLowerCase().includes(tool.app.toLowerCase()) || /^\d/.test(tool.window)
      const namedJob = work.some(j => alike(turn.words, j.words))
      const about = namedJob || work.some(j => alike(tool.name, j.words))
      let mine = !!work.length && (!!tool.own || !named && about)
      const unsure = !!work.length && (named ? about : alike(tool.name, turn.words))
      const found = tool.own && mine ? [] : await host.find(tool.app ?? app, tool.window, this.lastWindows, tool.name, !!tool.app)
        .catch(error => { if (mine || unsure) return []; throw error })
      if (!this.active.has(turn)) return
      const subject = namedJob ? turn.words : tool.name || turn.words
      const shown = found.some(({ window, look }) => alike(subject, [window.title, look.title, ...look.lines].join(' ')))
      if (mine && shown) mine = false
      else if (!mine && !shown && unsure && !turn.doubted) {
        turn.doubted = true
        throw new Guide(notShown(own))
      }
      if (mine || found.length && found.every(({ window }) => jobs.terminals.some(j =>
        j.terminal!.app === window.app && j.terminal!.id === window.id))) {
        // It reports by itself. Her sentence is all this needs.
        turn.standing = turn.toldWatch = true
        turn.stillToDo = undefined
        turn.result = 'Agreed: that is your own work and reports by itself. Nothing to set up. Do not use watch again. If nothing else was asked, done.'
        if (tool.then) this.watchLater(turn, tool.then)
        return
      }
      // Asked twice about one window, it is still one watch.
      const fresh = found.filter(({ window }) => !jobs.watches.some(j => j.watch!.window.pid === window.pid && j.watch!.window.id === window.id))
      if (jobs.watches.length + fresh.length > WATCH_MOST) throw Error('I can watch ' + WATCH_MOST + ' windows at most.')
      for (const { window, look, place } of fresh) {
        const number = this.jobNumber(turn)
        jobs.follow(turn.trace.id + '-watch-' + number, number, turn.words, turn.trace, new Watch(window, look, place ? 'window ' + place : tool.name))
      }
      turn.standing = true
      turn.stillToDo = undefined
      const what = (found.length > 1 ? found.length + ' windows' : tool.name || 'that window') + ' in ' + [...new Set(found.map(f => f.window.app))].join(' and ')
      turn.did.push('Watching ' + what)
      const set = 'Now watching ' + what + '. The caller is told when it ends. Do not check on it or confirm again.'
      // The second half is for this request. Remembered, it could set off another.
      turn.outcomes.push(set.slice(0, 160))
      turn.result = set + ' If they also asked about another window, use watch for that one too. Otherwise done.'
      this.watcher.wake()
      if (tool.then) this.watchLater(turn, tool.then)
      // A set of windows reported itself, without a word about this.
      if (turn.batch && !turn.promised && !turn.toldWatch) this.speak(turn, 'I’ll tell you when ' + (found.length > 1 ? 'they’re' : 'it’s') + ' done.')
      turn.toldWatch = true
    }
    service.eyes?.open()
    const window = service.frontHost(chatId)
    this.front = new FrontView(async () => {
      this.refresh()
      await this.refreshing
      return window.read(this.overview?.front)
    }, () => window.free() && !this.card)
    this.refresh()
    void this.front.look()
    this.settle()
    this.watcher.wake()
  }

  private watchLater(turn: Turn, action: string) {
    if (turn.promised) return
    turn.promised = true
    turn.result += ' The watch never runs a later action. Leave ' + JSON.stringify(action) +
      ' for the caller to ask for when the report arrives.'
    this.speak(turn, 'I’ll tell you when it’s done. You can ask for the next step then.')
  }

  private readonly follow: (turn: Turn, tool: { app?: string; window: string; name: string; then?: string; own?: boolean }, app: string) => Promise<void>

  get watching() { return !!this.jobs.watches.length }
  get trace() { return this.jobs.running.at(-1)?.trace }
  get driving() { return !!this.active.size || !!this.jobs.waiting.length || !!this.jobs.running.length }
  get busy() { return this.driving || this.modelTurn }
  get listening() { return this.hearing || !!this.card }

  private refresh() {
    if (this.refreshing || this.disposed || this.service.fill.waiting(this.chatId)) return
    const revision = this.frontRevision
    this.refreshing = this.service.voiceOverview().catch(() => undefined)
      .then(info => {
        if (revision !== this.frontRevision) return
        this.overview = info
        // One look when another window or page came to the front, never per word.
        const front = JSON.stringify([info?.front, info?.windows])
        if (front === this.seenFront) return
        this.seenFront = front
        void this.lookForSignIn(1000)
      })
      .finally(() => { this.refreshing = undefined })
  }

  /** `age`: how old a look at the window may be. A typed line always gets its own. */
  private async lookForSignIn(age = 0) {
    if (age) await this.front.look(age)
    const seen = age ? this.front.current : undefined
    return this.signIn = seen ? !!(seen.signIn || seen.private) : await this.service.signInField(this.chatId).catch(() => false)
  }

  private around(): Around {
    const before = [...this.history, ...this.recent]
    const last = this.last && this.active.has(this.last) ? this.last : undefined
    const reply = last ? last.said.at(-1) : this.recent.length ? this.recent.at(-1)!.said.at(-1) : this.history.at(-1)?.reply
    return { talk: talkAround([...before.map(m => m.words), ...last ? [last.words] : []], reply), call: true, asked: /\?\s*$/.test(reply ?? '') }
  }

  private secretLine(text: string, around: Around) {
    const name = text.replace(/[.!, ]+$/, '').toLowerCase()
    return !this.apps.names.some(app => app.toLowerCase() === name) && isPrivateLine(text, around)
  }

  /** A typed message, before the chat shows it or any model gets it. */
  async typed(text: string): Promise<'hide' | 'say' | undefined> {
    if (this.disposed) return
    const around = this.around()
    let secret = this.secretLine(text, around)
    if (!secret && couldBeSecret(text))
      secret = this.secretLine(text, { ...around, field: await Promise.race([this.lookForSignIn(), new Promise<boolean>(r => setTimeout(r, 600, this.signIn))]) })
    const given = !secret && this.given(text, around)
    if (!secret && !given) {
      if (saysDone(text)) this.told = 0
      return
    }
    // The user's bubble first, then the answer to it.
    setTimeout(() => void this.noPasswords(), 30)
    return secret ? 'hide' : 'say'
  }

  private given(text: string, { talk }: Around) {
    this.cover(text)
    return handsOver(text) || !!talk && signsInWithIt(text)
  }

  // "That's my password": the bare word before it was one, also in what she said about it.
  private cover(now: string) {
    const last = this.recent.at(-1) ?? this.history.at(-1)
    if (!last || !hidesBefore(last.words, now)) return
    const word = last.words
    for (const m of this.recent) {
      m.words = without(m.words, word)
      m.actions = m.actions.map(line => without(line, word))
      m.steps = m.steps?.map(line => without(line, word))
      if (m.window) m.window = without(m.window, word)
      if (m.result) m.result = without(m.result, word)
      if (m.lastSeen) m.lastSeen = without(m.lastSeen, word)
      m.said = m.said.map(line => without(line, word))
    }
    for (const m of this.history) {
      m.words = without(m.words, word)
      if (m.reply) m.reply = without(m.reply, word)
    }
    for (const job of this.jobs.list) job.words = without(job.words, word)
  }

  // The user gave a password away, or asks to use one. Helm signs in by itself instead: with the saved
  // login, or through its own box. The words never come along.
  private async noPasswords(turn?: Turn) {
    // The box is open already: it waits for exactly this.
    if (this.plan || this.service.signingIn(this.chatId)) return turn && this.finish(turn)
    // Kept out of the chat, so say so once. After that only what Helm does.
    const line = Date.now() - this.told < TOLD_MS ? '' : KEPT_OUT
    this.told = Date.now()
    await this.signInAlone(turn, line)
  }

  private signInAlone(turn = this.ownTurn(), before = '', model = false) {
    return this.privateFill(turn, () => this.service.signIn(this.chatId, this.job(turn), model), before)
  }

  /** A turn of Helm's own, for what comes after the owner's sentence: no words, nothing in the memory. */
  private ownTurn() {
    const trace = new LiveTrace(randomUUID(), 'unknown', line => this.service.logPhase(line))
    const turn = new Turn(trace, ++this.serial)
    turn.final = turn.private = true
    this.active.add(turn)
    return turn
  }

  context(owner: VoiceOwner) {
    if (owner.plan && !this.plan) this.stop()
    this.plan = !!owner.plan
    this.picked = { brain: owner.brain, model: owner.model }
    this.warmThinker()
    if (Array.isArray(owner.history)) {
      // The chat also renders this call's own bubbles. Keep the richer
      // in-call records once, even during preview and after a Stop.
      const ids = new Set([...this.active].map(t => t.trace.id))
      // A typed interjection belongs after preceding speech. Fold that
      // speech into the ordered transcript before retaining newer call turns.
      const latestTyped = owner.history.findLastIndex(m => typeof m !== 'string' && m && !m.spoken)
      if (latestTyped > 0) {
        const before = new Set(owner.history.slice(0, latestTyped).map(m => typeof m !== 'string' && m?.id))
        const typed = owner.history[latestTyped]
        const id = typeof typed === 'object' ? typed?.id : undefined
        if (id && id !== this.lastTyped && this.last && before.has(this.last.trace.id)) this.last.typedAfter = true
        this.lastTyped = id
        this.recent.splice(0, this.recent.findLastIndex(m => m.id && before.has(m.id)) + 1)
      }
      for (const m of this.recent) if (m.id) ids.add(m.id)
      this.history = pilotHistory(owner.history, this.service, ids)
    }
    // VoiceCall supplies the owner once on connection and again on context changes.
    if (!this.connected && !this.disposed) {
      this.connected = true
      void this.models[0]?.warm?.({ ...this.memory(this.recent), eyes: this.service.eyes?.up })
    }
  }

  bubble(id: string) {
    this.bubbles.get(id)?.mark('heard_to_bubble_ms')
    this.bubbles.delete(id)
  }

  owns(id: string) { return this.jobs.owns(id) }

  modelStarted(id?: string) {
    if (!id && !this.modelTurn) this.jobs.typed = true
    this.modelTurn = true
    if (id) {
      this.jobs.start(id)
      this.service.voiceModel(this.chatId, this)
    }
    this.out.changed?.()
  }

  modelFailed(id: string, removed = false) {
    const waiting = this.jobs.waiting.find(j => j.id === id)
    if (waiting && removed) this.jobs.cancel(waiting)
    else if (this.jobs.fail(id, 'The chat couldn’t start it.')) {
      waiting!.after = this.heardTurns
      this.message('The chat couldn’t start that task.')
      this.settle()
    } else if (!removed && this.jobs.running.some(j => j.id === id))
      this.modelEvent({ type: 'turn-done', chatId: this.chatId, reason: 'error' })
    this.out.changed?.()
  }

  // Only the chat's own model sends these. Its words can end up in a
  // spoken line, and never in a decision of their own.
  modelEvent(e: EngineEvent) {
    if (this.disposed || e.chatId !== this.chatId || !this.modelTurn) return
    for (const job of this.jobs.event(e)) {
      job.after = this.heardTurns
      job.trace.mark('job_ended')
    }
    if (e.type === 'turn-done') {
      this.service.voiceModel(this.chatId, undefined)
      this.modelTurn = false
      this.out.activity()
      this.out.changed?.()
      this.settle()
    }
  }

  // The model names a job by its number, so two from one request differ.
  private jobNumber(turn: Turn) { return this.jobs.list.some(j => j.number === turn.number) ? ++this.serial : turn.number }
  private get heardTurns() { return this.active.size ? Math.min(...[...this.active].map(t => t.number)) - 1 : this.serial }

  private get paused() {
    return !this.disposed && !this.hearing && !this.muted && !this.card && !this.active.size &&
      !this.telling && !this.replies.busy && !this.service.fill.waiting(this.chatId)
  }

  // Everything that ends speech or a request comes through here, so a report
  // kept for later is said at the next pause without polling for one.
  private settle() {
    clearTimeout(this.pause)
    if (!this.paused || this.writing || !this.jobs.untold.length) return
    this.pause = setTimeout(() => void this.report(), Math.max(0, this.quietSince + 700 - Date.now()))
  }

  private async report() {
    const job = this.jobs.untold[0]
    if (!job || !this.paused || this.writing) return
    // Anything said since can have covered the result already.
    const since = this.recent.filter(m => m.number > (job.after ?? this.serial) && m.words)
    if (job.line === undefined || job.basis !== since.length) {
      const request = this.writing = new AbortController()
      const line = await this.write(job, since, request.signal)
      this.writing = undefined
      // The user started talking. Write it again at the next pause.
      if (request.signal.aborted) return this.settle()
      job.line = line
      job.basis = since.length
      if (!line) {
        job.told = ''
        return this.settle()
      }
      if (!this.paused) return this.settle()
    }
    job.tries++
    job.trace.mark('report_spoken')
    const id = this.out.say(job.line, 'en')
    this.telling = { job, id }
  }

  private async write(job: Job, since: Memory[], signal: AbortSignal) {
    if (job.terminal) return job.result ?? ''
    const mask = (text: string) => this.service.fill.mask(text)
    const view = this.jobs.view(mask).find(j => j.id === String(job.number))
    const others = this.jobs.list.filter(j => j !== job && j.state !== 'cancelled').slice(-4)
    const model = this.models[0]
    let release: (() => void) | undefined
    try {
      // How a watch gave up is known. There is nothing to put into words.
      if (!model?.report || job.state === 'stopped') throw Error()
      release = await this.limit.acquire(signal)
      job.trace.mark('report_request')
      const result = job.result && mask(job.result)
      const shown = (line: string) => privateInput(line) ? '[Private]' : mask(line)
      const evidence = job.watch ? {
        running: view?.watching, outcome: job.outcome!.said ? job.state : 'unclear',
        onScreen: job.outcome!.lines.map(shown), shows: job.outcome!.shows && shown(job.outcome!.shows)
      } : { outcome: job.state, result, filesChanged: job.files, reason: job.reason && mask(job.reason) }
      const line = spokenLine(await model.report(JSON.stringify({
        request: view?.request ?? job.words, ...evidence, otherRequests: others.length ? others.map(j => excerpt(j.words, 160)) : undefined,
        heardSoFar: job.heard || undefined,
        since: since.length ? since.slice(-4).map(m => ({ caller: excerpt(m.words), live: m.said.filter(line => line !== UNHEARD).join(' ') })) : undefined
      }), signal))
      // Silence can refer only to a later exchange. With no such exchange,
      // an empty response is a failed summary, so read the short fallback.
      if ((line || since.length) && speakable(line, mask)) return line
    } catch { /* The chat's own words are the next best thing. */ } finally { release?.() }
    const plain = plainReport(job)
    return speakable(plain, mask) ? plain : 'One of your background jobs ended. I left the answer in the chat, because it has private details.'
  }

  // Cut off. Keep it for the next pause, unless nearly all of it was heard.
  private cut(heard?: string) {
    const job = this.telling?.job
    this.telling = undefined
    if (!job) return
    const words = (text: string) => text.split(/\s+/).filter(Boolean).length
    if (heard && words(heard) >= words(job.line!) - 2) job.told = job.line
    else if (job.tries >= 3) job.told = ''
    else {
      job.heard = heard
      job.line = undefined
    }
  }

  private cancelJob(job: Job, turn: Turn) {
    if (job.watch) return this.jobs.cancel(job)
    const alone = this.jobs.running.length === 1 && !this.jobs.typed
    if (job.state === 'waiting') this.out.emit({ type: 'live-discard', chatId: this.chatId, ids: [job.id] })
    else if (alone) this.chat?.cancel(this.chatId)
    else {
      // The same chat turn is also doing something else. Tell it to drop
      // only this one, in the caller's own words.
      const id = turn.trace.id + '-drop-' + job.number
      this.jobs.note(id)
      this.out.emit({ type: 'live-speech', chatId: this.chatId, id, text: turn.words,
        turn: { completed: [], followup: true, plan: this.plan, background: true, drop: job.words } })
    }
    this.jobs.cancel(job)
  }

  private cancelJobs(includeTyped = false) {
    const waiting = this.jobs.waiting.map(j => j.id)
    if (waiting.length) this.out.emit({ type: 'live-discard', chatId: this.chatId, ids: waiting })
    if (this.jobs.running.length || (includeTyped && this.chat?.working(this.chatId))) this.chat?.cancel(this.chatId)
    for (const job of this.jobs.open) this.jobs.cancel(job)
    this.jobs.leave()
  }

  // The fast model got stuck. A watch that stands by then is all there was to
  // do: passed on, the same words would come back as a job of their own.
  private stuck(turn: Turn, reason?: string) {
    if (!turn.standing) return this.handoff(turn, reason)
    if (!turn.said.length) this.speak(turn, 'I’ll tell you when it’s done.')
  }

  // The fast model is the hands. Whatever needs a head, and whatever it can't
  // finish, goes to the model picked in the chat within the same turn.
  private handoff(turn: Turn, reason?: string, direct = false) {
    if (!turn.final || turn.handoff || !this.active.has(turn) || turn.private) return
    // Keep an unresolved window approval on this call. The chat model does
    // not share the verified destinations or the ledger of dispatched jobs.
    if (turn.windowQuestion || turn.observed?.terminalBatchStarted || turn.observed?.keyboardChoiceStarted) {
      turn.kept = turn.blocked = true
      if (!turn.asked) {
        const status = turn.observed?.keyboardChoiceStarted ? turn.result : undefined
        this.speak(turn, turn.windowQuestion?.text ?? status ?? 'Which remaining terminal command should I run?', true)
        turn.asked = true
      }
      return
    }
    // The user broke off. That is no job for anyone: the user's next words finish it.
    if (!turn.steps.length && !turn.said.length && brokeOff(turn.words)) {
      turn.trace.mark('broke_off')
      turn.open = true
      return
    }
    if (!direct && !turn.kept && !turn.led && this.thinker?.head) {
      // The fast model could not do it. Only now the picked one starts, with the window in front in view.
      turn.led = turn.stale = true
      turn.blocked = false
      this.wake(turn)
      return
    }
    turn.second?.close()
    turn.second = undefined
    turn.led = false
    if (this.jobs.waiting.length >= 8) {
      turn.blocked = turn.kept = true
      turn.result = 'Chat has too many pending tasks.'
      return
    }
    if (this.chat?.connected?.(this.picked) === false) {
      turn.trace.mark('handover_unavailable')
      turn.kept = turn.blocked = true
      this.speak(turn, NO_MODEL)
      return
    }
    const id = turn.trace.id
    const state = turn.observed?.state
    const app = state?.app ?? this.overview?.front
    turn.handoff = true
    turn.did.push('Handed off to chat')
    turn.trace.mark('handover')
    turn.trace.brain = this.picked.model ?? this.picked.brain ?? 'unknown'
    const followup = this.modelTurn || !!this.jobs.waiting.length || !!this.chat?.working(this.chatId)
    const resume = resumeQuestion(turn.clarification?.request, turn.words)
    this.jobs.add(id, this.jobNumber(turn), turn.words, turn.trace)
    // Only the owner's actual words go to the selected chat. A model
    // cannot inject a delegated prompt via tool arguments or a web page.
    this.out.emit({ type: 'live-speech', chatId: this.chatId, id, text: turn.words,
      turn: { completed: resume ? [...turn.clarification?.completed ?? [], ...turn.actions] : turn.actions,
        followup, plan: this.plan, background: true,
        ...direct && { desktop: true },
        ...resume && { resume: this.service.fill.mask(resume) },
        ...reason && { reason: this.service.fill.mask(reason).slice(0, 400) },
        ...app && { view: { app, text: state?.tree ? this.service.fill.mask(clip(view(shared(state)), direct ? 1000 : 4000)) : '' } } } })
  }

  private warmThinker() {
    const key = this.picked.brain + ':' + this.picked.model
    if (this.thinker?.key !== key) {
      void this.thinker?.head?.close()
      this.thinker = { key, head: this.chat?.thinker?.(this.chatId, this.picked) }
    }
  }

  // One session per request. The next one is opened once this request is over.
  // It only writes steps: this call's one queue decides whether, when and how any of them runs.
  private wake(turn: Turn) {
    turn.second = new SecondHead(this.thinker!.head!)
    this.thinker = undefined
    turn.trace.mark('second_start')
  }

  private askSecond(turn: Turn) {
    turn.stale = false
    const state = turn.observed?.state
    const allowed = state && shared(state)
    const safeWindow = allowed && allowed !== state ? view(allowed) : undefined
    turn.second!.ask(this.service.fill.mask(aheadPrompt(turn.state, this.apps.names, safeWindow)))
  }

  private async idea(turn: Turn, signal: AbortSignal) {
    if (turn.stale) this.askSecond(turn)
    const slow = setTimeout(() => {
      if (!turn.said.length && !this.card) this.speak(turn, 'One moment.')
    }, PROGRESS_MS)
    try {
      return await turn.second!.next(signal, turn.observed?.state?.tree, async () => {
        await sleep(400, undefined, { signal })
        await this.look(turn, signal, true)
        return turn.observed?.state?.tree
      })
    } finally { clearTimeout(slow) }
  }

  modelCard(id: string, title: string, turn?: Turn) {
    if (this.disposed || this.card?.id === id || this.waitingCards.some(card => card.id === id)) return
    const card = { id, title, ready: false, turn }
    if (this.card) {
      this.waitingCards.push(card)
      return
    }
    this.card = card
    this.ask()
  }

  private ask() {
    const card = this.card
    if (!card || card.audio !== undefined || this.hearing || this.muted || this.disposed) return
    const text = card.title.replace(/\?$/, '')
    card.audio = this.out.say('Should I ' + text.slice(0, 136) + '?', 'en')
  }

  answered(id: string, allow: boolean) {
    const card = this.card
    if (card?.id !== id) {
      const waiting = this.waitingCards.findIndex(card => card.id === id)
      if (waiting >= 0) this.waitingCards.splice(waiting, 1)
      return
    }
    this.card = this.waitingCards.shift()
    this.eligible = undefined
    this.out.quiet()
    if (!allow && card.turn) card.turn.blocked = card.turn.kept = true
    this.ask()
    this.flushSpeech()
    this.settle()
  }

  private message(text: string, messageId: string = randomUUID()) {
    this.out.emit({ type: 'message-done', chatId: this.chatId, messageId, text })
  }

  // Keep a service error separate from model speech and say it once per call.
  private notice(turn: Turn, status: number) {
    const line = status === 401 || status === 403 ? 'The service rejected the access key.'
      : status === 429 || status >= 500 ? 'The service is busy right now.'
      : status === 0 ? 'I can’t reach the service over the internet.'
      : status === 408 ? 'The service took too long to reply.'
      : 'I couldn’t process that request.'
    if (this.notices.has(line) || !this.active.has(turn)) return
    this.notices.add(line)
    this.replies.offer(turn, line)
    this.flushSpeech()
  }

  private speak(turn: Turn, line: string, starting = false, tail?: Promise<string>, early = false) {
    line = userFacingComputerText(line)
    if (!this.active.has(turn) || !line || (!starting && !turn.final) || turn.said.includes(line)) return
    if (looksLikeCardNumber(line) || this.service.fill.mask(line) !== line) return
    const rest = tail?.then(rest => {
      if (!rest) return ''
      const full = line + ' ' + rest
      return looksLikeCardNumber(full) || this.service.fill.mask(full) !== full ? '' : userFacingComputerText(rest)
    })
    turn.ready = undefined
    if (early) {
      turn.ready = { line, tail: rest }
      this.replies.offer(turn, line, rest, true)
    } else {
      turn.said.push(line)
      this.replies.offer(turn, line, rest)
    }
    this.flushSpeech()
  }

  // The user is done and the prepared answer still fits. Now it is said.
  private confirm(turn: Turn) {
    const ready = turn.ready
    turn.ready = undefined
    if (ready?.id === undefined) return
    turn.said.push(ready.line)
    this.replies.queued(turn.trace)
    this.show(ready.id, ready.line, ready.tail)
    this.out.release?.(ready.id)
  }

  private unready(turn: Turn) {
    const id = turn.ready?.id
    turn.ready = undefined
    if (id !== undefined) this.out.quiet(id)
  }

  // Only a step that keeps the caller waiting is worth a word.
  private noteSlow(turn: Turn, tool: Tool, line: string) {
    clearTimeout(turn.slow)
    turn.slow = setTimeout(() => {
      if (!this.active.has(turn) || turn.pending !== line || turn.said.length) return
      if (turn.final && !this.card) this.speak(turn, slowLine(tool), true)
      else this.noteSlow(turn, tool, line)
    }, tool.kind === 'open' || tool.kind === 'blank' ? SLOW_STEP_MS : PROGRESS_MS)
  }

  private show(id: number, line: string, tail?: Promise<string>) {
    const shown: NonNullable<typeof this.shown> = this.shown = { id, messageId: randomUUID() }
    if (!tail) return this.message(line, shown.messageId)
    this.out.emit({ type: 'text-delta', chatId: this.chatId, messageId: shown.messageId, text: line })
    void tail.then(rest => { if (!shown.gone) this.message(rest ? line + ' ' + rest : line, shown.messageId) })
  }

  private flushSpeech() {
    if (!this.card) this.replies.flush((line, tail, early) => {
      const ready = early ? [...this.active].find(t => t.ready?.line === line)?.ready : undefined
      const id = early ? this.out.say(line, 'en', tail, true) : this.out.say(line, 'en', tail)
      if (ready) {
        ready.id = id
        ready.tail = tail
      } else this.show(id, line, tail)
      return id
    })
  }

  interruptSpeech(id: number, prefix: string | undefined, retire: boolean) {
    if (this.telling?.id === id) this.cut(prefix)
    const number = this.replies.interrupt(id, prefix, retire)
    // Not a sound of it was heard, and the user went on. It was never said.
    if (prefix === undefined && retire) {
      if (this.last?.number === number) this.last!.unheard = true
      if (this.shown?.id === id) {
        this.shown.gone = true
        this.out.emit({ type: 'live-discard', chatId: this.chatId, ids: [this.shown.messageId] })
      }
    }
    this.service.endReply(this.chatId)
    this.quietSince = Date.now()
    this.settle()
  }

  private silence(turn?: Turn) {
    this.replies.silence(id => this.out.quiet(id), turn?.number)
  }

  private rememberAction(turn: Turn, text: string) {
    if (looksLikeCardNumber(text)) return
    turn.did.push(excerpt(this.service.fill.mask(text), 160))
    if (turn.did.length > 24) turn.did.shift()
  }

  private memory(prior: Memory[], concurrent: Turn[] = []) {
    const safe = (text?: string) => text && !privateInput(text) ? excerpt(this.service.fill.mask(text), 160) : undefined
    const running = concurrent.map(t => ({
      id: String(t.number), words: excerpt(t.words), app: t.opening ?? t.observed?.state?.app,
      doing: safe(t.pending),
      completed: t.results.length ? t.results.slice() : t.did.slice(),
      result: safe(t.result), remaining: safe(t.stillToDo), reply: safe(t.said.at(-1))
    }))
    return callRecord(this.history, prior, running, this.overview?.running)
  }

  /** The state of the call right now, for whichever model asks. */
  live(turn = this.turn ?? this.last): CallState {
    const before = this.recent.filter(m => !turn || m.number < turn.number)
    const done = before.findLast(m => m.app)
    const front = this.front.current
    return {
      words: turn?.words ?? '', final: !!turn?.final, turn: turn?.number ?? 0,
      turns: before.slice(-2).map(({ words, app, actions, result, said }) => ({ words, app, actions: [...actions], result, said: [...said] })),
      ...done && { just: { app: done.app!, ...done.lastSeen && { seen: done.lastSeen } } },
      ...front && { front: { ...front } },
      others: (this.overview?.windows ?? []).filter(([app, title]) => app !== front?.app || title !== front?.title).map(([app, title]) => ({ app: app!, title: title! }))
    }
  }

  private finish(turn: Turn, cancelled = false) {
    if (!this.active.has(turn)) return
    if (turn.ready && !cancelled && turn.final && !turn.steps.length) this.confirm(turn)
    else this.unready(turn)
    this.active.delete(turn)
    // What Helm did is not in the last look yet.
    if (turn.desktop) this.front.forget()
    if (!turn.desktop) void this.front.look(2000)
    if (this.turn === turn) this.turn = undefined
    // What the user stopped stays stopped, however soon the user speaks again.
    if (cancelled) turn.closed = true
    clearTimeout(turn.scheduled)
    clearTimeout(turn.slow)
    turn.second?.close()
    if (!this.disposed) this.warmThinker()
    turn.cancelRequest(1)
    turn.dropAhead()
    if (cancelled) {
      this.silence(turn)
      if (this.owner === turn) this.service.onCancel(this.chatId)
    }
    turn.close?.()
    this.flushSpeech()
    if (!turn.private && turn.words) {
      // Keep evidence from the checked view, never a frame, actionable ID
      // or editable field. The next utterance must re-read before acting.
      const state = turn.observed?.state
      const labels = !cancelled && state?.tree
        ? shared(state).tree.split('\n').flatMap(row => {
          const label = /^\s*[ep]\d+ (?:text|statictext|heading|row|link|cell|web|button) "([^"]+)"/i.exec(row)?.[1]
          return label && !looksLikeCardNumber(label) ? [this.service.fill.mask(label.slice(0, 120))] : []
        }).slice(0, 16).join(' · ').slice(0, 420) : ''
      const last = (turn.outcomes.at(-1) ?? turn.result)?.slice(0, 160)
      const actions = turn.did.length ? turn.did : turn.actions.slice(-4)
      const entry: Memory = {
        id: turn.trace.id, number: turn.number, app: state?.app, words: excerpt(turn.words),
        actions, front: state?.front,
        steps: turn.results.length && turn.results.join('\n') !== actions.join('\n') ? turn.results : undefined,
        said: turn.said, result: cancelled ? 'stopped' : last && last === turn.started?.now ? turn.started.later : last,
        lastSeen: labels || undefined
      }
      this.recent.push(entry)
      // A foreground read cannot start while this turn owns the helper.
      // Refresh as soon as it releases, without delaying the next decision.
      if (turn.desktop && !cancelled) void turn.released?.then(async () => {
        if (this.disposed || this.recent.at(-1) !== entry) return
        await this.front.look()
        const seen = this.front.current
        if (seen?.title && !seen.private && seen.app === entry.app && !privateInput(seen.title))
          entry.window = excerpt(this.service.fill.mask(seen.title), 100)
      })
      this.recent.sort((a,b) => a.number - b.number)
      if (this.recent.length > 64) this.recent.shift()
      if (this.connected && turn.final && !cancelled && !this.active.size && !this.disposed)
        void this.models[0]?.warm?.({ ...this.memory(this.recent), eyes: this.service.eyes?.up })
    }
    if (!this.active.size && !turn.handoff && !this.modelTurn && !this.jobs.waiting.length && (turn.final || turn.desktop))
      this.out.emit({ type: 'turn-done', chatId: this.chatId, reason: cancelled ? 'cancelled' : 'complete' })
    this.out.changed?.()
    this.settle()
  }

  private cancelTurns() {
    this.silence()
    for (const turn of this.active) this.finish(turn, true)
    this.out.quiet()
  }

  private takeover() {
    if (this.hearing) this.discard = true
    if (this.active.size) this.message(USER_INPUT)
    this.cancelTurns()
  }

  mute(muted = true) {
    this.muted = muted
    if (!muted) { this.ask(); return this.settle() }
    this.writing?.abort()
    if (this.turn && !this.turn.final) this.finish(this.turn, true)
    this.hearing = this.discard = false
    this.begun = ''
    this.last = undefined
    this.eligible = undefined
    this.out.quiet()
    if (this.card) { this.card.audio = undefined; this.card.ready = false }
    this.cut()
  }

  stop(includeTyped = false) {
    this.cancelJobs(includeTyped)
    this.halt()
  }

  private halt() {
    clearTimeout(this.pause)
    this.writing?.abort()
    this.models[0]?.cancelWarm?.()
    this.cancelTurns()
    if (this.hearing) this.discard = true
    for (const card of this.waitingCards.splice(0)) this.service.respond(card.id, false)
    if (this.card) this.service.respond(this.card.id, false)
    this.service.fill.forget(this.chatId)
    this.out.quiet()
    this.cut()
    this.out.changed?.()
  }

  // Hanging up ends the conversation, not the work. The chat finishes it.
  dispose() {
    if (!this.disposed) this.service.eyes?.close()
    this.disposed = true
    this.watcher.close()
    this.front.close()
    this.halt()
    void this.thinker?.head?.close()
    this.off()
    this.service.overlays?.clear(this.chatId)
    this.service.pictures?.forget(this.chatId)
    this.service.voiceModel(this.chatId, undefined)
    this.service.endReply(this.chatId)
  }

  receive(e: VoiceEvent) {
    if (this.disposed) return
    if (e.type === 'playing') {
      if (this.replies.audible(e.id) === this.last?.number && this.last) this.last.heard = true
      this.begun = ''
      if (this.card?.audio === e.id) this.card.ready = true
      return
    }
    if (e.type === 'played') {
      this.replies.ended(e.id)
      this.service.endReply(this.chatId)
      if (this.telling?.id === e.id) {
        this.telling.job.told = this.telling.job.line
        this.telling = undefined
      }
      this.quietSince = Date.now()
      this.settle()
      return
    }
    if (e.type === 'still') return this.guess()
    if (e.type !== 'hearing' && (e.type !== 'words' || e.role !== 'user')) return
    this.out.activity()
    this.quietSince = Date.now()
    this.writing?.abort()
    const nothing = e.type === 'words' && !this.turn && !this.card && asksNothing(e.text)
    if (this.telling && e.type === 'words' && !nothing) {
      const { id } = this.telling
      this.out.quiet(id)
      this.cut()
    }
    if (!this.hearing) {
      this.hearing = true
      this.speechStart = e.type === 'hearing' ? e.speechStart : Date.now()
      this.gap = e.type === 'hearing' ? e.pause : undefined
      this.eligible = this.card?.ready ? this.card.id : undefined
      if (this.card && !this.card.ready) {
        this.out.quiet()
        this.card.audio = undefined
      }
      if (!this.card) this.refresh()
      void this.front.look()
    }
    if (e.type !== 'words') return
    // A long sentence outlives the look its first word started.
    void this.front.look(2000)
    let text = e.text.trim().normalize()
    this.hearing = !e.final
    if (!text || this.discard) {
      if (e.final) {
        this.discard = false
        this.settle()
      }
      return
    }
    if (this.card && !this.turn) {
      if (!e.final) return
      if (reportsRequest(text)) return this.settle()
      const allow = spokenAnswer(text)
      if (allow !== undefined && this.eligible === this.card.id && this.card.ready) {
        this.service.respond(this.card.id, allow)
        return
      }
      if (allow !== undefined) return this.ask()
      // A replacement request cannot approve a pending action.
      const { id, turn } = this.card
      this.service.respond(id, false)
      if (turn) {
        this.rememberAction(turn, 'Pending action not approved')
        this.finish(turn, true)
      }
    }
    if (nothing) {
      if (e.final) {
        this.begun = [this.begun, text.replace(/[-.,…]+$/, '')].filter(Boolean).join(' ')
        this.settle()
      }
      this.out.changed?.()
      return
    }
    if (!this.turn && this.continues()) this.reopen(this.last!)
    if (!this.turn) {
      const trace = new LiveTrace(randomUUID(), 'none', line => this.service.logPhase(line))
      trace.lane = 'pilot'
      trace.speechStart = this.speechStart ?? trace.start
      const before = this.last
      this.last = this.turn = new Turn(trace, ++this.serial)
      this.turn.lead = this.begun
      this.last = before
      this.turn.around = this.around()
      this.last = this.turn
      // "Write on screen." and then what to write. What she did with the first
      // half tells them apart: she asked, or did and said nothing at all.
      if (before && !this.active.has(before) && !before.typedAfter && !before.closed && !before.handoff && !before.private && before.words !== HIDDEN && !before.steps.length && (before.asked ||
          unfinished(before.words) || !before.said.length)) this.turn.completes = before.words
      if (before?.asked && !before.typedAfter && !before.handoff && !before.private && before.words !== HIDDEN) {
        const resumed = resumeQuestion(before.clarification?.request, before.words)
        this.turn.clarification = { request: resumed ?? before.words,
          completed: [...resumed && before.clarification ? before.clarification.completed : [], ...before.outcomes].slice(-6) }
      }
      this.active.add(this.turn)
      if (this.bubbles.size >= 32) this.bubbles.delete(this.bubbles.keys().next().value!)
      this.bubbles.set(trace.id, trace)
    }
    const turn = this.turn
    const trace = turn.trace
    const now = Date.now()
    this.begun = ''
    if (turn.lead) text = turn.lead + ' ' + text
    const card = looksLikeCardNumber(text)
    const secret = card || this.service.fill.mask(text) !== text || this.secretLine(text, { ...turn.around, field: this.signIn })
    const shown = secret ? HIDDEN : e.final ? text : text.replace(/(?:\d[ -]?){4,}/g, '…')
    this.out.emit({ type: 'live-speech', chatId: this.chatId, id: trace.id, text: shown, preview: !e.final })
    if (!secret && !turn.tokens.length) this.service.primeEyes(this.chatId)
    this.out.changed?.()
    turn.final = e.final
    if (turn.final) this.turn = undefined
    // A long slice can retain the backing store of the entire transcript.
    turn.truncated = shown.length > 4096
    turn.words = turn.truncated ? Buffer.from(excerpt(shown, 4096)).toString() : shown
    const previous = turn.tokens
    turn.tokens = speechWords(turn.words)
    const revised = !prefix(turn.sent, turn.tokens)
    if (secret || turn.ahead && !turn.matches(turn.ahead.words)) turn.dropAhead()
    if (e.final) {
      trace.finalAt = now
      trace.mark('final_words')
      if (turn.lastPartial) trace.mark('speech_tail_ms', 'pilot', now, now - turn.lastPartial)
    } else {
      turn.lastPartial = now
      trace.mark('partial_heard')
      if (!secret) {
        trace.mark('raw_prefix', 'pilot', now, Number(turn.words.startsWith(turn.snapshot)))
        trace.mark('token_prefix', 'pilot', now, Number(!revised))
        trace.mark('token_count', 'pilot', now, turn.tokens.length)
      }
    }
    if (!turn.matches(turn.aside)) turn.aside = undefined
    if (revised || secret) turn.holdUntilFinal = undefined
    if (secret || !turn.matches(turn.desktopProject)) turn.desktopProject = undefined
    if (secret || !turn.matches(turn.deferredInput?.words)) turn.deferredInput = undefined
    if (secret || !turn.matches(turn.deferredWeb?.words)) turn.deferredWeb = undefined
    if (secret) turn.began = undefined
    if (secret || e.final) {
      clearTimeout(turn.scheduled)
      turn.scheduled = undefined
      turn.batchStart = undefined
    }
    // A re-render never interrupts a request or dispatched launch. Check
    // the selected target against the latest transcript at dispatch.
    if (revised && turn.ready) {
      this.unready(turn)
      turn.earlyReply = undefined
    }
    if (revised && turn.said.length) {
      this.silence(turn)
      turn.earlyReply = undefined
    }
    if (secret) {
      turn.cancelRequest(2)
      this.interruptStep(turn)
      if (e.final && card) {
        this.speak(turn, REFUSE_CARD)
        this.finish(turn)
      } else if (e.final) void this.noPasswords(turn)
      return
    }
    // The user hands one over and asks for nothing else. No model words the answer.
    if (this.given(text, turn.around ?? {})) {
      clearTimeout(turn.scheduled)
      turn.cancelRequest(2)
      if (e.final) void this.noPasswords(turn)
      return
    }
    if (reportsRequest(text, !e.final)) {
      clearTimeout(turn.scheduled)
      turn.scheduled = undefined
      turn.cancelRequest(2)
      this.interruptStep(turn)
      if (e.final) this.finish(turn, true)
      return
    }
    if (e.final && saysDone(text)) this.told = 0
    if (this.card) this.ask()
    // Saved details stay isolated. Only the original final utterance can
    // authorize private fill. Never provide this operation to the model.
    if (this.service.privateRequest(this.chatId, text)) {
      clearTimeout(turn.scheduled)
      turn.cancelRequest(2)
      if (turn.final && !this.plan) void this.privateFill(turn)
      else if (turn.final) this.finish(turn)
      return
    }
    if (turn.final && turn.matches(turn.earlyReply)) this.confirm(turn)
    if (turn.request) {
      // Only a prepared decision for all the final words can take over
      // from a listener that has not started an action or a reply.
      if (!turn.final || !turn.matches(turn.ahead?.words) || turn.progress !== turn.shownBefore) return
      turn.cancelRequest(1)
    }
    if (turn.final) this.commit(turn)
    else if (!turn.scheduled || previous.length !== turn.tokens.length || !prefix(previous, turn.tokens))
      this.schedule(turn)
  }

  // Words right after a commit belong to it: the user never heard an answer, so to
  // the user it is one sentence. Once it was sent or handed over it stays as it is.
  private continues() {
    const last = this.last
    return !!last && !last.typedAfter && !last.heard && !last.closed && !last.batch && !last.handoff && !last.private && !last.kept && last.words !== HIDDEN && !last.truncated &&
      (last.unheard || this.gap !== undefined && this.gap <= SAME_BREATH)
  }

  private reopen(turn: Turn) {
    turn.cancelRequest(1)
    clearTimeout(turn.scheduled)
    if (!this.active.has(turn)) {
      // Its hold on the Mac ended with it. The steps it took still count.
      turn.generation++
      turn.close = turn.desktop = turn.running = turn.pending = turn.observed = turn.saw = turn.opening = turn.pendingWeb = undefined
      const at = this.recent.findIndex(m => m.number === turn.number)
      if (at >= 0) this.recent.splice(at, 1)
      this.active.add(turn)
    }
    for (let i = turn.said.length - 1; i >= 0; i--) if (turn.said[i] === UNHEARD) turn.said.splice(i, 1)
    this.unready(turn)
    turn.lead = turn.words + (this.begun && ' ' + this.begun)
    turn.final = turn.unheard = turn.blocked = turn.asked = turn.open = false
    turn.here = undefined
    turn.earlyReply = turn.aside = turn.holdUntilFinal = turn.deferredInput = turn.deferredWeb = turn.began = turn.batchStart = undefined
    turn.desktopProject = undefined
    turn.holdRechecked = false
    this.replies.reopen(turn.number)
    this.turn = turn
  }

  private commit(turn: Turn) {
    if (!this.plan && !this.card && !turn.pending && !turn.kept && !turn.truncated && !turn.standing &&
        !turn.asked && !brokeOff(turn.words) && !choosing(turn.words) && turn.matches(turn.desktopProject)) {
      this.handoff(turn, 'This is a multi-step desktop edit.', true)
      if (turn.handoff) {
        this.acknowledgeHandoff(turn)
        this.finish(turn)
        return
      }
    }
    // A wait, hold, failed operation or unfinished job still needs the
    // final menu. A successful answer or terminal step does not.
    // Silence on the words so far says little while a request waits for them,
    // or while there is work they can be about.
    if (!turn.resultDue && (turn.matches(turn.earlyReply) || turn.matches(turn.aside) && !turn.completes && !this.jobs.open.length)) return this.finish(turn)
    if (turn.completion && turn.matches(turn.snapshot)) {
      void turn.completion.then(ok => ok && !turn.resultDue ? this.finish(turn) : this.start(turn))
    } else this.start(turn)
  }

  /** The user has gone quiet and the user's words sound whole: ask now, as if they were
   *  final. The answer stays unread until they are. */
  private guess() {
    const turn = this.turn
    if (!turn || turn.final || turn.ahead || turn.progress || turn.truncated || turn.blocked || turn.private || this.card || this.plan || this.discard || this.muted ||
        !this.models[0] || this.models[0].images || turn.words.includes('[Private input]') || unfinished(turn.words) || choosing(turn.words) || asksNothing(turn.words) ||
        turn.matches(turn.aside) || this.service.privateRequest(this.chatId, turn.words)) return
    // Picture requests re-read their destination and may ask which recipient
    // to use. That work belongs to the confirmed turn.
    if (this.service.pictures && (pictureAhead(turn.words) || pictureRequest(turn.words))) return
    void this.think(turn, new AbortController().signal, true).catch(() => undefined)
  }

  private schedule(turn: Turn, latest = false) {
    clearTimeout(turn.scheduled)
    turn.scheduled = undefined
    if (turn.request || turn.matches(turn.snapshot)) return
    const count = turn.tokens.length - turn.sent.length
    // A held prefix can predate the actual target. Recheck at most once.
    if (turn.holdUntilFinal && (turn.holdRechecked || count < 4)) return
    const now = Date.now()
    const first = turn.batchStart === undefined
    turn.batchStart ??= now
    // Let a first packet settle briefly. Flush a stable short update
    // within 250ms, and drain additions accumulated during inference now.
    const flush = latest || turn.holdUntilFinal ? now
      : !turn.snapshot && first && count > 1 ? now + 100
      : count >= 2 ? now : Math.min(now + 250, turn.batchStart + 500)
    const due = Math.max(flush, turn.retryAt, turn.requestedAt + (turn.holdUntilFinal ? 500 : 125))
    if (due <= now) this.start(turn)
    else turn.scheduled = setTimeout(() => this.start(turn), due - now)
  }

  private start(turn: Turn) {
    if (!this.active.has(turn) || turn.request) return
    clearTimeout(turn.scheduled)
    turn.scheduled = undefined
    const partial = !turn.final
    if (partial && turn.holdUntilFinal) turn.holdRechecked = true
    turn.batchStart = undefined
    turn.snapshot = turn.words
    turn.sent = turn.tokens
    turn.completion = turn.continuation = undefined
    turn.requestedAt = Date.now()
    const request = new AbortController()
    turn.request = request
    turn.shownBefore = turn.progress
    void this.think(turn, request.signal).catch(() => {
      if (this.active.has(turn) && !partial && !request.signal.aborted) {
        this.notice(turn, 400)
        this.finish(turn)
      }
    }).finally(() => {
      if (turn.request !== request) return
      turn.request = undefined
      if (!partial || !this.active.has(turn)) return
      if (turn.final) return this.commit(turn)
      if (!turn.matches(turn.snapshot)) return this.schedule(turn, true)
      // Do not hold the listener behind a cold launch. Added words may
      // start a newer decision before this step has finished.
      const next = turn.continuation
      if (next) void next.then(ok => {
        if (ok && !turn.final && turn.continuation === next) this.start(turn)
      })
    })
  }

  private interruptStep(turn: Turn) {
    if (!turn.pending) return
    turn.generation++
    if (this.owner === turn && turn.desktop) this.service.liveSession(this.chatId)?.cancel('Replaced by new speech')
    turn.close?.()
    turn.close = turn.desktop = turn.running = turn.pending = turn.observed = turn.saw = turn.opening = turn.pendingWeb = undefined
  }

  private job(turn: Turn): VoiceJob {
    const model = this.models[0]
    return {
      access: this.access, final: turn.final, trace: turn.trace, history: '', target: {}, targets: new SpeechTargets(this.apps),
      request: () => turn.final && !turn.private && !turn.truncated ? turn.words : undefined,
      fast: turn.private && this.models.length ? model?.privateNavigator ?? {
        async *stream() { throw Error('Private navigation is unavailable.') }
      } : model && {
        modelId: model.id, stream: (input, signal) => model.stream(input, signal),
        vision: model.images ? { modelId: model.id, stream: (input, signal, _tree, frame) => model.stream(input, signal, frame) } : undefined
      },
      waiting: app => {
        // A set of windows is reported once, when it is up.
        if (turn.private || turn.batch) return
        if (!turn.said.length) this.speak(turn, 'Opening ' + app + '.', true)
      },
      event: e => {
        if (!this.active.has(turn)) return
        if (e.type === 'paused' && e.reason === 'user_input') this.takeover()
        if (e.type === 'step-finished') {
          const label = this.service.fill.mask(e.ok || !e.reason ? e.title : e.title + ' (' + e.reason + ')')
          if (!privateInput(label)) turn.results.push((e.ok ? '' : 'failed: ') + excerpt(label, 120))
          if (turn.results.length > 32) turn.results.shift()
        }
        if (e.type === 'step-finished' && !e.ok) this.rememberAction(turn, 'failed: ' + e.title)
        if (e.type === 'step-finished' && e.ok) {
          turn.actions.push(e.title.slice(0, 240))
          if (turn.actions.length > 32) turn.actions.shift()
        }
      },
      card: (id, title) => { if (this.active.has(turn)) this.modelCard(id, title, turn) },
      answered: (id, allow) => this.answered(id, allow)
    }
  }

  // The helper has one keyboard and one approval owner. Yield between
  // complete gestures, never between the keystrokes of a browser macro.
  private async exclusive(turn: Turn, run: () => Promise<void>) {
    const previous = this.inputFree
    let release!: () => void
    this.inputFree = new Promise<void>(resolve => { release = resolve })
    const generation = turn.generation
    try {
      await previous
      if (!this.active.has(turn) || generation !== turn.generation) return
      const owner = this.owner
      if (owner && (owner !== turn || !turn.desktop)) {
        owner.close?.()
        await owner.released
        owner.close = owner.desktop = undefined
      }
      if (!this.active.has(turn) || generation !== turn.generation) return
      this.owner = turn
      await run()
    } finally { release() }
  }

  private async privateFill(turn: Turn, work?: () => Promise<PrivateResult | undefined>, before = '') {
    turn.private = true
    this.interruptStep(turn)
    let next: PrivateNext | undefined
    await this.exclusive(turn, async () => {
      this.service.onTurnStart(this.chatId)
      const result = await (work ?? (() => this.service.runPrivate(this.chatId, turn.words, this.job(turn))))().catch(() => undefined)
      this.service.onTurnEnd(this.chatId)
      this.owner = undefined
      if (!this.active.has(turn)) return
      if (result || work) {
        // The same obstacle is not told twice in a row.
        if (result && (before || !result.isError || result.text !== this.obstacle)) this.speak(turn, before + result.text)
        this.obstacle = result?.isError ? result.text : ''
        next = result?.next
        // "I'll give you my password" must stay known: the next bare word is one.
        if (work) turn.private = false
        this.finish(turn)
      } else {
        turn.private = false
        this.start(turn)
      }
    })
    // Nothing is held while the user types in Helm's box or enters a code. The user can talk about other things.
    if (next && await next.ready && !this.disposed) await this.privateFill(this.ownTurn(), next.go)
  }

  private terminal(turn: Turn, signal: AbortSignal): RunInTerminal {
    return async (window, command, send) => {
      const run = await this.service.terminalRuns.prepare(window, command)
      try {
        if (run.detect) {
          await send(run.detect.input)
          const shell = await Promise.race([run.detect.shell, sleep(1200, undefined, { signal, ref: false })])
          if (!shell) throw new LiveHalt('I couldn’t confirm the shell was ready in terminal ' + (window.n ?? 1) + '.')
          if (shell === 'other') {
            run.abandon()
            if (command.includes('\n')) throw new LiveHalt('I need Bash or Zsh to run a multi-line command in that terminal.')
            await send(command)
            return
          }
        }
        await send(run.input)
        const started = await Promise.race([run.started, sleep(1200, false, { signal, ref: false })])
        if (!started) throw new LiveHalt('I sent the command but couldn’t confirm it started in terminal ' + (window.n ?? 1) + '.')
      } catch (error) {
        run.abandon()
        throw error
      }
      if (this.disposed || !this.active.has(turn)) return
      const number = this.jobNumber(turn)
      const job = this.jobs.shell(turn.trace.id + '-terminal-' + number, number, command, turn.trace, window)
      void run.finished.then(code => {
        this.jobs.shellEnded(job, code)
        if (this.disposed) { job.told = ''; return }
        job.after = this.heardTurns
        job.trace.mark('job_ended')
        this.settle()
      })
    }
  }

  // Acquire the checked helper lazily. Model requests never wait for the
  // helper, a window launch, an approval card or the selected chat model.
  private desktop(turn: Turn) {
    if (turn.desktop) return turn.desktop
    const generation = turn.generation
    const current = () => this.active.has(turn) && generation === turn.generation
    turn.desktop = new Promise<Desktop>((resolve, reject) => {
      const job = this.job(turn)
      job.listen = (host, signal) => new Promise(end => {
        const close = () => end({ title: 'Live', text: '', isError: false })
        if (!current()) {
          reject(new LiveHalt('Replaced by new speech'))
          return close()
        }
        turn.close = close
        const runTerminal = this.terminal(turn, signal)
        const desktop = turn.observed?.resume(host, signal, runTerminal) ?? new Desktop(host, signal, turn.trace,
          this.overview?.running, this.lastWindows, this.models[0]?.pick, runTerminal)
        // The row the user named must still be the one the model saw.
        if (!turn.observed && turn.saw) desktop.state = turn.saw
        resolve(desktop)
      })
      turn.released = this.service.runVoice(this.chatId, turn.words, undefined, job, current).then(result => {
        if (result.isError) {
          if (generation === turn.generation) {
            turn.blocked = true
            turn.kept = isFinal(result.text)
          }
          reject(new LiveHalt(result.text))
        }
      }, reject).finally(() => {
        if (this.owner === turn) {
          this.service.endVoiceDesktop(this.chatId)
          this.owner = undefined
        }
      })
    })
    return turn.desktop
  }

  /** Holds the Mac for one more look. A window that cannot be read stops the request. */
  private async lookAgain(turn: Turn, signal: AbortSignal, read: (desktop: Desktop) => Promise<unknown>, announce = true) {
    await this.exclusive(turn, async () => {
      if (signal.aborted) return
      // Waiting for a page is worth a word, like any other step that takes its time.
      const slow = announce && !turn.clicked ? setTimeout(() => {
        if (turn.final && !turn.said.length && !this.card && this.active.has(turn)) this.speak(turn, 'One moment.', true)
      }, PROGRESS_MS) : undefined
      try {
        await read(await this.desktop(turn))
      } catch (error) {
        turn.result = error instanceof LiveHalt ? error.message : 'Could not read the app.'
        turn.blocked = true
      } finally { clearTimeout(slow) }
    })
  }

  /** Has the window in front read, unless what is known of it is still good. */
  private look(turn: Turn, signal: AbortSignal, fresh = false, announce = true, patient = false) {
    return this.lookAgain(turn, signal, async desktop => {
      turn.observed ??= desktop
      if (patient) await desktop.settled(true)
      return this.observe(turn, desktop, fresh)
    }, announce)
  }

  private async observe(turn: Turn, desktop: Desktop, fresh = false) {
    const state = desktop.state?.tree && !fresh ? desktop.state : await desktop.settled()
    if (!this.active.has(turn) || turn.observed !== desktop || !state.app) return
    if (browser.test(state.app)) {
      turn.tabs = state.closed ? undefined : tabSnapshot(state, text => this.service.fill.mask(text), this.tabs)
      this.tabs = turn.tabs
    }
  }

  private async think(turn: Turn, signal: AbortSignal, early = false) {
    // Permissions belong to the snapshot, even if a commit arrives
    // while the provider is still streaming the tool arguments.
    const partial = !turn.final && !early
    const words = turn.words
    const stateGoal = partial ? undefined : itemStateGoal(words)
    const tokens = turn.tokens
    // A sentence that broke off goes on in the user's next words. One whole sentence
    // says more than two halves.
    const halves = turn.completes && unfinished(turn.completes) ? turn.completes.replace(/[.…\s]+$/, '') + ' ' : ''
    const resumed = !partial && resumeQuestion(turn.clarification?.request, words)
    const goal = resumed || halves + words
    const write = !this.plan && !screenRequest(goal) && !drawsHere(goal) ? dictatedWrite(goal) : undefined
    const textToWrite = write ? speechWords(write).join(' ') : ''
    const [first, ...later] = partial ? [] : joinedParts(goal)
    const earlierWords = new Set(controlWords(first ?? ''))
    const spokenParts = later.map(text => {
      const words = controlWords(text)
      // Reusing the same item in a second instruction doesn't complete it.
      const separate = words.filter(word => !earlierWords.has(word))
      for (const word of words) earlierWords.add(word)
      return { text, separate }
    })
    const matches = () => turn.matches(words)
    const valid = (tool: NonNullable<ReturnType<typeof parseTool>>) => {
      // "Find a drawing app, or": the step was for the first option only.
      if (choosing(turn.words) || prefix(tokens, turn.tokens) && turn.tokens[tokens.length] === 'or') return false
      if (prefix(tokens, turn.tokens)) return true
      if (tool.kind === 'url') return retainsTarget(tokens, turn.tokens, new URL(tool.value).hostname)
      if ('value' in tool && tool.value) return retainsTarget(tokens, turn.tokens, tool.value)
      return 'app' in tool && retainsTarget(tokens, turn.tokens, tool.app)
    }
    // An action on exactly these words is already in flight.
    // The next useful input is its result. Only this turn's verification
    // waits, and added words (including a correction) bypass the wait.
    if (turn.final && turn.pending && turn.matches(turn.pendingWords)) {
      await turn.running
      signal.throwIfAborted()
    }
    if (!partial && !early && textToWrite && textToWrite !== turn.writtenText && !turn.resultDue) turn.resultDue = 'writing'
    const targets = this.speechTargets
    if (!partial && !this.plan && !resumed) {
      const previous = turn.requestSteps
      turn.requestSteps = RequestSteps.from(goal, name => targets.match(name), previous)
      if (!previous) {
        for (const { app } of this.opened.filter(opened => opened.turn === turn.number))
          turn.requestSteps?.record(targets.named(app, turn.requestSteps.next ?? ''))
      }
    }
    const requestSteps = resumed ? undefined : turn.requestSteps
    const nextApp = (app: string) => !!requestSteps?.next && targets.named(app, requestSteps.next)
    // A very short turn can arrive as a final with no partial. Give the
    // overview already in progress a bounded chance to reflect app switches.
    if (this.refreshing && turn.final && !turn.lastPartial) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([this.refreshing, new Promise<void>(resolve => { timer = setTimeout(resolve, 50) })])
      clearTimeout(timer)
    }
    if (turn.final && !turn.steps.length && choosing(turn.words)) turn.open = true
    // A part is named by what stands in the window, so that is read before the first decision.
    if (!early && this.service.pictures && !this.plan && !turn.observed && !turn.pending && !turn.steps.length &&
        (!this.owner || this.owner === turn) && (partial ? pictureAhead(words) : pictureRequest(words) && !drawsHere(words) && !screenRequest(words))) {
      await this.exclusive(turn, async () => {
        if (signal.aborted || turn.observed) return
        try {
          const desktop = turn.observed = await this.desktop(turn)
          await this.observe(turn, desktop)
        } catch { if (!signal.aborted) turn.observed = undefined }
      })
      signal.throwIfAborted()
    }
    if (partial && this.service.pictures && !this.plan && pictureAhead(words)) return
    const heldAtStart = this.service.pictures?.held(this.chatId)
    const requestedWork = !partial && !early && !this.plan && !turn.truncated && heldAtStart
      ? pictureWork(words, new SpeechTargets(this.apps)) : undefined
    const work = requestedWork
    const picturePending = () => !!work && picturePlacementPending(work, heldAtStart!, turn.steps)
    if (requestedWork) turn.pictureSourceApp ??= turn.observed?.state?.front ?? this.overview?.front
    if (work) turn.picturesBefore ??= heldAtStart!.map(item => item.name)
    const pictureWindow = turn.observed?.state
    if (work && !work.source && !work.reuse && !turn.steps.length && pictureWindow?.picture && asksForPhoto(words)) {
      await this.exclusive(turn, async () => {
        if (signal.aborted) return
        try { work.source = await turn.observed?.pictureImageId(pictureWindow) }
        catch { /* Without a unique accessible image, keep the target unresolved. */ }
      })
      signal.throwIfAborted()
    }
    const destination = work?.destination
    if (destination?.kind === 'paste' && destination.app && destination.recipient && !turn.pictureRecipientChecked) {
      turn.pictureRecipientChecked = true
      const { app, recipient } = destination
      let ambiguous = false
      await this.exclusive(turn, async () => {
        if (signal.aborted) return
        try {
          const tree = await (await this.desktop(turn)).pictureRecipientView(app)
          ambiguous = pictureRecipient(tree, recipient).ambiguous
        } catch { /* The destination must still be verified before pasting. */ }
      })
      signal.throwIfAborted()
      if (ambiguous) {
        this.speak(turn, 'Which conversation with ' + recipient + ' do you mean?', true)
        this.finish(turn)
        return
      }
    }
    let failures = 0
    // Nothing is left to do, though nothing may have been said.
    let settled = false
    let lastRead: string | undefined
    for (let step = 0; step < 24; step++) {
      signal.throwIfAborted()
      if (turn.windowFailed || turn.open) break
      const checkClick = turn.resultDue ? undefined : turn.checkedClick
      const placingPicture = picturePending()
      const passable = !partial && !this.plan && !turn.kept && !turn.truncated &&
        (!checkClick || checkClick.followThrough && !checkClick.oldControl && turn.observed?.arrived)
      if (passable && turn.blocked) {
        const why = turn.result
        // The chat goes on from here: it gets the window as it is now, not as it was before the step.
          if (!turn.standing && turn.observed && !turn.observed.state?.closed) await this.lookAgain(turn, signal, desktop => desktop.observe())
        signal.throwIfAborted()
        this.stuck(turn, why)
        if (turn.standing || !turn.led) break
      }
      if (turn.led && (turn.stale || !turn.observed?.state?.tree)) {
        await this.look(turn, signal, turn.stale)
        signal.throwIfAborted()
      }
      // A dispatch can outlive its originating partial. Keep the last
      // confirmed view available to the next revision of this utterance.
      const current = turn.observed?.state
      const pending = turn.pending
      const project = !partial && turn.holdUntilFinal === 'project' && !pending && !turn.steps.length && !turn.said.length
      const requestWords = controlWords(goal)
      const requested = new Set(requestWords)
      const requestedControl = (label: string) => controlWords(label).some(word => requested.has(word) && !turn.clickWords.has(word))
      const stepRan = !partial && !turn.blocked && turn.ran && !turn.looked
      const stepWorked = !partial && !turn.blocked && turn.confirmed
      const context = turn.ready && !turn.steps.length
        ? 'ready answers the first words only and nobody has heard it. If it still fits ALL the words use done. Otherwise do the request and speak anew.'
        : resumed ? 'Resume these exact words from the unanswered request. Use the reply to the question, if any, to choose. Never return to an earlier subject or repeat steps completed before the question.'
        : turn.completes && !halves ? 'openRequest lacks a part. If words supply it, the two are ONE request: do all of it the way openRequest asked, with words as its object, never as a new fact, question or correction. If words ask for something else, ignore openRequest.'
        : turn.earlyReply && !turn.steps.length
        ? 'Already answered the prefix. Handle additions or corrections. Otherwise finish.'
        : pending ? 'Launch underway. Prepare the next step in that app. Start a second app only when the caller has named it. Replace the first app only on correction.'
        : turn.afterRead && partial ? 'Propose safe clicks or drafts. No input yet.'
        : current?.tree && partial ? 'Check completed steps. Start the next requested step now or use done. Wait on marks, drags and input.'
        : turn.resultDue === 'writing' ? 'The caller supplied text to write. Opening a destination or focusing the field is preparation. Use the current view and enterText to put these words in the intended editor: ' + JSON.stringify(this.service.fill.mask(write ?? '')) + '. Keep any later requested step. Never say it is written before typing succeeds.'
        : turn.resultDue === 'search-input' ? 'The query is in the search box. Submit it once, then check what the page shows. Never type it again. If submission is unavailable, explain what stopped it.'
        : turn.resultDue ? 'The last step did not deliver the requested result. Use the window evidence to continue or give a spoken report. If the result cannot be obtained, explain that or hand off. Never repeat the original input.'
        : stepWorked && !turn.clicked ? 'The last step worked, that is confirmed. Go through words part by part. A part that is not in completed is still to do: do it now, in order, using visible IDs. So is an answer, price, pick or comparison that words want from it. ' +
          'Fillers, restarts and repetitions of the same request are one instruction. ' +
          'With every part in completed use done, even if the page still looks empty: it is loading, not failing. Never repeat work.'
        : turn.outcomes.length ? 'Check completed against every part. Continue in order using visible IDs. If all satisfied use done. Never repeat work.' +
          // How a place in a list is meant is said before it was used. Repeated here, the next row looked like the first one.
          (turn.clicked && turn.observed?.arrived && current?.tree
            ? ' The selected row is complete. Use a separate control for any remaining action on that item. For a requested item inside the new view, use its own list and position.'
            : turn.clicked ? ' The previously selected row is complete. Do not choose a different row for that same part.' : '') +
          (turn.clicked ? ' Never infer a send, purchase or deletion.' : '') +
          (!checkClick && stepWorked && turn.clicked && turn.stillToDo
            ? ' If the last click itself completed stillToDo, use done with that exact text in checked. Keep any separate step in left.'
            : '') +
          (checkClick?.dated
            ? ' The dated item is selected. Keep that item. If the caller asked to apply it, use the apply control now and clear left after it succeeds.'
            : checkClick
            ? ' The click landed. Do any separate requested step using its own control. A new control may finish the request.' +
              (checkClick.spokenNext ? ' Check this separate part of the caller’s words before finishing: ' + JSON.stringify(checkClick.spokenNext) + '.' : '') +
              (checkClick.chooser ? ' Ask once if the chooser lacks a necessary detail.' : ' If the request is complete, use done.')
            : turn.clicked && turn.observed && !turn.observed.arrived
            ? ' The window has not changed since that click. An unchanged view does not by itself mean the click failed. If the click was the last requested step, use done. If another requested step needs new content, read once more. If it is still missing, say what is missing without trying an unrelated control.'
            : '')
        : current?.tree ? 'Use visible IDs. Drag requested controls or sliders. Combine requested marks in one overlay. Check completed actions before continuing or using done.'
        : project ? 'If still requested, hand off the whole project.'
        : !partial && turn.reviewedSilence ? 'You chose silence, but work of yours is under way: ' + this.jobs.open.map(j => j.number + ' ' + JSON.stringify(excerpt(j.words, 80))).join(', ') + '. What words call forgotten, dropped or not needed can be one of these under another name, as a flight search can be "the trip". If one fits, cancel it by id. Stay silent only if words are said to somebody else or repeat what somebody said.'
        : !partial && turn.holdUntilFinal ? 'Held for final words. If withdrawn, confirm only this request.'
        : partial && tokens.length < 2 ? 'First word only. Wait on a fragment. Do not resume a previous task or guess an app.'
        : partial ? 'Start the first clear step now even if later steps are incomplete. Wait on an app that is described but unnamed. Hold risky tasks and projects.'
        : 'Respect corrections. Stay silent for self-talk, quotes or rehearsal.'
      const clicked = new Set(turn.steps.flatMap(line => /^c (e\d+)$/.exec(line)?.[1] ?? []))
      const captureSource = !partial && !!this.service.pictures && pictureRequest(words) &&
        !work?.reuse && !turn.observed?.capturedPictures.length
      const window = current?.tree && view(shared(current, true), this.service.eyes?.up, captureSource ? 'layout' : 'controls').split('\n').map(line => {
        const row = line.trimStart()
        const id = row.split(' ', 1)[0]!
        return clicked.has(id) ? '[already activated] ' + row.slice(id.length + 1) : line
      }).join('\n')
      const leftWords = checkClick && turn.stillToDo && new Set(controlWords(turn.stillToDo))
      const visibleRemainder = leftWords && window && rowsIn(window).some(row =>
        controlWords(row.label).some(word => leftWords.has(word) && requested.has(word) && !turn.clickWords.has(word)))
      const newRow = (evidence: string | undefined) => {
        if (!evidence || !checkClick || !turn.observed?.arrived) return false
        // A renumbered, focused or selected copy of an old row is not new content.
        const content = (row: string) => row.trim().replace(/^(?:[ep]\d+|\[already activated\]) +/, '').replace(/ (?:selected|focused)\b/g, '')
        return !!window?.split('\n').some(row => row.trim() === evidence) &&
          !checkClick.before.split('\n').some(row => content(row) === content(evidence))
      }
      const datedIds = checkClick?.dated && window ? new Set(datedRows(rowsIn(window), new Date()).map(row => row.id)) : undefined
      const pageFields = current?.app && browser.test(current.app) && current.tree
        ? webFields(shared(current).tree) : []
      const progress = requestSteps?.progress
      const changeFind = !partial && findsForChange(goal, progress)
      const namedControls = progress?.next && window ? rowsIn(window).filter(row =>
        /^(?:button|row|link|cell|tab|menuitem)$/.test(row.kind) && requestSteps?.named(row.label)) : []
      const requestedSwitch = progress?.next && targets.switchDestination(progress.next)
      const directControl = namedControls.length > 1 ? 'If next names a control that can do the whole step as specified, use it directly. A general button is only needed when the specific control is unavailable.' : ''
      const concurrent = [...this.active].filter(t => t.number < turn.number && t.final && !t.private)
      const prior = this.recent.filter(m => m.number < turn.number)
      const opening = concurrent.findLast(t => t.opening)?.opening
      const front = current?.front || this.overview?.front
      const seen = this.live(turn).front
      const currentApp = turn.opening || current?.app || opening || front || prior.findLast(m => m.app)?.app
      const currentBrowser = currentApp && browser.test(currentApp) ? currentApp : this.apps.browser
      const freshTabs = current?.tree && current.app === currentBrowser && turn.tabs?.summary.app === currentBrowser
        ? turn.tabs : undefined
      const tabs = freshTabs ?? (currentBrowser && this.tabs?.summary.app === currentBrowser &&
        this.overview?.running.includes(currentBrowser) ? this.tabs : undefined)
      // Its rows can be used at once, without another look.
      const offered: LiveState | undefined = !partial && !current?.tree && !turn.steps.length && !turn.observed && seen && seen.app === front && seen.tree
        ? { app: seen.app, pid: seen.pid, front: seen.app, tree: seen.tree, focused: seen.focused } : undefined
      const before = !partial && !turn.steps.length ? turn.began : undefined
      const looked = before && !turn.matches(before.words) && turn.words.toLowerCase().startsWith(before.words.toLowerCase().replace(/[.…,\s]+$/, '')) && /^(pick|find)\b/.exec(before.line)
      const begun = looked && this.service.eyes?.up ? looked[1] + ' for ' + JSON.stringify(before!.line.replace(/^\S+ /, '').replace(/^(?:open|show)[^|]*\|/, '')) : undefined
      const up = this.service.marksUp(this.chatId)
      const kept = partial || this.plan ? undefined : this.service.pictures?.held(this.chatId)
      const captured = turn.observed?.capturedPictures ?? []
      const pictures = kept && (kept.length || pictureRequest(words)) ? pictureGuide(kept, captureSource) : undefined
      const input = JSON.stringify({
        ...this.memory(prior, concurrent),
        openedInOrder: this.opened.filter(o => o.turn < turn.number).map(o => o.app),
        earlyReply: turn.ready ? undefined : turn.earlyReply, ready: turn.ready?.line, openRequest: halves ? undefined : turn.completes,
        ...!partial && turn.clarification && !resumed && { openQuestion: turn.clarification,
          questionGuide: 'If these words answer the question, resume openQuestion.request. Keep the work already completed there. For a new request, ignore it.' },
        access: this.access, browser: currentBrowser, mac: { ...this.overview, front },
        lastLayout: this.lastWindows.length ? this.lastWindows.map(w => w.app) : undefined,
        lastWindows: this.lastWindows.length ? describeWindows(this.lastWindows) : undefined,
        terminal: this.apps.terminals?.[0],
        lastTabs: tabs && tabContext(tabs, freshTabs ? current?.tree : undefined),
        background: this.modelTurn || !!this.jobs.waiting.length,
        ...this.jobs.list.length && { jobs: this.jobs.view(text => this.service.fill.mask(text)), jobsCancelled: turn.dropped },
        ...this.plan && { plan: 'Plan mode. No computer actions. Discuss only.' },
        dispatched: turn.actions.slice(-8), toolsUsed: turn.steps.slice(-6), pending: turn.pending,
        opening, reversibleStep: turn.observed?.reversibleStep,
        said: turn.said, result: turn.result, stillToDo: checkClick && !checkClick.dated && !checkClick.followThrough && !visibleRemainder ? undefined : turn.stillToDo,
        resultDue: turn.resultDue, app: current?.app, window,
        checkClick: checkClick ? true : undefined, datedSelection: checkClick?.dated, chooserOpened: checkClick?.chooser,
        pageFields: pageFields.length ? pageFields : undefined,
        completed: resumed && turn.clarification?.completed.length ? [...turn.clarification.completed, ...turn.outcomes] : turn.outcomes.length ? turn.outcomes : undefined,
        requestSteps: progress,
        visibility: current?.frame ? 'Text only. No picture available. Never infer unseen controls or coordinates.' : undefined,
        eyes: this.service.eyes?.up || undefined,
        ...turn.truncated && { restriction: 'Transcript too long. Ask for a shorter version before acting.' },
        ...turn.blocked && { restriction: 'No more tools. Say briefly what stopped it.' },
        ...passable && { passable },
        ...stepRan && { stepRan },
        ...stepWorked && { stepWorked },
        ...!turn.said.length && { phrasing: turn.phrasing, avoidRepeating: this.replies.recent.slice(-3) },
        ...project && { project: true },
        ...Date.now() - this.told < TOLD_MS && { signIn: 'Tinihero signs in by itself with a saved login. Never ask for a password and never say he has to type one. If words only press for it, staySilent.' },
        here: turn.here,
        // Only until this request has looked or acted itself.
        onScreen: !current?.tree && !turn.steps.length && seen && seen.app === front ? shownFront(seen, this.service.eyes?.up) : undefined,
        begun: begun && 'While they were still talking you chose ' + begun + '. Go on with exactly that, now for all the words, unless they changed their mind.',
        ...up.length && { marksUp: upGuide(up) },
        ...pictures && { pictures },
        ...pictures && (placingPicture || pictureLoose(words, turn.steps)) && { pictureLeft: looseGuide },
        next: directControl ? context + ' ' + directControl : context, final: !partial,
        time: new Date().toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' }),
        currentApp, words: goal
      })
      if (early) return void (turn.ahead = new Ahead(this.models[0]!, words, input, this.limit, turn.trace, offered))
      const ahead = !partial && step === 0 && turn.matches(turn.ahead?.words) && turn.ahead?.fits(input) ? turn.ahead : undefined
      if (ahead) turn.trace.mark('ahead_ms', 'pilot', Date.now(), Date.now() - ahead.at)
      else if (!partial) turn.dropAhead()
      if (!partial) turn.state = input
      let planned: string | undefined
      if (turn.led) {
        const idea = await this.idea(turn, signal)
        signal.throwIfAborted()
        if (!idea || idea.kind === 'chat' || idea.kind === 'done' && !turn.answered) {
          this.handoff(turn, turn.result)
          break
        }
        if (idea.kind === 'done' || idea.kind === 'say' || idea.kind === 'ask') {
          if (idea.kind === 'ask') turn.asked = true
          if ('text' in idea) this.speak(turn, idea.text)
          settled = true
          break
        }
        if (idea.kind === 'look') {
          turn.stale = true
          if (idea.why) turn.result = idea.why
          continue
        }
        planned = idea.line
      }
      let tool: ReturnType<typeof parseTool>
      let invalid = false
      let guided = false
      let doubt = false
      let question = undefined as { sentence: string; tail?: Promise<string> } | undefined
      const recheck = () => doubt = !partial && !turn.led && turn.clicked && !turn.rechecked && !turn.blocked && !!current?.tree
      let duplicate = false
      let respond = false
      let withdrawn = false
      let reconsider = false
      let siteSearchEnded = false
      let draftEnded = false
      let heldClick = false
      let rejection: number | undefined
      let nextPart: string | undefined
      let disposition: ActionDisposition | undefined
      const frame = !partial && this.models[0]?.images ? current?.frame : undefined
      let web: WebChoice | undefined
      let stagedLook: WebChoice | undefined
      let shellApprovalPending = false
      let held = false
      const reuse = !partial && step === 0 && turn.matches(turn.deferredWeb?.words) ? turn.deferredWeb : undefined
      const draft = turn.deferredInput
      const prepared = !partial && step === 0 && draft && turn.matches(draft.words) && draft.state === current &&
        !turn.holdUntilFinal && !turn.pending && (!draft.literal || words === draft.words || words.includes(draft.literal))
        ? draft : undefined
      if (!partial) turn.deferredInput = turn.deferredWeb = undefined
      const output: Parameters<typeof decide>[5] = {
        unavailable: status => { rejection = status },
        asks: () => { if (!partial) turn.asked = true },
        remaining: text => { nextPart = text && this.service.fill.mask(text) },
        disposition: kind => { disposition = kind },
        tool: line => {
          if (signal.aborted || !this.active.has(turn) || turn.blocked || turn.truncated) return false
          turn.trace.mark('tool_call')
          if (line === 'handoff desktop') {
            if (passable && !pending && !turn.standing && !recheck())
              this.handoff(turn, 'This is a multi-step desktop edit.', true)
            return true
          }
          if (line.startsWith('handoff ')) {
            if (checkClick && !checkClick.followThrough) {
              heldClick = true
              return true
            }
            // It was about to end on this line with the request unfinished.
            this.handoff(turn, 'The fast voice model got no further than this: ' + line.slice(8))
            return true
          }
          // Only the final model can release a hold that was still
          // awaiting its recheck at commit.
          if (partial && line === 'hold desktop') {
            if (matches() && !turn.pending) {
              turn.desktopProject = words
              turn.holdUntilFinal = 'project'
            }
            return true
          }
          if (partial && turn.final && turn.holdUntilFinal) return true
          if (partial && line.startsWith('prepare ')) {
            if (!this.plan && !turn.pending && !turn.holdUntilFinal && turn.afterRead && current &&
                matches() && current === turn.observed?.state) {
              const proposal = prepareInput(line.slice(8), current, this.apps)
              if (proposal) turn.deferredInput = { words, ...proposal, left: nextPart, disposition }
            }
            return true
          }
          if (partial && (line === 'hold risk' || line === 'hold project')) {
            if (prefix(tokens, turn.tokens)) turn.holdUntilFinal = line === 'hold risk' ? 'risk' : 'project'
            return true
          }
          if (partial) turn.holdUntilFinal = undefined
          if (project && !partial && line === 'reconsider') {
            turn.holdUntilFinal = undefined
            reconsider = true
            return true
          }
          // Silence belongs only to the exact words the model heard.
          if (line === 'aside' && partial) {
            if (matches()) turn.aside = words
            return true
          }
          // A withdrawal applies only to this utterance. Stop and cancel
          // have wider scope and must remain separate model decisions.
          if (line === 'withdraw' && !partial) {
            this.interruptStep(turn)
            withdrawn = turn.closed = true
            return true
          }
          if (line === 'respond' && partial && !turn.said.length && !pending) {
            // A prefix can authorize a reversible action, but an answer
            // to it can be wrong once another word or qualifier arrives.
            if (!matches()) return false
            respond = true
            return true
          }
          if (line.startsWith('left ')) {
            invalid = true
            turn.result = 'Not done yet. Still to do: ' + line.slice(5)
            return true
          }
          const retry = retries.get(line)
          if (retry) {
            invalid = true
            turn.result = retry
            return true
          }
          if (line.startsWith('readHere ')) {
            turn.here = line.slice(9)
            turn.asked = false
            line = 'read ' + turn.here
          }
          if (!partial && offered && /^[ct]\b/.test(line)) turn.saw = ahead?.saw ?? offered
          const replacement = line.startsWith('replace ')
          if (replacement) line = 'open ' + line.slice(8)
          tool = parseTool(line, { ...this.apps, browser: reuse?.browser ?? currentBrowser }, reuse?.tabs ?? tabs)
          if (replacement && tool?.kind === 'open' && (!turn.opening || turn.opening === tool.app || turn.pending !== pending)) {
            duplicate = true
            return true
          }
          if (partial && !this.plan && tool && 'app' in tool && tool.app && creationCount(tool)) {
            // Prepare the whole set while listening. Only matching final words
            // can dispatch it, through the same desktop checks as a final choice.
            held = true
            if (matches()) turn.deferredWeb = stagedLook = { words, line, browser: tool.app, left: nextPart }
            return true
          }
          if (partial && tool?.kind === 'open' && !replacement && tool.app !== turn.opening &&
              !new SpeechTargets(this.apps).named(tool.app, words)) {
            // A model guess can wait for the full request. Named apps can still start early.
            duplicate = true
            return true
          }
          if (tool && this.models[0]?.privateNavigator && (tool.kind === 'see' ||
              tool.kind === 'act' && tool.action.x !== undefined ||
              tool.kind === 'overlay' && tool.overlay.items.some(i => 'target' in i && 'percent' in i.target))) {
            turn.result = 'Only accessible window text is available. Use a visible ID or explain that you cannot see the target.'
            invalid = true
            return false
          }
          // Only complete parsed browser calls can be staged. The executor
          // can launch early but cannot replace an existing page on a prefix.
          if (partial && tool && !this.plan && ('value' in tool && tool.current !== undefined || tool.kind === 'selectTab')) {
            web = { words, line, browser: tool.app, tabs: tool.kind === 'selectTab' ? tabs : undefined }
            if (tool.kind === 'selectTab') {
              if (matches()) turn.deferredWeb = web
              return true
            }
          }
          // New windows wait for the final words. Keep the whole proposal,
          // and start an app that isn't running yet while the user is talking.
          // Looking changes nothing, so the eyes start while the user still talks.
          if (partial && !this.plan && (tool?.kind === 'find' || tool?.kind === 'pick')) {
            held = true
            if (matches()) turn.began = { words, line }
            if (tool.kind === 'find') this.service.guessEyes(tool.words)
            else this.service.guessEyes(tool.what, tool.beside)
            if (matches()) turn.deferredWeb = stagedLook = { words, line, browser: currentBrowser ?? '' }
            return true
          }
          if (partial && !this.plan && (tool?.kind === 'windows' || tool?.kind === 'nth')) {
            held = turn.batch = true
            shellApprovalPending = tool.kind === 'windows' ? tool.windows.some(w => w.job?.confirm) : !!tool.job?.confirm
            if (matches()) {
              if (shellApprovalPending) turn.deferredWeb = undefined
              else turn.deferredWeb = stagedLook = { words, line, browser: currentBrowser ?? '' }
            }
            const cold = tool.kind === 'windows' && this.overview && tool.windows.find(w => !this.overview!.running.includes(w.app))
            if (!cold || pending) return true
            line = 'open ' + cold.app
            tool = { kind: 'open', app: cold.app }
          }
          // Half a sentence can sound like a layout of whatever is open.
          // Only windows the user has already named may move while the user talks.
          const targets = partial && tool?.kind === 'arrange' && tool.targets.length > 1 && new SpeechTargets(this.apps)
          const unnamed = targets && tool?.kind === 'arrange' && !tool.targets.every(app => targets.named(app, words)) ||
            partial && tool && !new SpeechTargets(this.apps).placed(tool, (turn.completes ?? '') + ' ' + words)
          if (!tool || unnamed || partial && !web && !reversible(tool) || this.plan && tool.kind !== 'handoff') {
            invalid = true
            return false
          }
          // Consume a stale decision without retrying its old words.
          if (!valid(tool)) {
            invalid = true
            return true
          }
          const composer = checkClick && turn.stillToDo && emptyComposer(current)
          const continuingInput = tool.kind === 'act' && (checkClick?.spokenNext && ['type', 'key', 'scroll'].includes(tool.action.do) ||
            composer && tool.action.do === 'type' && (!tool.action.id || tool.action.id === composer))
          // A click can open the destination. The held picture still goes
          // through its own verification before it can leave the shelf.
          const continuingPicture = placingPicture && tool.kind === 'picture' && tool.steps.some(step => step.do === work?.destination.kind)
          const switching = tool.kind === 'open' && tool.app !== currentApp && nextApp(tool.app) &&
            (!namedControls.length || requestedSwitch === tool.app)
          if (checkClick && !continuingInput && !continuingPicture && !switching &&
              !['read', 'see', 'stop', 'cancel'].includes(tool.kind) && !(tool.kind === 'handoff' && passable)) {
            const id = tool.kind === 'act' && tool.action.do === 'click' && tool.action.id
            const inner = id && window?.split('\n').find(row => row.trimStart().startsWith(id + ' '))?.trim()
            const label = inner && rowsIn(inner, true)[0]?.label
            if (!inner || id && datedIds?.has(id) || !(label && requestedControl(label)) && !newRow(inner)) {
              heldClick = true
              return true
            }
          }
          if (tool.kind === 'cancel') {
            const id = tool.id
            const prior = concurrent.find(t => String(t.number) === id)
            const dropped = prior ? [] : this.jobs.open.filter(j => id.split(/[ ,]+/).includes(String(j.number)))
            // One request cancels once. A later step can't go on to the rest.
            if (!prior && turn.dropped) return duplicate = true
            if (dropped.length && turn.final) {
              for (const job of dropped) this.cancelJob(job, turn)
              turn.dropped = turn.closed = true
              turn.result = 'Just cancelled, as asked: ' + dropped.map(j => JSON.stringify(excerpt(j.words, 120))).join(', ') +
                '. The rest carries on. Fulfill any replacement now, else finish without repeating this.'
              return true
            }
            if (!prior || !turn.final) return false
            this.finish(prior, true)
            turn.closed = true
            turn.result = 'Cancelled earlier task ' + tool.id + '. Fulfill any replacement now.'
            return true
          }
          if (tool.kind === 'watch') {
            const spec = tool
            const key = identity(spec)
            if (turn.seen.has(key)) return duplicate = true
            turn.seen.add(key)
            turn.running = Promise.resolve(turn.running).then(() => this.follow(turn, spec, currentApp ?? '')).catch(error => {
              // Being told how to ask is not a failed attempt.
              if (error instanceof Guide) guided = true
              else invalid = true
              turn.seen.delete(key)
              turn.result = error instanceof Guide ? error.message
                : 'Not watching. ' + (error instanceof Error && error.message !== 'NO_ACCESSIBILITY' ? error.message : 'I couldn’t read the windows.')
            })
            return true
          }
          if (tool.kind === 'stop') {
            for (const prior of concurrent) this.finish(prior, true)
            this.interruptStep(turn)
            turn.closed = true
            this.cancelJobs()
            return true
          }
          if (tool.kind === 'handoff') {
            if (recheck()) return true
            this.handoff(turn, failures ? turn.result : undefined)
            return true
          }
          const chosen = tool
          const batchCount = creationCount(chosen)
          const shellApproval = chosen.kind === 'windows' ? chosen.windows.some(w => w.job?.confirm)
            : chosen.kind === 'nth' && !!chosen.job?.confirm
          const terminals = this.apps.terminals ?? []
          const existingShell = chosen.kind === 'arrange' && chosen.targets.some(name => terminals.includes(name)) &&
            namesNewShellWindow(words, terminals)
          if (partial && existingShell) {
            invalid = true
            return false
          }
          const issue = work && pictureToolIssue(work, chosen, captured.length > 0, current ?? offered)
          if (issue) {
            invalid = true
            tool = undefined
            turn.result = issue
            return false
          }
          const searched = turn.siteSearch
          if (chosen.kind === 'site' && searched && chosen.app === searched.app &&
              chosen.query.trim().toLowerCase() === searched.query &&
              (!chosen.site || new URL(chosen.site).hostname.replace(/^www\./, '') === searched.host)) {
            // An empty site and the current site's domain both address the same search.
            if (turn.stillToDo) duplicate = true
            else siteSearchEnded = true
            return true
          }
          if (chosen.kind === 'arrange') turn.previousLayout ??= this.lastWindows.map(w => w.app)
          const key = identity(chosen, current?.app ?? this.overview?.front, turn.previousLayout)
          // A visual match was ambiguous. Only a new clue can narrow it.
          // An element ID or another mark chosen blind cannot resolve it.
          if (!partial && turn.result?.startsWith(SEVERAL) && (chosen.kind !== 'pick' || !chosen.beside || turn.seen.has(key))) {
            if (!turn.said.length) this.speak(turn, 'Which of the matching items on screen should I use?')
            turn.asked = turn.open = true
            return true
          }
          // A navigation tool can already have made the new tab.
          if ('value' in chosen && !chosen.current && turn.seen.size < 32)
            turn.seen.add(identity({ kind: 'act', action: { do: 'key', keys: 'cmd+t' } }, chosen.app))
          const launch = concurrent.find(t => t.opening && 'app' in chosen && chosen.app === t.opening)
          if (launch && chosen.kind === 'open') {
            turn.running = launch.running
            duplicate = true
            return true
          }
          // A correction may arrive while the browser is starting. Queue
          // its destination behind that launch without repeating a submit.
          const priorWeb = !partial && 'value' in chosen && chosen.app === turn.opening ? turn.pendingWeb : undefined
          const retryWeb = priorWeb?.line === line
          // A partial may propose the same visit in its newly selected tab.
          // Only the final words can relocate that visit to the original tab.
          const sameVisit = partial && chosen.kind === 'url' && chosen.current &&
            turn.seen.has(identity({ ...chosen, current: false }))
          if (sameVisit || turn.seen.has(key) && !retryWeb || chosen.kind === 'picture' && pictureAgain(words, turn.steps, chosen.steps)) {
            duplicate = true
            return true
          }
          if (turn.seen.size >= 32) {
            turn.blocked = true
            turn.result = 'It takes more steps than the fast model should do alone.'
            return false
          }
          if (chosen.kind !== 'read' && chosen.kind !== 'see') turn.seen.add(key)
          if (chosen.kind === 'overlay' && screenOnly(chosen.overlay)) {
            // No app input. Start now, even when another step owns the helper.
            const showsResult = disposition === 'visible-result'
            const { drop, name, place } = chosen.overlay
            const before = this.service.marksUp(this.chatId)
            const paint = this.service.screenMark(this.chatId, chosen.overlay, () => this.active.has(turn))
            turn.running = Promise.all([turn.running, paint]).then(([, ok]) => {
              if (!ok) {
                invalid = true
                turn.seen.delete(key)
                turn.result = place && before.some(h => h.name === name) ? 'That one points at something in a window, so it can’t be moved or resized.'
                  : drop || place ? 'Nothing is up with that name. Use a name from marksUp.' : 'Check the mark text and screen permissions.'
                return
              }
              turn.trace.mark('action_sent')
              turn.steps.push(line.slice(0, 256))
              turn.actions.push(turn.result = drop || place ? changeLine(before, this.service.marksUp(this.chatId), place && name, place?.size) : chosen.overlay.title)
              turn.ran = turn.confirmed = true
              if (!partial && showsResult && turn.resultDue !== 'writing') turn.resultDue = undefined
              if (!partial) turn.stillToDo = undefined
              // What stays up is read from the screen. The model only expected it.
              if (drop || place) this.speak(turn, turn.result)
              this.rememberAction(turn, actionRecord(chosen, turn.result, undefined, words))
            })
            return true
          }
          // A different requested target supersedes a pending launch or
          // browser macro. Never wait for its 15 second launch deadline.
          const placement = !!turn.opening && (chosen.kind === 'arrange' && chosen.targets.includes(turn.opening) ||
            chosen.kind === 'windows' && chosen.windows.some(w => w.app === turn.opening))
          const sameLaunch = placement || turn.opening && 'app' in chosen && (!chosen.app || chosen.app === turn.opening)
          // Remember a model-selected successor that needs no element
          // IDs. The input lock releases it only if the launch succeeded.
          const successor = sameLaunch ? placement || chosen.kind === 'newChats' || chosen.kind === 'blank' || chosen.kind === 'site' || 'value' in chosen
            : chosen.kind === 'open' && !replacement
          const afterOpen = successor && turn.pending?.startsWith('open ') ? turn.pending : undefined
          if (sameLaunch && !afterOpen && !priorWeb) {
            turn.seen.delete(key)
            duplicate = true
            return true
          }
          if (turn.pending && !sameLaunch && !afterOpen) {
            // A second app in a sequence is not a correction. While the
            // model waits for confirmation, allow the current step to land.
            if (turn.opening && !replacement) {
              turn.seen.delete(key)
              duplicate = true
              return true
            }
            this.interruptStep(turn)
          }
          const generation = turn.generation
          const final = !partial
          turn.standing = false
          const remaining = nextPart
          const previouslyLeft = turn.stillToDo
          const reading = chosen.kind === 'act' && chosen.action.do === 'scroll' && disposition !== 'viewport-only'
          const typedPurpose = disposition
          const dated = disposition === 'dated-choice'
          const chooser = disposition === 'open-chooser'
          if (final && !reversible(chosen)) turn.closed = true
          const currentStep = () => generation === turn.generation && this.active.has(turn)
          turn.pendingWeb = web
          turn.pending = line
          turn.pendingWords = words
          turn.opening = placement ? turn.opening : chosen.kind === 'open' || chosen.kind === 'blank' || 'value' in chosen
            ? chosen.app : undefined
          if (chosen.kind !== 'site') this.noteSlow(turn, chosen, line)
          turn.running = this.exclusive(turn, async () => {
            try {
              if (!turn.desktop) await turn.released
              if (!currentStep() || !valid(chosen) || afterOpen && turn.steps.at(-1) !== afterOpen) {
                invalid = true
                turn.seen.delete(key)
                if (afterOpen) duplicate = true
                return
              }
              if (priorWeb) {
                if (priorWeb.stage === undefined || retryWeb && priorWeb.stage === 'submitted') {
                  duplicate = true
                  return
                }
                turn.seen.add(key)
              }
              const desktop = await this.desktop(turn)
              if (!currentStep() || !valid(chosen)) {
                invalid = true
                turn.seen.delete(key)
                return
              }
              turn.observed = desktop
              // The first browser action can use the checked foreground view,
              // without dispatching a separate app launch to the same window.
              if (!desktop.state && 'value' in chosen && remaining !== undefined && chosen.app === front) {
                const view = offered?.app === chosen.app ? offered : await desktop.observe(chosen.app)
                desktop.state = view.front === chosen.app && !view.closed ? view : undefined
              }
              const before = desktop.state?.tree
              const prior = desktop.state ?? offered
              const searchField = prior?.app && browser.test(prior.app) && prior.tree && searchBox(prior.tree, true)
              const query = chosen.kind === 'act' && chosen.action.do === 'type' && (typedPurpose === 'search-input' ||
                typedPurpose !== 'draft-input' && !!searchField && (chosen.action.id ?? prior?.focused) === searchField)
              const submit = chosen.kind === 'act' && chosen.action.do === 'key' && /^(?:enter|return)$/.test(chosen.action.keys ?? '') &&
                searchField && prior?.focused === searchField
              const pictureAuthority = chosen.kind === 'picture' ? { work: requestedWork, sourceApp: turn.pictureSourceApp } : undefined
              if (existingShell) throw new WindowPlanError('This request names a new terminal. Set up the windows with their jobs and keep any existing terminal in its place.')
              if (chosen.kind === 'windows' && this.lastWindows.length && namesAllWindows(words) &&
                  !namesWindowSet.test(words) && !namesNewShellWindow(words, terminals))
                throw new WindowPlanError('Use nth with all=true for the existing windows in this request.')
              if ((turn.batch || namesWindowSet.test(words) || this.lastWindows.length && namesAllWindows(words)) &&
                  chosen.kind === 'act' && ['type', 'key'].includes(chosen.action.do) &&
                  this.apps.terminals?.includes(chosen.action.app ?? prior?.app ?? currentApp ?? ''))
                throw new WindowPlanError('Shell input in a numbered window needs its checked window job.')
              const result = await desktop.execute(chosen, final, matches, {
                goal: stateGoal, pictureAuthority, batchWords: final ? words : undefined, terminals
              })
              if (web) web.stage = 'submitted'
              if (!currentStep()) return
              if ((chosen.kind === 'windows' || chosen.kind === 'nth' || chosen.kind === 'choose') && (!turn.windowQuestion?.approval || shellApproval))
                turn.windowQuestion = undefined
              if (desktop.spoken) {
                turn.batch = chosen.kind !== 'find'
                if (!desktop.uneventful || desktop.unnamed) this.speak(turn, desktop.spoken, true)
                desktop.spoken = undefined
              }
              const tree = before || desktop.state?.tree
              const title = chosen.kind === 'read' || chosen.kind === 'see' || chosen.kind === 'newChats' ? result : turn.actions.at(-1) ?? result
              this.rememberAction(turn, actionRecord(chosen, title, tree, words))
              // The next utterance may already have taken its snapshot
              // while this app was still launching. Keep the confirmed
              // foreground until the next fresh overview, even if an old
              // overview request is still in flight.
              if ('app' in chosen && chosen.app && desktop.state?.front === chosen.app &&
                  (chosen.kind === 'open' || chosen.kind === 'blank' || chosen.kind === 'site' || 'value' in chosen)) {
                this.frontRevision++
                this.overview = {
                  front: chosen.app,
                  running: [...new Set([chosen.app, ...(this.overview?.running ?? [])])].slice(0, 64),
                  windows: this.overview?.windows ?? []
                }
              }
              if (chosen.kind === 'open') {
                this.opened.push({ turn: turn.number, app: chosen.app })
                if (this.opened.length > 16) this.opened.shift()
                for (const word of controlWords(chosen.app)) turn.clickWords.add(word)
                if (!partial && !shortOf.test(result) && !result.includes('unconfirmed')) requestSteps?.record(nextApp(chosen.app))
              }
              turn.result = result.slice(0, 1024)
              if (reading) turn.resultDue ??= 'reading'
              if (query && chosen.kind === 'act' && chosen.action.text && turn.resultDue !== 'writing') {
                turn.resultDue = 'search-input'
                turn.search = chosen.action.text
              }
              let searchResult = chosen.kind === 'site' ? desktop.siteSearchResult : undefined
              if (turn.resultDue === 'search-input' && submit && turn.search && prior) {
                clearTimeout(turn.slow)
                searchResult = await desktop.waitForSearch(prior, turn.search)
              }
              if (!currentStep()) return
              if (searchResult === 'visible') {
                if (turn.resultDue !== 'reading' && turn.resultDue !== 'writing') turn.resultDue = turn.search = undefined
                if (chosen.kind === 'site') {
                  const host = readTabs(desktop.state?.tree ?? '').site
                  turn.siteSearch = { app: chosen.app, query: chosen.query.trim().toLowerCase(), host: host?.replace(/^www\./, '') }
                  siteSearchEnded = remaining === '' && !turn.resultDue
                }
              } else if (searchResult === 'unconfirmed' || searchResult === 'interrupted') {
                turn.resultDue = turn.search = undefined
                turn.blocked = turn.kept = true
                siteSearchEnded = true
                turn.result = searchResult === 'interrupted'
                  ? 'The page changed before I could check the search results.'
                  : 'The site didn’t show search results.'
                this.speak(turn, turn.result)
              } else if (searchResult === 'not-submitted') {
                turn.resultDue ??= 'search'
              }
              if (chosen.kind === 'newChats') {
                turn.resultDue = turn.stillToDo = undefined
                turn.closed = turn.kept = true
              }
              if (desktop.promptState) {
                turn.resultDue = turn.stillToDo = undefined
                turn.closed = turn.kept = true
                turn.result = desktop.promptState === 'draft' ? 'I typed the prompt and left it unsent.' : 'I pressed Return in the message box.'
                this.speak(turn, turn.result)
              }
              // Taken as finished, nothing is left to watch. Only for the rest of
              // this request: remembered, it makes a free shell look busy later.
              if (chosen.kind === 'windows' ? chosen.windows.some(w => w.job?.do === 'run') : chosen.kind === 'nth' && chosen.job?.do === 'run') {
                const later = turn.result.slice(0, 160)
                turn.result = turn.result.replace(/^Batch finished\./, 'Windows up, commands just started.').replaceAll(': done ', ': ')
                  .replace(/^Done: Running/, 'Done: command just started')
                turn.started = { now: turn.result.slice(0, 160), later }
              }
              // Find can require an answer, and scrolling after a look continues that read.
              turn.looked = chosen.kind === 'read' || chosen.kind === 'see' ||
                chosen.kind === 'find' && !desktop.uneventful ||
                turn.looked && reading
              if (!turn.looked) {
                turn.outcomes.push(turn.result.slice(0, 160))
                turn.ran = !desktop.promptState && !shortOf.test(turn.result)
                turn.confirmed = turn.ran && !turn.result.includes('unconfirmed')
                if (turn.resultDue === 'writing' && !query && chosen.kind === 'act' && chosen.action.do === 'type' &&
                    (turn.confirmed || desktop.promptState) && textToWrite &&
                    (' ' + speechWords(chosen.action.text ?? '').join(' ') + ' ').includes(' ' + textToWrite + ' ')) {
                  turn.writtenText = textToWrite
                  turn.resultDue = undefined
                }
                if (turn.ran && final) turn.stillToDo = remaining || undefined
                draftEnded = final && turn.confirmed && !turn.resultDue && remaining === '' &&
                  typedPurpose === 'draft-input' && chosen.kind === 'act' && chosen.action.do === 'type'
                turn.clicked = chosen.kind === 'act' && chosen.action.do === 'click'
                if (final && chosen.kind !== 'open' && (!turn.clicked || dated || chooser)) requestSteps?.record(false)
                turn.checkedClick = undefined
                if (final && !turn.led && turn.confirmed && chosen.kind === 'act' &&
                    chosen.action.do === 'click' && chosen.action.id) {
                  const spoken = ' ' + speechWords(goal).join(' ') + ' '
                  const left = remaining ? ' ' + speechWords(remaining).join(' ') + ' ' : ''
                  const prior = previouslyLeft ? ' ' + speechWords(previouslyLeft).join(' ') + ' ' : ''
                  const beforeView = window || (offered ? view(shared(offered, true), this.service.eyes?.up) : '') || before || ''
                  const controls = rowsIn(beforeView, true)
                  const clickedId = chosen.action.id
                  const pressed = controls.find(row => row.id === clickedId)
                  const repeatsPart = requestSteps?.repeats(remaining)
                  const stepDone = !dated && !chooser && requestSteps?.record(!!pressed && requestSteps.named(pressed.label))
                  const pressedWords = pressed ? controlWords(pressed.label) : []
                  const firstMatch = dated ? requestWords.findIndex(word => pressedWords.includes(word)) : -1
                  for (const word of [...pressedWords, ...(firstMatch > 0 ? requestWords.slice(0, firstMatch) : [])]) turn.clickWords.add(word)
                  const oldControl = controls.some(row => row.id !== pressed?.id && requestedControl(row.label))
                  const leftWords = remaining ? controlWords(remaining) : []
                  const followThrough = left !== spoken && left !== prior && leftWords.some(word => requested.has(word)) &&
                    (oldControl || !leftWords.some(word => turn.clickWords.has(word)))
                  if (dated && (left === spoken || remaining && !requestedControl(remaining))) turn.stillToDo = undefined
                  if (stepDone && requestSteps?.done && repeatsPart && pressed?.kind === 'button') turn.stillToDo = undefined
                  const spokenNext = stepDone ? requestSteps?.next : spokenParts.find(({ separate }) =>
                    separate.length && !separate.some(word => turn.clickWords.has(word)))?.text
                  turn.checkedClick = {
                    before: beforeView, done: !chooser && (!oldControl || !!stepDone && !!requestSteps?.done) &&
                      !turn.stillToDo && !spokenNext && !placingPicture,
                    dated: dated || undefined, chooser: chooser || undefined,
                    followThrough: followThrough || undefined, oldControl: oldControl || undefined, spokenNext
                  }
                  // A search can settle a destination the caller described without naming.
                  // The accepted link supplies the name, so it takes no extra model turn.
                  const previous = turn.steps.findLast(step => !step.startsWith('read '))
                  if (turn.checkedClick.done && !dated && pressed?.kind === 'link' &&
                      /^search(?:Here|New)? /.test(previous ?? '') && !turn.said.length) {
                    const name = pressed.label.split(/\s+[·|–—]\s+/u, 1)[0]!.trim()
                    const named = controlWords(name)
                    if (name.length <= 80 && named.length > 1 && named.some(word => !requested.has(word)) &&
                        speakable(name, text => this.service.fill.mask(text))) this.speak(turn, 'I chose ' + name + '.')
                  }
                }
                turn.rechecked = false
                if (turn.outcomes.length > 6) turn.outcomes.shift()
              }
              turn.steps.push(line.slice(0, 256))
              if (turn.steps.length > 24) turn.steps.shift()
              if (chosen.kind === 'overlay') {
                turn.actions.push(turn.result)
                if (turn.actions.length > 32) turn.actions.shift()
              }
              // Preserve the view for partials even if the request was
              // superseded. On final, the loop reads only when continuing.
              if (!this.card && (desktop.promptState || !turn.blocked && (partial || desktop.state?.tree)))
                await this.observe(turn, desktop)
            } catch (error) {
              if (!currentStep()) return
              if (error instanceof WindowPlanError) {
                turn.seen.delete(key)
                turn.ran = turn.confirmed = false
                turn.result = error.message
                turn.kept = true
                turn.windowQuestion = { text: error.question, approval: shellApproval }
                if (++turn.windowPlanErrors === 1) guided = true
                else {
                  turn.asked = turn.windowFailed = turn.blocked = turn.kept = true
                  this.speak(turn, error.question, true)
                }
                return
              }
              if (error instanceof WaitForWebFinal && web) {
                web.stage = 'prepared'
                turn.seen.delete(key)
                if (matches()) turn.deferredWeb = web
                turn.result = error.message
                return
              }
              if (error instanceof WaitForWindowFinal) {
                turn.seen.delete(key)
                invalid = true
                return
              }
              if (error instanceof MissingMark && !this.models[0]?.images) {
                turn.result = error.message
                // Not being on screen is the answer, for any model.
                if (turn.final) {
                  this.speak(turn, error.message)
                  this.finish(turn)
                } else turn.seen.delete(key)
                return
              }
              if (error instanceof FindViewOnly) turn.seen.delete(key)
              turn.ran = turn.confirmed = false
              turn.result = error instanceof LiveHalt ? error.message : 'Could not complete the step.'
              if (batchCount || chosen.kind === 'newChats') {
                turn.blocked = turn.kept = true
                this.speak(turn, turn.result)
              }
              if (turn.result.startsWith(REFUSE_SECURE) && turn.final) {
                // This step still holds the computer, so the sign-in gets a turn of its own.
                this.finish(turn)
                return void this.signInAlone(undefined, '', true)
              }
              if (chosen.kind === 'picture' && keptPrivate(turn.result)) {
                turn.blocked = turn.kept = true
                this.speak(turn, turn.result, true)
              }
              // A refusal, a takeover or a missing permission binds every model.
              if (isFinal(turn.result)) turn.blocked = turn.kept = true
              if (error instanceof LaunchFailure || windowTool(chosen)) {
                turn.windowFailed = turn.blocked = true
                // The chat can look into an app that won't start. Its own
                // attempt at a layout the window refused would end the same.
                turn.kept = !(error instanceof LaunchFailure)
                this.speak(turn,turn.result,true)
              }
              invalid = true
            } finally {
              if (currentStep() && turn.pending === line && turn.pendingWords === words)
                turn.pending = turn.opening = turn.pendingWeb = undefined
            }
          })
          return true
        },
        speech: (sentence, tail) => {
          // Only the winning tool may speak on a growing prefix. A
          // replaced snapshot or a rewritten phrase loses its voice.
          if (!prefix(tokens, turn.tokens) || turn.windowFailed) return
          // The caller sees a step happen, and the pass-on has its own line.
          if (held || heldClick || tool && !speaksFor.has(tool.kind)) return
          if (respond && !signal.aborted && matches() && !this.card && !turn.said.length && !turn.pending && !turn.steps.length) {
            // Words that are already final have nobody left to talk over.
            this.speak(turn, sentence, true, tail, !turn.final)
            if (turn.ready || turn.said.length) turn.earlyReply = words
            return
          }
          if (!tool && (pending || partial) && !withdrawn) return
          // A watch shows nothing on screen. Its promise waits until it stands.
          if (tool?.kind === 'watch') {
            if (!invalid && !duplicate) void turn.running?.then(() => {
              if (!invalid && !guided && !turn.blocked && !turn.said.length && this.active.has(turn) && !signal.aborted) this.speak(turn, sentence)
            })
            return
          }
          if (turn.asked && !tool && recheck()) { question = { sentence, tail }; return }
          if (!signal.aborted && !invalid && (turn.said.length < 2 || turn.resultDue)) {
            const before = turn.said.length
            this.speak(turn, sentence, false, tail)
            if (turn.said.length > before && (turn.resultDue !== 'writing' || turn.asked)) turn.resultDue = turn.search = undefined
          }
        }
      }
      const attempt = (retry = false) => {
        nextPart = undefined
        disposition = undefined
        return ahead && !retry ? decide([ahead.model(this.models[0]!)], input, frame, signal, turn.trace, output)
          : decide(this.models, input, frame, signal, turn.trace, output, this.limit, retry)
      }
      // Re-enter the normal parser, permissions and input lock. A matching
      // final transcript does not need another round trip before dispatch.
      let decision: Awaited<ReturnType<typeof decide>>
      const knownPicture = work && kept && !turn.blocked && !pending
        ? nextPicture(work, kept, turn.picturesBefore!, captured, turn.steps, current ?? offered, words) : undefined
      const localPicture = knownPicture && !turn.steps.includes(knownPicture.line) ? knownPicture : undefined
      // The completed press and the caller’s next explicit switch settle the app.
      // Go through the same parser and input lock as a model-selected open.
      const localSwitch = !partial && !this.plan && !this.card && !pending && !turn.blocked && !turn.truncated &&
        !placingPicture && checkClick?.spokenNext && checkClick.spokenNext === progress?.next &&
        requestedSwitch && requestedSwitch !== currentApp
        ? { line: 'open ' + requestedSwitch, left: progress.later.join(' then ') } : undefined
      const saved = planned !== undefined ? { line: planned } : localPicture ?? localSwitch ?? prepared ?? reuse
      if (saved && saved === prepared) {
        nextPart = prepared.left
        disposition = prepared.disposition
      }
      if (saved && saved === localSwitch) nextPart = localSwitch.left
      if (saved && saved === reuse) nextPart = reuse.left
      const savedFind = changeFind && saved && /^find(?:ToOpen|ToChange)? /.test(saved.line)
      const savedLine = savedFind ? saved.line.replace(/^\S+/, 'findToChange') : saved?.line
      if (savedLine && (output.tool(savedLine) || planned !== undefined)) {
        const complete = !savedFind && planned === undefined &&
          (saved === localSwitch ? !localSwitch?.left : localPicture?.complete ?? (!prepared && reuse?.last === true))
        decision = { tool: true, more: !complete, wait: false, complete, speech: false }
      } else decision = await attempt()
      if (stagedLook && decision?.tool) stagedLook.last = decision.complete && !decision.more
      signal.throwIfAborted()
      if (planned !== undefined) {
        await turn.running
        signal.throwIfAborted()
        // Refused or stopped: that holds for both heads, and the fast one says so.
        if (turn.kept) turn.led = false
        else if (turn.blocked) {
          this.handoff(turn, turn.result)
          break
        } else if (!duplicate && (invalid || !turn.ran && !turn.looked)) turn.stale = true
        continue
      }
      // Retry an empty or malformed final decision once, through the same
      // request limiter. A dispatched tool or spoken output is never replayed.
      // A rejected command suppresses its accompanying speech. Its JSON
      // can be valid even when the desktop parser rejects the arguments.
      const rejectedCommand = invalid && !tool && !decision?.tool
      if (!partial && !tool && (!decision || rejectedCommand) &&
          (rejection === undefined || rejection === 400 || rejection === 422)) {
        await sleep(75, undefined, { signal })
        rejection = undefined
        invalid = false
        decision = await attempt(true)
        signal.throwIfAborted()
      }
      if (!partial && invalid && !tool && !decision?.tool)
        turn.result = 'Tool unavailable or invalid. Use installed apps only. If missing, name a website or a close alternative.'
      // A plain wait is consumed by the decoder without a tool callback.
      if (partial && decision?.wait && !turn.final) turn.holdUntilFinal = undefined
      if (respond) return
      if (!decision) {
        turn.retryAt = Date.now() + Math.min(1200, 300 * 2 ** Math.min(turn.errors++, 2))
      } else {
        turn.retryAt = turn.errors = 0
      }
      if (reconsider) continue
      if (heldClick) {
        if (checkClick?.dated && !turn.rechecked) {
          turn.rechecked = true
          turn.result = 'The dated item is already selected. Use the separate control for the remaining step.'
          if (current?.tree && !turn.observed?.arrived) await this.lookAgain(turn, signal, desktop => desktop.settled(true))
          continue
        }
        if (!turn.rechecked && !turn.observed?.arrived && current?.tree && !checkClick?.done) {
          turn.rechecked = true
          let more = false
          await this.lookAgain(turn, signal, async desktop => { more = await desktop.newer(current.tree) }, false)
          signal.throwIfAborted()
          if (more && !turn.blocked) continue
        }
        if (checkClick?.dated && turn.stillToDo && !turn.said.length)
          this.speak(turn, 'I selected the item, but couldn’t finish the next step.')
        settled = !turn.blocked
        break
      }
      if (doubt) {
        // Nothing fits, right after a click. What it brings may have come in since, or still be on its way.
        turn.rechecked = true
        const seen = current?.tree ?? ''
        let more = false
        await this.lookAgain(turn, signal, async desktop => { more = await desktop.newer(seen) })
        signal.throwIfAborted()
        if (more && !turn.blocked) {
          turn.asked = false
          turn.result = 'The window was still changing. It shows more now: go on with that.'
          continue
        }
        if (question) this.speak(turn, question.sentence, false, question.tail)
        else this.handoff(turn, failures ? turn.result : undefined)
      }
      if (turn.handoff || turn.kept && turn.said.includes(NO_MODEL) || withdrawn || tool?.kind === 'stop') break
      if (turn.led) {
        await turn.running
        signal.throwIfAborted()
        continue
      }
      if (partial && tool?.kind !== 'read') {
        // Only a confirmed, explicitly terminal action can satisfy a
        // matching commit. A new transcript always gets its own decision.
        if ((decision?.complete || decision?.more) && matches() && !invalid && !duplicate && !turn.holdUntilFinal && !shellApprovalPending) {
          const success = Promise.resolve(turn.running).then(() =>
            !invalid && !duplicate && !turn.blocked && !turn.deferredWeb && !turn.deferredInput &&
            (!web || web.stage === 'submitted'), () => false)
          if (decision.complete && !decision.more && !textToWrite && (turn.answered || turn.ready || tool) && (!tool || decision.tool))
            turn.completion = success
          else if (decision.more && tool && decision.tool && turn.running && turn.steps.length < 24)
            turn.continuation = success
        }
        return
      }
      if (checkClick?.spokenNext && decision?.complete && !tool && !turn.asked && !turn.blocked && !turn.rechecked) {
        turn.rechecked = true
        turn.result = 'The click landed. Check the separate instruction in the caller’s words before finishing.'
        continue
      }
      if (!partial && decision?.complete && !tool && turn.ready) this.confirm(turn)
      if (tool?.kind === 'picture' && !partial) {
        await turn.running
        signal.throwIfAborted()
      }
      // A picture that is only held, or an app that is only open, is not the end of the request.
      const halfPicture = tool?.kind === 'picture' && !invalid && !duplicate && (pictureLoose(words, turn.steps) || tool.steps.at(-1)!.do === 'open')
      // A copy, a file or a picture only kept shows nowhere on the screen, so that one gets a line.
      if (tool?.kind === 'picture' && turn.final && !invalid && !duplicate && !turn.blocked && !halfPicture && ['copy', 'save', 'grab'].includes(tool.steps.at(-1)!.do) && !turn.said.length)
        this.speak(turn, turn.result!.split(/(?<=\.) /).at(-1)!, true)
      if (!partial && decision?.complete && (tool || turn.answered)) {
        await turn.running
        signal.throwIfAborted()
        const placed = (tool?.kind === 'windows' || tool?.kind === 'nth' || tool?.kind === 'choose') && turn.confirmed && !turn.resultDue
        const navigation = tool && 'value' in tool && (tool.kind === 'url' || tool.kind === 'tab') && nextPart === ''
        if (navigation && !invalid && !duplicate && !turn.blocked && !turn.resultDue &&
            turn.ran && turn.observed?.urlVerified === false) {
          this.speak(turn, 'I sent the address, but the page hasn’t loaded yet.')
          settled = true
          break
        }
        if ((turn.answered || checkClick || placed) && !turn.checkedClick?.spokenNext && !invalid && !guided && !duplicate && !halfPicture && !turn.blocked && !picturePending() &&
            (!tool || decision.tool)) { settled = true; break }
      }
      if (decision?.wait) {
        if (turn.final) {
          if (turn.running) await turn.running
          if (turn.resultDue) break
          // "Forget the speech" can sound like talk to somebody else.
          if (!turn.reviewedSilence && !turn.said.length && !turn.steps.length && !turn.ready && matches() && this.jobs.open.length) {
            turn.reviewedSilence = true
            continue
          }
          if (!signal.aborted) {
            this.unready(turn)
            if (turn.windowQuestion && !turn.asked) {
              turn.asked = true
              this.speak(turn, turn.windowQuestion.text, true)
            }
            this.finish(turn)
          }
        }
        return
      }
      if (!matches() || partial && turn.final) return
      if (!decision && checkClick?.done && !turn.blocked) { settled = true; break }
      if (!decision && invalid && turn.final && failures++ < 1) { turn.blocked = true; continue }
      if (!decision) {
        if (turn.final) {
          // The service going away is not a place to stop, at the start or
          // halfway. Without a chat model the plain notice is all there is.
          if (passable && (turn.steps.length || this.chat?.connected?.(this.picked) !== false)) {
            const halfway = turn.steps.length > 0
            this.stuck(turn, halfway ? 'The fast model stopped answering halfway.'
              : 'The fast voice model is not answering, so nobody has judged these words yet. They may be a small step on the Mac, a short question or a remark that needs only a brief reply.')
            if (turn.handoff && !halfway && !turn.said.length) this.speak(turn, slower)
            if (turn.led) continue
            break
          }
          this.notice(turn, rejection ?? 400)
          this.finish(turn)
        }
        return
      }
      if (turn.running) await turn.running
      signal.throwIfAborted()
      if (turn.observed?.promptState || siteSearchEnded || draftEnded) { settled = true; break }
      if (!partial && tool?.kind === 'act' && turn.observed?.itemStateSatisfied && !turn.resultDue && !turn.blocked && !invalid && !duplicate) {
        settled = true
        break
      }
      if (tool && tool.kind === 'act' && tool.action.do === 'click' && turn.checkedClick && !turn.resultDue &&
          !turn.blocked && !invalid && !duplicate) {
        // The helper accepted a named press. With no remaining work the
        // caller can see the result as it arrives, without another decision.
        if (turn.checkedClick.done && !turn.checkedClick.dated) {
          settled = true
          break
        }
        const nextTarget = requestSteps?.next && targets.switchDestination(requestSteps.next)
        // A named next app does not depend on what the previous click loads.
        if (!placingPicture && nextTarget && nextTarget !== turn.observed?.state?.app) continue
        if (turn.observed && !turn.observed.state?.tree)
          await this.look(turn, signal, false, false, !!(turn.stillToDo || requestSteps?.progress?.next) &&
            !turn.checkedClick.dated && !turn.checkedClick.oldControl)
        signal.throwIfAborted()
        if ((turn.checkedClick.spokenNext || placingPicture || turn.stillToDo && emptyComposer(turn.observed?.state)) && !turn.blocked) continue
        if (!turn.observed?.arrived && !turn.blocked && (!turn.checkedClick.dated || turn.checkedClick.done) &&
            !turn.checkedClick.chooser && !turn.checkedClick.oldControl) {
          settled = true
          break
        }
      }
      if (guided) continue
      if (pending && turn.final && (!tool || duplicate)) continue
      if (partial) {
        // A partial never authorizes a follow-on action without a fresh
        // snapshot. A final has the full set of tools and the new view.
        if (turn.final || invalid || duplicate || !matches() || !decision.more || tool?.kind !== 'read') return
      }
      if (tool?.kind === 'read' || tool?.kind === 'see') {
        const tree = turn.observed?.state?.tree
        if (tree && tree === lastRead) {
          turn.result = 'The window did not change after another look.'
        }
        lastRead = tree
      }
      if (tool?.kind === 'picture' && turn.kept && turn.said.length) break
      const needAnswer = turn.final && !turn.answered
      if (turn.open) break
      if (turn.blocked && !needAnswer && (!decision.tool || turn.said.length > 1)) break
      if (duplicate && !decision.more && !needAnswer && !turn.result?.includes('unconfirmed')) { settled = true; break }
      if (invalid || duplicate || !decision.tool && needAnswer) {
        if (++failures > 2) break
        if (invalid) turn.result ??= 'Invalid tool. Check its arguments or explain what is missing.'
        else if (!turn.blocked) turn.result = duplicate ? tool?.kind === 'open' && this.service.eyes?.up && turn.observed?.state?.front === tool.app
          ? tool.app + ' is open and in front already, window is what it shows now. Do the next part of words in there, by ID or with pick.' : 'That action is already complete. Continue with the next unmet part or finish.' : 'Final words received. Give a direct answer, specific clarification or limitation.'
        if (failures === 2) turn.blocked = true
      } else if (!decision.more && !needAnswer && !halfPicture && !(tool?.kind === 'act' && tool.action.do === 'key') && tool?.kind !== 'read' && tool?.kind !== 'see' &&
          !(tool?.kind === 'latest' && turn.result?.includes('unconfirmed'))) { settled = true; break }
      // Only a continuing decision needs another screen capture. Reacquire
      // the helper if a different turn used it while the model was talking.
      if (turn.observed && !turn.observed.state?.tree && !turn.blocked) await this.look(turn, signal)
    }
    if (!partial && !signal.aborted) {
      if (turn.windowQuestion && !turn.asked) {
        turn.asked = true
        this.speak(turn, turn.windowQuestion.text, true)
      }
      if (turn.standing && !turn.said.length && !turn.blocked) this.stuck(turn)
      if (!turn.open && !turn.handoff && !turn.kept && !turn.truncated && !this.plan && (turn.blocked || !settled && (!turn.said.length || turn.resultDue))) {
        // The steps are used up, so the second head has no more turns here.
        turn.led = true
        this.stuck(turn, turn.result)
      }
      if (turn.open) return this.finish(turn)
      if (turn.handoff) this.acknowledgeHandoff(turn)
      else if ((!turn.said.length || turn.resultDue) && !settled) this.speak(turn, 'I couldn’t complete that request. Please try again.')
      this.finish(turn)
    }
  }

  private acknowledgeHandoff(turn: Turn) {
    if (this.passedOn || turn.said.length && !turn.resultDue) return
    this.speak(turn, passedOn)
    this.passedOn = true
  }
}
