/**
 * ComputerService: every `computer` tool call from either brain lands here (through
 * the control server), and every safety rule is enforced here, in one place:
 *
 * - "Ask for approval" chats: risky actions wait for a card that says exactly what they will do
 *   (safety.ts: send, pay, delete, publish, confirming those, System Settings). "Bypass permissions": no card;
 * - typing into a password field or a card number is refused with a plain line;
 * - Helm never controls its own window (it could press its own Allow);
 * - Esc (or Stop on the Dynamic Island) aborts the running batch at once and the rest
 *   of that turn's computer actions.
 *
 * Electron-free: the helper, the event sink and the cursor are injected
 * (unit tests run it against the FakeComputer).
 */
import { describeFound, hasPassword, treeRows, type FindFor, type Outline, type PickRow, type Revealed, type Search } from './find'
import type { UserMessage } from '@shared/engine'
import { drawsHere, markText, screenOnly, type Annotation } from './live/overlay'
import type { OverlayLayer } from './overlay/layer'
import { upText } from './overlay/handles'
import { Grabber } from './grabber'
import type { PictureStep } from './live/pictures'
import { uniquePictureImage } from './live/picture-work'
import { privateCommand, type Decided, type PrivateRequest } from '@shared/private-command'
import { HIDDEN, namesSecret } from '@shared/private-line'
import { infer } from '../logins/intent'
import { navigate } from '../logins/navigate'
import { PrivateFill } from '../logins/fill'
import { noStorage } from '../logins/store'
import { positionedText, type WindowReader } from './window-reader'
import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual } from 'node:util'
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { ANSWERED_BY_MESSAGE, DENIED_MESSAGE, type EngineEvent } from '@shared/engine'
import { TOOLS_NAME } from '@shared/edition'
import { COMPUTER_DO, HELPER_APP_NAME, canonicalComputerInput, canonicalDo, type ComputerAction, type ComputerInput, type ComputerResult, type ComputerStatus, type ComputerTest, type SetupStep } from '@shared/computer'
import { computerTitle, type ComputerStepAction } from '@shared/step-titles'
import { APP_CHANGED, typedChanged, typingStopped } from './typing-check'
import { judgeChanges, NOTHING_CHANGED, PICTURE_CHANGED, pixelWords, type Judgement, type Verdict } from './click-check'
import { ASK, cutNote, isCut, legible, Looks, readable, type Step } from './looks'
import type { ClickLog, ClickRecord } from './click-log'
import { HelperFailure, type ComputerHelper } from './helper'
import { SpeechTargets, type VoiceTarget } from './live/spoken-target'
import { mapDrawing } from './drawing'
import { canvasPattern, penPattern, gesture, prepareGesture, nativeGesture, emptyArea, type Prepared } from './gestures'
import { windowBridge } from './live/window-bridge'
import { watchBridge, type WatchHost } from './live/window-watch'
import { frontWindow, type FrontWindow } from './live/front-view'
import { wholeTexts, withWhole, type RawText, type WholeTexts } from './live/whole-text'
import { QUESTION, USER_INPUT, LaunchFailure, LiveHalt, LiveSession, type ExpectedPrompt, type LiveEvent, type Look, type LiveState, type LiveTiming } from './live/session'
import { LiveTrace, STEP_KINDS } from './live/timing'
import { TerminalRuns } from './live/terminal-run'
import { gap, onSheet, privateText, saysText, theOne, unsureClick, type Box, type Finder } from './eyes/eyes'
import { SEVERAL } from './eyes/finder'
import type { ReflexBrain } from './live/provider'
import { hasPasswordField, liveNodes, usable } from './live/view'
import { privateKeyboardView } from './live/keyboard-menu'
import { AppWatch, liveSettle } from './live/helper'
import { sameApprovedFrame } from './live/frames'
import type { CursorDriver } from './cursor'
import { centerOf, leadMs, type Point } from './cursor-html'
import { FAST_DOWN } from '@shared/typed-handover'
import { canvas, drawingSites } from './live/art'
import { changesBetween, enoughFor, opensAt, opensPage, PAGE_SAYS, pageReady, waitAt, windowOf, WORTH_WATCHING_MS } from './page-ready'
import { AppMaps, systemMap, type Panel } from './find-map'
import { findAnywhere } from './find-walk'
import { asksFirst, classify, describeAction, isBrowser, isChat, isMail, isSystemSettings, looksLikeCardNumber, pageAsTextBox, refusal, REFUSE_CARD, REFUSE_SECURE, riskOfLabel, signInField, spokenRisk, type AppInfo, type Risk, type TargetInfo } from './safety'
import { isPromptField, promptReturn, promptScope, verifyPromptIntent } from './ai-prompt'
import { inShot, isFrame, MSG_SHOT_GONE, MSG_SHOT_RESIZED, outsideShot, resized, shotFor, shotToScreen, type ShotGeometry } from './shot-map'

export type Brain = 'claude' | 'pi'

export interface ComputerUserInput {
  chatId: string
  app: AppInfo
  kind: 'click' | 'scroll' | 'key' | 'drag'
  time_ms: number
}

export const userInputMessage = (app: string): string =>
  `The user is using ${app.replace(/\s+/g, ' ')}. Read the app again before continuing.`

export const MSG_WINDOWS = 'Computer use is not available on this computer.'
export const MSG_OFF = 'Computer use is off. The user can switch it on in Tinihero: Settings > Computer use.'
export const MSG_MISSING = `Computer use is not available: ${HELPER_APP_NAME} (the helper app) is missing from this copy of Tinihero.`
const WIN_TOOLS = `${TOOLS_NAME}.exe`
/** Windows: the bundled native tools are the helper. Shown in Settings > Computer use (which has a Try again button). */
export const MSG_WIN_CHECKING = `Tinihero is starting its Windows helper (${WIN_TOOLS}). The first time, Windows Security can take up to a minute to check it.`
export const MSG_WIN_BLOCKED = `Windows blocked Tinihero's helper (${WIN_TOOLS}). Allow it in Windows Security, then press Try again.`
export const MSG_WIN_MISSING = `Tinihero's helper (${WIN_TOOLS}) is missing. Windows Security may have removed it: restore it there, or reinstall Tinihero, then press Try again.`
/** The Windows reasons as the AI hears them in its tool guide: what to tell the user to do. */
const AI_REASONS: Record<string, string> = {
  [MSG_WIN_CHECKING]:
    `Tinihero is still starting its Windows helper (${WIN_TOOLS}; Windows Security checks it the first time). Tell the user to send the message again in a minute: this chat switches it on by itself`,
  [MSG_WIN_BLOCKED]:
    `Windows blocked Tinihero's helper (${WIN_TOOLS}), so it could not start. Tell the user: open Windows Security > Virus & threat protection > Protection history and allow ${WIN_TOOLS} (on a school or work PC the IT team may have to), then press Try again in Tinihero's Settings > Computer use and send the message again: this chat picks it up then`,
  [MSG_WIN_MISSING]:
    `Tinihero's helper (${WIN_TOOLS}) is missing, most likely removed by Windows Security. Tell the user: restore it in Windows Security > Virus & threat protection > Protection history (or reinstall Tinihero), then press Try again in Tinihero's Settings > Computer use and send the message again`
}
/** Windows' helper is not proven yet: why, in plain words (see helm-tools-check.ts). */
export function windowsToolsReason(state: 'none' | 'checking' | 'ok' | 'failed' | 'missing' | undefined): string {
  if (state === 'missing') return MSG_WIN_MISSING
  if (state === 'failed') return MSG_WIN_BLOCKED
  return MSG_WIN_CHECKING
}
/** Why computer use is off, for the AI's tool guide ("off, <this>."). */
export const aiReason = (why: string): string => AI_REASONS[why] ?? 'not available on this computer'
export const MSG_NO_AX =
  `Accessibility is off for ${HELPER_APP_NAME}. The Set up card in this chat opens System Settings. Stop here.`
export const MSG_NO_SCREEN =
  `Screen Recording is off for ${HELPER_APP_NAME}. The Set up card in this chat opens System Settings. Use action "tree" to read the app instead.`
export const MSG_STOPPED = 'The user stopped computer use (Esc). Do not use the computer again in this task; tell them what you did and where you stopped.'
export const MSG_SELF = 'Tinihero cannot control its own window. Use another app.'
export const MSG_BUSY = 'Another Tinihero task is using the computer right now, and only one task can use it at a time. Tell the user the computer is busy with another task, carry on with anything that does not need it, and try again once that task is done.'
// The user's decision, or a limit no model may work around. Anything else
// that stops the fast pilot is unfinished work for the chat's model.
// The user's decision, or a limit no model may work around. Anything else
// that stops the fast pilot is unfinished work for the chat's model.
export const isFinal = (status: string) => status.startsWith(QUESTION) || [USER_INPUT, MSG_NO_AX, MSG_NO_SCREEN, MSG_STOPPED,
  MSG_OFF, MSG_PLAN, MSG_BUSY, DENIED_MESSAGE, ANSWERED_BY_MESSAGE, REFUSE_CARD].some(reason => status.includes(reason))
export const MSG_PLAN = 'Plan mode: nothing on the computer changes until the user approves the plan. You may only look (apps, tree, shot). Put the computer steps in your plan instead.'

export interface ComputerServiceOptions {
  terminalRuns?: Pick<TerminalRuns, 'prepare'>
  overlays?: OverlayLayer
  classify?: import('../logins/intent').Classifier
  vault?: Pick<import('../logins/store').Vault, 'read'>
  /** Helm's own sign-in box (src/main/logins/box.ts). `open` gives the saved login's id, or nothing if the user closed
* it. */
  loginBox?: { ready(): Promise<boolean>; open(ask: import('@shared/logins').LoginAsk, signal: AbortSignal): Promise<string | undefined> }
  eyes?: Finder
  /** Cuts the small buttons out of a picture for a closer look. */
  buttonSheet?: (jpeg: string, parts: Box[]) => { jpeg: string; tiles: Box[] }
  reader?: Pick<WindowReader, 'read'> & Partial<Pick<WindowReader, 'warm'>>
  terminalText?: (pid: number, title: string, signal: AbortSignal) => Promise<string | undefined>
  helper: ComputerHelper
  targets?: () => Promise<SpeechTargets>
  reflex?: (chatId: string, trace?: import('./live/timing').LiveTrace) => ReflexBrain | undefined
  liveEvent?: (chatId: string, event: LiveEvent) => void
  /** Where the names of each app's sections are kept between searches. */
  mapsDir?: string
  frontBehindHelm?: () => Promise<string | undefined>
  quietVoice?: () => void
  logPhase?: (line: string) => void
  liveTiming?: (chatId: string, timing: LiveTiming) => void
  /** Settings > Computer use > Allow computer use. */
  enabled: () => boolean
  /** The chat's access mode: whether risky steps wait for a card follows it (safety.ts asksFirst). */
  accessOf?: (chatId: string) => 'full' | 'ask'
  /** The chat's running turn only plans (plan mode, every brain): looking is fine, acting is refused. */
  planning?: (chatId: string) => boolean
  /** null = available; else why not (Windows, helper missing). */
  unavailable: () => string | null
  /** Into the chat's event stream (approval cards, screenshot cards). */
  emit: (e: EngineEvent) => void
  /** Screenshots go to <shotsDir>/<chat>/<id>.jpg. */
  shotsDir: string
  /** Helm itself (never controlled). */
  self: { pid: number; bundleIds: string[] }
  // Aggregate activity only, used if macOS refuses the per-process event tap.
  windowAt?: (x: number, y: number) => Promise<number | undefined>
  watchInput?: (stop: () => void) => () => void
  activitySample?: () => { x: number; y: number; idle: number }
  /** Helm is in control (the cursor shows, the global Esc is registered) or not. */
  onActivity?: (state: { active: boolean; ending?: 'done' | 'stopped' }) => void
  /** Windows to leave out of a whole-screen shot (Helm's cursor). */
  excludeWindows?: () => number[]
  /** Takes Helm's own window out of a whole-screen shot where the helper cannot (Windows). The answer brings it back. */
  hideForShot?: () => Promise<(() => void) | undefined>
  /** Where "save it" may go. Tests only: the user's own folders otherwise. */
  pictureFolders?: Record<string, string>
  /** How clicks got through, per app, and which apps need the last resort. */
  clickLog?: ClickLog
  /** How long Helm stays in control after its last action once no turn is using the computer. */
  lingerMs?: number
  /**
   * While a turn that used the computer still runs, Helm stays in control between its steps (the cursor
   * waits where it acted, the screen-edge glow stays: no flicker while the brain thinks); this long at most.
   */
  holdMs?: number
  /** Helm's animated cursor (cursor.ts); missing = none (tests, Windows). */
  cursor?: CursorDriver
  /** How long a click that seems to have done nothing gets before Helm believes it (a page may answer late). Default 600 ms. */
  settleMs?: number
}

export interface VoiceJob {
  // Voice owns decisions. The checked computer host stays attached through
  // a sequence of observations and actions, including approval waits.
  waiting?(app: string): void
  signal?: AbortSignal
  listen?: (host: import('./live/session').LiveHost, signal: AbortSignal) => Promise<ComputerResult>
  fast?: ReflexBrain
  request?(): string | undefined
  /** Sees every action before it runs. Throws to end the job. */
  guard?: <T>(action: ComputerAction, run: () => Promise<T>) => Promise<T>
  typed?: boolean
  language?(lang: 'sk' | 'en'): void
  trace?: LiveTrace
  canDelegate?: boolean
  target: VoiceTarget
  targets: SpeechTargets
  history: string
  access: 'ask' | 'full'
  final: boolean
  event: (e: LiveEvent) => void
  card: (id: string, title: string) => void
  answered: (id: string, allow: boolean) => void
}

/** A private request that is not over: Helm's box is open, or the page waits for a code. */
export interface PrivateNext {
  /** Waits without holding the computer. False: closed, stopped or too late, with nothing more to say. */
  ready: Promise<boolean>
  go(): Promise<PrivateResult | undefined>
}
export type PrivateResult = ComputerResult & { next?: PrivateNext }

interface LiveStep {
  expected?: ExpectedPrompt
  focusRefused?: boolean
  wasRunning?: boolean
  selectingPen?: boolean
  label?: string
  job: LiveSession
  state: LiveState
  focused?: string | null
  dispatch: () => void
  retry?: boolean
}

type ToolResult = ComputerResult & { changed?: boolean; drawSummary?: string; focused?: string; picture?: boolean; spots?: LiveState['spots']; whole?: WholeTexts }

interface Ask {
  chatId: string
  answered?: (allow: boolean) => void
  resolve: (allow: boolean, reason?: string) => void
}

interface ComputerUse {
  chatId: string
  stop: AbortController
  signal: AbortSignal
  release?: () => void
  notified?: boolean
  awaitingApproval?: boolean
  inputWhileWaiting?: string
  foreground: boolean
}

const wezTermBundle = 'com.github.wez.wezterm'
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

export class ComputerService {
  readonly terminalRuns: Pick<TerminalRuns, 'prepare'>
  private readonly asks = new Map<string, Ask>()
  /** Chats stopped with Esc: no more computer actions until their turn ends. */
  private readonly stopped = new Set<string>()
  /** Chats that used the computer in their running turn (Esc stops these). */
  private readonly users = new Set<string>()
  /** The chat driving the computer and when it last did. One chat at a time (split view runs several at once). */
  private driver: { chatId: string } | null = null
  private running = 0
  private linger: ReturnType<typeof setTimeout> | null = null
  private active = false
  private ignoreEscUntil = 0
  private target: AppInfo | undefined
  private replyChat?: string
  private takeover = new AbortController()
  private free = Promise.resolve()
  private readonly computerUse = new AsyncLocalStorage<ComputerUse>()
  private readonly computerQueue = new Set<ComputerUse>()
  private computerOwner?: ComputerUse
  private readonly computerWaiters: { use: ComputerUse; start: () => void }[] = []
  private readonly inputListeners = new Set<(input: ComputerUserInput) => void>()
  private readonly shots = new Map<string, string>()
  /** Where each chat's screenshots were taken (newest per app, and of the whole screen): x,y in a click are pixels in those. */
  private readonly shotsOf = new Map<string, Map<string, ShotGeometry>>()
  /** Per chat: elements seen to be hover feedback (a tooltip, a link preview). Their going away is no change either. */
  /** A page where only the real pointer left ink, so the next strokes there start with it. */
  private readonly realPen = new Map<string, { pid: number; at: number }>()
  private readonly hoverSeen = new Map<string, Set<string>>()
  private screenDenied = false
  private live?: { frame?: ComputerResult; chatId: string; job: LiveSession; watch: AppWatch; voice?: VoiceJob; use?: ComputerUse; opening?: { pid: number; deadline: number } }
  private readonly pausedLive = new Map<string, NonNullable<ComputerService['live']>>()
  private voice?: { trace?: LiveTrace; chatId: string; access: VoiceJob['access']; modelCard(id: string, title: string): void; answered(id: string, allow: boolean): void }
  private approvalVoice?: { chatId: string; modelCard(id: string, title: string): void; answered(id: string, allow: boolean): void }

  speakApprovals(voice: NonNullable<ComputerService['approvalVoice']>) {
    this.approvalVoice = voice
    return () => { if (this.approvalVoice === voice) this.approvalVoice = undefined }
  }
  voiceModel(chatId: string, owner: typeof this.voice) {
    if (owner || this.voice?.chatId === chatId) {
      if (this.voice === owner) return
      this.voice = owner
      this.voiceRead = undefined
      this.voiceNeedsTarget = false
    }
  }

  logPhase(line: string) { this.o.logPhase?.(line) }

  // Only an explicit continuation in this chat can consume interrupted work.
  private setupWait?: { chatId: string; finish?: (ok: boolean) => void }

  waitForSetup(chatId: string) {
    this.trace(chatId)?.beforeAction('setup_wait')
    const pending = this.setupWait
    if (pending?.chatId !== chatId || pending.finish || this.stopped.has(chatId)) return Promise.resolve(false)
    // Keep the original typed turn open, but release the input tap and overlay.
    if (!this.driver || this.driver.chatId === chatId) this.setActive(false, 'done')
    return new Promise<boolean>(finish => { pending.finish = finish })
  }

  finishSetup(ok: boolean) {
    const pending = this.setupWait
    this.setupWait = undefined
    pending?.finish?.(ok)
  }

  private readonly typed = new Map<string, LiveTrace>()
  private readonly turnWords = new Map<string, string>()
  private readonly looks = new Looks()

  private readonly pendingTrace = new Map<string, { sent: number; model: string }>()
  prepareTyped(chatId: string, sent: number, model: string) {
    this.pendingTrace.set(chatId, { sent, model })
  }

  cancelled(chatId: string) { return this.stopped.has(chatId) }

  beginTyped(chatId: string, trace: LiveTrace) {
    this.typed.set(chatId, trace)
  }

  trace(chatId: string) {
    return (this.live?.chatId === chatId ? this.live.job.trace : this.voice?.chatId === chatId ? this.voice.trace : undefined) ?? this.typed.get(chatId)
  }

  private readonly toolCalls = new Set<AbortSignal>()
  private readonly interrupted = new Set<string>()
  private voiceFrame?: { chatId: string; app: string; trace?: LiveTrace; frame: ComputerResult }
  private voiceRead?: { pid?: number; window?: string; title?: string; photographed?: number }
  private voiceStop = new AbortController()
  private voiceNeedsTarget = false

  endVoiceDesktop(chatId: string) {
    if (this.voice?.chatId !== chatId && ![...this.computerQueue].some(use => use.chatId === chatId))
      this.onTurnEnd(chatId)
  }

  interruptVoice(chatId: string) {
    if (this.voice?.chatId !== chatId) return
    this.interrupted.add(chatId)
    this.voiceStop.abort(MSG_STOPPED)
    this.voiceStop = new AbortController()
    this.voiceModel(chatId, undefined)
    this.onCancel(chatId)
  }

  get overlays() { return this.o.overlays }
  get eyes() { return this.o.eyes }

  // Looks at a window now and then, between turns. Reading only: it never
  // takes control, shows the cursor, asks for access or sends input.
  watchHost(): WatchHost {
    return watchBridge({
      // The helper compares what an action changed with its last read of that
      // app. A look in between would spoil that for the chat using it.
      free: win => !this.live && !this.privateJob && !this.running && this.o.enabled() && !this.o.unavailable() &&
        (win.picture || !this.driver || this.target?.pid !== win.pid),
      lookup: name => this.lookup(name).catch(e => {
        if (e instanceof HelperFailure && launching.test(e.message)) return undefined
        throw e
      }),
      refusal: app => this.isSelf(app) ? MSG_SELF : !this.o.enabled() ? MSG_OFF : undefined,
      // Only a permission already given. Looking must never raise a prompt.
      pictureSafe: async app => !await this.fill.protectShot(app) && (await this.permissions()).screenRecording,
      mask: (text, app) => this.fill.mask(text, app),
      call: (cmd, args) => this.o.helper.call(cmd, args, 5000),
      reader: this.o.reader,
      dir: join(this.o.shotsDir, 'watch')
    })
  }

  /** The same for one typed request, or nothing if it takes too long. */

  /** The window in front as text, for a call that is open. It never asks,
   *  never takes a picture and never runs beside Helm's own work. */
  frontHost(chatId: string) {
    return {
      free: () => this.o.enabled() && !this.o.unavailable() && !this.live && !this.privateJob && !this.running && !this.driver && !this.fill.waiting(chatId),
      read: async (name: string | undefined): Promise<FrontWindow | undefined> => {
        const app = name ? await this.lookup(name) : undefined
        if (!app?.pid || this.isSelf(app)) return
        if (await this.fill.protectShot(app)) return { app: app.name, private: true }
        if (app.pictureOnly || this.refused.has(app.pid)) return { app: app.name }
        const { text, whole, window, focused } = await this.o.helper.call<{ text: string; whole?: RawText[]; window?: string; focused?: string | null }>('tree',
          { app: String(app.pid), max_nodes: 300, ...this.o.helper.capabilities?.whole && { whole: true } }, 2000)
        const mask = (line: string) => this.fill.mask(line, app)
        const view = frontWindow(app.name, window ?? '', text, mask, wholeTexts(whole, mask))
        return { ...view, pid: app.pid, ...signInField(text) && { signIn: true as const },
          ...!view.private && { tree: this.fill.mask(text, app), ...focused && { focused } } }
      }
    }
  }

  /** What Helm has on the user's screen for this chat, by name. */
  /** Pictures the user asked for, by name. Undefined with a helper that can't take them. */
  get pictures(): Grabber | undefined {
    if (!this.o.helper.capabilities?.grab) return
    return this.grabber ??= new Grabber({
      call: (cmd, args, app) => this.helperCall(cmd, args, 8000, cmd === 'held' && args.op === 'paste' ? app : undefined),
      app: async name => {
        const app = await this.lookup(name)
        if (this.isSelf(app)) throw new LiveHalt(MSG_SELF)
        return app
      },
      permit: (chat, app) => this.permit(chat, app),
      protected: app => this.fill.protectShot(app).then(Boolean),
      ready: chat => this.o.enabled() && !this.o.unavailable() && !this.o.planning?.(chat) && !this.privateJob && !this.stopped.has(chat) && !this.interrupted.has(chat),
      exclude: () => this.o.excludeWindows?.() ?? [],
      overlays: this.overlays,
      folders: this.o.pictureFolders
    })
  }
  private grabber?: Grabber

  marksUp(chatId: string) { return this.overlays?.list(chatId) ?? [] }

  /** The chat's model hears what is already up, or it draws a second one to change the first. */
  noteMarks(chatId: string, message: UserMessage) {
    if (!this.overlays || this.o.planning?.(chatId)) return
    const up = this.marksUp(chatId)
    // Notes from Helm can stand before the user's own words.
    if (drawsHere(message.text.split('\n\n').at(-1)!)) message.text += '\n\n[No app or site is named for this drawing, so it goes on the screen itself: the computer tool, action overlay. Not an app, a page or a file, unless the chat makes clear it belongs there.]'
    if (up.length) message.text += '\n\n[On the screen from Tinihero now: ' + upText(up) + '. With the overlay action, show the same id again to change one, clear takes one id, and the others stay.]'
  }

  // Screen-only marks never acquire a keyboard, read a window or interrupt
  // a launch. Treat every string on a card like a caption.
  async screenMark(chatId: string, mark: Annotation, current: () => boolean) {
    const layer = this.overlays
    const valid = () => current() && this.o.enabled() && !this.o.planning?.(chatId) &&
      !this.stopped.has(chatId) && !this.interrupted.has(chatId)
    if (!layer || !valid() || !screenOnly(mark)) return false
    if (mark.place) return layer.arrange(chatId, mark.name!, mark.place)
    if (mark.drop) {
      if (!mark.drop.length) layer.clear(chatId)
      // All or nothing: a wrong name must not take the right ones with it.
      else if (mark.drop.some(name => !layer.list(chatId).some(h => h.name === name))) return false
      else for (const name of mark.drop) layer.remove(chatId, name)
      return true
    }
    if (this.privateJob || markText(mark.items).some(t => looksLikeCardNumber(t) || this.fill.mask(t) !== t)) return false
    return layer.live(chatId, { name: 'Screen', bundleId: '' }, undefined, mark.items, valid, mark)
  }

  async runPicture(chatId: string, step: Exclude<PictureStep, { do: 'open' | 'text' }>, state: { app?: string }): Promise<ComputerResult & { name?: string }> {
    const g = this.pictures
    if (!g) return { text: 'This Mac’s helper can’t take pictures yet.', title: 'Take a picture', isError: true }
    const name = 'names' in step ? step.names[0]! : ''
    try {
      switch (step.do) {
        case 'grab': return await g.grab(chatId, step.what, step.words, ++this.pictureTurn, step.what.kind === 'screen' ? undefined : step.app ?? state.app)
        case 'paste': return await g.paste(chatId, name, state.app ?? '', step.field)
        case 'pin': return await g.pin(chatId, name, step.app ?? state.app ?? '', step.to)
        case 'copy': return await g.copy(chatId, name)
        case 'save': return await g.save(chatId, name, step.folder!)
      }
    } catch (error) {
      if (error instanceof LiveHalt) throw error
      throw new LiveHalt(this.plain(error))
    }
  }
  private pictureTurn = 0

  // Both the speculative first view and a model-initiated look/show pass through
  // the same app selection and approval checks. The pilot never calls this path.
  private async overlayApp(chatId: string) {
    if (!this.o.enabled() || this.o.unavailable() || this.stopped.has(chatId) ||
        this.interrupted.has(chatId) || this.o.planning?.(chatId)) throw Error('Cannot read a window in this turn.')
    this.users.add(chatId)
    const permissions = await this.permissions(true)
    if (!permissions.accessibility || !permissions.screenRecording) {
      await this.offerSetup(chatId, 'screen')
      throw Error('Use the Set up card to allow Tinihero to read the window.')
    }
    const app = await this.lookup(await this.o.frontBehindHelm?.())
    if (!app.pid) throw Error('No app window available.')
    if (await this.fill.protectShot(app)) throw Error('This app contains saved details. Use the text view.')
    const denied = await this.permit(chatId, app)
    if (denied || this.stopped.has(chatId)) throw Error(denied ?? MSG_STOPPED)
    return app
  }

  onChatTurnEnd(chatId: string) {
    this.overlays?.end(chatId)
    this.turnWords.delete(chatId)
    if (this.interrupted.delete(chatId) || (this.live?.chatId === chatId && this.live.voice) || this.pausedLive.get(chatId)?.voice) return
    this.onTurnEnd(chatId)
  }
  // Keep the execution context private to the parsed action. No model input can set these fields.
  /** A look for the eyes, the view it was of, and its watch while no step runs. */
  private glancing?: Promise<void>
  private glanced?: string
  private brief?: AppWatch
  private readonly liveSteps = new WeakMap<ComputerAction, LiveStep>()

  liveSession(chatId: string): LiveSession | undefined {
    return this.live?.chatId === chatId ? this.live.job : this.pausedLive.get(chatId)?.job
  }

  constructor(private readonly o: ComputerServiceOptions) {
    this.terminalRuns = o.terminalRuns ?? new TerminalRuns()
    this.maps = new AppMaps(o.mapsDir)
    o.helper.onEvent((e) => {
      this.live?.watch.receive(e)
      this.brief?.receive(e)
      // The helper is about to press Escape itself: that is not the user's Stop.
      if (e.event === 'esc') this.ignoreEscUntil = Date.now() + 500
      if (e.event === 'ready') {
        this.permsSeen = null
        this.screenDenied = false
        this.fallback?.()
        this.target = undefined
        this.noTap.clear()
        this.pictureOnly.clear()
        this.textRetried.clear()
        this.refused.clear()
        this.warned.clear()
      }
      if (e.event !== 'user_input' || !this.active || !this.target?.pid) return
      const { kind, time_ms } = e
      if (kind !== 'click' && kind !== 'scroll' && kind !== 'drag' && kind !== 'key') return
      if ((e.app as AppInfo | undefined)?.pid !== this.target.pid || typeof time_ms !== 'number') return
      // The tap reports only key-down, mouse-down, drag and scroll to its
      // target PID. Reject delayed reports captured before this turn began.
      // Both helper timestamps use its own monotonic clock.
      const sent = this.driver && this.typed.get(this.driver.chatId)?.start
      if (sent && typeof e.input_ms === 'number' && time_ms - e.input_ms > Date.now() - sent) return
      if (!this.driver) {
        if (this.replyChat) {
          const chatId = this.replyChat
          const app = this.target
          this.endReply(chatId)
          for (const listener of this.inputListeners) listener({ chatId, app, kind, time_ms })
        }
        return
      }
      const input = { chatId: this.driver.chatId, app: this.target, kind, time_ms } satisfies ComputerUserInput
      // Only the kind, so a stop can be explained later: Helm's own events carry its mark and never get here.
      this.trace(input.chatId)?.mark(`user_input_${kind}`)
      // Invalidate work from this chat, including queued actions. An open card
      // can still be answered, but its original action must never resume.
      this.o.helper.abort()
      const reason = userInputMessage(input.app.name)
      for (const use of this.computerQueue) {
        if (use.chatId !== input.chatId) continue
        if (use.awaitingApproval) use.inputWhileWaiting = reason
        else use.stop.abort(reason)
      }
      this.ignoredClick.delete(input.chatId)
      this.setActive(false, 'stopped')
      for (const listener of this.inputListeners) listener(input)
    })
  }

  onUserInput(listener: (input: ComputerUserInput) => void): () => void {
    this.inputListeners.add(listener)
    return () => this.inputListeners.delete(listener)
  }

  private fallback?: () => void
  private readonly noTap = new Set<number>()
  private readonly warned = new Set<number>()
  private readonly pictureOnly = new Set<number>()
  private readonly textRetried = new Set<number>()
  private readonly refused = new Set<number>()
  private readonly refusalNoted = new Set<string>()

  private chromeOffer?: { token: string; pid: number; start: string; chatId: string }

  // This method is wired only to the chat button. No tool or model can request it.
  async restartChrome(token: string): Promise<boolean> {
    const offer = this.chromeOffer
    if (!offer || token !== offer.token || !this.o.enabled() || this.o.planning?.(offer.chatId)) return false
    this.chromeOffer = undefined
    if (this.active) this.stopAll()
    const { pid, start } = offer
    const result = await this.o.helper.call<{ reopened: boolean }>('restartChrome', { pid, start }, 16_000).catch(() => undefined)
    return result?.reopened === true
  }

  private markRefused(app: AppInfo, chatId?: string) {
    if (!app.pid) return
    this.pictureOnly.add(app.pid)
    this.refused.add(app.pid)
    if (app.bundleId === 'com.google.Chrome' && app.chromeStuck) {
      const key = 'chrome:' + app.pid + ':' + app.chromeStuck
      if (!chatId || this.refusalNoted.has(key)) return
      this.refusalNoted.add(key)
      const token = randomUUID()
      this.chromeOffer = { token, pid: app.pid, start: app.chromeStuck, chatId }
      this.o.emit({ type: 'computer-note', chatId, restartChrome: token,
        message: "Chrome's page reading is stuck. Restarting Chrome fixes it; your tabs come back." })
      return
    }
    const key = (app.bundleId || app.name).toLowerCase()
    if (!chatId || this.refusalNoted.has(key)) return
    this.refusalNoted.add(key)
    this.o.emit({ type: 'computer-note', chatId,
      message: `${app.name} is refusing text reading, so Tinihero will use shortcuts or pictures.` })
  }

  private watchHands(app: AppInfo) {
    const sample = this.o.activitySample
    if (!sample) return
    let previous = sample()
    const interrupt = () => {
      if (!this.active || this.target !== app) return
      this.live?.job.userInput()
      this.stopAll()
    }
    const stop = this.o.watchInput?.(interrupt)
    const timer = setInterval(() => {
      if (!this.active || this.target !== app) return
      const now = sample()
      if (previous.x !== now.x || previous.y !== now.y || (!stop && now.idle < previous.idle)) {
        interrupt()
      }
      previous = now
    }, 40)
    timer.unref()
    this.fallback = () => {
      stop?.()
      clearInterval(timer)
      this.fallback = undefined
    }
  }

  private async control(app?: AppInfo): Promise<void> {
    if (!this.o.helper.capabilities?.user_input || this.target?.pid === app?.pid) return
    this.fallback?.()
    this.target = app
    try {
      // Switching away from a working tap must always remove it.
      const skip = app?.pid && this.noTap.has(app.pid)
      this.live?.job.trace?.beforeAction('input_control')
      await this.o.helper.call('control', app?.pid && !skip ? { on: true, app: String(app.pid) } : { on: false })
      if (skip && this.target === app) this.watchHands(app)
    } catch (error) {
      // Do not swallow lost permissions, cancellation or helper crashes.
      if (app?.pid && error instanceof HelperFailure && !error.aborted &&
          error.message === `Tinihero could not check for your input in ${app.name}. Read the app again.`) {
        this.noTap.add(app.pid)
        if (this.target === app) this.watchHands(app)
        return
      }
      if (this.target === app) this.target = undefined
      throw error
    }
  }

  // ---------------------------------------------------------------- approvals

  /** True when the request id is one of ours (the chat's respond goes here, not to the brain). */
  owns(requestId: string): boolean {
    return this.asks.has(requestId)
  }

  /** `reason`: a Deny that says why (the user typed a message instead of answering), told to the brain where it can be.
* */
  respond(requestId: string, allow: boolean, reason?: string): boolean {
    const a = this.asks.get(requestId)
    if (!a) return false
    this.asks.delete(requestId)
    a.answered?.(allow)
    this.o.emit({ type: 'approval-done', chatId: a.chatId, requestId, allowed: allow })
    a.resolve(allow, reason)
    return true
  }

  /** Every card of this chat still waiting, answered Deny with `reason`. How many there were. */
  denyChat(chatId: string, reason: string): number {
    let n = 0
    for (const [id, a] of [...this.asks]) if (a.chatId === chatId && this.respond(id, false, reason)) n++
    return n
  }

  /**
   * The shell guard: Helm's own card before a command deletes outside the task. true = allowed, a string = denied
   * with that reason. `gone` = the command that asked is no longer waiting (its brain ended, or the wait ran out):
   * the card comes off the screen as not allowed, so a card with nothing behind it can never be clicked.
   */
  async askShell(chatId: string, card: { title: string; detail: string }, gone?: AbortSignal): Promise<boolean | string> {
    const r = await this.askWhy(chatId, { ...card, heading: 'Tinihero asks first', allowLabel: 'Allow', kind: 'bash' }, gone)
    return r.allow || (r.reason ?? false)
  }

  private async ask(chatId: string, card: { spoken?: string; title: string; detail?: string; heading: string; allowLabel: string; kind?: 'computer' | 'bash' }): Promise<boolean> {
    const job = this.liveSession(chatId)
    const ask = async () => (await this.askWhy(chatId, card, job?.signal)).allow
    return job ? job.review(card.title, ask) : ask()
  }

  private askWhy(chatId: string, card: { spoken?: string; title: string; detail?: string; heading: string; allowLabel: string; kind?: 'computer' | 'bash' }, gone?: AbortSignal): Promise<{ allow: boolean; reason?: string }> {
    const use = this.computerUse.getStore() ?? (this.live?.chatId === chatId ? this.live.use : undefined)
    if (card.kind !== 'bash' && use?.chatId === chatId && use.release) {
      const active = this.privateJob?.chatId === chatId ? this.privateJob.voice : this.live?.chatId === chatId ? this.live.voice : undefined
      const signal = gone ? AbortSignal.any([gone, use.signal]) : use.signal
      return this.releaseForApproval(use, signal, () => this.showApproval(chatId, card, active, signal))
    }
    return this.showApproval(chatId, card, undefined, gone)
  }

  private showApproval(chatId: string, card: { spoken?: string; title: string; detail?: string; heading: string; allowLabel: string; kind?: 'computer' | 'bash' },
    active?: VoiceJob, gone?: AbortSignal): Promise<{ allow: boolean; reason?: string }> {
    if (gone?.aborted) return Promise.resolve({ allow: false })
    this.trace(chatId)?.beforeAction('approval_wait')
    const requestId = `computer:${randomUUID()}`
    const voice = card.kind === 'bash' ? undefined : this.approvalVoice?.chatId === chatId ? this.approvalVoice
      : this.voice?.chatId === chatId ? this.voice : undefined
    const spoken = card.spoken ?? card.title
    return new Promise((resolve) => {
      const onGone = (): void => void this.respond(requestId, false)
      gone?.addEventListener('abort', onGone, { once: true })
      this.asks.set(requestId, {
        chatId,
        answered: allow => {
          active?.answered(requestId, allow)
          voice?.answered(requestId, allow)
        },
        resolve: (allow, reason) => {
          gone?.removeEventListener('abort', onGone)
          resolve({ allow, ...(reason ? { reason } : {}) })
        }
      })
      active?.card(requestId, spoken)
      voice?.modelCard(requestId, spoken)
      this.o.emit({ type: 'approval-request', chatId, requestId, kind: card.kind ?? 'computer', title: card.title, ...(card.detail ? { detail: card.detail } : {}), heading: card.heading, allowLabel: card.allowLabel })
    })
  }

  private denyAll(chatId?: string): void {
    for (const [id, a] of [...this.asks]) if (!chatId || a.chatId === chatId) this.respond(id, false)
  }

  // ---------------------------------------------------------------- turn hooks

  setPromptRequest(chatId: string, words?: string) {
    if (words && words.length <= 4096) this.turnWords.set(chatId, words)
    else this.turnWords.delete(chatId)
  }

  onTurnStart(chatId: string): void {
    this.stopped.delete(chatId)
  }

  endReply(chatId: string): void {
    if (this.replyChat !== chatId) return
    this.replyChat = undefined
    if (this.active && !this.driver && !this.running) this.setActive(false, 'done')
  }

  onTurnEnd(chatId: string, speaking = false): void {
    this.liveSession(chatId)?.cancel(MSG_STOPPED)
    for (const use of this.computerQueue) if (use.chatId === chatId) use.stop.abort(MSG_STOPPED)
    this.pendingTrace.delete(chatId)
    this.typed.delete(chatId)
    if (this.voice?.chatId !== chatId) this.turnWords.delete(chatId)
    this.looks.forget(chatId)
    if (!speaking && this.voiceFrame?.chatId === chatId) this.voiceFrame = undefined
    this.offered.delete(chatId)
    if (this.setupWait?.chatId === chatId) this.finishSetup(false)
    this.denyAll(chatId)
    this.stopped.delete(chatId)
    this.users.delete(chatId)
    if (this.driver?.chatId === chatId) {
      this.driver = null
      if (speaking) this.replyChat = chatId
    }
    // The last turn using the computer ended: let go (the glow and the cursor fade out).
    if (this.active && this.running === 0 && this.users.size === 0) this.letGo(speaking ? 12_000 : this.o.lingerMs ?? 1200)
  }

  /** Stop was pressed on this chat: its running batch stops too. */
  onCancel(chatId: string): void {
    this.turnWords.delete(chatId)
    this.overlays?.clear(chatId)
    this.fill.forget(chatId)
    this.endWait(chatId)
    if (this.privateJob?.chatId === chatId) this.privateJob.stop.abort()
    if (this.setupWait?.chatId === chatId) this.finishSetup(false)
    if (this.typed.has(chatId)) this.stopped.add(chatId)
    this.liveSession(chatId)?.cancel(MSG_STOPPED)
    for (const use of this.computerQueue) if (use.chatId === chatId) use.stop.abort(MSG_STOPPED)
    this.denyAll(chatId)
    if (this.driver?.chatId === chatId) this.o.helper.abort()
  }

  onDispose(chatId: string): void {
    this.overlays?.clear(chatId)
    this.grabber?.forget(chatId)
    this.fill.forget(chatId)
    this.endWait(chatId)
    if (this.privateJob?.chatId === chatId) this.privateJob.stop.abort()
    if (this.setupWait?.chatId === chatId) this.finishSetup(false)
    this.onTurnEnd(chatId)
    this.shotsOf.delete(chatId)
    this.hoverSeen.delete(chatId)
    this.realPen.delete(chatId)
    try {
      rmSync(join(this.o.shotsDir, safeDir(chatId)), { recursive: true, force: true })
    } catch {
      // not fatal
    }
  }

  /** Esc / Stop on the Dynamic Island: abort now, and no more computer actions in those turns. */
  stopAll(): void {
    this.finishSetup(false)
    for (const chat of [...this.waits.keys()]) {
      this.endWait(chat)
      this.fill.forget(chat)
    }
    this.o.quietVoice?.()
    this.live?.job.cancel(MSG_STOPPED)
    this.o.helper.abort()
    this.takeover.abort(MSG_STOPPED)
    this.takeover = new AbortController()
    for (const c of this.users) this.stopped.add(c)
    this.denyAll()
    this.setActive(false, 'stopped')
  }

  /** The global Esc fired: false when it was the helper's own Escape key press. */
  escPressed(): boolean {
    if (Date.now() < this.ignoreEscUntil) return false
    this.overlays?.escape()
    this.stopAll()
    return true
  }

  get isActive(): boolean {
    return this.active
  }

  private setActive(active: boolean, ending?: 'done' | 'stopped'): void {
    if (this.linger) {
      clearTimeout(this.linger)
      this.linger = null
    }
    if (!active) void this.control().catch(() => undefined)
    this.active = active
    this.o.onActivity?.({ active, ...(!active && ending ? { ending } : {}) })
  }

  private begin(): void {
    this.running++
    this.setActive(true)
  }

  private end(linger = true): void {
    this.running = Math.max(0, this.running - 1)
    // Already let go (Esc): nothing to schedule.
    if (!linger || this.running > 0 || !this.active) return
    this.letGo(this.users.size > 0 ? (this.o.holdMs ?? 15_000) : (this.o.lingerMs ?? 1200))
  }

  /** Stop being in control after `ms` unless Helm acts again first. */
  private letGo(ms: number): void {
    if (this.linger) clearTimeout(this.linger)
    this.linger = setTimeout(() => {
      this.linger = null
      if (this.running === 0) this.setActive(false, 'done')
    }, ms)
  }

  // ---------------------------------------------------------------- the tool

  async run(chatId: string, brain: Brain, raw: unknown, opts: { images?: boolean } = {}): Promise<ComputerResult> {
    if ((raw as { action?: string } | null)?.action === 'overlay') {
      if (!this.overlays || !this.o.enabled() || this.stopped.has(chatId) || this.interrupted.has(chatId) || this.o.planning?.(chatId))
        return { isError: true, title: 'Overlay unavailable', text: 'Cannot show an overlay in this turn.' }
      const overlays = this.overlays
      return this.withComputer(chatId, () => overlays.tool(chatId, (raw as { overlay?: unknown }).overlay,
        brain !== 'pi' || opts.images === true, () => this.overlayApp(chatId)))
    }
    const start = this.pendingTrace.get(chatId)
    if (start && !this.trace(chatId)) {
      const trace = new LiveTrace(randomUUID(), start.model, line => this.logPhase(line), true, start.sent)
      trace.lane = 'brain'
      trace.mark('message_sent', 'brain', start.sent)
      trace.mark('routed', 'brain', start.sent)
      this.beginTyped(chatId, trace)
    }
    const trace = this.trace(chatId)
    const endTool = trace?.toolStart()
    try {
      const owner = this.voice
      const spoken = owner?.chatId === chatId
      const result = await this.runTool(chatId, brain, raw, {
        ...opts, ...(spoken && { current: () => this.voice === owner, signal: this.voiceStop.signal })
      })
      return this.inputNotice(chatId, result)
    }
    finally { endTool?.() }
  }

  private inputNotice(chatId: string, result: ComputerResult) {
    const app = this.target
    if (app?.pid && this.driver?.chatId === chatId && this.noTap.has(app.pid) && !this.warned.has(app.pid)) {
      this.warned.add(app.pid)
      result.text += `\nTinihero couldn’t check for input specifically in ${app.name}. It’s checking pointer and keyboard activity instead.`
    }
    return result
  }

  get speakingJob(): boolean { return !!this.live?.voice || !!this.replyChat || !!this.voice }

  // Reconnect if the warmed process exited before Live connected.
  prepareVoice() {
    this.o.reader?.warm?.()
    void this.o.helper.call('ping', {}, 5000).catch(() => undefined)
  }

  readonly fill = new PrivateFill()

  // Windows last set up for a chat, so a follow-up can say "the second one"
  // from the same Live call.
  private readonly windowGroups = new Map<string, import('./live/window-tools').WindowRef[]>()
  windowGroup(chatId: string) {
    const group = this.windowGroups.get(chatId) ?? []
    this.windowGroups.delete(chatId)
    this.windowGroups.set(chatId, group)
    if (this.windowGroups.size > 32) this.windowGroups.delete(this.windowGroups.keys().next().value!)
    return group
  }
  private privateJob?: { chatId: string; voice: VoiceJob; stop: AbortController }

  async voiceOverview() {
    if (!this.o.enabled() || this.o.unavailable() || this.privateJob) return
    const list = await this.o.helper.call<{ apps: (AppInfo & { active?: boolean; windows?: { title: string }[] })[] }>('apps', {})
    const visible = list.apps.filter(a => !this.isSelf(a))
    const front = visible.find(a => a.active)?.name ?? await this.o.frontBehindHelm?.()
    const windows = visible.flatMap(a => (a.windows ?? []).slice(0, 3).map(w => [a.name, this.fill.mask(w.title, a).slice(0, 96)]))
    return { front, running: visible.map(a => a.name).slice(0, 64), windows: windows.slice(0, 16) }
  }

  privateRequest(chatId: string, text: string, desktop = false): PrivateRequest | undefined {
    if (typeof text !== 'string') return
    const request = privateCommand(text, desktop)
    if (request && request.intent.kind !== 'infer') return request
    if (text.length <= 55 && this.fill.answers(chatId, text)) return { intent: { kind: 'resume' } }
    if (this.o.vault && this.o.classify) return request
  }

  /** The user said "sign in" in Helm, so Helm is in front: the page is right behind it. */
  private async pageBehindHelm(): Promise<string | undefined> {
    if (this.o.frontBehindHelm || process.platform !== 'win32') return this.o.frontBehindHelm?.()
    // The Windows helper lists the open apps from front to back.
    const { apps } = await this.o.helper.call<{ apps: (AppInfo & { windows?: { minimized?: boolean }[] })[] }>('apps', {})
    const next = apps.find(a => a.pid && !this.isSelf(a) && a.windows?.some(w => !w.minimized))
    return next && String(next.pid)
  }

  /** Is the window in front waiting for a password or a code? `click` puts the cursor there. Nothing is ever typed. */
  async signInField(chatId: string, click = false): Promise<boolean> {
    if (!this.o.enabled() || this.o.unavailable() || this.privateJob || this.stopped.has(chatId) || this.o.planning?.(chatId)) return false
    let app = await this.lookup(undefined)
    if (this.isSelf(app)) {
      const behind = await this.pageBehindHelm()
      if (!behind) return false
      app = await this.lookup(behind)
    }
    if (this.isSelf(app)) return false
    if (app.chromeStuck || app.pictureOnly || app.pid && this.refused.has(app.pid)) return false
    const name = app.bundleId || app.name
    const { text } = await this.o.helper.call<{ text: string }>('tree', { app: name })
    const id = signInField(text)
    if (!id || !click) return !!id
    return !(await this.run(chatId, 'pi', { action: 'act', app: name, actions: [{ do: 'click', id }] })).isError
  }

  // Only a final Live utterance can reach this private path.
  async runPrivate(chatId: string, text: string, voice: VoiceJob): Promise<PrivateResult | undefined> {
    const candidate = this.privateRequest(chatId, text)
    if (!candidate || !voice.final || !this.o.enabled() || this.o.unavailable() ||
        this.o.planning?.(chatId) || this.stopped.has(chatId)) return
    let request: Decided | undefined
    if (candidate.intent.kind === 'infer') {
      if (!this.o.classify || this.fill.mask(text) !== text) return
      const signal = voice.signal ? AbortSignal.any([voice.signal, this.takeover.signal]) : this.takeover.signal
      voice.trace?.beforeAction('private_check')
      try { request = await infer(text, candidate, this.o.classify, signal, voice.language) }
      finally { voice.trace?.beforeAction('private_result') }
      if (signal.aborted) return { title: 'Stopped', text: MSG_STOPPED, isError: true }
      if (!request) return
    } else request = { intent: candidate.intent, open: candidate.open }
    return this.private(chatId, text, request, voice)
  }

  private readonly waits = new Map<string, AbortController>()
  /** Closes Helm's box and stops looking for the code. */
  private endWait(chatId: string) {
    this.waits.get(chatId)?.abort()
    this.waits.delete(chatId)
  }

  /** Helm's box is open or a code is on its way. */
  signingIn(chatId: string) { return this.waits.has(chatId) }

  /**
   * "Sign in" on the page in front, when his own words were already judged (or are gone, on purpose).
   * `model`: a model ran into the password field, not his words. A page can talk a model into that, so "Ask for approval" asks.
   */
  signIn(chatId: string, voice: VoiceJob, model = false): Promise<PrivateResult> {
    return this.private(chatId, 'sign in', { intent: { kind: 'login', name: '' } }, voice, { model })
  }

  /** The chat model’s `sign_in`. It names an app and an account, never a password, and gets
   * one line back. "Ask for approval" asks every time: a page can tell a model to call this. */
  private async modelSignIn(chatId: string, input: ComputerInput): Promise<ComputerResult> {
    const title = 'Sign in'
    const fail = (text: string) => ({ title, text, isError: true })
    const why = this.o.unavailable()
    if (why) return fail(why)
    if (!this.o.enabled()) return fail(MSG_OFF)
    if (this.o.planning?.(chatId)) return fail(MSG_PLAN)
    if (this.stopped.has(chatId) || this.interrupted.has(chatId)) return fail(MSG_STOPPED)
    if (!this.o.vault) return fail('Saved logins aren’t available here. Ask the user to sign in, then carry on.')
    const access = this.o.accessOf?.(chatId) ?? 'full'
    const voice: VoiceJob = { final: true, access, typed: true, history: '', target: {}, targets: new SpeechTargets({ names: [] }),
      event() {}, card() {}, answered() {} }
    const request: Decided = { intent: { kind: 'login', name: '', label: input.account } }
    let result: PrivateResult | undefined = await this.private(chatId, input.account ?? '', request, voice, { app: input.app, model: true })
    while (result?.next) {
      if (!await result.next.ready) return fail(this.stopped.has(chatId) ? MSG_STOPPED : 'The user didn’t finish signing in. Ask them before you try again.')
      result = await result.next.go()
    }
    return result ?? fail(MSG_STOPPED)
  }

  private async private(chatId: string, text: string, request: Decided, voice: VoiceJob, from: { app?: string; model?: boolean } = {}): Promise<PrivateResult> {
    this.endWait(chatId)
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, this.takeover.signal, ...(voice.signal ? [voice.signal] : [])])
    const id = randomUUID()
    const title = request.intent.kind === 'form' ? 'Fill form' : 'Sign in'
    const finish = (line: string, next?: PrivateNext): PrivateResult => {
      const ok = !!next || /^(Signed in|Filled )/.test(line)
      this.o.emit({ type: 'tool-end', chatId, id, ok, title, summary: line })
      voice.event({ type: 'text', text: line })
      return { title, text: line, isError: !ok, ...(next && { next }) }
    }
    const vault = this.o.vault
    let target = from.app
    if (vault && request.open) {
      voice.trace?.beforeAction('private_navigation')
      target = await navigate(this, chatId, request, voice)
      if (!target) from = { ...from, app: undefined }
    }
    this.o.emit({ type: 'tool-start', chatId, id, kind: 'computer', tool: 'computer', title })
    if (!vault) return finish('Saved logins aren’t available here. Please fill this one in yourself.')
    if (signal.aborted) return finish('Stopped.')
    if (request.open && !target) return finish('I couldn’t open the requested page safely.')
    if (!this.o.enabled() || this.o.unavailable() || this.o.planning?.(chatId) || this.stopped.has(chatId))
      return finish('I can’t fill this while computer use is off or paused.')
    return this.withComputer(chatId, async signal => {
      this.privateJob = { chatId, voice, stop }
      this.voiceFrame = undefined
      try {
        voice.trace?.beforeAction('permissions')
        if (!(await this.permissions()).accessibility) {
          await this.offerSetup(chatId)
          return finish(MSG_NO_AX)
        }
        voice.trace?.beforeAction('app_lookup')
        let app = await this.lookup(target)
        if (this.isSelf(app)) {
          voice.trace?.beforeAction('front_app')
          const behind = await this.pageBehindHelm()
          if (!behind) return finish('Open the page you want me to fill.')
          voice.trace?.beforeAction('app_lookup')
          app = await this.lookup(behind)
        }
        if (signal.aborted || await this.permit(chatId, app)) return finish('I didn’t fill anything.')
        voice.trace?.beforeAction('private_fill')
        const done = await this.fill.run({
          app, signal, chatId,
          helper: { call: (cmd, args, timeout) => this.inControl(signal, async () => {
            if (!this.o.enabled() || this.o.unavailable() || this.o.planning?.(chatId)) throw Error(MSG_OFF)
            await this.control(app)
            signal.throwIfAborted()
            return this.o.helper.call(cmd, args, timeout)
          }) },
          read: () => vault.read(),
          model: request.intent.kind === 'form' && !request.inferred ? voice.fast ?? this.o.reflex?.(chatId, voice.trace) : undefined,
          ...(from.model && this.asksFirst(chatId) && { allow: async (title: string) => (await this.askWhy(chatId, { title, heading: 'Sign in with your saved login', allowLabel: 'Sign in' }, signal)).allow }),
          ...(this.asksFirst(chatId) && { confirm: async () => (await this.askWhy(chatId, {
            title: 'Send this form?', heading: 'Review your details', allowLabel: 'Send form'
          }, signal)).allow })
        }, text, request)
        if (signal.aborted) return finish('Stopped.')
        const { ask, watch } = done
        const line = this.fill.mask(done.line, app)
        const again = (id: string) => this.private(chatId, 'sign in', { intent: { kind: 'login', name: '' }, id }, voice, { app: app.bundleId || app.name })
        const wait = <T>(work: (signal: AbortSignal) => Promise<T | undefined>, go: (found: T) => Promise<PrivateResult | undefined>): PrivateNext => {
          const own = new AbortController()
          this.waits.set(chatId, own)
          const found = work(own.signal).catch(() => undefined)
          return {
            ready: found.then(value => value !== undefined && !own.signal.aborted),
            go: async () => {
              const value = await found
              if (this.waits.get(chatId) === own) this.waits.delete(chatId)
              return value === undefined || own.signal.aborted ? undefined : go(value)
            }
          }
        }
        if (ask && this.o.loginBox) {
          if (!await this.o.loginBox.ready()) return finish(noStorage)
          return finish(line.split('. ')[0]!.replace(/\.$/, '') + '. Type it in the box and I’ll sign you in.',
            wait(s => this.o.loginBox!.open(ask, s), again))
        }
        if (watch) return finish(line, wait(s => this.fill.watch({ app, chatId, helper: this.o.helper, signal: s }), async out =>
          'again' in out ? again(out.again) : { title, text: this.fill.mask(out.line, app), isError: !out.line.startsWith('Signed in') }))
        return finish(line)
      } finally {
        if (this.privateJob?.stop === stop) this.privateJob = undefined
      }
    }, signal).catch(() => finish(signal.aborted || this.stopped.has(chatId) ? 'Stopped.' : 'I couldn’t read the open page safely.'))
  }

  runVoice(chatId: string, goal: string, app: string | undefined, voice: VoiceJob, current?: () => boolean): Promise<ComputerResult> {
    return this.runTool(chatId, 'pi', { action: 'do', goal, app }, {
      voice, current, foreground: true
    })
  }

  private async runTool(chatId: string, brain: Brain, raw: unknown, opts: { images?: boolean; job?: LiveSession; step?: LiveStep; voice?: VoiceJob; fastText?: boolean;
    current?: () => boolean; signal?: AbortSignal; foreground?: boolean }): Promise<ToolResult> {
    const input = opts.job || opts.voice ? null : parseInput(raw)
    if (input?.action === 'sign_in') return this.modelSignIn(chatId, input)
    const at = Date.now()
    // Look for the neighbour before this call becomes one.
    const beside = input?.action === 'shot' ? this.looks.beside(chatId, input, at) : undefined
    const latest = input?.action === 'shot' ? this.looks.latest(chatId) : undefined
    // A picture can reuse a previous tool's result. Wait outside the queue so
    // that tool can reacquire the computer if it stopped for an approval.
    const after = latest?.work.catch(() => undefined)
    const execute = () => {
      if (opts.current && !opts.current()) return Promise.resolve<ToolResult>({ text: MSG_STOPPED, title: 'Used the computer', isError: true })
      if (opts.foreground && this.voice?.chatId !== chatId && opts.current) this.onTurnStart(chatId)
      return this.dispatchTool(chatId, brain, raw, { ...opts, at, beside, latest })
    }
    const list = input?.action === 'apps'
    const work = opts.job || list ? execute()
      : (after ? after.then(() => this.withComputer(chatId, execute, opts.signal ?? opts.voice?.signal, opts.foreground)) :
        this.withComputer(chatId, execute, opts.signal ?? opts.voice?.signal, opts.foreground)).catch(error => ({
        title: computerTitle(input ?? undefined), isError: true, text: this.plain(error)
      } as ToolResult))
    if (input && ['act', 'do', 'tree'].includes(input.action)) this.looks.step(chatId, input, work)
    const result = await work
    // Cut text must never pass for the whole: say so, and how to get the rest.
    if (input && input.action !== 'apps' && !result.image)
      result.text += cutNote(result.text, brain === 'pi' && !opts.images, input.action === 'tree' || input.action === 'shot')
    if (input && !result.isError && SHEET.test(result.text)) result.text += '\n' + CELLS
    result.text = this.fill.mask(result.text)
    result.title = this.fill.mask(result.title)
    if (result.view) result.view.text = this.fill.mask(result.view.text)
    return result
  }

  private async dispatchTool(chatId: string, brain: Brain, raw: unknown, opts: { images?: boolean; job?: LiveSession; step?: LiveStep; voice?: VoiceJob; fastText?: boolean; at: number; beside?: Step; latest?: Step }): Promise<ToolResult> {
    const input = parseInput(raw)
    const startTitle = computerTitle(input as { action?: string; app?: string; actions?: ComputerStepAction[] })
    const fail = (text: string, title = startTitle): ComputerResult => ({ text, title, isError: true })
    if (!input) return fail('computer needs action: apps, find, tree, act or shot.', 'Used the computer')
    // An action Helm could not read: say which one and the right shape (nothing ran).
    if (input.invalid) return fail(input.invalid)
    const why = this.o.unavailable()
    if (why) return fail(why)
    if (!this.o.enabled()) return fail(MSG_OFF)
    if (this.stopped.has(chatId)) return fail(MSG_STOPPED)
    if ((input.action === 'act' || input.action === 'do') && this.o.planning?.(chatId)) return fail(MSG_PLAN)
    if (opts.job) this.checkLive(chatId, opts.job)
    if (!opts.voice && !opts.job && this.interrupted.has(chatId)) return fail(MSG_STOPPED)
    if (opts.step && input.actions?.[0]) this.liveSteps.set(input.actions[0], opts.step)
    const voice = opts.voice
    if (input.action === 'do' && !voice)
      return fail('Use the computer directly with apps, tree, act or shot.')
    const model = input.action === 'do' && voice ? voice.fast ?? this.o.reflex?.(chatId, voice.trace) : undefined
    if (input.action === 'do' && !model) return fail(FAST_DOWN)
    this.users.add(chatId)
    const signals = [this.computerUse.getStore()?.signal ?? (opts.job && opts.job === this.live?.job ? this.live.use?.signal : undefined) ?? this.takeover.signal]
    if (opts.job) signals.push(opts.job.signal)
    else if (!opts.voice && this.voice?.chatId === chatId) signals.push(this.voiceStop.signal)
    const signal = AbortSignal.any(signals)
    if (input.action !== 'apps') this.toolCalls.add(signal)
    try {
      // Offer setup before emitting a step. An app has not failed to
      // open when we haven't been allowed to try yet.
      opts.voice?.trace?.beforeAction('permissions')
      if (opts.voice?.typed && !(await this.permissions()).accessibility) throw new HelperFailure('NO_ACCESSIBILITY')
      if (voice && model) return await this.doJob(chatId, brain, input, model, opts.images === true, voice)
      const spoken = !opts.job && this.voice?.chatId === chatId
      // Without a name it means the window the user is working in, never Helm's own.
      if (!opts.job && !spoken && input.action === 'shot' && !input.app && !input.see)
        input.app = this.looks.app(chatId) ?? await this.o.frontBehindHelm?.().catch(() => undefined)
      // Enforce text first even when an older tool description or a model asks
      // for an image. Never turn an unreadable app into a whole-desktop capture.
      if (spoken && this.voiceFrame?.chatId === chatId && this.voiceFrame.trace === this.voice?.trace) {
        const { app, frame } = this.voiceFrame
        if ((input.action === 'shot' || input.action === 'tree') && input.app && !input.window &&
            sameApp(input.app, await this.lookup(app)) && (brain !== 'pi' || opts.images)) {
          this.voiceFrame = undefined
          return frame
        }
        if (input.action !== 'apps') this.voiceFrame = undefined
      }
      if (spoken && input.action === 'shot') {
        return await this.voiceLook(chatId, brain, input, signal, opts.images === true)
      }
      // Permissions first: without them the user gets the Set up card, not an app approval the user cannot use yet.
      if (input.action !== 'apps') {
        this.trace(chatId)?.beforeAction('permissions')
        const p = await this.permissions()
        const need = input.action === 'shot' ? !p.screenRecording : !p.accessibility
        if (need) throw new HelperFailure(input.action === 'shot' ? 'NO_SCREEN_RECORDING' : 'NO_ACCESSIBILITY')
      }
      signal.throwIfAborted()
      switch (input.action) {
        case 'apps':
          return await this.apps()
        case 'tree':
          return await this.tree(chatId, input, signal, brain, opts.images, !!opts.job)
        case 'find':
          return await this.find(chatId, input, signal)
        case 'shot':
          return (!opts.job && await this.lookWithoutPicture(chatId, brain, input, signal, opts)) ||
            await this.shot(chatId, brain, input, signal, opts.images === true, opts.job ? 'pilot' : 'explicit', opts.fastText)
        case 'act': {
          const done = await this.act(chatId, brain, input, signal)
          if (signal.aborted) return fail(signal.reason)
          // Text is the acknowledgement. Only a picture-only window needs
          // a fresh frame after each action. Never turn an act into a desktop shot.
          const visual = !opts.job && this.target?.pid && this.pictureOnly.has(this.target.pid)
          const result = visual ? await this.withShot(chatId, brain, { ...input, app: this.target!.name }, done, signal, opts.images === true) : done
          return signal.aborted ? fail(signal.reason) : result
        }
        default:
          return fail('computer needs action: apps, find, tree, act or shot.', 'Used the computer')
      }
    } catch (err) {
      if (signal.aborted) return fail(signal.reason)
      if (err instanceof HelperFailure && (err.message === 'NO_ACCESSIBILITY' || err.message === 'NO_SCREEN_RECORDING'))
        await this.offerSetup(chatId, err.message === 'NO_SCREEN_RECORDING' ? 'screen' : 'accessibility')
      return fail(this.plain(err))
    } finally {
      this.toolCalls.delete(signal)
    }
  }

  /**
   * The helper's permission answer, asked before every call. Both granted, it is kept for PERMS_FRESH_MS: a step in a
   * run of steps no longer waits on one more helper round trip for it (each one also refreshes the helper's app list).
   * A missing one is asked again every time, so granting it in System Settings works at once.
   */
  private permsSeen: { at: number; p: { accessibility: boolean; screenRecording: boolean } } | null = null
  private checking?: Promise<Pick<ComputerStatus, 'accessibility' | 'screenRecording'>>
  private async permissions(fresh = false, restart = false) {
    if (this.checking) return this.checking
    const seen = this.permsSeen
    if (!fresh && seen && Date.now() - seen.at < PERMS_FRESH_MS) return seen.p
    this.permsSeen = null
    this.checking = (async () => {
      // macOS may cache a screen denial for the life of the process.
      if (restart && this.screenDenied && !this.running && !this.privateJob && !this.live && !this.toolCalls.size) await this.o.helper.stop()
      const answer = await this.o.helper.call<{ accessibility: boolean; screenRecording: boolean }>('perms', {}, 5000)
      if (typeof answer.accessibility !== 'boolean' || typeof answer.screenRecording !== 'boolean')
        throw Error(`${HELPER_APP_NAME} did not report its permissions.`)
      const p = { accessibility: answer.accessibility, screenRecording: answer.screenRecording }
      this.screenDenied = !p.screenRecording
      if (p.accessibility && p.screenRecording) this.permsSeen = { at: Date.now(), p }
      return p
    })().finally(() => { this.checking = undefined })
    return this.checking
  }

  async warmHelper(start: number) {
    if (!this.o.enabled() || this.o.unavailable()) return
    const trace = new LiveTrace(randomUUID(), 'none', line => this.logPhase(line), false, start)
    if ((await this.status()).available) trace.mark('helper_ready_ms')
  }

  /**
   * Chats whose last click went to the app and visibly did nothing (the only moment real_mouse is honored), with
   * whether that click's window had the keyboard (when it had not, a real click working next proves nothing about the app).
   */
  private readonly ignoredClick = new Map<string, { key?: boolean }>()

  /** Missing permissions: the chat's Set up card (once per turn). */
  private readonly offered = new Set<string>()
  private async offerSetup(chatId: string, first: SetupStep = 'accessibility'): Promise<void> {
    if (this.offered.has(chatId)) return
    this.trace(chatId)?.beforeAction('permissions')
    const p = await this.permissions(true).catch(() => null)
    if (!p || this.offered.has(chatId) || this.stopped.has(chatId)) return
    const missing: SetupStep[] = [...(p.accessibility ? [] : ['accessibility' as const]), ...(p.screenRecording ? [] : ['screen' as const])]
    if (!missing.length) return
    if (missing.length === 2 && first === 'screen') missing.reverse()
    this.offered.add(chatId)
    // Reserve the one wait before publishing. Dismissal can beat the typed
    // turn to waitForSetup, and replacing the card must release its old turn.
    this.finishSetup(false)
    this.setupWait = { chatId }
    this.o.emit({ type: 'computer-setup', chatId, missing })
  }

  /** A helper failure in plain words for the AI. */
  private plain(err: unknown, there?: string): string {
    if (err instanceof HelperFailure) {
      if (err.aborted) return MSG_STOPPED
      const stopped = typingStopped(err.message, there)
      if (stopped) return stopped
      switch (err.message) {
        case 'NO_ACCESSIBILITY':
          return MSG_NO_AX
        case 'NO_SCREEN_RECORDING':
          return MSG_NO_SCREEN
        case 'SECURE_FIELD':
          return REFUSE_SECURE
        case 'CARD_NUMBER':
          return REFUSE_CARD
        case 'NOT_AVAILABLE':
          return MSG_MISSING
        case 'PICTURE_CHANGED':
          return PICTURE_CHANGED
      }
      return err.message
    }
    return err instanceof Error ? err.message : String(err)
  }

  // Changing the tap and doing the work belong together. A second call queued by
  // the same chat cannot steal the tap while the first app still has control.
  private async inControl<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const previous = this.free
    let release!: () => void
    this.free = new Promise<void>(resolve => { release = resolve })
    this.live?.job.trace?.beforeAction('control_wait')
    await previous
    try {
      signal.throwIfAborted()
      this.begin()
      try {
        return await work()
      } finally {
        this.end()
      }
    } finally {
      release()
    }
  }

  private nextComputer() {
    if (this.computerOwner) return
    const next = this.computerWaiters.findIndex(waiter => waiter.use.foreground)
    this.computerWaiters.splice(Math.max(0, next), 1)[0]?.start()
  }

  private async takeComputer(use: ComputerUse, signal = use.signal): Promise<void> {
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        const index = this.computerWaiters.indexOf(waiter)
        if (index >= 0) this.computerWaiters.splice(index, 1)
        reject(signal.reason)
      }
      const waiter = { use, start: () => {
        signal.removeEventListener('abort', abort)
        this.computerOwner = use
        use.release = () => {
          use.release = undefined
          this.computerOwner = undefined
          this.nextComputer()
        }
        resolve()
      } }
      if (this.computerOwner && !use.notified &&
          [...this.computerQueue].some(other => other.chatId !== use.chatId && !other.awaitingApproval)) {
        use.notified = true
        this.o.emit({ type: 'computer-note', chatId: use.chatId, message: 'Waiting for the other task' })
      }
      signal.addEventListener('abort', abort, { once: true })
      this.computerWaiters.push(waiter)
      this.nextComputer()
    })
    try {
      if (this.driver && this.driver.chatId !== use.chatId) await this.control().catch(() => undefined)
      signal.throwIfAborted()
      if (this.voice && (use.foreground || use.chatId !== this.voice.chatId)) {
        this.voiceNeedsTarget = true
        this.voiceRead = undefined
      }
    } catch (error) {
      use.release?.()
      throw error
    }
    this.replyChat = undefined
    this.driver = { chatId: use.chatId }
  }

  private async withComputer<T>(chatId: string, work: (signal: AbortSignal) => Promise<T>, gone?: AbortSignal, foreground = false): Promise<T> {
    const stop = new AbortController()
    const use: ComputerUse = { chatId, stop, foreground, signal: AbortSignal.any([this.takeover.signal, stop.signal, ...(gone ? [gone] : [])]) }
    this.computerQueue.add(use)
    this.users.add(chatId)
    try {
      await this.takeComputer(use)
      return await this.computerUse.run(use, () => work(use.signal))
    } finally {
      use.release?.()
      this.computerQueue.delete(use)
    }
  }

  private async releaseForApproval<T>(use: ComputerUse, signal: AbortSignal, ask: () => Promise<T>): Promise<T> {
    const live = this.live?.use === use ? this.live : undefined
    const privateJob = this.privateJob?.chatId === use.chatId ? this.privateJob : undefined
    const driver = this.driver
    if (live) {
      live.watch.close()
      this.pausedLive.set(use.chatId, live)
      this.live = undefined
      this.end(false)
    }
    if (privateJob) this.privateJob = undefined
    // Live can still notice the user taking over here. The next chat replaces
    // this passive input tap when it acquires the computer.
    if (!live) {
      await this.control().catch(() => undefined)
      if (!this.running && this.active) this.setActive(false, 'done')
      if (this.driver?.chatId === use.chatId) this.driver = null
    }
    use.awaitingApproval = true
    use.release?.()
    try {
      const result = await ask()
      if (use.inputWhileWaiting) use.stop.abort(use.inputWhileWaiting)
      signal.throwIfAborted()
      use.awaitingApproval = false
      await this.takeComputer(use, signal)
      if (live) {
        this.live = live
        this.begin()
      }
      if (privateJob) this.privateJob = privateJob
      return result
    } finally {
      use.awaitingApproval = false
      if (live && this.pausedLive.get(use.chatId) === live) this.pausedLive.delete(use.chatId)
      if (live && this.live !== live && this.driver === driver && !this.running) {
        this.driver = null
        if (this.active) this.setActive(false, 'done')
      }
    }
  }

  private helperCall<T = Record<string, unknown>>(cmd: string, args: Record<string, unknown> = {}, timeoutMs?: number, app?: AppInfo): Promise<T> {
    const signal = this.computerUse.getStore()?.signal ?? this.takeover.signal
    return this.inControl(signal, async () => {
      if (app && (cmd !== 'shot' || this.permsSeen?.p.accessibility)) await this.control(app)
      signal.throwIfAborted()
      return this.o.helper.call<T>(cmd, args, timeoutMs)
    })
  }

  private isSelf(app: AppInfo): boolean {
    return app.pid === this.o.self.pid || this.o.self.bundleIds.some((b) => b.toLowerCase() === app.bundleId.toLowerCase())
  }

  /** Which app a name means (running apps only). */
  private async lookup(query: string | undefined): Promise<AppInfo & { chromium?: boolean; textMode?: boolean; pictureOnly?: boolean }> {
    this.live?.job.trace?.beforeAction('app_lookup')
    const r = await this.o.helper.call<{ name: string; bundleId: string; pid: number; chromeStuck?: string; chromium?: boolean; textMode?: boolean; refused?: boolean; pictureOnly?: boolean }>('app', query ? { app: query } : {})
    if (r.chromeStuck) this.markRefused(r)
    else if (r.chromium) {
      // A renderer or a fresh tab can recover independently of the app PID.
      this.refused.delete(r.pid)
      this.pictureOnly.delete(r.pid)
    } else if (r.refused) this.markRefused(r)
    if (r.pictureOnly) this.pictureOnly.add(r.pid)
    return { name: r.name, bundleId: r.bundleId, pid: r.pid, chromeStuck: r.chromeStuck, chromium: r.chromium, textMode: r.textMode, pictureOnly: r.pictureOnly }
  }

  /** Do risky steps wait for a card in this chat? The same for typed, spoken and delegated work. */
  private asksFirst(chatId: string): boolean {
    const voice = this.privateJob?.chatId === chatId ? this.privateJob.voice : this.live?.chatId === chatId ? this.live.voice : this.voice?.chatId === chatId ? this.voice : undefined
    return asksFirst(voice?.access ?? this.o.accessOf?.(chatId) ?? 'full')
  }

  private conversationalApproval(chatId: string) {
    return this.approvalVoice?.chatId === chatId || this.voice?.chatId === chatId ||
      this.typed.has(chatId) || this.turnWords.has(chatId)
  }

  /** May this chat use the app? Every one but Tinihero itself: null, else the text for the AI. */
  private async permit(chatId: string, app: AppInfo | string): Promise<string | null> {
    this.trace(chatId)?.beforeAction('access_check')
    this.liveSession(chatId)?.signal.throwIfAborted()
    if (typeof app === 'string') return null
    if (this.isSelf(app)) return MSG_SELF
    if (app.pid && this.refused.has(app.pid)) this.markRefused(app, chatId)
    return null
  }

  private async apps(): Promise<ComputerResult> {
    await this.fill.protectShot()
    const r = await this.helperCall<{ apps: { name: string; bundleId: string; active: boolean; hidden: boolean; windows?: { title: string; minimized?: boolean }[] }[] }>('apps')
    const lines = r.apps
      .filter((a) => !this.isSelf({ name: a.name, bundleId: a.bundleId }))
      .map((a) => {
        const wins = (a.windows ?? []).map((w) => `"${this.fill.mask(w.title, a)}"${w.minimized ? ' (minimized)' : ''}`)
        return `- ${a.name}${a.active ? ' (in front)' : ''}${a.hidden ? ' (hidden)' : ''}${wins.length ? `: ${wins.join(', ')}` : ''}`
      })
    return { title: 'Checked the open apps', text: ['Checked the open apps', `${plural(lines.length, 'app')} open:`, ...lines].join('\n'), isError: false }
  }

  private async tree(chatId: string, input: ComputerInput, signal: AbortSignal, brain: Brain = 'pi', images = false, internal: boolean | 'page' = false): Promise<ToolResult> {
    if (!input.app && !internal) input.app = await this.behindHelm()
    const app = await this.lookup(input.app)
    const no = await this.permit(chatId, app)
    signal.throwIfAborted()
    if (no) return { text: no, title: `Looked at ${app.name}`, isError: true }
    const picture = async (): Promise<ToolResult> => {
      const title = `Looked at ${app.name}`
      const note = app.pid && this.refused.has(app.pid)
        ? `${app.name} refuses accessibility. Use the window picture.` : `Text is unavailable in ${app.name}.`
      if (internal || (!this.o.reader && brain === 'pi' && !images)) return { title, text: title + '\n' + note, isError: false, picture: true }
      if (!(await this.permissions()).screenRecording) throw new HelperFailure('NO_SCREEN_RECORDING')
      const shot = await this.shot(chatId, brain, { ...input, action: 'shot', app: app.name }, signal, images, 'internal')
      return { ...shot, text: shot.spots?.size ? shot.text : shot.text + '\n' + note, picture: true }
    }
    if (app.pictureOnly || (app.pid && this.refused.has(app.pid))) return picture()
    // A slow Chromium tree may fill after the initial half-second probe.
    // Retry once on its next read, keeping the local reader for empty apps.
    if (app.pid && this.pictureOnly.has(app.pid) && !input.window) {
      if (!app.textMode || this.textRetried.has(app.pid)) return picture()
      this.textRetried.add(app.pid)
    }
    this.trace(chatId)?.beforeAction('privacy_check')
    await this.fill.protectShot(app)
    this.trace(chatId)?.mark('read_start')
    // Live's own reads keep the words apart from the list. A chat gets them in it: a line cut at 80 characters sent
    // DeepSeek off to pictures, the clipboard and the shell for the rest (copying one line: 15 calls, 23.12.2026).
    // The model the user picked for a Live call keeps the list it had.
    const chat = (!internal || internal === 'page') && this.voice?.chatId !== chatId
    const whole = (chat || !!this.live?.job.pilot) && !!this.o.helper.capabilities?.whole
    const read = () => this.helperCall<{ text: string; window?: string; whole?: RawText[]; count: number; refused?: boolean; textAvailable?: boolean; truncated?: boolean; focused?: string; _ms?: number }>('tree', {
      app: app.bundleId === wezTermBundle && app.pid ? String(app.pid) : app.bundleId || app.name,
      ...(input.window ? { window: input.window } : {}),
      ...(input.max_nodes ? { max_nodes: input.max_nodes } : {}),
      ...(whole ? { whole } : {})
    }, undefined, app)
    const opening = internal && this.live?.opening
    if (opening) this.live!.opening = undefined
    let r = await read()
    // A window can precede its controls. Do not cache a transient empty
    // tree as picture-only or ask for the next action against missing IDs.
    while (opening && opening.pid === app.pid && app.bundleId !== wezTermBundle && r.textAvailable === false && !r.refused &&
        !r.truncated && Date.now() < opening.deadline) {
      await sleep(100, undefined, { signal })
      if ((await this.lookup(input.app)).pid !== app.pid) throw new LiveHalt('The app changed while opening.')
      signal.throwIfAborted()
      r = await read()
    }
    this.trace(chatId)?.mark('read_end')
    if (r.refused) {
      if (!app.chromium) this.markRefused(app, chatId)
      return picture()
    }
    const readable = hasPasswordField(r.text) || canvasPattern.test(r.text) || (r.textAvailable ?? usable(r.text))
    if (readable && app.pid && !input.window) this.pictureOnly.delete(app.pid)
    if (!readable && (this.o.helper.capabilities?.user_input || this.o.reader) && !r.truncated) {
      if (app.pid && !input.window && (!input.max_nodes || input.max_nodes >= liveNodes)) this.pictureOnly.add(app.pid)
      return picture()
    }
    if (!internal && this.voice?.chatId === chatId && !signal.aborted) this.voiceRead = { pid: app.pid, window: input.window, title: r.window }
    const title = `Looked at ${app.name}`
    const texts = whole && r.whole ? wholeTexts(r.whole, line => this.fill.mask(line, app)) : undefined
    const text = this.fill.mask(r.text, app)
    return { title, text: `${title}\n${chat ? withWhole(text, texts) : text}`, isError: false, ...(this.live && r.focused ? { focused: r.focused } : {}),
      ...(!chat && texts ? { whole: texts } : {}) }
  }

  // A fresh window read after an action is private, just like a tree read.
  private async withShot(chatId: string, brain: Brain, input: ComputerInput, done: ComputerResult, signal: AbortSignal, images: boolean): Promise<ComputerResult> {
    if (!input.app || done.isError || (!this.o.reader && brain === 'pi' && !images)) return done
    if (!(await this.permissions()).screenRecording) throw new HelperFailure('NO_SCREEN_RECORDING')
    const look = await this.shot(chatId, brain, { ...input, action: 'shot' }, signal, images, 'internal')
    if (look.isError) return { ...done, text: look.text + '\n' + done.text, isError: true }
    return this.attachShot(done, look)
  }

  private attachShot(done: ComputerResult, look: ComputerResult): ComputerResult {
    // The shot's own words without its title line (the step's title stays the act's).
    const said = look.text.split('\n').slice(1).join('\n')
    return { ...done, text: `${done.text}\n${said}`, image: look.image }
  }

  private async voiceLook(chatId: string, brain: Brain, input: ComputerInput, signal: AbortSignal, images: boolean) {
    const target = await this.lookup(input.app)
    const app = target.bundleId || target.name
    // An explicit shot after text means the needed control is missing.
    // Never upgrade an act's automatic confirmation picture on this basis.
    const readFirst = !!input.app && input.action === 'shot' && target.pid &&
      this.voiceRead?.pid === target.pid && this.voiceRead.window === input.window
    if (!readFirst || (brain === 'pi' && !images)) {
      const read = await this.tree(chatId, { action: 'tree', app, window: input.window, max_nodes: liveNodes }, signal)
      if (read.isError || (brain === 'pi' && !images)) return read
      if (usable(read.text)) return { ...read, text: read.text + '\nIf a needed control is missing, request shot of this app by name.' }
    }
    signal.throwIfAborted()
    if (this.voice?.chatId !== chatId || this.stopped.has(chatId)) throw new LiveHalt(MSG_STOPPED)
    if (!(await this.permissions()).screenRecording) throw new HelperFailure('NO_SCREEN_RECORDING')
    return this.shot(chatId, brain, { action: 'shot', app, window: input.window, max_pixels: input.max_pixels }, signal, images)
  }

  /** The answer to a `shot` that needs no picture (looks.ts). undefined = take it. */
  private async lookWithoutPicture(chatId: string, brain: Brain, input: ComputerInput, signal: AbortSignal,
    opts: { images?: boolean; at: number; beside?: Step; latest?: Step }): Promise<ComputerResult | undefined> {
    const known = await this.looks.decide(chatId, input, opts.at, opts.beside, opts.latest)
    signal.throwIfAborted()
    if (known?.picture) return
    if (known) return { title: 'Skipped a screenshot', text: 'Skipped a screenshot\n' + known.why, isError: false }
    if (!input.app || !(await this.permissions()).accessibility) return
    const read = await this.tree(chatId, { action: 'tree', app: input.app, window: input.window }, signal, brain, opts.images, true).catch(() => undefined)
    signal.throwIfAborted()
    if (read?.isError) return read
    const blind = brain === 'pi' && !opts.images
    if (!read || read.picture || !(blind ? legible : readable)(read.text)) return
    this.looks.told(chatId, input)
    return { ...read, text: read.text + (blind ? '' : '\nNo picture: this is the text of the window. ' + ASK) }
  }

  private async shot(chatId: string, brain: Brain, input: ComputerInput, signal: AbortSignal, images = false,
    mode: 'explicit' | 'internal' | 'pilot' = 'explicit', fastText = false): Promise<ToolResult> {
    const whole = !input.app
    const app = whole ? null : await this.lookup(input.app)
    this.trace(chatId)?.beforeAction('privacy_check')
    if (await this.fill.protectShot(app)) return { title: 'Private fields', text: 'This app contains saved details. Use the text view.', isError: true }
    const no = await this.permit(chatId, app ?? 'your screen')
    signal.throwIfAborted()
    const title = app ? `Took a screenshot of ${app.name}` : 'Looked at the screen'
    if (no) return { text: no, title, isError: true }
    const id = `${Date.now().toString(36)}${randomUUID().slice(0, 6)}`
    const dir = join(this.o.shotsDir, safeDir(chatId))
    mkdirSync(dir, { recursive: true })
    // Private reads must not evict the user's saved screenshots.
    const out = join(dir, (mode === 'explicit' ? '' : 'read-') + id + '.jpg')
    // Whole screen: Helm takes control FIRST, so its cursor + glow windows exist and are left out by id.
    if (whole) this.setActive(true)
    const trace = this.trace(chatId)
    trace?.mark('capture_start')
    const frontTerminal = fastText && app?.bundleId === wezTermBundle
    const back = whole ? await this.o.hideForShot?.() : undefined
    const r = await this.helperCall<{ path: string; width: number; height: number; label: string; bytes?: number; frame?: unknown; window?: unknown; picture?: unknown; paper?: unknown }>('shot', {
      out,
      ...(app && this.o.reader && (fastText ? { retina: true } : { paper: true })),
      ...(input.max_pixels !== undefined ? { max: input.max_pixels } : app?.pid && this.pictureOnly.has(app.pid) ? { max: 896 } : {}),
      ...(app ? { app: frontTerminal && app.pid ? String(app.pid) : app.bundleId || app.name,
        ...(frontTerminal ? { front_window: true } : input.window ? { window: input.window } : {}) }
        : { screen: true, exclude_windows: this.o.excludeWindows?.() ?? [] })
    }, undefined, app ?? undefined).finally(() => back?.())
    trace?.mark('capture_end')
    if (r.bytes !== undefined) trace?.mark('capture_bytes', trace.lane, Date.now(), r.bytes)
    signal.throwIfAborted()
    if (mode === 'explicit') this.shots.set(id, r.path)
    // Where on screen the picture was taken: a click by x,y is a spot in it (shot-map.ts).
    const aimable = isFrame(r.frame)
    if (aimable) {
      const of = this.shotsOf.get(chatId) ?? new Map<string, ShotGeometry>()
      const key = app ? (app.bundleId || app.name).toLowerCase() : ''
      of.delete(key)
      of.set(key, { frame: r.frame as ShotGeometry['frame'], width: r.width, height: r.height, ...(typeof r.window === 'number' ? { window: r.window } : {}), ...(typeof r.picture === 'number' ? { picture: r.picture } : {}), ...(app ? { app: key } : {}), label: r.label, at: Date.now() })
      this.shotsOf.set(chatId, of)
      if (mode === 'explicit' && app?.pid && this.voice?.chatId === chatId && !this.live && typeof r.window === 'number') {
        this.voiceRead = { pid: app.pid, window: input.window, title: r.label.slice(app.name.length + 3), photographed: r.window }
      }
    }
    const over = aimable && app && mode === 'explicit' && !this.live ? await this.coveredBy(r.frame as ShotGeometry['frame'], app) : undefined
    const covered = over ? `\n${over.name} lies over this window. To click by x,y here, put focus_app first in the same act.` : ''
    this.trimShots(dir, mode !== 'explicit')
    if (mode === 'explicit') this.o.emit({ type: 'computer-shot', chatId, shot: { id, app: app?.name ?? 'Screen', label: r.label, width: r.width, height: r.height, at: Date.now() } })
    if (app && this.o.reader) {
      const start = Date.now()
      trace?.beforeAction('recognition_start')
      const observed = await this.o.reader.read(r.path, fastText)
      trace?.mark('recognition_ms', 'pilot', Date.now(), Date.now() - start)
      if (fastText && privateKeyboardView({ front: app.name, tree: '', spots: positionedText(observed).spots })) {
        rmSync(out, { force: true })
        return { title: 'Private fields', text: 'A private input prompt is on screen.', isError: true }
      }
      const boxes = observed.map(box => ({ ...box,
        text: looksLikeCardNumber(box.text) ? '[Private number]' : this.fill.mask(box.text, app)
      }))
      const { spots, rows } = positionedText(boxes)
      const geometry = this.shotsOf.get(chatId)?.get((app.bundleId || app.name).toLowerCase())
      if (aimable && geometry && !fastText) {
        const area = geometry.canvas = isFrame(r.paper) ? r.paper : emptyArea(r.width, r.height, boxes)
        if (area) rows.push('a1 canvas ' + area[2] + 'x' + area[3] + ' (estimated from blank space)')
      }
      const attach = (!fastText || !spots.size) && spots.size < 3 && (brain !== 'pi' || images)
      if (fastText && (!attach || signal.aborted)) rmSync(out, { force: true })
      signal.throwIfAborted()
      const text = [title, app.name + ' window ' + r.width + 'x' + r.height + ' pixels. Click with x,y in this window.',
        ...rows, ...(!spots.size ? ['No labels found in this window.'] : []),
        ...(attach && brain === 'pi' ? ['Open the picture with the read tool: ' + r.path] : [])].join('\n')
      return { title, text, isError: false, spots, ...(attach ? { image: { path: r.path, mime: 'image/jpeg' as const } } : {}) }
    }
    if (brain === 'pi' && images) {
      // A Pi model that sees pictures (GPT, Gemini, a vision model on OpenRouter...): Pi's shell gives text only,
      // so it opens the file with its read tool, which hands the picture over.
      return {
        title,
        text: `${title}\nScreenshot of ${r.label} (${r.width}x${r.height}), saved at ${r.path}. Open that file with the read tool to see it. Read apps with "tree" first. Each act says what it changed.${aimable ? ` ${SHOT_AIM}` : ''}${covered}`,
        isError: false,
        image: { path: r.path, mime: 'image/jpeg' }
      }
    }
    if (brain === 'pi') {
      // A text-only model (DeepSeek): give it the same app as the compact list.
      if (!app) return { title, text: `${title}\nThe user sees the screenshot in the chat. You cannot see images: use action "tree" with an app to read it as text.`, isError: false }
      const t = await this.helperCall<{ text: string }>('tree', { app: app.bundleId || app.name })
      return { title, text: `${title}\nThe user sees the screenshot in the chat. You get the app as text instead:\n${t.text}`, isError: false }
    }
    return { title, text: `${title}\nScreenshot of ${r.label} (${r.width}x${r.height}). Read apps with "tree" first. Each act says what it changed.${aimable ? ` ${SHOT_AIM}` : ''}${covered}`, isError: false, image: { path: r.path, mime: 'image/jpeg' } }
  }

  /** Keep the newest 30 screenshots of a chat. */
  private trimShots(dir: string, internal: boolean): void {
    try {
      const files = readdirSync(dir).filter((f) => f.endsWith('.jpg') && f.startsWith('read-') === internal)
      if (files.length <= 30) return
      const sorted = files.map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs })).sort((a, b) => a.t - b.t)
      for (const { f } of sorted.slice(0, files.length - 30)) rmSync(join(dir, f), { force: true })
    } catch {
      // not fatal
    }
  }

  /** A screenshot file by id (the chat's card asks for it). */
  shotPath(id: string): string | null {
    if (id.startsWith('read-') || !/^[a-z0-9-]{4,40}$/i.test(id)) return null
    const known = this.shots.get(id)
    if (known) return known
    try {
      for (const d of readdirSync(this.o.shotsDir)) {
        const p = join(this.o.shotsDir, d, `${id}.jpg`)
        try {
          if (statSync(p).isFile()) return p
        } catch {
          // not in this chat
        }
      }
    } catch {
      // no shots yet
    }
    return null
  }

  // ---------------------------------------------------------------- do

  private checkLive(chatId: string, job: LiveSession): void {
    job.signal.throwIfAborted()
    if (this.live?.job !== job || this.live.chatId !== chatId || this.stopped.has(chatId)) throw new LiveHalt(MSG_STOPPED)
    if (!this.o.enabled()) throw new LiveHalt(MSG_OFF)
    if (this.o.planning?.(chatId)) throw new LiveHalt(MSG_PLAN)
  }

  // Only after the app has been approved. A successful launch can start
  // capture immediately, while Live makes its first accessibility read.
  private async watchApp(chatId: string, job: LiveSession, app: AppInfo) {
    const streamed = job.pilot && !!this.o.helper.capabilities?.frames
    const capture = streamed && job.canSeeFrames && (await this.permissions()).screenRecording &&
      !await this.fill.protectShot(app)
    this.checkLive(chatId, job)
    this.live?.watch.select(app, capture)
    return streamed
  }

  /** A picture of a window. Text first: what it says about private things is
   *  read before the picture is taken. `watch.rest()` ends the pictures. */
  private async glance(app: AppInfo, tree: string, watch: AppWatch) {
    if (/^… more not shown/m.test(tree)) {
      // The normal view stops early. What is private may come after that.
      const whole = await this.helperCall<{ text: string; truncated?: boolean }>('tree', { app: String(app.pid), forms: true, max_nodes: 12000, max_depth: 60 }, 3500)
      if (whole.truncated) return
      tree += '\n' + whole.text
    }
    if (privateText(tree) || this.fill.mask(tree, app) !== tree || (await this.resolve([{ focused: true }]))[0]?.secure || await this.fill.protectShot(app)) return 'private'
    if ((await this.permissions()).screenRecording) return watch.look(app)
  }

  // The model needs half its time to take a picture in. It can do that while the user
  // is still talking. One picture for each view, and only of the window in front.
  primeEyes(chatId: string) {
    const eyes = this.o.eyes
    if (!eyes?.up || this.glancing || !this.o.enabled() || this.o.unavailable() || this.privateJob || this.stopped.has(chatId) || this.o.planning?.(chatId)) return
    const brief = this.live ? undefined : new AppWatch(this.o.helper, { signal: AbortSignal.timeout(3000), observed() {} })
    const watch = brief ?? this.live!.watch
    const look = async () => {
      let app = await this.lookup(undefined)
      const behind = this.isSelf(app) && await this.o.frontBehindHelm?.()
      if (behind) app = await this.lookup(behind)
      if (!app.pid || this.isSelf(app) || app.chromeStuck || this.refused.has(app.pid)) return
      const { text } = await this.o.helper.call<{ text: string }>('tree', { app: String(app.pid), max_nodes: liveNodes })
      if (text === this.glanced) return
      this.glanced = text
      this.brief = brief
      const frame = await this.glance(app, text, watch)
      if (frame && frame !== 'private') void eyes.prime(frame.jpeg)
    }
    this.glancing = look().catch(() => undefined).finally(() => {
      this.brief = this.glancing = undefined
      // A step that began meanwhile watches the window itself.
      if (!brief) watch.rest()
      else if (!this.live) brief.close()
    })
  }

  /** Starts on an answer before the user's last words, about the picture that was taken while the user talked. Nothing is done
* with it yet. */
  guessEyes(what: string, beside?: string) {
    const eyes = this.o.eyes
    if (!eyes?.up || !eyes.guess || beside && /^e\d+$/.test(beside)) return
    void (this.glancing ?? Promise.resolve()).then(() => eyes.guess!(what, beside))
  }

  // An icon is a few dots in a picture of a whole window. The buttons without a
  // name are listed with their places, so those are cut out and shown enlarged.
  private async lookAtButtons(what: string, tree: string, { jpeg, frame: [x, y, w, h] }: { jpeg: string; frame: readonly [number, number, number, number] }, signal: AbortSignal): Promise<Box[] | undefined> {
    const ids = [...tree.matchAll(/^\s*(e\d+) button$/gm)].slice(0, 24).map(m => ({ id: m[1]! }))
    if (!this.o.buttonSheet || !ids.length) return []
    const parts = (await this.resolve(ids)).flatMap(({ frame: f }) => isFrame(f) && f[2] > 0 && f[3] > 0 && Math.max(f[2], f[3]) <= 64
      && f[0] >= x && f[1] >= y && f[0] + f[2] <= x + w && f[1] + f[3] <= y + h ? [{ x: (f[0] - x) / w, y: (f[1] - y) / h, w: f[2] / w, h: f[3] / h }] : [])
    if (!parts.length) return []
    const sheet = this.o.buttonSheet(jpeg, parts)
    const found = await this.o.eyes!.find(what, sheet.jpeg, { icons: true, signal })
    return found && onSheet(found, sheet.tiles).map(i => parts[i]!)
  }

  /** Two that fit, told apart by the text next to each. */
  private async whichOne(found: Box[], tree: string, { frame: [x, y, w, h] }: { frame: readonly [number, number, number, number] }) {
    const ids = [...tree.matchAll(/^\s*(e\d+) text\b/gm)].slice(0, 80).map(m => ({ id: m[1]! }))
    const texts = (await this.resolve(ids)).flatMap(({ frame: f, label, value }, i) => isFrame(f) && (label || value)
      ? [{ id: ids[i]!.id, text: (label || value)!.slice(0, 80), box: { x: (f[0] - x) / w, y: (f[1] - y) / h, w: f[2] / w, h: f[3] / h } }] : [])
    const beside = found.map(b => texts.map(t => ({ ...t, gap: gap(b, t.box) })).sort((a, b) => a.gap - b.gap)[0])
    const told = new Set(beside.map(t => t?.id)).size === found.length && beside.every(t => t && t.gap < .25)
    return SEVERAL + (told ? ': ' + beside.map(t => `one next to ${t!.id} ${JSON.stringify(t!.text)}`).join(', ') : '') +
      '. Give beside, the ID of the text next to the right one. Not clear from their words which one: ask them.'
  }

  /** Where a thing without a name is. */
  private async lookFor(chatId: string, job: LiveSession, watch: AppWatch, what: string, beside?: string): Promise<Look> {
    const eyes = this.o.eyes
    if (!eyes?.up) return { why: 'Only what has a name in the window can be used right now.' }
    await this.glancing
    const state = await this.liveRead(chatId, job)
    const app = state.app ? await this.lookup(state.app) : undefined
    const away = { why: 'Only what has a name in the window can be used right now.' }
    if (!app?.pid || state.closed || this.isSelf(app) || await this.permit(chatId, app)) return away
    let held = false
    const release = () => watch.rest()
    try {
      const frame = await this.glance(app, state.tree, watch)
      this.checkLive(chatId, job)
      if (!frame) return away
      if (frame === 'private') return { why: 'There are private details in this window, so no picture of it is taken.' }
      // An ID, or a text that is in one row only.
      const rows = !beside ? [] : state.tree.split('\n').filter(line => /^e\d+$/.test(beside) ? line.trimStart().startsWith(beside + ' ') : saysText(line, beside))
      const only = rows.length > 1 ? rows.filter(line => /^\s*e\d+ text\b/.test(line)) : rows
      const id = only.length === 1 && /^\s*(e\d+) /.exec(only[0]!)?.[1]
      const target = id ? (await this.resolve([{ id }]))[0] : undefined
      const [fx, fy, fw, fh] = frame.frame
      const near = isFrame(target?.frame) ? { x: (target.frame[0] - fx) / fw, y: (target.frame[1] - fy) / fh, w: target.frame[2] / fw, h: target.frame[3] / fh } : undefined
      const text = target?.label || target?.value
      let found = await eyes.find(what, frame.jpeg, { signal: job.signal, beside: text ? { text, box: near } : undefined })
      if (found && !found.length) found = await this.lookAtButtons(what, state.tree, frame, job.signal)
      this.checkLive(chatId, job)
      if (!found) return away
      const box = theOne(found, near)
      if (!box) return { why: found.length > 1 ? await this.whichOne(found, state.tree, frame) : 'Nothing in this window looks like that.' }
      // The window the user sees now has to be the one in the picture.
      const now = await this.liveRead(chatId, job, app.name)
      if (now.tree !== state.tree || now.front !== state.front || !watch.current(frame)) return { why: 'The window changed. Check the current view.' }
      const sight = { what, width: box.w * fw, height: box.h * fh }
      const under = (await this.resolve([{ x: fx + (box.x + box.w / 2) * fw, y: fy + (box.y + box.h / 2) * fh }]))[0]
      held = true
      return { box: [box.x, box.y, box.w, box.h].map(n => Math.round(n * 1000)) as [number, number, number, number],
        state: { ...now, frame, sight }, sure: !riskOfLabel(what, app) && !unsureClick(sight, under), release }
    } finally { if (!held) release() }
  }

  // Launch Services can return before the PID or window exists. Only
  // probe the approved destination. Never retry a click or a keystroke.
  private async waitForLaunch(chatId: string, job: LiveSession, name: string, deadline: number, visible: () => void) {
    // Always check once, even if the helper used the entire launch budget.
    // Once visible, focus gets a short grace. Input has its own strict check.
    let visibleAt: number | undefined
    do {
      this.checkLive(chatId, job)
      if (!job.current) return
      try {
        const app = await this.lookup(name)
        if (this.isSelf(app)) throw new LiveHalt(MSG_SELF)
        const window = await this.o.helper.call<{ windows: unknown[]; active?: boolean; front?: boolean }>('windows', { app: String(app.pid) })
        if (app.pid && window.windows.length) {
          visible()
          visibleAt ??= Date.now()
          if (!(window.front ?? window.active ?? true) && Date.now() < Math.min(deadline, visibleAt + 400)) {
            await sleep(80, undefined, { signal: job.signal })
            continue
          }
          this.checkLive(chatId, job)
          await this.control(app)
          const streamed = await this.watchApp(chatId, job, app)
          // Only a follow-up read needs controls. A launch alone or a
          // keyboard shortcut can finish as soon as the window is ready.
          if (job.listener) {
            this.live!.opening = { pid: app.pid, deadline }
            return
          }
          const tree = await this.o.helper.call<{ text: string; count: number; refused?: boolean; textAvailable?: boolean }>(
            'tree', { app: String(app.pid), max_nodes: 40 })
          this.checkLive(chatId, job)
          if (tree.textAvailable ?? usable(tree.text)) return
          if (streamed && await this.live?.watch.latest(app.name)) return
          // Older helpers have no live frames. Their approved window
          // picture is obtained by liveRead on the next step.
          if (!streamed && (tree.refused || app.pictureOnly || tree.textAvailable === undefined && !tree.count)) return
        }
      } catch (e) {
        if (!(e instanceof HelperFailure && !e.aborted && launching.test(e.message))) throw e
      }
      await sleep(100, undefined, { signal: job.signal })
    } while (Date.now() < deadline)
    if (visibleAt !== undefined) return
    throw new LaunchFailure('I couldn’t get a window for ' + name + '.')
  }

  private async frontTerminalWindow(pid: number) {
    type Window = { id: string; title: string; minimized: boolean; focused?: boolean }
    const result = await this.o.helper.call<{ windows: Window[] }>('liveWindows', { app: String(pid), changes: [] }, 300)
      .catch(() => undefined)
    const windows = result?.windows.filter(window => !window.minimized) ?? []
    const front = windows.find(window => window.focused) ?? (windows.length === 1 ? windows[0] : undefined)
    if (front?.title && windows.filter(window => window.title === front.title).length === 1) return front
  }

  private async liveRead(chatId: string, job: LiveSession, name?: string): Promise<LiveState> {
    this.checkLive(chatId, job)
    try {
      job.trace?.beforeAction('permissions')
      if (!(await this.permissions()).accessibility) throw new HelperFailure('NO_ACCESSIBILITY')
      const front = await this.lookup(undefined)
      // When the user has just sent the request Helm may be in front. Never read or drive it.
      if (!name && this.isSelf(front)) {
        if (this.live?.voice) {
          job.trace?.beforeAction('front_app')
          name = await this.o.frontBehindHelm?.()
        }
        if (!name) return { front: '', tree: 'No target selected.' }
        this.checkLive(chatId, job)
      }
      let app: AppInfo
      try {
        app = name && !(front.bundleId === wezTermBundle && sameApp(name, front)) ? await this.lookup(name) : front
      } catch (e) {
        if (name && e instanceof HelperFailure && !e.aborted && launching.test(e.message)) {
          return { app: name, front: front.name, closed: true, tree: name + ' is not open. Open it first.' }
        }
        throw e
      }
      if (name && job.pilot && !this.isSelf(app) && !job.hasOpened(app.name)) {
        job.trace?.beforeAction('window_check')
        const window = await this.o.helper.call<{ windows: unknown[] }>('windows', { app: String(app.pid) })
        if (!window.windows.length) return { app: app.name, front: front.name, closed: true, tree: 'No window yet.' }
      }
      if (!job.drawing && this.live?.voice?.listen && this.o.terminalText &&
          app.pid && front.pid === app.pid && app.bundleId === wezTermBundle &&
          !await this.fill.protectShot(app)) {
        const no = await this.permit(chatId, app)
        if (no) throw new LiveHalt(no)
        this.checkLive(chatId, job)
        const window = await this.frontTerminalWindow(app.pid)
        if (window) {
          const started = Date.now()
          const text = await this.o.terminalText(app.pid, window.title, job.signal)
          this.checkLive(chatId, job)
          job.trace?.mark('terminal_read_ms', 'pilot', Date.now(), Date.now() - started)
          const still = text?.trim() && await this.frontTerminalWindow(app.pid)
          if (text && still && still.id === window.id && still.title === window.title &&
              (await this.lookup(undefined)).pid === app.pid) {
            this.checkLive(chatId, job)
            const line = (value: string) => 'p1 textarea = ' + JSON.stringify(value.trimEnd().slice(-16_000))
            if (privateKeyboardView({ front: app.name, tree: line(text) }))
              throw new LiveHalt('A private input prompt is on screen.')
            const safe = text.split('\n').map(row => looksLikeCardNumber(row) ? '[Private number]' : this.fill.mask(row, app)).join('\n')
            this.live!.frame = undefined
            return { app: app.name, front: front.name, pid: app.pid, tree: line(safe), ocr: true }
          }
        }
      }
      const target = app.bundleId === wezTermBundle && app.pid ? String(app.pid) : app.bundleId || app.name
      const read = await this.runTool(chatId, 'pi', { action: 'tree', app: target, max_nodes: job.pilot ? liveNodes : 220 }, { job })
      if (read.isError) throw new LiveHalt(read.text)
      this.checkLive(chatId, job)
      const fastText = !!read.picture && !!this.o.reader && !job.drawing && !!this.live?.voice?.listen
      job.trace?.beforeAction('watch')
      const streamed = !fastText && await this.watchApp(chatId, job, app)
      const tree = read.text.slice(read.title.length + 1)
      let windows: string[] | undefined
      if (job.pilot && /\(\d+ windows\)/.test(tree.split('\n', 1)[0]!)) {
        job.trace?.beforeAction('window_check')
        const listed = await this.o.helper.call<{ apps: { pid: number; windows?: { title: string }[] }[] }>('apps', {}).catch(() => undefined)
        windows = listed?.apps.find(row => row.pid === app.pid)?.windows?.map(w => w.title.slice(0, 100))
        this.checkLive(chatId, job)
      }
      const state: LiveState = { pid: app.pid, app: app.name, front: front.name, tree, whole: read.whole, focused: read.focused, windows }
      if (app.chromeStuck) return { ...state, chromeStuck: true, streamed }
      if (streamed) return { ...state, streamed: true }
      if (!read.picture && job.readPixels !== app.name && !(job.drawing && !canvasPattern.test(tree) && !/New Tab|Start Page/i.test(tree))) return state
      if (!this.o.reader) return { ...state, picture: true }
      const frame = await this.runTool(chatId, 'claude', { action: 'shot', app: fastText ? target : app.name, max_pixels: fastText ? 2560 : 1152 }, { job, fastText })
      if (frame.isError) throw new LiveHalt(frame.text)
      this.checkLive(chatId, job)
      this.live!.frame = frame.image ? frame : undefined
      const positioned = frame.text.slice(frame.title.length + 1)
      return { ...state, tree: read.picture ? positioned : tree + '\n' + positioned,
        spots: frame.spots, ocr: !!read.picture && !!frame.spots?.size,
        picture: !frame.spots?.size && !(job.drawing && canvasPattern.test(positioned)) }
    } catch (e) {
      if (e instanceof HelperFailure && (e.message === 'NO_ACCESSIBILITY' || e.message === 'NO_SCREEN_RECORDING'))
        await this.offerSetup(chatId, e.message === 'NO_SCREEN_RECORDING' ? 'screen' : 'accessibility')
      throw new LiveHalt(this.plain(e))
    }
  }

  private readonly maps: AppMaps
  private panels?: Promise<Panel[]>

  /** Anything in an app, by what it is called or what it is for. Only sections are opened, and only when `look` is not set. */
  private async search(app: Awaited<ReturnType<ComputerService['lookup']>>, words: string, pick: PickRow | undefined, signal: AbortSignal,
    { check, read, look, then, seen: byLook }: { check: () => void; read: () => Promise<string>; look?: boolean; then?: FindFor; seen?: () => Promise<boolean> }): Promise<Search> {
    if (app.pictureOnly || app.pid && this.refused.has(app.pid)) throw new LiveHalt(app.name + ' shows no text to look through.')
    await this.fill.protectShot(app)
    const on = { app: String(app.pid) }
    const can = this.o.helper.capabilities
    const browser = isBrowser(app), id = app.bundleId || app.name
    // The old Control Panel is no part of Windows Settings: its links would open the other app.
    const system = isSystemSettings(app) && id.toLowerCase() !== 'control'
    const call = <T>(cmd: string, args: Record<string, unknown>, ms: number) => { check(); return this.helperCall<T>(cmd, { ...on, ...args }, ms, app) }
    let ids: string[] = [], version: string | undefined
    const open = !look && can?.sections
    const outline = async (ms: number): Promise<Outline> => {
      // A helper without it (an older one) still gives what is in view.
      if (!can?.find) {
        const tree = await read(), seen = treeRows(tree)
        ids = seen.map(s => s.id)
        return { stamp: 0, window: '', rows: seen.map(s => s.row), cut: true, elements: seen.length, ...(hasPassword(tree) && { secret: true }) }
      }
      const all = await call<Outline>('outline', { ms, ...(can.sections && !browser && { menus: true }) }, ms + 3000)
      if (all.refused) throw new LiveHalt(app.name + ' shows no text to look through.')
      version = all.version
      const mask = (list: string[]) => {
        const masked = this.fill.mask(list.join('\n'), app).split('\n')
        return masked.length === list.length ? masked : list.map(l => this.fill.mask(l, app))
      }
      const rows = mask(all.rows.map(r => r[1])), names = mask((all.places ?? []).map(p => p.label))
      return { ...all, window: this.fill.mask(all.window, app), rows: all.rows.map((r, i) => [r[0], rows[i]!, r[2], r[3]]),
        // Links beside a page lead to its other pages. In an app they can be the user's chats: those are only opened among settings.
        places: all.places?.map((p, i) => ({ ...p, label: names[i]!, kind: p.kind === 'link' && !browser ? 'sidebar' : p.kind })) }
    }
    // Read once before the search, which then starts with this answer: the map depends on the version.
    let first: Outline | undefined = await outline(2000)
    const learned = this.maps.get(id, version)
    const map = !open || browser ? [] : system ? systemMap(await (this.panels ??= call<{ panels: Panel[] }>('panels', {}, 4000).then(r => r.panels, () => [])), learned) : learned
    const { learned: seen, ...result } = await findAnywhere({
      outline: async ms => { const now = first ?? await outline(ms); first = undefined; return now },
      reveal: (stamp, n) => { check(); return can?.find ? call<Revealed>('reveal', { stamp, n }, 4000) : Promise.resolve({ shown: true, id: ids[n]! }) },
      ...(open && {
        go: (stamp: number, place: number) => call<{ moved: boolean; asks?: boolean }>('go', { stamp, place }, 4000),
        ...(system && { open: (link: string) => call<{ moved: boolean }>('openPanel', { link }, 5000).then(() => true) }),
        ...(!browser && !system && {
          settings: () => call<{ opened: boolean }>('appSettings', {}, 5000).then(r => r.opened),
          close: () => call<void>('appSettings', { close: true }, 3000)
        }),
        ...(!browser && { search: (text: string) => call<void>('appSearch', { text }, 5000) })
      })
    }, words, pick ?? (async () => '0'), signal, { map, settings: system, named: !pick, open: then === 'open', seen: byLook })
    if (!browser) this.maps.learn(id, version, seen)
    return { ...result, app: app.name, pid: app.pid }
  }

  /** The same search for the chat's own model, as one call. */
  private async find(chatId: string, input: ComputerInput, signal: AbortSignal): Promise<ToolResult> {
    input.app ??= await this.behindHelm()
    const app = await this.lookup(input.app)
    const title = `Looked for ${input.words} in ${app.name}`
    const no = this.isSelf(app) ? MSG_SELF : await this.permit(chatId, app)
    signal.throwIfAborted()
    if (no) return { text: no, title, isError: true }
    if (!app.pid) return { text: app.name + ' is not open. Open it with act and open_app, then use find again.', title, isError: true }
    const hit = await this.search(app, input.words!, undefined, signal, {
      check: () => signal.throwIfAborted(),
      read: async () => (await this.tree(chatId, { action: 'tree', app: app.bundleId || app.name }, signal)).text,
      look: this.o.planning?.(chatId)
    })
    return { title, text: title + '\n' + describeFound(hit), isError: false }
  }

  /** A whole window as names, the row the user means, and that row in view. The same checks as a read: nothing here is an
* action. */
  private async liveFind(chatId: string, job: LiveSession, name: string | undefined, words: string, pick: PickRow, then?: FindFor, seen?: () => Promise<boolean>): Promise<Search> {
    this.checkLive(chatId, job)
    try {
      if (!(await this.permissions()).accessibility) throw new HelperFailure('NO_ACCESSIBILITY')
      let app = await this.lookup(name)
      if (!name && this.isSelf(app)) {
        const behind = await this.o.frontBehindHelm?.()
        if (!behind) throw new LiveHalt('No app is open to look in.')
        app = await this.lookup(behind)
      }
      if (this.isSelf(app)) throw new LiveHalt(MSG_SELF)
      const no = await this.permit(chatId, app)
      if (no) throw new LiveHalt(no)
      this.checkLive(chatId, job)
      if (app.pictureOnly || app.pid && this.refused.has(app.pid)) throw new LiveHalt(app.name + ' shows no text to look through.')
      const result = await this.search(app, words, pick, job.signal, {
        then, seen, check: () => this.checkLive(chatId, job),
        read: async () => (await this.liveRead(chatId, job, app.name)).tree
      })
      this.checkLive(chatId, job)
      return result
    } catch (e) {
      if (e instanceof HelperFailure && e.message === 'NO_ACCESSIBILITY') await this.offerSetup(chatId, 'accessibility')
      if (e instanceof LiveHalt) throw e
      throw new LiveHalt(this.plain(e))
    }
  }

  private async doJob(chatId: string, brain: Brain, input: ComputerInput, model: ReflexBrain, images: boolean, voice: VoiceJob): Promise<ComputerResult> {
    const overlays = this.overlays
    const job: LiveSession = new LiveSession(input.goal!, model, {
      get timing() { return job.timing },
      windowHost: voice?.listen ? windowBridge({
        check: () => this.checkLive(chatId,job),
        apps: async () => {
          this.checkLive(chatId,job)
          const info = await this.voiceOverview()
          if (!info) throw new LiveHalt('I couldn’t list the running apps.')
          return { running: info.running, front: info.front ?? '' }
        },
        permit: async name => {
          this.checkLive(chatId,job)
          const app = await this.lookup(name)
          if (app.name !== name || !app.pid) throw new LiveHalt('The window owner changed.')
          const no = await this.permit(chatId,app)
          if (no) throw new LiveHalt(no)
          return app
        },
        mask: (text,app) => this.fill.mask(text,app),
        read: app => this.liveRead(chatId,job,app),
        asks: () => this.asksFirst(chatId),
        ask: (risk,spoken) => this.ask(chatId,{ heading: 'Tinihero asks first', spoken, title: risk.title, detail: risk.why, allowLabel: 'Allow' }),
        call: (cmd,args,app) => this.inControl(job.signal,async () => {
          this.checkLive(chatId,job)
          if (app) await this.control(app)
          this.checkLive(chatId,job)
          if (cmd === 'liveDrag' || cmd === 'liveWindows' && Array.isArray(args.changes) && args.changes.length)
            voice.trace?.mark('action_sent')
          return this.o.helper.call(cmd,args,5000)
        })
      }) : undefined,
      strokes: input.strokes,
      localReader: !!this.o.reader,
      frame: (app, after) => watch.latest(app, after),
      look: voice && this.o.eyes && ((what, beside) => this.lookFor(chatId, job, watch, what, beside)),
      read: (app, pixels) => {
        if (pixels && !this.o.helper.capabilities?.frames) job.readPixels = app
        const read = this.liveRead(chatId, job, app)
        if (voice?.listen && this.o.eyes?.up) void read.then(() => this.primeEyes(chatId), () => undefined)
        return read
      },
      sees: () => !!voice && !!this.o.eyes?.up,
      guess: what => this.guessEyes(what),
      find: (app, words, pick, then, seen) => this.liveFind(chatId, job, app, words, pick, then, seen),
      overlay: overlays && (async (mark, state, current) => {
        const { items } = mark
        this.checkLive(chatId, job)
        if (!current()) return false
        if (voice?.listen && screenOnly(mark)) return this.screenMark(chatId, mark, current)
        if (!items.length) return this.screenMark(chatId, mark, current)
        if (!state.app || !state.pid) return false
        const app = await this.lookup(state.app)
        if (app.pid !== state.pid || this.isSelf(app) || await this.permit(chatId, app)) return false
        if (!(await this.permissions()).screenRecording || await this.fill.protectShot(app)) return false
        if (markText(items).some(t => looksLikeCardNumber(t) || this.fill.mask(t, app) !== t)) return false
        const sample = state.frame ?? await watch.latest(app.name)
        const valid = () => current() && this.liveSession(chatId) === job && !this.o.planning?.(chatId) &&
          (!sample || sample.pid === app.pid && watch.current(sample))
        if (!valid()) return false
        const pictureOnly = app.pictureOnly || this.refused.has(state.pid) || this.pictureOnly.has(state.pid)
        return overlays.live(chatId, { ...app, pictureOnly }, sample, items, valid, mark)
      }),
      pictures: this.pictures && {
        held: () => this.pictures!.held(chatId),
        imageId: async state => {
          if (!state.app || !state.pid) return
          this.checkLive(chatId, job)
          const app = await this.lookup(state.app)
          if (app.pid !== state.pid || this.isSelf(app) || await this.permit(chatId, app) || await this.fill.protectShot(app)) return
          const tree = await this.helperCall<{ text: string; refused?: boolean; truncated?: boolean }>('tree', {
            app: app.bundleId || app.name, max_nodes: liveNodes
          }, undefined, app)
          this.checkLive(chatId, job)
          if (!tree.refused && !tree.truncated) return uniquePictureImage(tree.text)
        },
        run: async (step, state) => {
          this.checkLive(chatId, job)
          const run = () => this.runPicture(chatId, step, state)
          const r = await (voice?.guard && step.do === 'paste' ? voice.guard({ do: 'key', keys: 'cmd+v' }, run) : run())
          this.checkLive(chatId, job)
          return r
        }
      },
      act: (action, state, dispatch, expected) => (voice?.guard ?? ((_, run) => run()))(action, async () => {
        this.checkLive(chatId, job)
        this.live!.opening = undefined
        const spot = action.id && state.spots?.get(action.id)
        let started: number | undefined
        let progress: ReturnType<typeof setTimeout> | undefined
        const step: LiveStep = { job, state, expected, label: spot ? spot.label : state.sight?.what, dispatch: () => {
          started = Date.now()
          dispatch()
          const name = action.app
          if (name && step.wasRunning === false && voice?.waiting) {
            progress = setTimeout(() => {
              if (job.current && !job.signal.aborted) voice.waiting?.(name)
            }, 1800)
          }
        } }
        if (spot) {
          const g = shotFor([...(this.shotsOf.get(chatId)?.values() ?? [])], await this.lookup(state.app))
          if (!g?.app || g.window === undefined) throw new LiveHalt(MSG_SHOT_GONE)
          action = { ...action, id: undefined, x: spot.x, y: spot.y }
        }
        if (!state.app && !opensApp(action)) throw new LiveHalt(MSG_SELF)
        // Frame geometry stays private to this action. It never replaces
        // the chat's explicit screenshot or reaches the helper as image data.
        try {
          const result = await this.runTool(chatId, 'pi', { action: 'act', app: action.app ?? state.app, actions: [action] }, { job, step })
          if (step.focusRefused && (action.do === 'type' || action.do === 'key'))
            throw new LaunchFailure('I couldn’t bring ' + state.app + ' to the front.')
          // A shortcut can open a text field in a window that was only a canvas.
          if (!result.isError && action.do === 'key' && state.picture && state.pid) this.pictureOnly.delete(state.pid)
          if (job.pilot && started !== undefined && action.do === 'open_app' && action.app &&
              (!result.isError || launching.test(result.text))) {
            await this.waitForLaunch(chatId, job, action.app, started + (step.wasRunning ? 2000 : 15_000), () => clearTimeout(progress))
            if (result.isError) return { title: 'Opened ' + action.app, text: 'Opened ' + action.app, isError: false }
          }
          return { ...result, retry: step.retry, focused: step.focused }
        } finally {
          clearTimeout(progress)
        }
      }),
      event: (e) => {
        voice?.event(e)
        this.o.liveEvent?.(chatId, e)
        if (e.type === 'step-started') this.o.emit({ type: 'tool-start', chatId, id: e.id, kind: 'computer', tool: 'computer', title: e.title })
        if (e.type === 'step-finished') {
          const note = this.inputNotice(chatId, { title: e.title, isError: !e.ok, text: e.reason ?? '' })
          this.o.emit({ type: 'tool-end', chatId, id: e.id, ok: e.ok, title: e.title, summary: note.text.trim() || undefined })
        }
      }
    })
    const watch: AppWatch = new AppWatch(this.o.helper, job)
    const unsubscribe = this.onUserInput((input) => {
      if (input.chatId === chatId) {
        watch.close()
        job.userInput()
      }
    })
    const trace = voice.trace
    if (trace) {
      job.trace = trace
      job.trace.pilot = model.modelId ?? 'unknown'
    }
    this.brief?.close()
    this.live = { chatId, job, watch, voice, use: this.computerUse.getStore() }
    this.begin()
    job.signal.addEventListener('abort', () => {
      if (this.live?.job === job) this.o.helper.abort()
    }, { once: true })
    try {
      if (voice.listen) job.listener = voice.listen
      else job.startWritten(voice)
      const result = await job.run(input.app)
      if (result.view) result.view.text += cutNote(result.view.text, brain === 'pi' && !images)
      this.o.liveTiming?.(chatId, job.timing)
      if (!voice.listen && job.pictureApp && this.live.frame)
        this.voiceFrame = { chatId, app: job.pictureApp, trace: job.trace, frame: this.live.frame }
      return result
    } finally {
      unsubscribe()
      watch.close()
      if (this.live?.job === job) {
        this.live = undefined
        this.end()
      }
    }
  }

  // ---------------------------------------------------------------- act

  private async resolve(targets: Record<string, unknown>[]): Promise<TargetInfo[]> {
    if (!targets.length) return []
    this.live?.job.trace?.beforeAction('resolve_targets')
    const r = await this.o.helper.call<{ targets: TargetInfo[] }>('resolve', { targets })
    return r.targets
  }

  /** The app that lies over a pictured window: a click by x,y there is refused, and the model learned it only then. */
  private async coveredBy([x, y, w, h]: ShotGeometry['frame'], app: AppInfo): Promise<AppInfo | undefined> {
    const spots = [[.5, .5], [.2, .2], [.8, .2], [.2, .8], [.8, .8]].map(([a, b]) => ({ x: x + w * a!, y: y + h * b! }))
    return (await this.resolve(spots).catch(() => [])).find(t => t.app && t.app.pid !== app.pid)?.app
  }

  private async promptDraft(app: AppInfo, action: ComputerAction) {
    if ((await this.lookup(undefined)).pid !== app.pid) return
    const read = await this.o.helper.call<{ text: string; window?: string; focused?: string; whole?: RawText[] }>(
      'tree', { app: String(app.pid), max_nodes: liveNodes, whole: true }, 1000)
    if (!read.focused) return
    const click = action.do === 'click'
    const point = action.x !== undefined && action.y !== undefined ? { x: action.x, y: action.y } : undefined
    const [holder, clicked] = await this.resolve([{ focused: true }, ...(click ? [action.id ? { id: action.id } : point ?? {}] : [])])
    // On Windows a page can hold the keyboard for the field in it. It has no text of its own, so its name stands in.
    const field = pageAsTextBox(holder)
    const isPage = field !== holder
    if (field && isPage) field.value = field.label ?? undefined
    if (!field?.id || field.id !== read.focused || field.app?.pid !== app.pid || !isPromptField(field) ||
        field.window !== undefined && field.window !== read.window || !field.value?.trim()) return
    const scope = promptScope(isPage ? read.text.replace(`${field.id} web`, `${field.id} textarea`) : read.text, app, isBrowser(app), field.id)
    if (!scope?.controls.length) return
    const { controls, ...destination } = scope
    const buttons = click ? [clicked] : await this.resolve(controls.slice(0, 20).map(id => ({ id })))
    const send = buttons.find(button => button?.id && controls.includes(button.id) && button.app?.pid === app.pid &&
      (button.window === undefined || button.window === read.window) && !button.dialog && !button.link && button.enabled !== false &&
      button.role === 'AXButton' && classify({ do: 'click' }, { app, target: button })?.category === 'send')
    if (!send?.id) return
    const whole = read.whole?.find(row => row.id === field.id && !row.before && !row.after)
    const text = field.value.endsWith('…')
      ? whole?.text.startsWith(field.value.slice(0, -1)) ? whole.text : undefined
      : field.value
    if (text) return { ...destination, pid: app.pid, window: read.window, field: field.id, control: send.id, text }
  }

  private privatePrompt(text: string, app: AppInfo) {
    return text.includes(HIDDEN) || namesSecret(text) || looksLikeCardNumber(text) || this.fill.mask(text, app) !== text
  }

  private async act(chatId: string, brain: Brain, input: ComputerInput, signal: AbortSignal): Promise<ToolResult> {
    let actions = input.actions ?? []
    const live = actions[0] && this.liveSteps.get(actions[0])
    // The user's pointer is off limits: a real click is allowed only straight after a click the app visibly ignored.
    const ignoredBefore = this.ignoredClick.get(chatId)
    this.ignoredClick.delete(chatId)
    if (!ignoredBefore) for (const a of actions) delete a.real_mouse
    const fail = (text: string, title = computerTitle(input as never)): ComputerResult => ({ text, title, isError: true })
    if (!actions.length) return fail(`act needs actions, e.g. ${ACTION_EXAMPLE}. You sent none.`)
    if (actions.length > MOST_STEPS) {
      if (live) return fail(`At most ${MOST_STEPS} actions per act. Split the work into a few batches.`)
      // Still at most 20 steps before the model hears back. It used to be refused whole, and written again from the start.
      const first = await this.act(chatId, brain, { ...input, actions: actions.slice(0, MOST_STEPS) }, signal)
      if (first.isError) return first
      const left = actions.length - MOST_STEPS
      return { ...first, text: `${first.text.replace('\n' + ANSWER_NOW, '')}\nOnly the first ${MOST_STEPS} steps ran, the most for one act. Send the other ${left} now, from step ${MOST_STEPS + 1} (${describeAction(actions[MOST_STEPS]!)}).` }
    }
    // "Open the paint page and draw" in one act: the canvas is there once the page is. The steps before the drawing run
    // first, as an act of their own, and the drawing goes through every check when it is its turn.
    const drawing = live ? -1 : actions.findIndex(a => a.do === 'draw')
    if (drawing > 0 && input.app && !hasArea(actions[drawing]!)) return this.openAndDraw(chatId, brain, input, drawing, signal)
    // The batch's app: named, or the one an id belongs to, or the app in front.
    let app: AppInfo | undefined
    if (!input.app && actions.some(a => a.x !== undefined && a.y !== undefined)) {
      const pictured = shotFor([...(this.shotsOf.get(chatId)?.values() ?? [])])
      if (pictured?.app) input.app = pictured.app
    }
    const opener = actions.find((a) => a.do === 'open_app' || a.do === 'focus_app')
    const sharedDesktop = !live && this.voice?.chatId === chatId && this.voiceNeedsTarget
    if (sharedDesktop && !input.app && !actions[0]?.app && !opensApp(actions[0]!))
      return fail('Live used the desktop while you were working. Name and read your target app before acting.')
    if (!live && !input.app && !opener && !actions.some(a => a.id || a.app)) input.app = await this.behindHelm()
    if (input.app) {
      try {
        app = await this.lookup(input.app)
        if (!opener && live?.state.pid && app.bundleId === wezTermBundle && live.state.app === app.name) {
          const front = await this.lookup(undefined)
          if (front.pid !== live.state.pid || front.bundleId !== wezTermBundle)
            return fail('The terminal changed. Read the intended window again.')
          app = front
        }
      } catch (err) {
        // Not running yet: fine when the batch opens it, also under a longer name ("Chrome", then open "Google Chrome") as
        // long as nothing comes before that. The steps go to the app that was opened, never to this name.
        const opens = opener && (str(opener.app ?? input.app)?.toLowerCase() === input.app.toLowerCase() || (!live && actions.find(a => a.do !== 'wait') === opener))
        if (!opens) return fail(this.plain(err))
      }
    }
    // Apps the batch opens, switches to or names on a step need the user's OK first too.
    const asked = new Set<string>()
    /** Apps that were open before this act: going to one needs no time. */
    const running = new Set<number>()
    for (const a of actions) {
      const name = opensApp(a) ? str(a.app ?? input.app) : ownApp(a)
      if (!name || asked.has(name.toLowerCase())) continue
      asked.add(name.toLowerCase())
      let target: AppInfo | string = name
      try {
        target = await this.lookup(name)
        if (target.pid) running.add(target.pid)
      } catch {
        // not running yet: ask by name
      }
      if (live && a.do === 'open_app') live.wasRunning = typeof target !== 'string'
      const no = await this.permit(chatId, target)
      signal.throwIfAborted()
      if (no) return fail(no)
    }
    if (app) {
      const no = await this.permit(chatId, app)
      signal.throwIfAborted()
      if (no) return fail(no)
    }
    // Opening a page: Helm waits for the page itself, not for a fixed time the model guessed.
    const page = live ? null : opensPage(actions)
    let opened = false
    /** Did the last step's own answer say something changed? */
    let reported = false
    let before: string | undefined
    const glance = () => this.helperCall<{ text: string }>('tree', { app: app!.bundleId || app!.name }, undefined, app).then(r => r.text)
    // A fixed wait between steps is watched too, like in Live (live/session.ts): in a browser, and after opening an app.
    const readable = () => !live && !this.pictureOnly.has(app?.pid ?? 0)
    const watched = (k: number) => !live && k > 0 && (readable() && isBrowser(app) ? k === page?.steps || waitAt(actions, k).asked >= WORTH_WATCHING_MS
      : opensApp(actions[k - 1]!) && waitAt(actions, k).asked >= WORTH_WATCHING_MS)
    /** The step such a wait (or the answer with the page's text) is for: the window just before it is what "new" is measured against. */
    const awaited = (k: number) => readable() && isBrowser(app) && !opensApp(actions[k]!) && (k + 1 === page?.steps || (actions[k + 1]?.do === 'wait' && watched(k + 1)))
    // x,y are spots in the chat's last screenshot: from here on they are screen points (the safety check looks there too).
    const frame = live?.state.frame
    if (frame && (frame.pid !== app?.pid || !this.live?.watch.current(frame))) return fail('The window changed. Check the current view.')
    const drawings: string[] = []
    let gestureChanged = false
    const originals = new Map<ComputerAction, Prepared>()
    for (const a of actions.filter(gesture)) {
      if (!app || (a.app && !sameApp(a.app, app))) return fail('Name one app for this drag or drawing.')
      try {
        this.trace(chatId)?.beforeAction('gesture_prepare')
        if (!live && a.do === 'draw' && !hasArea(a)) {
          // A paint page puts its canvas in last.
          for (let look = 0; look < 6 && !hasArea(a); look++) {
            if (look) await sleep(250, undefined, { signal })
            a.area = canvas(await glance())
          }
          if (!hasArea(a)) return fail('This window shows no canvas.' + (isBrowser(app) ? ' ' + NEEDS_PAPER : ' Give an area as [x,y,w,h].'))
        }
        originals.set(a, { ...a })
        await prepareGesture(a, app, asks => this.resolve(asks), points => this.aim(chatId, points, app, frame),
          frame ?? this.shotsOf.get(chatId)?.get((app.bundleId || app.name).toLowerCase()), live?.state.spots,
          // No picture, an older helper or a page that moved on: the named canvas stays.
          rect => this.helperCall<{ frame: unknown }>('paper', { app: String(app!.pid), frame: rect }, undefined, app)
            .then(r => isFrame(r.frame) ? r.frame : rect, () => rect))
        const pen = this.realPen.get(chatId)
        if (pen && pen.pid === app.pid && Date.now() - pen.at < 120_000) (a as Prepared).pointer = true
      } catch (error) { return fail((error as Error).message) }
    }
    const off = await this.aim(chatId, actions.filter(a => !gesture(a)), app, frame)
    if (off) return fail(off)
    // What stands at each spot now, before the first step can move it. One call runs as one and looks for itself.
    const spots = actions.filter((a) => !a.id && CLICKS.has(a.do) && a.x !== undefined && a.y !== undefined)
    if (this.o.helper.capabilities?.typing && spots.length && actions.length > 1) {
      const { batch } = await this.o.helper.call<{ batch?: number }>('spots', { points: spots.map(({ x, y }) => ({ x, y })) }, 5000).catch(() => ({ batch: undefined }))
      signal.throwIfAborted()
      if (batch !== undefined) for (const a of actions) (a as Prepared).batch = batch
    }

    const labels: (string | null)[] = actions.map(() => null)
    const links: boolean[] = actions.map(() => false)
    const changes: string[] = []
    const notes: string[] = []
    const warnings: string[] = []
    const clicks: ClickRecord[] = []
    let done = 0
    let failure: string | undefined
    let stale = false
    let i = 0
    this.trace(chatId)?.beforeAction('resolve_targets')
    // Steps after an app is opened are looked up when it is open: now they would ask the app that is about to leave the front.
    const untilOpen = (from: number) => { const n = actions.findIndex((a, k) => k >= from && opensApp(a)); return live || n < 0 ? actions : actions.slice(0, n + 1) }
    let infos = await this.targetsFor(untilOpen(0), 0, live?.state)
    let resolvedFrom = 0
    while (i < actions.length) {
      signal.throwIfAborted()
      if (this.stopped.has(chatId)) {
        failure = MSG_STOPPED
        break
      }
      if (actions[i]!.do === 'wait' && watched(i)) {
        const { steps, asked } = waitAt(actions, i)
        const from = Date.now()
        // An app that was just opened needs its window, not a page in it.
        const start = opensApp(actions[i - 1]!)
        const quiet = { ...(opensAt(actions, i - 1) ? {} : { most: asked }), ...(start ? { look: windowOf } : {}),
          enough: start && running.has(app?.pid ?? 0) ? usable : isBrowser(app) ? enoughFor(actions[i - 1]!, actions[i + steps], before) : undefined }
        let base = start ? undefined : before
        let latest: string | undefined
        const look = async () => {
          if (this.stopped.has(chatId)) throw new Error(MSG_STOPPED)
          latest = await glance()
          if (start) base ??= latest
          return latest
        }
        await pageReady(base, asked, look, ms => sleep(ms, undefined, { signal }), undefined, quiet).catch(async () => {
          signal.throwIfAborted()
          if (!this.stopped.has(chatId)) await sleep(Math.max(0, asked - (Date.now() - from)), undefined, { signal })
        })
        signal.throwIfAborted()
        // What the step before did shows only now, and the helper has seen the window since: say it from Helm's own reads.
        const news = latest === undefined ? await this.later(app) : changesBetween(base, latest)
        if (news && news !== NOTHING_CHANGED) {
          // Read from before that step, this says all its own answer did. An app's opening was told already: this adds to it.
          if (!start && latest !== undefined && reported) changes.pop()
          if (changes[0] === NOTHING_CHANGED) changes.length = 0
          changes.push(this.fill.mask(news, app))
        }
        this.trace(chatId)?.mark('watched_wait_ms', 'brain', Date.now(), Date.now() - from)
        done += steps
        i += steps
        continue
      }
      if (resolvedFrom !== i) {
        infos = await this.targetsFor(untilOpen(i), i)
        resolvedFrom = i
      }
      // A step that names its own app: the batch moves there first (it must be open; open_app starts one).
      const named = ownApp(actions[i]!)
      if (named && !(app && sameApp(named, app))) {
        try {
          const there = await this.lookup(named)
          if (this.isSelf(there)) failure = MSG_SELF
          else app = there
        } catch (err) {
          failure = `Step ${i + 1} (${describeAction(actions[i]!, undefined, { name: named, bundleId: '' })}) failed: ${this.plain(err)}`
        }
        if (failure) break
      }
      if (sharedDesktop && !opensApp(actions[i]!) && (!app?.pid || this.voiceRead?.pid !== app.pid || (await this.lookup(undefined)).pid !== app.pid))
        return fail('Read your target app again with its window in front.')
      // The segment: from i up to (not incl.) the first action that must ask or be refused.
      let j = i
      let approved = false
      let verifiedPrompt: (() => Promise<void>) | undefined
      for (; j < actions.length; j++) {
        const a = actions[j]!
        if (j > i && (gesture(a) || gesture(actions[i]!))) break
        if (j > i && (awaited(j) || (a.do === 'wait' && watched(j)))) break
        // The batch's app changes here: what follows is checked and run against the new one.
        if (j > i && (opensApp(actions[j - 1]!) || (ownApp(a) && !(app && sameApp(ownApp(a)!, app))))) break
        const { focused } = infos[j - i] ?? {}
        let target = infos[j - i]?.target
        if (app && a.x !== undefined && a.y !== undefined && (target?.unknown || !target?.app)) {
          const g = frame ?? shotFor([...(this.shotsOf.get(chatId)?.values() ?? [])], app)
          // AX can return nothing at a painted button. In that case require
          // an independent hit on the exact photographed window before dispatch.
          if (g?.app && this.o.windowAt) {
            this.trace(chatId)?.beforeAction('window_check')
            if (g.window === undefined || g.app !== (app.bundleId || app.name).toLowerCase() ||
                await this.o.windowAt(a.x, a.y) !== g.window)
              return fail('The pictured window is covered or gone. Focus it and read it again.')
            signal.throwIfAborted()
            target = { app, role: 'AXWindow' }
          }
        }
        // A process tap follows the actual recipient, including a cross-app element id.
        if (j > i && this.o.helper.capabilities?.user_input && target?.app?.pid &&
            target.app.pid !== (infos[0]?.target?.app ?? app)?.pid) break
        if (target?.label) labels[j] = target.label
        // A live step must replan on a dropped click. Never retry it with the real pointer.
        if (target?.link && !live) links[j] = true
        const tApp = target?.app ?? (a.id || a.x !== undefined ? undefined : app)
        if (sharedDesktop && !opensApp(a) && (tApp?.pid !== app?.pid ||
            a.id && (target?.gone || target?.unknown || target?.window && target.window !== this.voiceRead?.title)))
          return fail('The target is outside the checked app or has changed. Read the current window before continuing.')
        if (live && a.do !== 'wait_for' && (a.id || a.x !== undefined) &&
          (!target?.app || target.unknown || target.gone || target.app.pid !== app?.pid)) {
          live.retry = true
          return fail('The target could not be found in the current app.')
        }
        if (tApp && this.isSelf(tApp)) {
          failure = MSG_SELF
          break
        }
        if (a.x !== undefined && a.y !== undefined) {
          const g = frame ?? shotFor([...(this.shotsOf.get(chatId)?.values() ?? [])], app)
          if (g && !g.app && !target?.app) return fail('Cannot identify the app at that spot. Use a named window picture.')
          if (g?.app && target?.app && g.app !== (target.app.bundleId || target.app.name).toLowerCase())
            return fail('Another app covers that spot. Focus the pictured app and read it again.')
        }
        const no = refusal(a, { ...(target ? { target } : {}), ...(focused ? { focused } : {}) })
        if (no) {
          if (j > i) break
          failure = no
          break
        }
        const described = live?.label ? { ...target, label: [target?.label, live.label].filter(Boolean).join(' ') } : target
        const settingsChangesOnly = !!live || this.conversationalApproval(chatId)
        const context = { target: described, focused, app, settingsChangesOnly }
        let found = classify(a, context)
        const receiver = tApp ?? app
        const expected = live?.expected
        const checkPrompt = (found?.category === 'send' || !found && promptReturn(a) && isPromptField(pageAsTextBox(focused))) &&
          receiver?.pid && !isMail(receiver) && !isChat(receiver) && !isSystemSettings(receiver) &&
          (a.do === 'click' || promptReturn(a))
        if (expected && !checkPrompt) return fail('The prompt no longer has the keyboard.')
        if (checkPrompt) {
          // Check after any preceding typing, while the actual prompt and
          // receiving control are visible. Never exempt a batch of sends.
          if (j > i) break
          const draft = await this.promptDraft(receiver, a).catch(() => undefined)
          signal.throwIfAborted()
          // A separate-chat request cannot fall back to an ordinary key
          // when focus, text, or the Send control has changed.
          if (expected && (!draft || draft.text !== expected.text || draft.field !== live?.state.focused))
            return fail('Could not verify the new prompt. It was not sent.')
          if (draft && !found) found = classify(a, { ...context, promptComposer: true })
          if (draft && this.privatePrompt(draft.text, receiver))
            return fail(looksLikeCardNumber(draft.text) ? REFUSE_CARD : REFUSE_SECURE)
          const request = this.live?.chatId === chatId && this.live.voice
            ? this.live.voice.request ?? (() => this.turnWords.get(chatId))
            : () => this.turnWords.get(chatId)
          const words = request()
          // Nothing waits for a card: there is no approval this check could stand in for.
          const decide = live && this.asksFirst(chatId) ? this.o.classify : undefined
          // The click recovery for a hovered link must not resend a prompt.
          if (draft) links[j] = false
          if (draft && words && decide && !this.privatePrompt(words, receiver)) {
            const check = AbortSignal.any([signal, AbortSignal.timeout(1400)])
            const safe = (text: string) => this.privatePrompt(text, receiver) ? undefined : this.fill.mask(text, receiver)
            const evidence = draft.knownAI ? undefined : {
              app: safe(receiver.name), window: draft.window && safe(draft.window),
              controls: draft.evidence.flatMap(label => safe(label) ?? [])
            }
            const raw = await decide(JSON.stringify({ request: words, recipient: draft.recipient, draft: draft.text,
              knownAI: draft.knownAI, evidence, ...expected && { questionNumber: expected.number, total: expected.total } }),
              check, verifyPromptIntent).catch(() => '')
            signal.throwIfAborted()
            const allowed = draft.knownAI ? /^\s*\{\s*"allow"\s*:\s*true\s*\}\s*$/
              : /^\s*\{\s*"allow"\s*:\s*true\s*,\s*"recipientIsAI"\s*:\s*true\s*\}\s*$/
            if (!check.aborted && allowed.test(raw)) {
              if (a.do === 'click') {
                a.id = draft.control
                delete a.x
                delete a.y
              }
              verifiedPrompt = async () => {
                const now = await this.promptDraft(receiver, a).catch(() => undefined)
                if (words !== request() || !isDeepStrictEqual(draft, now))
                  throw new LiveHalt('The AI prompt or its recipient changed. Read the current draft before sending.')
              }
              j++
              break
            }
          }
        }
        const sight = a.do === 'click' ? live?.state.sight : undefined
        const risk: Risk | null = !this.asksFirst(chatId) ? null : found ? found
          : sight && unsureClick(sight, target) ? { category: 'settings' as const, title: 'Click ' + sight.what + '?',
            why: 'Tinihero found this by how it looks. It has no name, so Tinihero can’t tell what it does.' } : null
        if (risk) {
          if (j > i) break
          // Describe the consequence of a shortcut or typed Return. Never
          // send the body of a proposed message to the speech provider.
          const spoken = this.fill.mask(sight && !found ? risk.title : spokenRisk(risk, receiver, target), receiver)
          const modelApproval = this.voice?.chatId === chatId
          // The menu or focused field alone may look identical in two
          // different windows. Keep this local, only across the open card.
          const recipient = tApp ?? app
          const view = async () => {
            if (!recipient?.pid) return undefined
            const current = await this.lookup(String(recipient.pid)).catch(() => undefined)
            if (!current || current.pid !== recipient.pid || current.bundleId !== recipient.bundleId) return
            const r = await this.helperCall<{ text: string; window?: string; focused?: string }>(
              'tree', { app: String(recipient.pid), max_nodes: 220 }, undefined, recipient)
            return { window: r.window, text: r.text, focused: r.focused }
          }
          const beforeApproval = live ? undefined : await view()
          signal.throwIfAborted()
          const ok = await this.ask(chatId, { heading: 'Tinihero asks first', spoken, title: risk.title, detail: risk.why, allowLabel: 'Allow' })
          if (this.stopped.has(chatId)) {
            failure = MSG_STOPPED
            break
          }
          if (!ok) {
            failure = `${DENIED_MESSAGE} (Not allowed: ${risk.title}.)`
            break
          }
          signal.throwIfAborted()
          if (!this.o.enabled() || this.o.unavailable() || this.o.planning?.(chatId)) return fail('Computer use is off or paused.')
          if (!live) {
            // A yes is for this exact window, control and focused field.
            const current = await view()
            const fresh = (await this.targetsFor([a], 0))[0]
            if ((modelApproval && this.voice?.chatId !== chatId) || !beforeApproval || !isDeepStrictEqual(beforeApproval, current) ||
                !isDeepStrictEqual(fresh, infos[j - i]) ||
                refusal(a, fresh ?? {})) return fail('The target changed while waiting for approval.')
            infos[j - i] = fresh!
          }
          approved = true
          if (live) {
            // A card can stay open for minutes. The approval is for this exact target only.
            const state = await this.liveRead(chatId, live.job, live.state.app)
            if (frame && !sameApprovedFrame(frame, await this.live?.watch.latest(state.app!)))
              return fail('The window changed while waiting for approval.')
            const fresh = (await this.targetsFor([a], 0, state))[0]
            // Clicking Allow may have brought Helm to the front. Check the target app itself.
            if (state.app !== live.state.app || state.tree !== live.state.tree || state.focused !== live.state.focused ||
              !isDeepStrictEqual(fresh, infos[j - i])) {
              // A voice job may get a quick yes for the previous window. Discard
              // that approval. Only ask again for a still-identifiable risky action.
              const next = fresh && classify(a, { ...fresh, app, settingsChangesOnly })
              if (!live.job.signal.aborted && this.live?.voice && live.job.current && fresh &&
                  state.app === live.state.app && !fresh.target?.gone && !fresh.target?.unknown &&
                  (!fresh.target?.app || (fresh.target.app.pid === app?.pid && !this.isSelf(fresh.target.app))) &&
                  !refusal(a, fresh) && next?.category === risk.category) {
                const again = await this.ask(chatId, { heading: 'The target changed', spoken, title: next.title, detail: 'Check the new target before you allow this.', allowLabel: 'Allow' })
                if (!again) return fail(DENIED_MESSAGE)
                const latest = await this.liveRead(chatId, live.job, state.app)
                const last = (await this.targetsFor([a], 0, latest))[0]
                if (latest.app !== state.app || latest.tree !== state.tree || latest.focused !== state.focused ||
                    !isDeepStrictEqual(last, fresh)) return fail('The target changed again.')
              } else return fail('The target changed while waiting for approval.')
            }
          }
          j++
          break
        }
        // An id that only exists after earlier actions ran: run those first, then look again.
        if (target?.unknown && j > i) break
      }
      if (failure) break
      if (j === i) j = i + 1
      const seg = actions.slice(i, j)
      void approved
      if (awaited(i)) before = await glance().catch(() => undefined)
      let r: SegmentResult
      try {
        r = await this.runSegment(chatId, seg, infos.slice(i - resolvedFrom, j - resolvedFrom), app, j >= actions.length || (awaited(i) && j === page?.steps), signal, verifiedPrompt)
      } catch (err) {
        failure = this.plain(err)
        break
      }
      if (r.drag?.interrupted) {
        live?.job.userInput()
        return fail(USER_INPUT)
      }
      const original = originals.get(seg[0]!)
      if (r.drag?.changed && r.drag.delivery === 'warp' && app?.pid) this.realPen.set(chatId, { pid: app.pid, at: Date.now() })
      if (original?.do === 'drag' && r.drag?.changed === true && !r.failed) {
        gestureChanged = true
        if (r.changes === NOTHING_CHANGED) r.changes = ''
        r.notes = ['The window changed along the drag path. Do not repeat this drag.']
      }
      // A drag between two spots that changed nothing: once more with the real pointer, then say so.
      if (original?.do === 'drag' && (seg[0] as Prepared).look && !r.failed && r.drag?.changed === false) {
        if (original.retry || !app) return fail('I dragged there twice and nothing changed on the screen.')
        const again: Prepared = { ...original, retry: true }
        if (live) this.liveSteps.set(again, live)
        const retry = await this.act(chatId, brain, { action: 'act', app: app.name, actions: [again] }, signal)
        if (retry.isError) return retry
        gestureChanged ||= retry.changed === true
        r.notes = retry.changed ? ['The window changed along the drag path. Do not repeat this drag.'] : undefined
        if (r.changes === NOTHING_CHANGED) r.changes = ''
      }
      if (original?.do === 'draw' && !r.failed) {
        if (r.drag?.changed === true && (r.drag.ink ?? 1) < 0.5)
          return fail('Only part of the drawing appeared on the canvas. Look at it before adding any missing strokes. Do not redraw the part that appeared.')
        if (r.drag?.changed === true) {
          // Said plainly: "Drew …" alone sent the model back to look, up to two minutes of it (22.12.2026).
          drawings.push((r.drag.delivery === 'warp' ? 'Drew with the real pointer.' : 'Drew without moving the pointer.') + (live ? '' : ' ' + INK_SEEN))
        } else {
          if (!app || r.drag?.changed !== false) return fail('I couldn’t check the canvas for a mark. Look at the canvas before making another stroke.')
          if (original.retry) return fail('I tried twice and couldn’t see a mark on the canvas.' + (!live && isBrowser(app) ? ' ' + NEEDS_PAPER : ''))
          const view = live ? await this.liveRead(chatId, live.job, app.name) : await this.tree(chatId, { action: 'tree', app: app.name }, signal)
          const id = penPattern.exec('tree' in view ? view.tree : view.text)?.[1]
          const attempt = (action: ComputerAction) => this.act(chatId, brain, { action: 'act', app: app!.name, actions: [action] }, signal)
          if (id) {
            const spot = view.spots?.get(id)
            const click: ComputerAction = spot ? { do: 'click', x: spot.x, y: spot.y } : { do: 'click', id }
            // A pen that was already active can leave the controls unchanged.
            if (live) this.liveSteps.set(click, { ...live, selectingPen: true })
            const pen = await attempt(click)
            if (pen.isError) return pen
          }
          const again: Prepared = { ...original, retry: true }
          if (live) this.liveSteps.set(again, live)
          const retry = await attempt(again)
          if (retry.isError) return retry
          if (retry.drawSummary) drawings.push(retry.drawSummary)
          r.notes = undefined // Delivery notes from the blank attempt are stale.
        }
        // The helper checked the pixels. A static accessibility tree cannot
        // contradict those pixels or tell us how the successful retry ran.
        gestureChanged ||= drawings.length > 0
        if (r.changes === NOTHING_CHANGED) r.changes = ''
      }
      // Marks on the canvas are a change: an earlier step's "nothing changed" must not stand next to them.
      if (gestureChanged && changes[0] === NOTHING_CHANGED) changes.length = 0
      // The app the batch is in now: the one it opened or switched to stays for every step that follows.
      if (r.app) app = r.app
      done += r.done
      // A batch can be several runs now (it is cut where its app changes): "nothing changed" is said once, and only if nothing did.
      reported = !!r.changes && r.changes !== NOTHING_CHANGED
      if (reported) {
        if (changes[0] === NOTHING_CHANGED) changes.length = 0
        changes.push(this.fill.mask(r.changes!, app))
      } else if (r.changes && !changes.length && !gestureChanged) changes.push(NOTHING_CHANGED)
      if (r.notes) notes.push(...r.notes.map(note => this.fill.mask(note, app)))
      if (r.warnings) warnings.push(...r.warnings)
      if (r.clicks) clicks.push(...r.clicks)
      if (r.failed) {
        if (live && !gesture(seg[0]!) && !['SECURE_FIELD', 'CARD_NUMBER'].includes(r.failed.error)) live.retry = true
        failure = `Step ${i + r.failed.index + 1} (${describeAction(actions[i + r.failed.index]!, undefined, app)}) failed: ${this.plain(new HelperFailure(r.failed.error), r.failed.there === undefined || live ? undefined : this.fill.mask(r.failed.there, app))}`
        // The window as it is now has the IDs to go on with.
        stale = !live && (GONE_ID.test(r.failed.error) || typingStopped(r.failed.error) !== null)
        break
      }
      i = j
      // The last step opened a page: it is waited for below, and its text goes with the answer.
      opened = i === page?.steps && readable() && isBrowser(app)
      if (opened) actions = actions.slice(0, i)
    }

    signal.throwIfAborted()
    const finished = actions.slice(0, done).map((a, k) => ({ ...a, label: labels[k] }))
    const title = computerTitle({ action: 'act', ...(app?.name ? { app: app.name } : {}), actions: finished.length ? finished : actions })
    const status = failure ? `Did ${done} of ${plural(actions.length, 'step')}.` : `Done: ${done} of ${plural(actions.length, 'step')}.`

    // Did the clicks do anything, or does the app only show a hover (click-check.ts)?
    const known = this.hoverSeen.get(chatId) ?? new Set<string>()
    const judge = (): Judgement => judgeChanges(changes, { labels: labels.filter((l): l is string => !!l), known })
    let seen = judge()
    const lastClick = clicks.at(-1)
    // A window with no text cannot confirm a click by diff. Never retry
    // it blindly or teach the click log to switch to the real pointer.
    const picture = !!frame || !!app?.pid && this.pictureOnly.has(app.pid)
    const sentToApp = !picture && !failure && lastClick?.method === 'pid'
    // The batch's last click, when nothing but waiting followed it: the only one Helm may look into further or repeat.
    const at = lastClickIndex(actions, done)
    // A page may answer late: before a click is called ignored, the app gets a moment more.
    if (!live?.job.pilot && app?.bundleId !== 'com.apple.dock' && sentToApp && at >= 0 && seen.verdict !== 'real') {
      const late = await this.later(app)
      signal.throwIfAborted()
      if (late) {
        changes.push(late)
        seen = judge()
      }
    }
    if (!picture) this.o.clickLog?.record(clicks, seen.verdict === 'real', { hovered: sentToApp && seen.verdict === 'hover', learn: ignoredBefore?.key !== false })
    let tail: string | undefined
    if (sentToApp && seen.verdict !== 'real') {
      // The pointer is on a link that was not followed: the click was dropped for certain, so Helm clicks again itself
      // (nothing typed or pressed after it gets repeated: it was the batch's last word).
      const rescued = seen.verdict === 'hover' && seen.linkPreview && at >= 0 && links[at] ? await this.rescue(chatId, actions[at]!, app, lastClick!, changes, judge, signal) : null
      signal.throwIfAborted()
      if (rescued) {
        seen = rescued.seen
        tail = rescued.worked ? CLICK_RESCUED : CLICK_STILL_IGNORED
      } else {
        tail = seen.verdict === 'hover' ? CLICK_HOVERED : CLICK_IGNORED
        this.ignoredClick.set(chatId, lastClick!.key === undefined ? {} : { key: lastClick!.key })
      }
    } else if (!failure && lastClick?.method === 'warp' && seen.verdict === 'hover') {
      tail = CLICK_STILL_IGNORED
    } else if (!failure && picture && lastClick?.pixels && at >= 0) {
      tail = pixelWords(lastClick.pixels)
    } else if (!failure && seen.verdict === 'hover' && drawings.length !== done) {
      // Lines that are no effect of the action (a figure that changes by itself, a hover) must not read as "it worked".
      tail = ONLY_NOISE
    }
    if (seen.verdict === 'hover') {
      for (const id of seen.hoverIds) known.add(id)
      if (known.size > 400) known.clear()
      this.hoverSeen.set(chatId, known)
    }
    // "Nothing changed" from one step says nothing once another step did change something.
    let told = tail && picture && lastClick?.pixels && changes.every(c => !c || c === NOTHING_CHANGED) ? [] : changes.some((c) => c && c !== NOTHING_CHANGED) ? changes.filter((c) => c && c !== NOTHING_CHANGED) : changes
    // A long line that a scroll or a click brought in: whole, like in a look, or the model takes a picture to read its end.
    if (!live && this.voice?.chatId !== chatId && app && this.o.helper.capabilities?.whole && told.some(t => t && isCut(t))) {
      const r = await this.helperCall<{ whole?: RawText[] }>('tree', { app: app.bundleId === wezTermBundle && app.pid ? String(app.pid) : app.bundleId || app.name, whole: true }, WHOLE_READ_MS, app).catch(() => undefined)
      signal.throwIfAborted()
      const texts = wholeTexts(r?.whole, line => this.fill.mask(line, app))
      told = told.map(t => t && withWhole(t, texts))
    }
    // The next thing the model needs is the window as it is now. Asking for it cost a whole round trip.
    let now: string | undefined
    if (app && (stale || (opened && !failure))) {
      const from = Date.now()
      const note = (phase: 'page_there_ms' | 'page_wait_ms') => this.trace(chatId)?.mark(phase, 'brain', Date.now(), Date.now() - from)
      const state = stale ? null : await pageReady(before, page!.asked, glance, ms => sleep(ms, undefined, { signal }), undefined, { there: () => note('page_there_ms') }).catch(() => {
        signal.throwIfAborted()
        return 'no-text' as const
      })
      if (state) note('page_wait_ms')
      const text = state === 'no-text' ? undefined : await this.pageText(chatId, app, signal)
      if (text) now = (state && state !== 'no-text' ? PAGE_SAYS[state] : 'The window now:') + '\n' + text
      // No text to watch: give the page the time the model asked for, as before.
      else if (!stale && page!.asked) await sleep(Math.min(10_000, page!.asked), undefined, { signal })
    } else if (!live && !failure && app?.pid && running.has(app.pid) && opensApp(actions.findLast(a => a.do !== 'wait')!)) {
      // Going to an app that was open changes nothing in it. "Nothing changed on screen" was answered by a look, every time.
      const text = await this.pageText(chatId, app, signal)
      if (text) now = [...told.filter(t => t && t !== NOTHING_CHANGED).map(t => 'What changed:\n' + t), 'The window now:\n' + text].join('\n')
    }
    const body = [status, ...drawings, ...warnings, ...(notes.length ? [`Found: ${notes.join('; ')}`] : []), ...(now ? [now] : told.length ? [`What changed:\n${told.join('\n')}`] : []), ...(tail ? [tail] : [])]
    // A diff can still contain the previous page, even after navigation.
    for (let i = 0; i < body.length; i++) body[i] = this.fill.mask(body[i]!, app)
    if (failure) return { title: done ? title : computerTitle(input as never), text: [failure, ...body].join('\n'), isError: true }
    const result: ToolResult = { title, text: [title, ...body].join('\n'), isError: false, changed: (gestureChanged || seen.verdict === 'real') && !warnings.length }
    if (drawings.length) result.drawSummary = drawings.join(' ')
    // The fast model looks again by itself after each step. Only a click that did nothing is news to it.
    const missed = tail && (!picture || !lastClick?.pixels || lastClick.pixels.answer === 'nothing' && !lastClick.pixels.caret)
    if (live && ((missed && !live.selectingPen) || warnings.length || done !== actions.length)) {
      live.retry = true
      const why = tail || warnings[0] || 'Some steps did not run.'
      return { ...result, text: why + '\n' + result.text, isError: true }
    }
    // A cell is about 20 pixels high: DeepSeek aimed at A1, hit A2 in 2 of 7 tables and called them done.
    const aimed = !live && app && /^(Numbers|Microsoft Excel)$/.test(app.name) ? actions.findIndex(a => a.do === 'click' && a.x !== undefined) : -1
    if (aimed >= 0 && actions.slice(aimed).some(a => a.do === 'type')) return { ...result, text: result.text + '\n' + CHECK_CELL }
    // Not after typing that visibly went nowhere: that answer must not end in "answer now".
    return brain === 'claude' && !warnings.some((w) => w.startsWith(TYPED_BUT) || w.startsWith(APP_CHANGED))
      ? withAnswerNow(result, gestureChanged && !tail ? 'real' : seen.verdict) : result
  }

  /** An act whose drawing names no canvas: the steps up to it, then the drawing on the canvas they led to, told as one act. */
  private async openAndDraw(chatId: string, brain: Brain, input: ComputerInput, at: number, signal: AbortSignal): Promise<ToolResult> {
    const actions = input.actions!
    const title = computerTitle({ action: 'act', ...(input.app ? { app: input.app } : {}), actions })
    // A picture that cannot be drawn is refused before anything is opened.
    try { mapDrawing(actions[at]!.strokes, [0, 0, 1000, 1000]) } catch (e) { return { title, text: (e as Error).message + ' Nothing was run.', isError: true } }
    // The drawing waits for its canvas. A label guessed for the page ("Tools") must not stop it: that wait is only time.
    const before = actions.slice(0, at).map((a, i): ComputerAction => a.do === 'wait_for' && !a.id && !a.gone && actions.slice(i, at).every(b => /^wait/.test(b.do))
      ? { do: 'wait', ms: Math.min(10_000, a.timeout_ms ?? 3000) } : a)
    const first = await this.act(chatId, brain, { ...input, actions: before }, signal)
    if (first.isError) return { ...first, text: first.text + '\nNothing was drawn.' }
    signal.throwIfAborted()
    const rest = await this.act(chatId, brain, { ...input, actions: actions.slice(at) }, signal)
    const text = rest.text.replace(/^(Done:|Did) (\d+) of \d+ steps?\./m, (_, word: string, n: string) => `${word} ${at + Number(n)} of ${actions.length} steps.`)
    return rest.isError ? { ...rest, text: text + '\nThe steps before the drawing were done:\n' + first.text }
      : { ...rest, title, text: title + text.slice(rest.title.length), changed: true }
  }

  /**
   * x,y in a batch are spots in the chat's last screenshot (the AI aims by looking at a picture): turn them into
   * screen points, following the window if it moved since. Returns why it cannot, else null. A chat that never
   * took a screenshot (or a helper that does not say where its pictures were taken) keeps x,y as screen points.
   */
  private async aim(chatId: string, actions: ComputerAction[], app: AppInfo | undefined, source?: ShotGeometry): Promise<string | null> {
    const aimed = actions.filter((a) => typeof a.x === 'number' && typeof a.y === 'number')
    if (!aimed.length) return null
    const g = source ?? shotFor([...(this.shotsOf.get(chatId)?.values() ?? [])], app)
    if (!g) return null
    let frame = g.frame
    // No text will say whether a click here did anything.
    const watched = !!this.o.helper.capabilities?.pixels && (!!source || !!app?.pid && this.pictureOnly.has(app.pid))
    if (g.window !== undefined) {
      try {
        const now = await this.o.helper.call<{ frame?: unknown; gone?: boolean }>('window', { window: g.window }, 5000)
        if (now.gone || (source && !isFrame(now.frame))) return source ? 'The window is gone.' : MSG_SHOT_GONE
        if (isFrame(now.frame)) {
          if (resized(g.frame, now.frame)) return source ? 'The window changed size.' : MSG_SHOT_RESIZED
          frame = now.frame
        }
      } catch {
        if (source) return 'I couldn’t locate the window.'
        // a helper that cannot say: where the window was
      }
    }
    for (const a of aimed) {
      if (!inShot(g, a.x!, a.y!)) return outsideShot(g, a.x!, a.y!)
      if ((watched || this.o.helper.capabilities?.typing) && CLICKS.has(a.do)) Object.assign(a as Prepared, { ...(watched && { pixels: true }), seen: g.picture })
      const p = shotToScreen(g, a.x!, a.y!, frame)
      a.x = p.x
      a.y = p.y
    }
    return null
  }

  /** The window's text for an answer that would otherwise be followed by a tree call. Never a picture. */
  private async pageText(chatId: string, app: AppInfo, signal: AbortSignal): Promise<string | undefined> {
    const r = await this.tree(chatId, { action: 'tree', app: app.bundleId || app.name }, signal, 'pi', false, 'page').catch(() => undefined)
    signal.throwIfAborted()
    return r && !r.isError && !r.picture ? r.text.split('\n').slice(1).join('\n') : undefined
  }

  /** No app named while the user is in Helm: the app behind Helm, never Helm itself. */
  private async behindHelm(): Promise<string | undefined> {
    const front = await this.lookup(undefined).catch(() => undefined)
    return front && this.isSelf(front) ? this.o.frontBehindHelm?.().catch(() => undefined) : undefined
  }

  /** What the app shows a moment later (null = still nothing new). */
  private async later(app: AppInfo | undefined): Promise<string | null> {
    try {
      const r = await this.helperCall<SegmentResult>('act', { ...(app ? { app: app.bundleId || app.name } : {}), actions: [{ do: 'wait', ms: 0 }], settle_ms: this.o.settleMs ?? LATER_SETTLE_MS }, 15_000)
      return r.changes && r.changes !== NOTHING_CHANGED ? r.changes : null
    } catch {
      return null
    }
  }

  /**
   * A click sent to the app only hovered over a link. Click again: once more the same way when the window did not
   * have the keyboard the first time (a first click hands it over, like a person's first click on a background
   * window), then with the real mouse (the user's pointer is put straight back). Stops at the first one that
   * registers.
   */
  private async rescue(chatId: string, click: ComputerAction, app: AppInfo | undefined, first: ClickRecord, changes: string[], judge: () => Judgement, signal: AbortSignal): Promise<{ worked: boolean; seen: Judgement } | null> {
    const ways: boolean[] = first.key === false ? [false, true] : [true]
    let seen = judge()
    let tried = false
    for (const real of ways) {
      if (this.stopped.has(chatId) || signal.aborted) break
      const again: ComputerAction = { ...click, ...(real ? { real_mouse: true } : {}) }
      let r: SegmentResult
      try {
        r = await this.runSegment(chatId, [again], await this.targetsFor([again], 0), app, true, signal)
      } catch {
        break
      }
      // The last resort can be switched off (tests): then this is as far as Helm goes by itself.
      if (r.failed) break
      tried = true
      if (r.changes && r.changes !== NOTHING_CHANGED) changes.push(r.changes)
      seen = judge()
      if (seen.verdict !== 'real') {
        const late = await this.later(app)
        if (late) {
          changes.push(late)
          seen = judge()
        }
      }
      const worked = seen.verdict === 'real'
      // An app goes on the last resort only when it dropped a click its window was ready for.
      this.o.clickLog?.record(r.clicks ?? [], worked, { learn: first.key !== false, hovered: !worked && seen.verdict === 'hover' })
      if (worked) return { worked: true, seen }
    }
    return tried ? { worked: false, seen } : null
  }

  private async verifyVoiceWindow(app?: AppInfo) {
    const read = this.voiceRead
    if (!app?.pid || read?.pid !== app.pid || (await this.lookup(undefined)).pid !== app.pid)
      throw new LiveHalt('Focus your target app and read its window before continuing.')
    if (read.photographed === undefined) {
      const current = await this.o.helper.call<{ window?: string }>('tree', { app: String(app.pid), max_nodes: 20 }, 1000)
      if (current.window === read.title) return
    } else {
      const { windows } = await this.o.helper.call<{ windows: { x: number; y: number; w: number; h: number }[] }>(
        'windows', { app: String(app.pid) }, 1000)
      const first = windows[0]
      const { frame } = await this.o.helper.call<{ frame?: unknown }>('window', { window: read.photographed }, 1000)
      // The window list is front to back. If two windows could share its
      // bounds, require the window server's exact hit as well.
      if (first && isDeepStrictEqual(frame, [first.x, first.y, first.w, first.h]) &&
          (windows.length === 1 || await this.o.windowAt?.(first.x + first.w / 2, first.y + first.h / 2) === read.photographed)) return
    }
    throw new LiveHalt('Your target window changed. Read it again.')
  }

  /**
   * Run a run of approved actions: as many as possible per helper call, as fast as the app takes them (a call ends
   * after a `type` Helm checks, see typedNothing). Cursor on: it glides to the first target and the call starts as it
   * lands (<= CURSOR_LEAD_CAP_MS), then it follows the other targets every CURSOR_PACE_MS while the helper works.
   * Every call names the app the batch is in NOW: the helper forgets it between calls.
   */
  private async runSegment(chatId: string, seg: ComputerAction[], infos: { target?: TargetInfo; focused?: TargetInfo }[], app: AppInfo | undefined, last: boolean, signal: AbortSignal, verify?: () => Promise<void>): Promise<SegmentResult> {
    return this.inControl(signal, async () => {
      if (this.stopped.has(chatId)) throw new HelperFailure('Stopped (Esc).', true)
      if (this.o.helper.capabilities?.user_input) {
        const first = seg[0]!
        const recipient = opensApp(first) ? await this.lookup(first.app).catch(() => undefined)
          : infos[0]?.target?.app ?? app ?? infos[0]?.focused?.app ?? await this.lookup(undefined)
        signal.throwIfAborted()
        await this.control(recipient)
      }
      return this.performSegment(chatId, seg, infos, app, last, signal, verify)
    })
  }

  private async performSegment(chatId: string, seg: ComputerAction[], infos: { target?: TargetInfo; focused?: TargetInfo }[], app: AppInfo | undefined, last: boolean, signal: AbortSignal, verify?: () => Promise<void>): Promise<SegmentResult> {
    const warp = app?.pid && this.pictureOnly.has(app.pid) ? [] : this.o.clickLog?.warpApps() ?? []
    const live = this.liveSteps.get(seg[0]!)
    const cursor = this.o.cursor
    const animated = !!cursor?.animated()
    const out: SegmentResult = { done: 0, total: seg.length, changes: '' }
    const changes: string[] = []
    const raw: string[] = []
    let cur = app
    let front: AppInfo | undefined
    let here: Point | null = null
    /** Fields as Helm last saw them after typing (fresher than the look taken before the whole run). */
    const seen = new Map<string, TargetInfo>()
    let k = 0
    while (k < seg.length) {
      signal.throwIfAborted()
      if (this.stopped.has(chatId)) throw new HelperFailure('Stopped (Esc).', true)
      // As many actions per helper call as possible, cursor on or off (a call ends after a `type` Helm checks).
      let end = k + 1
      while (end < seg.length && !checksTyping(seg[end - 1]!)) end++
      const info = infos[end - 1] ?? {}
      if (animated) {
        if (this.stopped.has(chatId)) throw new HelperFailure('Stopped (Esc).', true)
        // The cursor glides to the first target and the run starts as it lands (at most CURSOR_LEAD_CAP_MS); it then
        // follows the rest while the helper works, so it never holds the actions up (~0.2 s).
        const pts = seg.slice(k, end).map((a, i) => ({ a, p: pointFor(a, infos[k + i] ?? {}) }))
        let lead = 0
        let delay = 0
        for (const { a, p: at } of pts) {
          const p: Point | null = at ?? here
          if (!p) continue
          here = p
          const move = () => {
            if (signal.aborted || this.stopped.has(chatId)) return 0
            const glide = cursor!.to(p)
            // Codex's cursor: the glow blooms on a click; typing, keys and scrolling only bring it there.
            if (a.do === 'click' || a.do === 'double_click' || a.do === 'right_click') cursor!.click(p, glide)
            return glide
          }
          if (this.voice?.chatId === chatId) {
            setImmediate(() => { if (this.active && this.voice?.chatId === chatId) move() })
          } else if (live && this.live?.voice) {
            // Creating an overlay window can take tens of milliseconds even
            // without a glide. Send the action before scheduling that work.
            setImmediate(() => {
              if (this.active && (this.live?.job === live.job || this.replyChat === chatId) && !live.job.signal.aborted) move()
            })
          } else if (live) move()
          else if (!lead && !delay) lead = Math.min(leadMs(move()), CURSOR_LEAD_CAP_MS)
          else setTimeout(move, (delay += CURSOR_PACE_MS))
        }
        if (lead) {
          this.trace(chatId)?.beforeAction('cursor_wait')
          await sleep(lead, undefined, { signal })
        }
      }
      if (live) {
        this.checkLive(chatId, live.job)
        if (!live.job.current) throw new LiveHalt('The request changed before the step ran.')
        if (live.state.frame && !this.live?.watch.current(live.state.frame)) throw new LiveHalt('The window changed before the click.')
        live.dispatch()
      }
      if (!live && this.voice?.chatId === chatId && this.voiceNeedsTarget && !opensApp(seg[k]!))
        await this.verifyVoiceWindow(cur)
      const dock = cur?.bundleId === 'com.apple.dock'
      const recipientApp = cur?.bundleId === wezTermBundle && cur.pid ? String(cur.pid) : cur?.bundleId || cur?.name
      const batch = (seg[k] as Prepared).batch
      const where = { ...(recipientApp ? { app: recipientApp } : {}), ...(batch !== undefined && { batch }), ...(warp.length ? { warp_apps: warp } : {}), ...(live ? liveSettle : {}), ...(live?.job.pilot || dock ? { snapshot: 'small', max_nodes: liveNodes } : {}) }
      const final = end === seg.length
      // Only a final PID click gets a second look in later(). Other actions
      // need the helper to keep checking for a delayed result itself.
      const recheck = !live?.job.pilot && !dock && this.o.helper.capabilities?.settle === 'events' && lastClickIndex(seg, end) === end - 1
      // Browser navigation is followed by a fresh read and a concurrent watch.
      // Bound the helper's mandatory post-key snapshot, skip extra settle polls.
      const submit = live?.job.pilot && seg[k]?.do === 'key' && /^(?:return|enter)$/i.test(seg[k]?.keys ?? '')
      const quick = seg[k]?.do === 'open_app' || dock || (cur?.pid && this.pictureOnly.has(cur.pid))
      const settle = submit || quick ? { settle_ms: 0, max_nodes: 40, max_depth: 5 } : !final || !last ? { settle_ms: 30 } : recheck ? { recheck_click: true } : {}
      if (verify) await verify()
      signal.throwIfAborted()
      if (this.stopped.has(chatId)) throw new HelperFailure('Stopped (Esc).', true)
      const trace = this.trace(chatId)
      const started = Date.now()
      trace?.mark('action_sent')
      // Which kinds of steps, so a slow answer can be told from a wait the model asked for. Never what they say.
      if (trace?.typed) for (const a of seg.slice(k, end)) {
        const kind = STEP_KINDS.find(name => name === a.do)
        if (kind) trace.mark(`did_${kind}`, trace.lane, started, a.do === 'wait' ? Math.round(a.ms ?? 300) : 0)
      }
      const r = await this.o.helper.call<SegmentResult>('act', { ...where, actions: seg.slice(k, end).map(nativeGesture), ...settle }, 60_000).finally(() => {
        trace?.mark('helper_answer')
        trace?.mark('helper_ms', trace.lane, Date.now(), Date.now() - started)
      })
      signal.throwIfAborted()
      if (r.drag) out.drag = r.drag
      const recipient = r.app ?? cur
      if (r.refused && recipient) this.markRefused(recipient, chatId)
      if (live) {
        live.focused = r.focused
        live.focusRefused = r.failed?.focusRefused
      }
      if (r.changes) trace?.mark('changes')
      if (r.app && seg.slice(k, end).some(opensApp)) {
        await this.control(r.app)
        if (live) await this.watchApp(chatId, live.job, r.app)
      }
      out.done += r.done
      if (r.app) {
        // An action that gave the helper its app (it opened one, or touched an element of one): that app stays.
        if (seg.slice(k, k + r.done).some(setsApp)) cur = r.app
        else if (!cur) front = r.app
      }
      if (r.notes) out.notes = [...(out.notes ?? []), ...r.notes]
      if (r.clicks) out.clicks = [...(out.clicks ?? []), ...r.clicks]
      for (const t of r.typed ?? []) out.warnings = [...(out.warnings ?? []), typedChanged(live ? undefined : t.reads)]
      raw.push(r.changes)
      if (r.changes && r.changes !== NOTHING_CHANGED) changes.push(r.changes)
      if (r.failed) {
        out.failed = { ...r.failed, index: k + r.failed.index }
        break
      }
      const typed = seg[end - 1]!
      if (checksTyping(typed)) {
        let said = await this.typedNothing(typed, info, seen, signal)
        if (said) said = await this.typeAgain(chatId, typed, said, where, seen, signal, live)
        if (said) out.warnings = [...(out.warnings ?? []), said]
      }
      k = end
    }
    const now = cur ?? front
    if (now) out.app = now
    // One call: the helper's own words, as before.
    out.changes = raw.length === 1 ? (raw[0] ?? '') : changes.length ? changes.join('\n') : NOTHING_CHANGED
    return out
  }

  /**
   * After a `type`: look at the field again. Null when the text is there or Helm cannot tell; else the line for the AI.
   * "Typed" with an empty field sent the AI round in circles (scout report helm-loops, 2c).
   */
  private async typedNothing(a: ComputerAction, before: { target?: TargetInfo; focused?: TargetInfo }, seen: Map<string, TargetInfo>, signal: AbortSignal): Promise<string | null> {
    const first = a.id ? before.target : before.focused
    const was = (first?.id && seen.get(first.id)) || first
    const look = async (): Promise<TargetInfo | undefined> => {
      const now = (await this.resolve([a.id ? { id: a.id } : { focused: true }]).catch(() => [] as TargetInfo[]))[0]
      if (now?.id && !now.unknown) seen.set(now.id, now)
      return now
    }
    if (!typingVerdict(a, was, await look())) return null
    // A slow app shows the text a moment later: look once more before saying so.
    await sleep(TYPE_RECHECK_MS, undefined, { signal })
    return typingVerdict(a, was, await look())
  }

  /**
   * Text that did not land (read twice, a moment apart): once more, into that very field by its ID, which puts the
   * keyboard there first. Null when it landed this time; else the line for the AI. Only for a one-line text field that
   * still reads as it did. Apps that draw their own text (Google Docs, Sheets, a terminal) take the keys in a text area
   * or combo box that always reads empty: typing again there would double what did arrive.
   */
  private async typeAgain(chatId: string, a: ComputerAction, said: string, where: object, seen: Map<string, TargetInfo>, signal: AbortSignal, live?: LiveStep): Promise<string | null> {
    // A slow page shows the text late.
    await sleep(250, undefined, { signal })
    const field = (await this.resolve([a.id ? { id: a.id } : { focused: true }]).catch(() => [] as TargetInfo[]))[0]
    const last = field?.id ? seen.get(field.id) : undefined
    if (!field?.id || field.gone || field.unknown || field.secure || !last || last.value !== field.value || field.role !== 'AXTextField') return said
    signal.throwIfAborted()
    if (this.stopped.has(chatId)) throw new HelperFailure('Stopped (Esc).', true)
    if (live) {
      this.checkLive(chatId, live.job)
      if (!live.job.current) throw new LiveHalt('The request changed before the text was typed.')
      if (live.state.frame && !this.live?.watch.current(live.state.frame)) return said
    }
    const again = { ...a, id: field.id }
    const r = await this.o.helper.call<SegmentResult>('act', { ...where, actions: [again], settle_ms: 30 }, 60_000).catch((e: unknown) => {
      signal.throwIfAborted()
      if (e instanceof HelperFailure && e.aborted) throw e
    })
    signal.throwIfAborted()
    return r && !r.failed ? this.typedNothing(again, { target: field }, seen, signal) : said
  }

  /** resolve() for actions from `from`: each one's target element + what has the keyboard (type / key). */
  private async targetsFor(actions: ComputerAction[], from: number, state?: LiveState): Promise<{ target?: TargetInfo; focused?: TargetInfo }[]> {
    const rest = actions.slice(from)
    const asks: Record<string, unknown>[] = []
    const index: { target?: number; focused?: number }[] = []
    let focusedAt: number | undefined
    for (const a of rest) {
      const slot: { target?: number; focused?: number } = {}
      if (a.id) {
        slot.target = asks.length
        asks.push({ id: a.id })
      } else if (typeof a.x === 'number' && typeof a.y === 'number') {
        slot.target = asks.length
        asks.push({ x: a.x, y: a.y })
      }
      if (a.do === 'type' || a.do === 'key') {
        if (focusedAt === undefined) {
          focusedAt = asks.length
          asks.push(state?.focused && state.app !== state.front ? { id: state.focused } : { focused: true })
        }
        slot.focused = focusedAt
      }
      index.push(slot)
    }
    const got = await this.resolve(asks)
    return index.map((s) => {
      const target = s.target !== undefined ? got[s.target] : undefined
      const focused = s.focused !== undefined ? got[s.focused] : undefined
      return { ...(target ? { target } : {}), ...(focused && !focused.unknown ? { focused } : {}) }
    })
  }

  // ---------------------------------------------------------------- Settings > Computer use

  async status(restart = true): Promise<ComputerStatus> {
    const why = this.o.unavailable()
    if (why) return { available: false, reason: why, accessibility: false, screenRecording: false, helperName: HELPER_APP_NAME }
    try {
      const p = await this.permissions(true, restart)
      return { available: true, ...p, helperName: HELPER_APP_NAME }
    } catch (err) {
      return { available: false, reason: this.plain(err), accessibility: false, screenRecording: false, helperName: HELPER_APP_NAME }
    }
  }

  async request(what: SetupStep): Promise<void> {
    if (this.o.unavailable()) return
    await this.o.helper.call('request', { what }, 8000).catch(() => undefined)
  }

  /** Settings' Test button: read the Dock (read-only) and time it. */
  async test(): Promise<ComputerTest> {
    const why = this.o.unavailable()
    if (why) return { ok: false, ms: 0, items: 0, detail: why }
    const t0 = performance.now()
    try {
      const windows = process.platform === 'win32'
      const r = await this.o.helper.call<{ count: number }>('tree', { app: windows ? 'explorer' : 'com.apple.dock' }, 8000)
      const ms = Math.max(1, Math.round(performance.now() - t0))
      return { ok: true, ms, items: r.count, detail: `Read the ${windows ? 'desktop' : 'Dock'} in ${ms} ms (${plural(r.count, 'item')}).` }
    } catch (err) {
      const msg = err instanceof HelperFailure && err.message === 'NO_ACCESSIBILITY' ? `Accessibility is off for ${HELPER_APP_NAME}. Switch it on above, then test again.` : this.plain(err)
      return { ok: false, ms: 0, items: 0, detail: msg }
    }
  }

  isSystemSettingsApp(app: AppInfo): boolean {
    return isSystemSettings(app)
  }
}

interface SegmentResult {
  drag?: { done: number; delivery: 'pid' | 'warp'; interrupted?: boolean; changed?: boolean; ink?: number }
  refused?: boolean
  focused?: string | null
  done: number
  total: number
  changes: string
  failed?: { index: number; error: string; focusRefused?: boolean; there?: string }
  /** Typed, but the app made something else of it. */
  typed?: { index?: number; reads: string }[]
  notes?: string[]
  app?: AppInfo
  /** How each click got through. */
  clicks?: ClickRecord[]
  /** A step that ran but visibly did nothing (typing that left the field as it was). */
  warnings?: string[]
}

const launching = /not open\b|not running|no running process|has not started yet|has no (?:on-screen )?window/i
const opensApp = (a: ComputerAction): boolean => a.do === 'open_app' || a.do === 'focus_app'
/** The app a step names for itself (open_app / focus_app switch on their own). */
const ownApp = (a: ComputerAction): string | undefined => (opensApp(a) ? undefined : str(a.app))
/** The helper takes the app of these as the batch's app from then on (act.swift runAction). */
const setsApp = (a: ComputerAction): boolean => opensApp(a) || (!!a.id && (a.do === 'click' || a.do === 'double_click' || a.do === 'right_click' || a.do === 'type'))
const sameApp = (name: string, app: AppInfo): boolean => {
  const n = name.trim().toLowerCase()
  return n === app.name.toLowerCase() || (!!app.bundleId && n === app.bundleId.toLowerCase()) || (app.pid !== undefined && n === String(app.pid))
}

/** How long Helm waits before it looks a second time at a field that did not take typed text. */
const TYPE_RECHECK_MS = 250
/** The helper's words for an element that is no longer there (tree.swift, act.swift). */
const GONE_ID = /^Unknown id e|has no place on screen/
/** resolve() cuts values at 200 characters: a longer field cannot be judged. */
const VALUE_SEEN = 190
/** Things that hold the keyboard and never take text. Tables, cells, groups and web areas are left out: typing can work there. */
const NOT_TEXT = new Set(['AXButton', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXMenuButton', 'AXImage', 'AXStaticText', 'AXLink', 'AXSlider', 'AXDisclosureTriangle', 'AXToolbar', 'AXTabGroup', 'AXOutline', 'AXList'])
/** How every "typing did not arrive" line starts. */
const TYPED_BUT = 'Typed, but '
const TYPE_ADVICE = 'Read the app (tree or shot) before typing again: typing twice would double the text.'

/** Is this a `type` Helm can check afterwards? Not text that ends in Return or Tab: that sends or moves on, and the field empties by itself. */
const checksTyping = (a: ComputerAction): boolean => a.do === 'type' && !!a.text?.trim() && !/[\n\r\t]/.test(a.text)

const fieldWord = (role: string | undefined): string => {
  const r = (role ?? '').replace(/^AX/, '')
  return r === 'TextField' ? 'text field' : r === 'TextArea' ? 'text box' : r === 'PopUpButton' ? 'menu button' : r ? r.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() : 'field'
}
const quoted = (t: string, n = 40): string => `"${t.length > n ? `${t.slice(0, n - 1)}…` : t}"`

/** A web address as the helper shows it in a field: without sign-in, query and fragment (forms.swift pageAddress). */
const shownAddress = (text: string): string | undefined =>
  /^https?:\/\//i.test(text) ? text.replace(/^(https?:\/\/)[^/?#]*@/i, '$1').replace(/[?#][^]*$/, '') : undefined

/**
 * Did typed text arrive? `was` = the field before (the element by id, or what had the keyboard), `now` = the same look
 * after. A line only when Helm is sure of what it sees: the same field reads exactly as before, a field that was not
 * in the picture before is empty, or the keyboard sits on a button or a list. Anything else (a field too long to see
 * whole, a password field, the keyboard moved on inside the app) is null.
 */
export function typingVerdict(a: ComputerAction, was: TargetInfo | undefined, now: TargetInfo | undefined): string | null {
  const text = (a.text ?? '').trim()
  if (!text || !now || now.unknown || now.gone || now.secure) return null
  if (!a.id && now.role && NOT_TEXT.has(now.role)) {
    const what = fieldWord(now.role)
    const aWhat = `${/^[aeiou]/.test(what) ? 'an' : 'a'} ${what}`
    const on = now.label ? `${quoted(now.label)} (${aWhat})` : aWhat
    return `${TYPED_BUT}the keyboard was on ${on}, not in a text field, so the text may have gone nowhere. Click the field first, or give type its id. ${TYPE_ADVICE}`
  }
  if (typeof now.value !== 'string' || now.value.length >= VALUE_SEEN) return null
  const known = !!was && !was.unknown && !was.gone
  const sameField = known && !!was.id && was.id === now.id
  let nothing: boolean
  if (sameField) nothing = typeof was.value === 'string' && was.value === now.value && !now.value.includes(text) && shownAddress(text) !== now.value
  // The keyboard moved to another field of the same app while typing (one box per digit): cannot tell.
  else if (known && was.app?.pid !== undefined && was.app.pid === now.app?.pid) nothing = false
  else nothing = now.value.trim() === ''
  if (!nothing) return null
  const field = now.label ? quoted(now.label) : `the ${fieldWord(now.role)}`
  const reads = now.value.trim() ? `it still reads ${quoted(now.value, 60)}` : 'it is still empty'
  return `${TYPED_BUT}no text appeared in ${field} (${reads}). ${TYPE_ADVICE}`
}

/** Where Helm's cursor goes for an action: its element, its x,y, or the field with the keyboard. */
export function pointFor(a: ComputerAction, info: { target?: TargetInfo; focused?: TargetInfo }): Point | null {
  if (typeof a.x === 'number' && typeof a.y === 'number') return { x: Math.round(a.x), y: Math.round(a.y) }
  const t = centerOf(info.target?.frame)
  if (t) return t
  if (a.do === 'type' || a.do === 'key' || a.do === 'scroll') return centerOf(info.focused?.frame)
  return null
}

function safeDir(chatId: string): string {
  return chatId.replace(/[^A-Za-z0-9_-]/g, '_')
}

const CLICKS = new Set(['click', 'double_click', 'right_click'])

/** The index of the batch's last click, when nothing but waiting came after it (else -1): only that one may be clicked again. */
export function lastClickIndex(actions: readonly ComputerAction[], done: number): number {
  for (let i = Math.min(done, actions.length) - 1; i >= 0; i--) {
    const d = actions[i]!.do
    if (CLICKS.has(d)) return i
    if (d !== 'wait') return -1
  }
  return -1
}

export { NOTHING_CHANGED }
/** The only place the AI learns about the last resort: when it may need it. */
export const CLICK_IGNORED = 'That click went to the app without moving the mouse pointer, and nothing visibly changed. Only if the app ignored it, repeat that action with "real_mouse":true.'
/** The app showed a hover (a link preview, a tooltip) and nothing else: that is not a click that worked. */
export const CLICK_HOVERED = 'That only shows the pointer hovering (a link preview or a tooltip): the click itself did not register. Repeat that click with "real_mouse":true.'
/** Helm saw the hover, clicked again by itself, and that one registered. */
export const CLICK_RESCUED = 'The app ignored the first click (it only showed a hover), so Tinihero clicked again and that one registered.'
export const CLICK_STILL_IGNORED = 'The click did not register, also not with the real mouse: the app only shows a hover. Do not repeat it the same way; use the keyboard or another route (a menu, the address bar).'
/** After a screenshot: what x,y mean. */
export const SHOT_AIM = 'To click a spot you see, give its x,y in this picture.'

/** Steps in one act, so the model looks at what happened before it goes on. */
const MOST_STEPS = 20
/** The most a second read for the ends of long lines may take. After that the lines stay cut, and say so. */
const WHOLE_READ_MS = 1500

/** A spreadsheet's window in an answer. DeepSeek filled a table of 15 cells in up to 19 calls (77 s, 23.12.2026): it did not
 *  trust typed tabs, tried the clipboard, then went cell by cell. After Tab, Return goes back under the cell it began in. */
const SHEET = /^(?:Screenshot of )?(?:Numbers|Microsoft Excel) · |^(?:Screenshot of )?[^\n·"]+ · .*- Google Sheets\b/m
const CELLS = 'To fill cells: click the first one, unless it is selected already, then ONE type with the whole table. A tab goes to the next cell, a newline to the start of the next row.'

const CHECK_CELL = 'A click by x,y can land a cell off. Look with one shot where the text went before you answer.'

/** The batch had no click to blame, but what changed is no effect of it either (a hover, a figure that changes by itself). */
export const ONLY_NOISE = 'Those lines are a hover or a figure that changes by itself, not an effect of your action: nothing shows yet that it worked.'

/**
 * Claude keeps checking its work when a result leaves it room to (it took a screenshot in 4 of 5 measured runs). After
 * an act the app visibly answered, the reply tells it that it may stop. Only then: it used to be added whenever the
 * reply had a "What changed:" list, so a dropped click whose only "change" was Chrome's link preview told the AI to
 * stop checking. `verdict` is click-check.ts's reading of that list: never on a
 * failure, on "nothing changed", on a hover, or on lines that change by themselves.
 * DeepSeek's note says the same (engine-glue.ts), and its measured results stay as they were.
 */
export const ANSWER_NOW = 'If this shows the job worked, answer now: no need to read again or take a screenshot.'

export function withAnswerNow(r: ComputerResult, verdict: Verdict): ComputerResult {
  if (r.isError || verdict !== 'real') return r
  return { ...r, text: `${r.text}\n${ANSWER_NOW}` }
}

/** The tool's input from either bridge (unknown keys dropped; null = unusable). */
/** The cursor holds a run up at most this long (its glide to the first target), then follows the rest. */
export const CURSOR_LEAD_CAP_MS = 100
/** While the run goes, the cursor moves on to the next target this often. */
export const CURSOR_PACE_MS = 90
/**
 * A click that showed no change (web content often reaches the accessibility tree a moment late): one cheap look this
 * long after, before the retry clicks. Was 600 ms (drop it, keep a cheap fallback).
 */
export const LATER_SETTLE_MS = 150
/** Does a drawing say where it goes? No, or only "canvas": the one in the window. */
const hasArea = (a: ComputerAction): boolean => a.area !== undefined && a.area !== null && !(typeof a.area === 'string' && !/^[ea]\d+$/.test(a.area))

/** After a drawing: the helper compared the pixels along the strokes before and after. */
const INK_SEEN = 'The marks are on the canvas: Tinihero compared the picture before and after.'
/** A drawing that left nothing in a browser, e.g. on an empty tab. */
const NEEDS_PAPER = `A web page takes ink only if it is a paint page: open one, e.g. ${new URL(drawingSites[0]!).host}, and draw on its canvas.`

/** How long a "both granted" permission answer is trusted (a revoked one shows as the next call's helper error). */
export const PERMS_FRESH_MS = 15_000

const punctuation = new Map(Object.entries({
  comma: ',', period: '.', dot: '.', slash: '/', backslash: '\\', semicolon: ';', quote: "'",
  minus: '-', plus: 'shift+=', equals: '=', leftbracket: '[', rightbracket: ']',
  bracketleft: '[', bracketright: ']', openbracket: '[', closebracket: ']',
  leftsquarebracket: '[', rightsquarebracket: ']'
}))

export function helperKeys(keys: string) {
  const combo = keys.replace(/⌘\+?/g, 'cmd+').replace(/\s+/g, '')
  const last = combo.lastIndexOf('+') + 1
  const key = combo.slice(last).toLowerCase().replace(/[-_]/g, '')
  return combo.slice(0, last) + (punctuation.get(key) ?? combo.slice(last))
}

/** What everyone calls it, but macOS knows only the full name: "Chrome" was refused, a round trip or two each time. */
const fullName = <T,>(o: T): T => process.platform === 'darwin' && o && typeof o === 'object' && /^\s*chrome\s*$/i.test(String((o as { app?: unknown }).app))
  ? { ...o, app: 'Google Chrome' } : o

export function parseInput(raw: unknown): ComputerInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  // A wrong guess at a name ("open", "screenshot", "press") would cost the model a whole turn.
  const named = canonicalComputerInput(raw) as Record<string, unknown>
  const action = named.action
  // A saved login is matched to the app as it was named: that stays as it is.
  const r = action === 'sign_in' ? named : fullName(named)
  if (Array.isArray(r.actions) && action !== 'sign_in') r.actions = r.actions.map(fullName)
  if (action !== 'apps' && action !== 'find' && action !== 'tree' && action !== 'act' && action !== 'shot' && action !== 'do' && action !== 'sign_in') return null
  const out: ComputerInput = { action }
  if (action === 'sign_in') {
    // Only which account. Anything else a model sends with it, a password above all, is dropped here.
    const account = str(r.account)?.trim()
    if (account && account.length <= 120 && !/[\x00-\x1f\x7f]/.test(account)) out.account = account
    if (typeof r.app === 'string' && r.app.trim()) out.app = r.app.trim().slice(0, 200)
    return out
  }
  if (action === 'do') {
    const goal = str(r.goal)
    if (!goal || goal.length > 8000) out.invalid = 'do needs a goal of 1 to 8000 characters.'
    else out.goal = goal
    if (r.strokes !== undefined) {
      if (!Array.isArray(r.strokes) || !r.strokes.length || r.strokes.length > 60)
        out.invalid = 'Give the whole picture in 1 to 60 strokes.'
      else out.strokes = r.strokes
    }
  }
  if (typeof r.app === 'string' && r.app.trim()) out.app = r.app.trim().slice(0, 200)
  if (typeof r.window === 'string' && r.window.trim()) out.window = r.window.trim().slice(0, 200)
  const see = action === 'shot' ? str(r.see) : undefined
  if (see) out.see = see.slice(0, 200)
  if (typeof r.max_nodes === 'number' && Number.isFinite(r.max_nodes)) out.max_nodes = Math.round(r.max_nodes)
  // act + shot: the steps, then a screenshot, in one call (a separate shot cost the model a whole round trip).
  if ((action === 'act' || action === 'do') && r.shot === true) out.shot = true
  if ((action === 'shot' || out.shot) && typeof r.max_pixels === 'number' && Number.isFinite(r.max_pixels)) {
    out.max_pixels = Math.max(320, Math.min(2560, Math.round(r.max_pixels)))
  }
  if (action === 'find') {
    const words = str(r.words)?.trim() || str(r.label)?.trim() || str(r.text)?.trim()
    if (!words || words.length > 300) out.invalid = 'find needs words: what the user looks for, in up to 300 characters.'
    else out.words = words
    return out
  }
  let actions = r.actions
  // Some models send the list as a JSON string.
  if (typeof actions === 'string') {
    const sent = actions
    try {
      actions = JSON.parse(actions)
    } catch {
      out.invalid = `actions must be a list like ${ACTION_EXAMPLE}. You sent ${clipJson(sent)}. Nothing was run.`
      actions = undefined
    }
  }
  // One action sent bare (not in a list), or its fields put next to "action":"act".
  if (actions && typeof actions === 'object' && !Array.isArray(actions)) actions = [actions]
  else if (actions === undefined && action === 'act' && typeof r.do === 'string') actions = [r]
  if (Array.isArray(actions)) {
    out.actions = []
    for (const [i, sent] of actions.entries()) {
      const a = readableAction(sent)
      if (!a) {
        // Dropping it silently made the answer "act needs actions", which reads as "you sent none".
        out.invalid ??= `Action ${i + 1} has no "do". You sent ${clipJson(sent)}. Write it like {"do":"click","id":"e12"}. Nothing was run.`
        continue
      }
      // Rebuild from an allowlist. Private secure/expect flags are never
      // part of ComputerAction, even on shorthand or JSON-string actions.
      const x: Record<string, unknown> = {}
      for (const k of ['do', 'id', 'text', 'keys', 'app', 'label', 'role', 'replaces', 'after']) if (typeof a[k] === 'string') x[k] = a[k]
      if (typeof a.key === 'string' && x.keys === undefined) x.keys = a.key
      for (const k of ['x', 'y', 'dy', 'dx', 'timeout_ms', 'ms', 'repeat']) if (typeof a[k] === 'number' && Number.isFinite(a[k])) x[k] = a[k]
      if (typeof a.gone === 'boolean') x.gone = a.gone
      if (a.real_mouse === true) x.real_mouse = true
      if (Array.isArray(a.path)) x.path = a.path.filter((p) => typeof p === 'string')
      else if (typeof a.path === 'string') x.path = a.path
      // {"do":"click","at":[250,104]}: DeepSeek wrote 3 of 4 spots so (23.12.2026). They go through every check x,y does.
      const spot = x.x === undefined && x.y === undefined && x.id === undefined ? spotOf(a) : undefined
      // {"do":"click","menu":["File","New Note"]} names a menu, not a spot. It goes on as a menu step, with that step's checks.
      const menu = !spot && x.id === undefined && x.x === undefined && /click$/i.test(String(x.do)) ? menuOf(a.menu) : undefined
      if (menu) Object.assign(x, { do: 'menu', path: menu })
      x.do = canonicalDo(x.do, { ...x, ...spot })
      if (/click$/.test(String(x.do))) Object.assign(x, spot)
      if (x.do === 'draw' || x.do === 'drag') {
        for (const k of ['from', 'to', 'area', 'via', 'strokes', 'modifiers', 'button', 'hold_ms']) if (a[k] !== undefined) x[k] = a[k]
        if (typeof a.hold === 'number' && a.hold_ms === undefined) x.hold_ms = a.hold
        if (a.via !== undefined && !Array.isArray(a.via)) out.invalid = 'Use a list of points for via.'
      }
      if (x.do === 'key' && typeof x.keys === 'string') x.keys = helperKeys(x.keys)
      if ((x.do === 'open_app' || x.do === 'focus_app') && x.app === undefined && out.app) x.app = out.app
      if (x.do === 'type' && x.text === undefined && typeof a.value === 'string') x.text = a.value
      out.actions.push(x as unknown as ComputerAction)
    }
  }
  if ([r.app, ...(Array.isArray(actions) ? actions : []).map(a => (a as { app?: unknown } | null)?.app)]
      .some(app => typeof app === 'number' || (typeof app === 'string' && /^\s*\d+\s*$/.test(app)))) {
    out.invalid = 'Use the app name, not a process number. Call apps to find its name.'
  }
  return out
}

/** A menu's path: a list of names, or {path:[...]}. */
function menuOf(m: unknown): string[] | undefined {
  const path = m && typeof m === 'object' && !Array.isArray(m) ? (m as { path?: unknown }).path : m
  return Array.isArray(path) && path.length && path.every(p => typeof p === 'string') ? path : undefined
}

/** A spot in one field, as other tools take it. */
function spotOf(a: Record<string, unknown>): { x: number; y: number } | undefined {
  const s = a.at ?? a.point ?? a.position ?? a.coordinate ?? a.coordinates
  const [x, y] = Array.isArray(s) && s.length === 2 ? s : s && typeof s === 'object' ? [(s as { x?: unknown }).x, (s as { y?: unknown }).y] : []
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined
}

const ACTION_EXAMPLE = '[{"do":"click","id":"e12"}]'

/** What the model sent, short enough for one line of the answer. */
function clipJson(v: unknown): string {
  let t: string
  try {
    t = JSON.stringify(v) ?? String(v)
  } catch {
    t = String(v)
  }
  return t.length > 160 ? `${t.slice(0, 159)}…` : t
}

const isKnownDo = (name: unknown, a?: { id?: unknown; x?: unknown }): boolean => typeof name === 'string' && (COMPUTER_DO as readonly string[]).includes(canonicalDo(name, a))

/** Where an action's one bare value goes: {"click":"e12"} is an id, {"type":"hi"} is text. */
function mainField(doName: string, value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined || value === true) return {}
  const d = canonicalDo(doName)
  if (typeof value === 'string') {
    if (d === 'click' || d === 'double_click' || d === 'right_click') return { id: value }
    if (d === 'type') return { text: value }
    if (d === 'key') return { keys: value }
    if (d === 'open_app' || d === 'focus_app') return { app: value }
    if (d === 'menu') return { path: value }
    if (d === 'wait_for') return { label: value }
    return null
  }
  if (typeof value === 'number') return d === 'wait' ? { ms: value } : d === 'scroll' ? { dy: value } : null
  if (Array.isArray(value)) return d === 'menu' ? { path: value } : null
  return null
}

/**
 * One action as the model meant it, or null when Helm cannot tell what to do. The right shape is
 * {"do":"click","id":"e12"}; models also send the name under "action" or "type", or as the key itself
 * ({"open_app":{"app":"Messages"}}, {"click":"e12"}).
 */
function readableAction(sent: unknown): Record<string, unknown> | null {
  if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return null
  const a = sent as Record<string, unknown>
  if (typeof a.do === 'string') return a
  if (isKnownDo(a.action, a)) {
    const { action, ...rest } = a
    return { ...rest, do: action }
  }
  // "type" is also an action's name: {"type":"click","id":"e3"} names it, {"type":"hello"} is text to type.
  if (isKnownDo(a.type, a) && (canonicalDo(a.type) !== 'type' || typeof a.text === 'string')) {
    const { type, ...rest } = a
    return { ...rest, do: type }
  }
  const named = Object.keys(a).filter((k) => isKnownDo(k))
  // "press" with an id is a click: canonicalDo decides once the fields are in place.
  const key = named.length === 1 ? named[0]! : named.find((k) => a[k] && typeof a[k] === 'object' && !Array.isArray(a[k]))
  if (!key) return null
  const { [key]: value, ...rest } = a
  if (value && typeof value === 'object' && !Array.isArray(value)) return { ...rest, ...(value as Record<string, unknown>), do: key }
  const field = mainField(key, value)
  return field ? { ...rest, ...field, do: key } : null
}
