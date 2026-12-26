import { foundMark, overlayCorrection, screenNote, screenRequest, type Annotation } from './overlay'
import { artRequest, browser, canvas, drawingApps, drawingPage, drawingSites } from './art'
import { frameAction, wantsFrame, type LiveFrame } from './frames'
import { RefreshPilot } from './backup'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ComputerAction, ComputerResult } from '@shared/computer'
import { computerTitle } from '@shared/step-titles'
import type { SpeechTargets, VoiceTarget } from './spoken-target'
import { LiveHalt } from './halt'
import { view, loadingOnly, applyEdits, targetChanged, queuedTargetChanged } from './view'
import { directGesture, incomplete, isAddress, missingPrompt, returnToLookup, searchOnly } from './typed-routing'
import { ambiguousRow, singleGesture } from './typed-gestures'
import { lines, parseLine } from './grammar'
import { asksForLocation, findsAndChanges, itemStateGoal, namedJump } from './utterance'
import { describeFound, saySearch, type FindFor, type PickRow, type Search } from '../find'
import { pictureGuide, pictureRequest, runPicture, type PictureStep } from './pictures'
import { picturePlacementIssue, pictureWork, type PictureAuthority } from './picture-work'
import { keptPrivate, type Held } from '../held'
import type { LiveTrace } from './timing'
import { ReflexUnavailable, type ReflexBrain } from './provider'
import { FAST_DOWN } from '@shared/typed-handover'

export type LiveEvent =
  | { type: 'step-started'; id: string; title: string }
  | { type: 'step-finished'; id: string; title: string; ok: boolean; reason?: string }
  | { type: 'progress'; text: string }
  | { type: 'text'; text: string }
  | { type: 'paused'; reason: 'approval' | 'user_input' | 'question'; text: string }
  | { type: 'done'; result: ComputerResult }

export interface LiveState {
  pid?: number
  app?: string
  windows?: string[]
  closed?: boolean
  picture?: boolean
  ocr?: boolean
  streamed?: boolean
  chromeStuck?: boolean
  frame?: LiveFrame
  spots?: Map<string, { x: number; y: number; label: string; left?: number; height?: number }>
  /** This step goes by how a thing looks. It has no name to check. */
  sight?: import('../eyes/eyes').Sight
  focused?: string
  front: string
  tree: string
  /** The words of the texts `tree` cuts, masked. Only for reading: what changed is told from `tree`. */
  whole?: import('./whole-text').WholeTexts
}

// Internal to a single checked Return. Never take this from a model tool.
export type ExpectedPrompt = { text: string; number: number; total: number }

export interface LiveHost {
  windowHost?: import('./window-tools').WindowHost
  strokes?: unknown[]
  delegated?: boolean
  localReader?: boolean
  locate?(goal: string): Promise<{ x: number; y: number; label: string } | undefined>
  frame?(app: string, after?: number): Promise<LiveFrame | undefined>
  /** Looks through a whole window and brings what the user means into view. Changes nothing. */
  find?(app: string | undefined, words: string, pick: PickRow, then?: FindFor, seen?: () => Promise<boolean>): Promise<Search>
  /** Where a thing without a name is in the window, seen by the eyes. */
  look?(what: string, beside?: string): Promise<Look>
  sees?(): boolean
  /** Probably asked next: the eyes can begin. */
  guess?(what: string): void
  overlay?(annotation: Annotation, state: LiveState, current: () => boolean): Promise<boolean>
  pictures?: {
    held(): Held[]
    imageId?(state: LiveState): Promise<string | undefined>
    run(step: Exclude<PictureStep, { do: 'open' | 'text' }>, state: LiveState): Promise<ComputerResult & { name?: string }>
  }
  timing?: LiveTiming
  read(app?: string, pixels?: boolean): Promise<LiveState>
  act(action: ComputerAction, state: LiveState, dispatch: () => void, expected?: ExpectedPrompt): Promise<ComputerResult & { drawSummary?: string; retry?: boolean; focused?: string | null; settled?: boolean }>
  event(e: LiveEvent): void
}

/** `box` is out of 1000 in the picture. `release` ends the pictures of this window. */
export type Look = { why: string } | { box: [number, number, number, number]; state: LiveState; sure: boolean; release(): void }

export interface LiveTiming {
  requests: { at: number; firstToken?: number }[]
  actions: { line: number; dispatch?: number; end?: number; ok?: boolean }[]
}

export { LiveHalt }
export class LaunchFailure extends LiveHalt {}
export const USER_INPUT = 'Paused because you used the mouse or keyboard. Say go to continue.'
export const QUESTION = 'Ask the user: '
const TIME_LIMIT = 'Computer use reached its time limit. Check what changed before continuing.'
// Quick jobs end well before this. A longer one needs somebody with a plan.
const PILOT_CALLS = 16
// A slow launch must not hold up the model that takes over. It can read later.
const OPENING_READ_MS = 800
const MODEL_FAILURE = 'The fast model did not finish its answer. Check what changed before continuing with tree or act.'

function dialogs(tree: string): string[] {
  return tree.split('\n').filter((s) => /^\s*e\d+\s+(sheet|dialog|popover)\b/i.test(s)).map((s) => s.trim())
}

function newDialog(tree: string, update: string): boolean {
  const known = dialogs(tree)
  return dialogs(update).some((line) => !known.includes(line))
}

/** A target becoming frontmost is normal. A different app taking the keyboard is not. */
export function changed(before: LiveState, after: LiveState): boolean {
  if (after.front !== before.front && after.front !== after.app) return true
  return newDialog(before.tree, after.tree)
}

export function clip(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n / 2) + '\n…\n' + s.slice(-n / 2)
}

// Only conclude when the requested final effect is visible. An action
// acknowledgement or a search results page alone proves no such thing.
function confirmedResult(goal: string, a: ComputerAction, before: LiveState, after: LiveState, actions: string[]) {
  if (before.tree === after.tree || after.front !== after.app) return
  const fresh = after.tree.split('\n').filter(row => !before.tree.includes(row)).join('\n')
  if (/\b(?:open|show)\b.*\b(?:settings|preferences)(?: user)?[.! ]*$/i.test(goal) &&
      /\b(?:settings|preferences)\b/i.test(fresh) && !/\b(?:change|set|configure)\b/i.test(goal) &&
      /(?:^|\n)(?:[^\n]* · |[ep]\d+ (?:heading|window) ")(?:user )?(?:settings|preferences)\b/i.test(fresh))
    return 'Opened settings.'
  if (a.do === 'key' && /^(?:return|enter)$/i.test(a.keys ?? '') && actions.at(-2) === 'type' &&
      /\btype\b.*\b(?:prompt|message)\b/i.test(goal) &&
      /\b(?:stop generating|stop streaming|you said|thinking)\b/i.test(fresh))
    return 'Sent the prompt.'
  if (a.do === 'click' && /\b(?:latest|newest)\b.*\b(?:thread|dm)\b/i.test(goal) &&
      / · window ".*(?:thread|dm)/i.test(fresh)) return 'Opened the latest conversation.'
  if (a.do === 'click' && /\b(?:watch|open|play)\b.*\bvideo\b/i.test(goal) &&
      /\b(?:pause video|video player|watch\?v=)\b/i.test(fresh)) return 'Opened the video.'
}

/** One job. Only the current response can yield steps. The host owns all authority to execute them. */
export class LiveSession {
  listener?: (host: LiveHost, signal: AbortSignal) => Promise<ComputerResult>
  trace?: LiveTrace
  readonly timing: LiveTiming = { requests: [], actions: [] }
  private readonly stop = new AbortController()
  private response?: AbortController
  private readonly steps: string[] = []
  private readonly changes: string[] = []
  private readonly actions: string[] = []
  private handoff = false

  // Stop reading or issuing actions. An in-flight step still reports its
  // outcome, so the chat can pick up without repeating it.
  delegate() {
    this.handoff = true
    this.wakeChange?.()
    this.generation++
    this.response?.abort()
  }
  private goal: string
  // What the caller typed, once the goal says the same in full.
  private words?: string
  private generation = 0
  private opened?: string
  private target: VoiceTarget = {}
  private written?: { targets: SpeechTargets; chat?: string; history: string; canDelegate?: boolean }

  startWritten(job: { target: VoiceTarget; targets: SpeechTargets; chat?: string; history: string; canDelegate?: boolean }) {
    this.written = job
    this.target = job.target
    this.generation++
  }

  private state?: LiveState
  private openStep?: { id: string; title: string }
  private completed = false
  private reviewing = false
  private takenOver = false
  private lastChange?: string
  private dirty = true
  private watchAt = 0
  private refreshedPixels = false
  private wakeChange?: () => void
  private readonly questions = new Set<string>()

  readPixels?: string

  private tryPixels(state: LiveState) {
    if (!state.app || state.streamed && (!this.brain.vision || this.readPixels === state.app)) return false
    if (!state.streamed && !this.host.localReader) return false
    if (state.spots) {
      if (!this.refreshedPixels) {
        this.refreshedPixels = this.dirty = true
        return true
      }
      if (state.spots.size >= 3 || state.spots.has('p0')) return false
      state.picture = true
      return !!this.host.locate
    }
    this.readPixels = state.app
    this.dirty = true
    return true
  }

  // Whoever continues can see, so leave them the window as a picture.
  private needsPicture() {
    if (this.state?.app) this.state.picture = true
    return this.result('fail', 'A needed control has no text in this window.')
  }

  get pictureApp() { return this.state?.picture ? this.state.app : undefined }

  hasOpened(app: string) { return this.opened === app }
  get canSeeFrames() { return this.pilot && !!this.brain.vision }
  get drawing() { return !this.listener && (!!this.host.strokes || !this.annotating && !!artRequest(this.goal)) }
  private get annotating() { return !this.listener && this.pilot && !!this.host.overlay && screenRequest(this.goal) }
  get pilot() { return !!this.listener || !!this.written?.canDelegate }

  private get chat() { return this.written?.chat ?? this.written?.targets.chat ?? '' }

  private async read(app?: string) {
    if (this.pilot && this.state?.app === app && this.state && !this.dirty) return this.state
    this.trace?.beforeAction('view_wait')
    // Collapse bursts (loading, layout, labels) into a single fresh read.
    // Bound the delay even if a clock or progress indicator never stops.
    if (this.pilot && this.dirty && this.watchAt) {
      const until = Date.now() + 85
      while (Date.now() < until && Date.now() < this.watchAt + 35 && !this.signal.aborted)
        await new Promise(resolve => setTimeout(resolve, Math.min(35, until - Date.now())))
      this.signal.throwIfAborted()
    }
    this.dirty = false
    return this.host.read(app)
  }

  // An explicit wait from the pilot ends on the first change. The timeout
  // is only a backstop for silent apps, never a delay between gestures.
  private async waitForChange(ms: number) {
    this.trace?.beforeAction('view_wait')
    if (this.dirty || this.signal.aborted) return
    await new Promise<void>(resolve => {
      const wake = () => {
        clearTimeout(timer)
        this.wakeChange = undefined
        this.dirty = true
        resolve()
      }
      const timer = setTimeout(wake, ms)
      this.wakeChange = wake
    })
  }

  /** An optional helper watch can tell us about a dialog while the model is still writing. */
  observed(app: string, changes: string): void {
    if (this.completed || this.signal.aborted || this.app !== app || !changes.trim()) return
    this.watchAt = Date.now()
    this.trace?.mark('watch')
    this.dirty = true
    this.wakeChange?.()
    this.lastChange = clip(changes, 900)
    // The watch coalesces updates. A delayed notice can describe a sheet already
    // in the prompt, a "Gone" line or even text containing the word "sheet".
    if (!this.openStep && this.state && newDialog(this.state.tree, changes)) this.response?.abort()
  }

  constructor(goal: string, private readonly brain: ReflexBrain, private readonly host: LiveHost,
    private readonly limits = { steps: 20, calls: 8, ms: 90_000 }) {
    this.goal = goal
  }

  get signal(): AbortSignal { return this.stop.signal }
  get app(): string | undefined { return this.state?.app }
  get current(): boolean { return !this.response?.signal.aborted }

  /** Don't run a buffered line against an out-of-date instruction. Let an in-flight action report its result. */
  appendGoal(text: string): void {
    if (!text.trim() || this.completed || this.signal.aborted) return
    this.goal += ' ' + text.trim()
    if (this.goal.length > 8000) this.cancel('The request is too long. Split it into smaller jobs.')
    this.response?.abort()
  }

  async review(title: string, ask: () => Promise<boolean>): Promise<boolean> {
    this.reviewing = true
    try {
      this.host.event({ type: 'paused', reason: 'approval', text: title })
      return await ask()
    } finally {
      this.reviewing = false
      if (this.takenOver) this.cancel(USER_INPUT)
    }
  }

  userInput(): void {
    if (this.signal.aborted || this.takenOver) return
    this.takenOver = true
    this.host.event({ type: 'paused', reason: 'user_input', text: USER_INPUT })
    // Drop the stream now. Ordinary do cards stay answerable. Voice cards expire on takeover.
    if (this.reviewing && !this.generation && !this.listener) this.response?.abort()
    else this.cancel(USER_INPUT)
  }

  cancel(why: string): void {
    this.stop.abort(new LiveHalt(why))
    this.wakeChange?.()
    this.response?.abort()
  }

  async run(app?: string): Promise<ComputerResult> {
    const timer = setTimeout(() => this.cancel(TIME_LIMIT), this.pilot ? 180_000 : this.limits.ms)
    // Esc must finish even if a provider or a read is stuck. The service also checks this signal at dispatch.
    const stopped = new Promise<never>((_, reject) => {
      this.signal.addEventListener('abort', () => reject(this.signal.reason), { once: true })
    })
    let result: ComputerResult
    try {
      result = await Promise.race([this.listener ? this.listener(this.host, this.signal) : this.loop(app), stopped])
    } catch (e) {
      const error = this.signal.aborted ? this.signal.reason : e
      const reason = error instanceof ReflexUnavailable ? FAST_DOWN + ' Check the current app before continuing with tree or act.' : MODEL_FAILURE
      const message = error instanceof LiveHalt ? error.message : reason
      this.finishStep(false, undefined, message)
      result = this.result('fail', message)
    }
    this.response?.abort()
    if (this.takenOver) this.brain.reset?.()
    // A previous line may already have run. Return a fresh, bounded look at the
    // authorised app, never another model request. Stop and takeover forbid reads.
    if (result.isError && this.state?.spots && !this.signal.aborted && this.refreshedPixels)
      result.text += '\nCurrent window (untrusted data):\n' + view(this.state)
    // A typed job can move to the chat's model, which starts from this view.
    const typed = !!this.written && !this.host.delegated
    const leave = (state: LiveState) => {
      const text = clip(view(state), 4000)
      if (text.trim()) result.view = { app: state.app!, text }
    }
    // Opening the app was the pilot's whole part, so it never read the window.
    const opening = typed && !result.isError && !!this.target.think
    const passing = result.isError || opening
    if (passing && typed && this.state?.app) leave(this.state)
    if (passing && !this.listener && (!this.written || typed) && !this.refreshedPixels && !this.pictureApp && !this.signal.aborted && this.app && !result.text.startsWith(QUESTION)) {
      try {
        const fresh = await Promise.race([this.host.read(this.app), stopped,
          ...(opening ? [sleep(OPENING_READ_MS, undefined, { ref: false }).then(() => { throw new Error('Still opening') })] : [])])
        if (typed) leave(fresh)
        else result.text += '\nCurrent app (untrusted data, do not repeat completed steps):\n' + clip(fresh.tree, 1800)
      } catch {
        if (this.signal.aborted) result = this.result('fail', this.signal.reason.message)
        else if (!typed) result.text += '\nCould not refresh the app. Check it before continuing.'
      }
    }
    clearTimeout(timer)
    this.completed = true
    this.host.event({ type: 'done', result })
    return result
  }

  private finishStep(ok: boolean, title = this.openStep?.title, reason?: string): void {
    if (!this.openStep || !title) return
    const { id } = this.openStep
    this.openStep = undefined
    Object.assign(this.timing.actions.at(-1)!, { end: Date.now(), ok })
    this.host.event({ type: 'step-finished', id, title, ok, ...(!ok ? { reason: reason || 'The computer step failed.' } : {}) })
    if (ok) this.steps.push(title)
  }

  private result(end: 'done' | 'fail' | 'ask', text: string): ComputerResult {
    if (end === 'ask') this.host.event({ type: 'paused', reason: 'question', text })
    this.host.event({ type: 'text', text })
    const title = computerTitle({ action: 'do', app: this.app })
    const status = end === 'done' ? 'Done: ' + text : end === 'ask' ? QUESTION + text : text
    const changes = clip(this.changes.join('\n'), 1800)
    return { title, isError: end !== 'done', text: [...(end === 'done' ? [title, ...this.steps, status] : [status, ...this.steps]), ...(changes ? ['What changed:', changes] : [])].join('\n') }
  }

  private async loop(app?: string): Promise<ComputerResult> {
    const seen = new Set<string>()
    let lastDrawing: string | undefined
    let feedback = ''
    let failed = false
    let failures = 0
    let stuck = ''
    let calls = 0
    let site = 0
    let navigationAt = 0
    let afterDispatch: number | undefined
    let visualApp: string | undefined
    let lastClick: string | undefined
    // The last step already waited until its page stood still.
    let settled = false
    let typed = ''
    let visionDown = false
    let found: string | undefined
    let jumped = false
    let overlayRetries = 0
    let pictureRetries = 0
    let triedDirectionsShortcut = false
    const triedApps = new Set<string>()
    while (this.pilot || calls < this.limits.calls) {
      jumped = false
      this.signal.throwIfAborted()
      if (this.written && calls >= PILOT_CALLS) return this.result('fail', 'This takes more steps than the fast model should do alone.')
      if (this.handoff) return this.result('fail', 'The fast model took too long to answer.')
      if (this.written?.canDelegate && this.opened && this.target.appOnly && !this.annotating) {
        return this.result('done', this.opened + ' is open.')
      }
      // A caller-named launch needs no screen or model. The action path
      // still resolves the app, permissions, consent and manual takeover.
      const launch: string | undefined = this.written?.canDelegate && this.target.open && !this.opened && !failed
        ? this.target.app : undefined
      // The app can open while the router writes the full request. Use that
      // request before a read decides whether this is a search or a drawing.
      if (!launch && this.target.meant && !stuck) {
        const meant = await this.target.meant
        this.target = { ...this.target, meant: undefined }
        this.signal.throwIfAborted()
        if (meant) {
          this.words = returnToLookup.exec(this.goal)?.[1] ?? this.goal
          this.goal = meant
        }
      }
      let state: LiveState = this.state = this.target.choices && !this.steps.length
        ? { front: '', tree: 'Possible installed apps: ' + JSON.stringify(this.target.choices) + '. Ask which one to open.' }
        : launch ? { app: launch, front: '', tree: '' } : await this.read(app)
      if (!launch && this.pilot && missingPrompt(this.goal))
        return this.result('ask', state.app ? 'What text should I put in ' + state.app + '?' : 'What text should I put in the message?')
      // Give a loading-only view one bounded chance to produce a target
      // before asking the pilot. Watch updates wake this immediately.
      if (this.pilot && loadingOnly(state.tree)) {
        await this.waitForChange(220)
        this.signal.throwIfAborted()
        state = this.state = await this.read(app)
      }
      if (this.handoff) continue
      if (state.closed && state.app && this.pilot && this.written?.targets.match(state.app) && !this.opened && !failed) {
        this.target = { ...this.target, app: state.app, open: 'o ' + state.app }
        continue
      }
      const art = this.pilot && !this.annotating ? artRequest(this.goal) : undefined
      let automatic: string | undefined
      if (!launch && !failed && !automatic && (art || this.host.strokes)) {
        const area = canvas(state.tree)
        const web = browser.test(state.app ?? '')
        if (art?.choose && !web && !area && this.written) {
          if (state.app) triedApps.add(state.app)
          const targets = this.written.targets
          const next = [...drawingApps.map(name => targets.match(name)), targets.browserName]
            .find(name => name && !triedApps.has(name))
          if (!next) return this.result('fail', 'I couldn’t find an available drawing canvas.')
          automatic = 'o ' + next
        } else if (art?.choose && web && (!area || !drawingPage(state.tree))) {
          if (navigationAt && Date.now() - navigationAt < 2000) {
            await this.waitForChange(180)
            this.dirty = true
            continue
          }
          if (site === drawingSites.length) return this.result('fail', 'I couldn’t find a canvas on either drawing site.')
          automatic = 'k cmd+l\nt ' + drawingSites[site++] + '\nk return'
        } else if (area) {
          if (this.host.strokes) automatic = 'b ' + area + ' DRAFT'
          else if (art?.named) {
            if (this.host.delegated) return this.result('fail', 'Write the picture as SVG paths in strokes, then use one do with the same goal and app.')
            return this.result('fail', 'A named drawing needs your own SVG paths.')
          } else if (art?.choose && !art.subject) return this.result('done', 'Opened a drawing canvas.')
        }
      }
      // The Maps canvas can have no accessibility text until Directions opens.
      // Read the resulting fields before allowing any input into the form.
      const mapsKeyboardOnly = state.picture && this.written?.canDelegate && state.app === 'Maps' &&
        state.front === state.app && !triedDirectionsShortcut && !automatic && !launch
      if (state.picture && !mapsKeyboardOnly && !automatic && !launch) {
        if (state.spots && !this.refreshedPixels) {
          this.refreshedPixels = this.dirty = true
          continue
        }
        this.trace?.beforeAction('locate_start')
        const spot = await this.host.locate?.(this.goal + '\nCompleted: ' + this.steps.join(', '))
        this.signal.throwIfAborted()
        if (!spot) return this.result('fail', 'I couldn’t locate that control in the window.')
        if (this.dirty) continue
        state.picture = false
        state.spots ??= new Map()
        state.spots.set('p0', spot)
        state.tree += '\np0 icon ' + JSON.stringify(spot.label) + ' at ' + spot.x + ',' + spot.y
      }
      const version = this.generation
      this.signal.throwIfAborted()
      const direct = this.target.open ?? (this.target.web && this.target.app && state.front !== this.target.app
        ? 'o ' + this.target.app : undefined)
      const first: string | undefined = !failed && !this.opened && state.app === this.target.app && (launch || !this.steps.length || this.target.web) ? direct : undefined
      if (first) automatic = undefined
      const shortcut = this.written?.canDelegate && !failed && !this.steps.length && !first
        ? directGesture(this.goal, state.app) : undefined
      const keyboardFirst = browser.test(state.app ?? '') && this.readPixels !== state.app &&
        /\b(?:go to|navigate to|visit|search|look up|google|new tab|https?:\/\/)\b/i.test(this.goal) &&
        !this.actions.includes('type')
      const vision: ReflexBrain['vision'] = (!keyboardFirst && state.streamed && this.canSeeFrames && !visionDown && !first && !shortcut && !automatic && !stuck)
        ? this.brain.vision : undefined
      let frame: LiveFrame | undefined
      if (vision && state.app && (visualApp === state.app || this.readPixels === state.app || wantsFrame(this.annotating ? '' : this.goal, state.tree))) {
        this.trace?.beforeAction('frame_wait')
        frame = await this.host.frame?.(state.app, afterDispatch)
      }
      this.signal.throwIfAborted()
      if (version !== this.generation || this.handoff) continue
      afterDispatch = undefined
      if (frame) {
        if (state.app !== visualApp) lastClick = undefined
        visualApp = state.app
      }
      const verifyOnly = !!lastClick && /\bclick\b[^.!?]*\bonce(?:[.!? ]*$| and (?:check|confirm|verify)\b)/i.test(this.goal)
      if (verifyOnly && !frame) return this.result('fail', 'I clicked once but couldn’t verify the change.')
      const prompt = this.chat + (verifyOnly ? [
        'The click is complete. Inspect the attached image at ' + lastClick + '.',
        'Original request: ' + this.goal,
        'Report the current appearance at that position, including any visible change. The original appearance may no longer be present.'
      ].join('\n') : [
        'Goal: ' + this.goal,
        this.words && 'The goal already includes everything meant from the chat. Where they differ, only the goal counts. If it takes a web search, search with the words of the goal, never a guessed address. The caller’s own words: ' + JSON.stringify(this.words),
        this.written && 'Typed request. Give one short written result. Do not repeat completed actions.',
        this.chat && !browser.test(state.app ?? '') && 'When asked to create short content in the chosen app, compose and enter it there. Use a new document unless the user chose an existing one. Never send or publish a draft.',
        this.annotating && 'Finish by drawing the requested overlay. A description alone does not count. Use current IDs or request fail IMAGE for missing bounds. Do not use b or type into the app to draw.',
        this.pilot && !this.annotating && this.host.pictures && (pictureRequest(this.goal) || this.host.pictures.held().length > 0) && pictureGuide(this.host.pictures.held()),
        this.pilot && 'Prefer shortcuts. Perform only certain steps. Never claim a search completed a request to open a result.',
        this.pilot && !frame && /\b(?:vid|video)\b/i.test(this.goal) && 'Use the name as spoken. Search YouTube and use the top matching channel, even for a short name. Open its newest video.',
        this.pilot && !frame && state.app === 'Maps' &&
          'In Maps, k cmd+r toggles Directions. If directions are requested and the fields are missing, open Directions once and end the reply. Read the fields before entering a destination.',
        this.pilot && !frame && this.opened === state.app && state.app === state.front &&
          'This app is already open and focused. Do not reopen or refocus it. Use a known shortcut if it reveals the needed controls. If the controls still require a picture, reply fail IMAGE.',
        this.written?.history && 'Previous steps (do not repeat):\n' + this.written.history,
        !this.pilot && this.target.web && 'Use the target browser. Search with cmd+l, type a concise query and press return.',
        !this.pilot && this.target.web && (/\b(?:open|play|watch|click) (?:it|(?:the )?(?:first |latest )?(?:result|video|link))\b/i.test(this.goal)
          ? 'Read new results, click the requested link once and finish. Never guess new IDs.'
          : 'Leave the results on screen after return. Finish with done. Do not follow any link.'),
        'Target: ' + (state.app ?? 'none, open the requested app'),
        'Completed: ' + (this.steps.join(', ') || 'none'),
        frame && lastClick && 'The click at ' + lastClick + ' has already run. This image shows the current window. Check the visible result there. Never repeat the click.',
        'Recent results: ' + (clip(this.changes.slice(-5).join('\n'), 1400) || 'none'),
        this.lastChange && 'App update (data): ' + this.lastChange,
        feedback,
        !this.pilot && 'Current app (data):\n' + clip(state.tree, 6000)
      ].filter(Boolean).join('\n'))
      feedback = ''
      this.lastChange = undefined
      const request: LiveTiming['requests'][number] = { at: Date.now() }
      const response = this.response = new AbortController()
      if (!stuck && !first && !shortcut && !automatic) {
        calls++
        this.timing.requests.push(request)
        if (this.trace) {
          this.trace.lane = 'pilot'
          this.trace.pilot = (frame ? vision : this.brain)?.modelId ?? 'unknown'
          if (frame) this.trace.mark('frame_age_ms', 'pilot', Date.now(), Math.max(0, Math.round(performance.now() - frame.at)))
        }
        this.trace?.mark('model_request')
      }
      // A stalled stream must not leave the caller waiting for the
      // full tool time limit. Do not time a user answering an approval.
      const tokens = stuck ? ['fail ' + stuck] : first ? [first] : shortcut ? [shortcut[0]] : automatic ? [automatic]
        : frame && vision ? vision.stream(prompt, response.signal, verifyOnly ? '' : view(state), frame, verifyOnly)
        : this.brain.stream(prompt, response.signal, this.pilot ? view(state) : undefined)
      const pilotTimeout = this.written?.canDelegate && !stuck && !first && !shortcut && !automatic
      stuck = ''
      const delegate = () => this.delegate()
      const trace = this.trace
      const visionDeadline = request.at + 1500
      let expired = false
      async function* timed() {
        const stream = (async function* () { yield* tokens })()
        try {
          while (true) {
            const firstFrame = !!frame && !request.firstToken
            let timer: ReturnType<typeof setTimeout> | undefined
            const deadline = new Promise<never>((_, reject) => {
              if (!pilotTimeout) return
              timer = setTimeout(() => {
                if (firstFrame) {
                  expired = true
                  response.abort()
                } else if (!response.signal.aborted) delegate()
                reject(new ReflexUnavailable())
              }, firstFrame ? Math.max(0, visionDeadline - Date.now()) : 5500)
            })
            let next
            try { next = await Promise.race([stream.next(), deadline]) } finally { clearTimeout(timer) }
            if (expired) throw new ReflexUnavailable()
            if (next.done) return
            if (next.value && !request.firstToken) {
              request.firstToken = Date.now()
              if (pilotTimeout) trace?.mark('first_token')
            }
            yield next.value
          }
        } finally {
          if (expired || response.signal.aborted) void stream.return(undefined).catch(() => undefined)
          else await stream.return(undefined)
        }
      }
      const proposedView = state
      let acted = false
      try {
        for await (let line of lines(timed())) {
          this.signal.throwIfAborted()
          if (response.signal.aborted) break
          const received = Date.now()
          let cmd = automatic && this.host.strokes && line === automatic && /^b [ea]\d+ DRAFT$/.test(line)
            ? { action: { do: 'draw', area: line.split(' ')[1], strokes: this.host.strokes } as ComputerAction }
            : parseLine(line)
          if (this.pilot && this.host.find && this.brain.pick && cmd && 'action' in cmd &&
              (cmd.action.do === 'scroll' || cmd.action.do === 'key' && /(?:^|\+)(?:home|end|pageup|pagedown)$/i.test(cmd.action.keys ?? ''))) {
            const jump = namedJump(this.goal)
            if (jump?.target) cmd = { find: jump.target }
          }
          if (this.pilot && cmd && 'end' in cmd && cmd.end === 'done' &&
              this.actions.every(a => a === 'open_app' || a === 'focus_app')) {
            const goal = itemStateGoal(this.goal)
            if (goal?.locate) cmd = { find: goal.subject, then: 'change' }
          }
          if (!cmd) {
            if (this.pilot && seen.has('invalid:' + state.tree)) stuck = 'Invalid action syntax.'
            if (this.pilot) seen.add('invalid:' + state.tree)
            feedback = 'Invalid action. Use the exact line grammar.'
            break
          }
          if (mapsKeyboardOnly && !('end' in cmd) &&
              !('action' in cmd && cmd.action.do === 'key' && cmd.action.keys === 'cmd+r'))
            return this.needsPicture()
          if (this.written && 'action' in cmd && cmd.action.id && ['click', 'double_click'].includes(cmd.action.do)
              && ambiguousRow(state.tree, cmd.action.id, this.goal)) {
            const title = state.tree.split('\n').find(row => row.trimStart().startsWith(cmd.action.id + ' '))?.split('"')[1]?.split(' · ')[0]
            return this.result('ask', title ? 'Which “' + title + '” entry should I open?' : 'Which of the matching entries on screen should I open?')
          }
          if (this.target.choices && !this.steps.length)
            return this.result('ask', 'Which app should I open, ' + this.target.choices.join(' or ') + '?')
          if (jumped && !('end' in cmd)) {
            // What comes after a jump needs the IDs of the new view.
            break
          }
          if ('find' in cmd) {
            if (!this.host.find || !this.brain.pick) {
              feedback = 'find is not available here. Use the list, or scroll.'
              break
            }
            const then = asksForLocation(this.goal) ? undefined : cmd.then ?? (findsAndChanges(this.goal) ? 'change' : undefined)
            const key = (then ?? 'find') + ':' + cmd.find.toLowerCase()
            // Asked again for what is in view already: that was the goal.
            if (seen.has(key) && found && !then) return this.result('done', found)
            if (seen.has(key)) stuck = 'It is not in this window.'
            if (seen.has(key) || version !== this.generation) break
            seen.add(key)
            this.openStep = { id: 'computer:' + randomUUID(), title: 'Looked for ' + cmd.find }
            this.host.event({ type: 'step-started', ...this.openStep })
            this.timing.actions.push({ line: received, dispatch: Date.now() })
            const hit = await this.host.find(state.app, cmd.find, this.brain.pick.bind(this.brain), then)
            this.signal.throwIfAborted()
            const said = saySearch(hit, cmd.find)
            this.finishStep(true, this.openStep.title)
            this.dirty = true
            feedback = describeFound(hit, then)
            this.changes.push(feedback)
            if (!said) break
            if (then === 'change') {
              found = undefined
              if (hit.found?.shown || hit.menu) this.actions.push('find')
              break
            }
            found = said
            jumped = true
            this.actions.push('find')
            const now = await this.read(state.app)
            const mark = foundMark(hit)
            if (mark) await this.host.overlay?.(mark, now, () => !this.signal.aborted).catch(() => this.signal.throwIfAborted())
            continue
          }
          if ('picture' in cmd) {
            if (version !== this.generation) { response.abort(); break }
            const host = this.host.pictures
            if (!this.pilot || !host || verifyOnly) return this.result('fail', 'Cannot take a picture here.')
            const key = 'picture:' + line
            const now = await this.read(state.app)
            this.signal.throwIfAborted()
            const ids = cmd.picture.flatMap(s => s.do === 'grab' && 'id' in s.what ? [s.what.id] : s.do === 'paste' && s.field ? [s.field] : [])
            if (changed(state, now) || state.app !== now.app || ids.some(id => queuedTargetChanged(proposedView, now, id)) || seen.has(key)) {
              if (++pictureRetries > 2) return this.result('fail', 'I couldn’t place the picture.')
              this.dirty = true
              feedback = seen.has(key) ? 'That is done already. Go on with what is left, or done.' : 'The window changed. Use the IDs of this fresh view.'
              break
            }
            seen.add(key)
            const title = 'Take and place a picture'
            this.openStep = { id: 'computer:' + randomUUID(), title }
            this.host.event({ type: 'step-started', ...this.openStep })
            this.timing.actions.push({ line: received, dispatch: Date.now() })
            const endTool = this.trace?.toolStart()
            const act = async (action: ComputerAction) => {
              const r = await this.host.act(action, action.do === 'type' ? await this.read(now.app) : now, () => {})
              this.signal.throwIfAborted()
              if (r.isError) throw new LiveHalt(r.text.split('\n')[0])
              this.actions.push(action.do)
            }
            try {
              const authority: PictureAuthority = { work: this.written && pictureWork(this.goal, this.written.targets), sourceApp: now.front }
              const result = await runPicture(cmd.picture, now, { picture: host.run, held: host.held, act, refresh: app => this.read(app),
                placementIssue: (step, state) => picturePlacementIssue(authority, step, state), open: app => {
                const installed = this.written ? this.written.targets.match(app) : app
                if (!installed) throw new LiveHalt('I couldn’t find that app on this Mac.')
                return act({ do: 'open_app', app: installed })
              } })
              this.finishStep(true, title)
              this.changes.push(result)
              feedback = result
            } catch (error) {
              this.signal.throwIfAborted()
              if (!(error instanceof LiveHalt)) throw error
              this.finishStep(false, title, error.message)
              // A password in view, or the user's no: not a thing to try another way.
              if (keptPrivate(error.message) || ++pictureRetries > 2) return this.result('fail', error.message)
              feedback = error.message
            } finally { endTool?.() }
            this.dirty = true
            const opened = cmd.picture.find(s => s.do === 'open')
            if (opened?.do === 'open') app = opened.app
            break
          }
          if ('overlay' in cmd) {
            if (version !== this.generation) { response.abort(); break }
            if (!this.pilot || !this.host.overlay || verifyOnly)
              return this.result('fail', 'Cannot annotate this view.')
            const { items, title } = cmd.overlay
            const current = () => version === this.generation && !this.signal.aborted && !response.signal.aborted && !this.handoff
            const ids = items.flatMap(i => 'id' in i.target ? [i.target.id] : [])
            const now = await this.read(state.app)
            if (!current()) break
            const stale = acted || changed(state, now) || state.pid !== now.pid || state.app !== now.app ||
              ids.some(id => queuedTargetChanged(proposedView, now, id))
            const correction = this.annotating && overlayCorrection(this.goal, items)
            const needsFrame = !frame && items.some(i => 'percent' in i.target)
            if (!stale && !correction && !needsFrame) {
              this.openStep = { id: 'computer:' + randomUUID(), title }
              this.host.event({ type: 'step-started', ...this.openStep })
              this.timing.actions.push({ line: received, dispatch: Date.now() })
              const endTool = this.trace?.toolStart()
              const ok = await this.host.overlay(cmd.overlay, { ...now, frame }, current).finally(endTool)
              this.signal.throwIfAborted()
              this.finishStep(ok, title, 'Couldn’t locate the target.')
              if (!current()) break
              if (ok) return this.result('done', title)
            }
            if (++overlayRetries > 2) return this.result('fail', 'I couldn’t locate the requested items.')
            if (!correction && !stale && state.streamed && vision) this.readPixels = state.app
            this.dirty = true
            feedback = correction || 'Target unavailable. Use fresh IDs or tight boxes from the attached image for missing bounds.'
            break
          }
          if ('end' in cmd) {
            if (cmd.end === 'done' && this.annotating && !verifyOnly) {
              if (++overlayRetries > 2) return this.result('fail', 'I couldn’t show the overlay.')
              feedback = 'No overlay has been drawn. Finish with the requested annotation line, not done.'
              break
            }
            if (version !== this.generation) { response.abort(); break }
            if (this.pilot && cmd.end === 'fail' && /^IMAGE\b/i.test(cmd.text)) {
              if (!this.tryPixels(state)) return this.needsPicture()
              feedback = 'Read the new window text.'
              break
            }
            if (verifyOnly && cmd.end === 'fail') return this.result('fail', cmd.text)
            // The pilot's own signal that this is not work for quick hands.
            if (this.pilot && cmd.end === 'fail' && /^THINK\b/i.test(cmd.text))
              return this.result('fail', 'The rest needs reading, comparing or judgement.')
            const looking = frame && /\b(?:what(?:'s|’s| is)|look at|describe|identify|tell me|read)\b/i.test(this.goal)
            if (this.pilot && (failed || cmd.end !== 'done' || !looking && incomplete(this.goal, cmd.text, this.actions, this.target))) {
              // One more look per view. Then somebody who can think has to
              // take over. A watch update counts as a new view.
              const latest = this.state = await this.read(state.app)
              this.signal.throwIfAborted()
              if (version !== this.generation || response.signal.aborted) break
              const key = JSON.stringify([this.goal, latest.app, latest.tree])
              if (this.questions.has(key) || this.questions.size > 2) return this.result('fail', 'Stuck on this view: ' + cmd.text)
              this.questions.add(key)
              feedback = 'The goal is not visibly complete (' + cmd.text + '). Take the next step in this view. If it needs judgement or you cannot tell what to do, reply fail THINK.'
              break
            }
            if (cmd.end === 'done' && failed) return this.result('fail', 'The last step failed. Check what changed before continuing.')
            return this.result(cmd.end, cmd.end === 'done' ? found ?? lastDrawing ?? cmd.text : cmd.text)
          }
          if (verifyOnly) return this.result('fail', 'I clicked once but couldn’t verify the change.')
          if (this.annotating && (cmd.action.do === 'draw' ||
              cmd.action.do === 'type' && screenNote(this.goal)))
            return this.result('fail', 'Use a screen annotation instead of editing the app.')
          const gesture = this.written && !this.steps.length ? singleGesture(this.goal, cmd.action) : undefined
          let a = gesture?.action ?? cmd.action
          if (this.written && a.app) {
            const installed = this.written.targets.match(a.app)
            if (!installed) return this.result('fail', 'I couldn’t find that app on this Mac.')
            a = { ...a, app: installed }
          }
          // Clicking the address field may leave the caret after the old
          // query. The browser's location shortcut selects the whole field.
          if (this.target.web && a.do === 'click' && a.id) {
            const id = a.id
            const field = state.tree.split('\n').find(row => row.trimStart().startsWith(id + ' '))
            if (field && /^(?:\s*e\d+ )?(?:textfield|combobox) "(?:Address and search bar|Smart Search Field)"/i.test(field)) {
              a = { do: 'key', keys: 'cmd+l' }
            }
          }
          if (!this.pilot && this.timing.actions.length >= this.limits.steps) return this.result('fail', this.written ? 'I ran out of steps. Try a smaller task.' : 'Stopped at the step limit.')
          if (frame) {
            const mapped = frameAction(a, frame)
            if (!mapped) return this.result('fail', 'The target was outside the window.')
            a = mapped
          } else if (this.pilot && a.x !== undefined) return this.needsPicture()
          // Check for a late dialog or focus change while the provider was writing this line.
          const now: LiveState = launch && first ? state : await this.read(state.app ?? app)
          this.signal.throwIfAborted()
          if (response.signal.aborted) break
          if (a.id?.startsWith('p') && !now.spots?.has(a.id)) {
            this.readPixels = now.app
            if (this.refreshedPixels) return this.result('fail', 'I couldn’t locate that position in the window.')
            this.refreshedPixels = this.dirty = true
            feedback = 'Position missing. Use only labels in this fresh view.'
            break
          }
          // Validate queued IDs against the view the model actually saw.
          const ids = [a.id, a.from, a.to, a.area].filter((v): v is string => typeof v === 'string')
          const staleId = this.pilot && ids.some(id => (acted || a.do === 'draw' || a.do === 'drag') &&
            queuedTargetChanged(proposedView, now, id))
          if (staleId || changed(state, now) || state.app !== now.app || (this.pilot && targetChanged(state, now, a))) {
            const stale = JSON.stringify(['stale', a, state.app, state.focused])
            if (this.pilot && seen.has(stale)) stuck = 'The action repeatedly targeted a stale view.'
            if (this.pilot) seen.add(stale)
            this.state = now
            feedback = 'The app or dialog changed before the next action. Recheck the target.'
            break
          }
          // Never send a pilot wait to the serial helper queue. A timeout just
          // invalidates our view, even for the same wait on a silent app.
          if (this.pilot && (a.do === 'wait' || a.do === 'wait_for')) {
            if (!settled) await this.waitForChange(Math.min(a.ms ?? a.timeout_ms ?? 1500, 1500))
            settled = false
            feedback = 'Check the latest view before continuing.'
            break
          }
          const key = JSON.stringify([now.app, now.focused, now.tree, frame?.captured, a])
          if (seen.has(key)) {
            if (!this.pilot) return this.result('fail', 'Stopped because the same step came up twice with no change on screen.')
            stuck = 'Repeated step with no change on screen.'
            break
          }
          seen.add(key)
          const title = computerTitle({ action: 'act', app: a.app ?? now.app, actions: [a] })
          const timing: LiveTiming['actions'][number] = { line: received }
          this.timing.actions.push(timing)
          this.openStep = { id: 'computer:' + randomUUID(), title }
          this.host.event({ type: 'step-started', ...this.openStep })
          const endTool = this.trace?.toolStart()
          const r: Awaited<ReturnType<LiveHost['act']>> = await this.host.act(a, frame ? { ...now, frame } : now, () => {
            if (timing.dispatch !== undefined) return
            timing.dispatch = Date.now()
            if (frame) {
              afterDispatch = performance.now()
              if (['click', 'double_click', 'right_click'].includes(a.do))
                this.trace?.mark('see_to_click_ms', 'pilot', timing.dispatch, Math.max(0, Math.round(afterDispatch - frame.at)))
            }
          }).finally(endTool)
          this.signal.throwIfAborted()
          this.finishStep(!r.isError, r.title, r.text.split('\n')[0])
          if (!r.isError) this.actions.push(a.do)
          if (r.isError && response.signal.aborted && this.generation && !timing.dispatch) {
            seen.delete(key)
            break
          }
          failed = r.isError
          settled = !!r.settled
          if (a.do === 'type') typed = a.text ?? ''
          const change = r.text.replace(/^.*\nDone: \d+ of \d+ steps?\.\n?/, '').replace(/^What changed:\n/, '')
          const silent = frame && !r.isError && (!change || change.trim() === 'Nothing changed on screen.')
          this.changes.push(silent ? r.title : r.title + ': ' + clip(change, 900))
          if (r.isError) {
            this.dirty = true
            if (!r.retry) return this.result('fail', r.text.split('\n')[0]!)
            if (this.pilot && ++failures >= 2) stuck = 'Two actions failed. Find a different approach.'
            feedback = 'Last action failed. Use the updated app.'
            break
          }
          failures = 0
          if (frame) lastClick = /^(?:c|d|r) /.test(line) ? line.slice(2) : undefined
          acted = true
          app = a.app ?? now.app
          if (mapsKeyboardOnly) {
            triedDirectionsShortcut = this.dirty = true
            break
          }
          if (automatic && a.do === 'open_app') {
            this.target = { app, web: browser.test(app ?? '') }
            this.opened = app
          }
          if (automatic && a.do === 'key' && a.keys === 'return') navigationAt = Date.now()
          lastDrawing = r.drawSummary
          if (a.do === 'draw' && this.host.strokes) return this.result('done', lastDrawing ?? 'I drew it on the canvas.')
          if (first && this.target.app === app) this.opened = app
          if (shortcut && !response.signal.aborted && version === this.generation) return this.result('done', shortcut[1])
          if (first && this.opened && this.target.appOnly && !this.annotating && this.written?.canDelegate)
            return this.result('done', this.opened + ' is open.')
          this.refreshedPixels = false
          // A frame authorizes one proposal. Discard buffered commands (even
          // done) and verify the effect against the latest stream sample.
          if (frame || launch || response.signal.aborted || r.retry || (version !== this.generation)) {
            this.dirty = true
            break
          }
          // Return can redraw a browser long after dispatch. Only acknowledge
          // submission, never claim to know the weather or to have opened a link.
          // The chat's model wants the results, and a site that just opened has none: there the fast model goes on.
          if (this.pilot && a.do === 'key' && /^(?:return|enter)$/i.test(a.keys ?? '') &&
              this.actions.at(-2) === 'type' && app === this.target.app && !this.annotating && !this.host.delegated && !isAddress(typed) && searchOnly(this.goal, this.target)) {
            if (!change || change === 'Nothing changed on screen.') await this.waitForChange(1500)
            const fresh = this.state = await this.host.read(app)
            this.signal.throwIfAborted()
            if (version !== this.generation || response.signal.aborted) break
            if (!changed(now, fresh)) return this.result('done', 'Submitted the search.')
            feedback = 'A dialog or app switch interrupted the search. Check the new view.'
            break
          }
          const unconfirmedClick = a.do === 'click' && change === 'Nothing changed on screen.'
          const updated = this.pilot && !unconfirmedClick && !now.spots && !this.dirty && !a.app ? applyEdits(now, change, r.focused) : undefined
          if (!updated) this.dirty = true
          state = this.state = updated ?? await this.read(app)
          this.signal.throwIfAborted()
          if (changed(now, state)) {
            feedback = 'A dialog appeared or the front app changed. Continue from the current state.'
            break
          }
          if (this.pilot && !this.annotating && this.written && !this.host.delegated && version === this.generation && !response.signal.aborted) {
            const confirmed = confirmedResult(this.goal, a, now, state, this.actions)
            if (confirmed) return this.result('done', confirmed)
          }
          if (gesture && version === this.generation && !response.signal.aborted) return this.result('done', gesture.reply)
        }
        if (!acted && !feedback && !stuck && !response.signal.aborted) {
          if (!this.pilot) return this.result('fail', 'The fast model returned no actions.')
          stuck = 'The pilot returned no actions.'
        }
      } catch (e) {
        // A provider rejection before an action can fall back to the text
        // pilot. Do not retry a command that might have reached the helper.
        if (frame && (expired || e instanceof ReflexUnavailable) && !this.openStep && !acted && !this.signal.aborted) {
          visionDown = true
          feedback = 'No visual feed available. Use only visible text IDs or ask.'
          continue
        }
        if (e instanceof RefreshPilot && !this.signal.aborted) {
          this.dirty = true
          feedback = 'The previous driver disconnected. Continue from completed actions only.'
          continue
        }
        if (!response.signal.aborted || this.signal.aborted || e instanceof LiveHalt) throw e
      } finally {
        response.abort()
      }
    }
    return this.result('fail', this.written ? 'I couldn’t finish. Try asking for one step at a time.' : 'Stopped at the model request limit.')
  }
}
