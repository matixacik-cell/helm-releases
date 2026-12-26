/**
 * The controller: owns app state + UI state, talks to the engines through a
 * ChatBackend, and exposes plain actions (send, stop, open project...) to
 * the components via React context.
 */
import { dotCallEngineText, readDotCall } from '@shared/dot-call'
import type { ArtifactPath } from '@shared/artifacts'
import type { LoadedPicture, PictureRef } from '@shared/pictures'
import { quietFor } from '@shared/waits'
import type { TokenActivity } from '@shared/token-activity'
import { listenForSetup } from '../features/computer/setup'
import { attachBeforeSend, tellBaseNames } from '../features/knowledge/api'
import { clearDraftCopy, copiesApi, wantsCopy } from '../features/copies/api'
import { setSkillCatalog } from '../lib/skill-names'
import { searchableChat, type ChatSource } from '@shared/chat-search'
import { createContext, use, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import { closePane as closePaneOf, MAX_PANES, moveFocus as moveFocusOf, paneCount, paneOfChat, splitFits, type AreaSize, type DropZone, type FocusMove, type SplitSide } from '../lib/split-layout'
import { shortcut } from '../lib/keys'
import type { PathKind } from '@shared/ipc'
import { BRAINS, type BrainId, type EngineHealth, type WorkspaceInfo } from '@shared/engine'
import { fileCount } from '@shared/file-changes'
import type { CommandCatalog, HelmApi, InstructionsInfo, NotifyRequest, OpenInApp, UndoPlan, UndoResult } from '@shared/ipc'
import type { ConnectionTest, HelmSettings, SystemInfo } from '@shared/settings'
import type { ProjectIcon } from '@shared/project-icon'
import { expandAnnotations, type Annotation } from '@shared/annotate'
import { trimQuote, withQuotes } from '../lib/quote'
import { PLAN_APPROVED_MESSAGE, parsePlan, planHeadline } from '@shared/plan'
import { branchItems, fallbackNote, mergeUndoPlans, planRewind, turnMarks } from '../lib/rewind'
import { voiceNote } from '@shared/typed-handover'
import { visibleItems } from '../lib/chat-window'
import { rememberText } from '@shared/memory'
import { chatKey, freshHandoff, handoffNote, resumableSession } from '../lib/handoff'
import { prepareContextRecovery } from '../lib/context-recovery'
import { cutFor } from '@shared/rewind'
import { focusComposer, isPlanMode, setPlanMode } from './composer-extras'
import { clearDraft, startSavingDrafts, draftsOnCall } from './composer-drafts'
import type { ChatBackend } from '../lib/backend'
import { isLocalUrl } from '../lib/links'
import { withSkills } from '../lib/slash'
import { withIntent, type ComposerIntent } from '../lib/intent'
import { goalContinueMessage, goalLine, goalNotice } from '@shared/goal'
import { lastTurnStart, titleFromText } from '../lib/timeline'
import { generatedTitle, titleJob } from '../lib/chat-title'
import { formatDuration } from '../lib/time'
import type { QueuedMessage, SkillRef } from '../types'
import type { FeatureKey } from '../features/keys'
import { autoCompactDue, dotCompactDue } from '../lib/auto-compact'
import { canArchive, chatDir, choiceOf, INITIAL_STATE, inUseByAnother, isArchived, isDotChat, needsYouChats, newChat, newConversation, reconcilePanes, reducer, savePanes, saveState, type Action, type AppState } from './store'
import type { Chat, Project } from '../types'
import { findWorkspace } from '../lib/add-workspace'
import type { EngineEvent, FileChange } from '@shared/engine'
import { HIDDEN, isPrivateLine } from '@shared/private-line'
import { applyBrainSetup } from '@shared/models'
import { startRows } from '@shared/start-model'
import { explainBilling } from '../lib/key-billing'
import { planChatsOnly, type ApiKeyProvider, type ConnectApiKeyResult, type FoundApiKey, type KeyConnectionId } from '@shared/api-key-providers'
import { planOf, type BrainSetup, type ProviderId } from '@shared/providers'
import type { LocalServerId, ScanSource } from '@shared/local-servers'
import { fastTierOf, parseSubscriptionModel, type LoginId, type SubscriptionId, type SubscriptionProgress, type SubscriptionState } from '@shared/subscriptions'
import { friendPromptNote, type MessageAuthor } from '@shared/together-chats'
import { isRemoteChat, remoteCall, remoteSay } from '../features/dots/remote'
import { dotIdOfChat, type DotSource } from '@shared/dots'
import { openDotsRoute } from '../features/dots/route'
import { streamEvents } from '../lib/stream-events'
import { afterPaint } from '../lib/after-paint'

/** How long a chat must stay on screen before its brain is started ahead of time. */
const WARM_AFTER_OPEN_MS = 1200
/** Typing asks for the brain at most this often. */
const WARM_POKE_MS = 15_000

/** fn, but not more often than every `ms`. */
function atMostEvery(ms: number, fn: () => void): () => void {
  let last = 0
  return () => {
    const now = Date.now()
    if (now - last < ms) return
    last = now
    fn()
  }
}

/** The workspace a new chat would be created in. */
const newChatProject = (s: AppState): string | null => (s.activeProjectId && s.projects.some((p) => p.id === s.activeProjectId) ? s.activeProjectId : null)

export type PanelId = 'browser' | 'changes' | 'artifact'
export type SidebarMode = 'all' | 'needs' | 'search'
export type MenuId = 'brain' | 'access' | 'plus' | 'chat' | 'settings' | 'slash'

export interface UiState {
  passage?: ChatSource
  sidebarOpen: boolean
  sidebarMode: SidebarMode
  query: string
  panel: PanelId | null
  /** Side panel width in px (resizable). */
  panelWidth: number
  /** Changes panel: show this turn's diff (null = the list of all changes). */
  changesTurn: string | null
  artifact: ArtifactPath | null
  /** The main area shows the "Needs you" inbox instead of a chat. */
  inbox: boolean
  /** The main area shows a full page from the sidebar's bottom nav (features/registry.ts), over the chat. */
  page: FeatureKey | null
  /** The workspace a per-workspace page (Repo Wiki) is about (null = ask). */
  pageProject: string | null
  /** Task monitor sections the user folded (progress, activity, results, sources). */
  monitorCollapsed: string[]
  /** The "Add workspace" sheet is open (`path` = a folder already chosen; nothing is added until Add). */
  addWorkspace: { path?: string } | null
}

export const INITIAL_UI: UiState = {
  sidebarOpen: true,
  sidebarMode: 'all',
  query: '',
  panel: null,
  panelWidth: 460,
  changesTurn: null,
  artifact: null,
  inbox: false,
  page: null,
  pageProject: null,
  monitorCollapsed: [],
  addWorkspace: null
}

/** Native things only the main process can do. Integration wires these to real dialogs. */
export interface HostBridge {
  /** Show the native "choose a folder" dialog. null = cancelled. Missing = not wired yet. */
  openProjectFolder?(): Promise<string | null>
  /** Show the native "choose files" dialog. Absolute paths; [] = cancelled. Missing = not wired yet. */
  pickFiles?(): Promise<string[]>
  /** Load a URL in this chat's built-in browser. Missing = no browser (screenshots). */
  openInBrowser?(chatId: string, url: string): Promise<void>
  artifacts?: Pick<HelmApi['files'], 'openArtifact' | 'revealArtifact' | 'previewArtifact'>
  /** Make ~/Helm/Chats/<date>-<slug> (git-initialised) for a chat without a project. */
  newChatFolder?(title: string): Promise<string>
  workspaceInfo?(dir: string): Promise<WorkspaceInfo>
  openIn?(dir: string, app: OpenInApp): Promise<void>
  /** Git save points: diff of one turn, Undo. */
  turnDiff?(dir: string, chatId: string, turnId: string): Promise<string>
  undoPlan?(dir: string, chatId: string, turnId: string): Promise<UndoPlan>
  undo?(dir: string, chatId: string, turnId: string): Promise<UndoResult>
  dropSavePoints?(dir: string, chatId: string): Promise<void>
  /** The / menu: the user's skills (~/.claude/skills) and custom commands (~/Helm/commands). */
  listCommands?(): Promise<CommandCatalog>
  /** Skills page: make ~/Helm/commands/<name>.md from a template and open it; returns its path. */
  newCommand?(name: string): Promise<string>
  /** Skills page: open a SKILL.md / command file in the user's editor. */
  openSkillFile?(path: string): Promise<void>
  /** Profile photo: a square, small data: URL of an image file (null = not an image). */
  avatarFromFile?(path: string): Promise<string | null>
  /** Profile's Activity grid. Missing = an empty grid. */
  tokenActivity?: { get(): Promise<TokenActivity>; onChange(listener: (activity: TokenActivity) => void): () => void }
  /** Settings > Instructions (~/Helm/instructions.md). */
  getInstructions?(): Promise<InstructionsInfo>
  saveInstructions?(text: string): Promise<InstructionsInfo>
  resetInstructions?(): Promise<InstructionsInfo>
  /** Settings area. saveSettings missing = changes live only until restart (screenshots). */
  saveSettings?(settings: HelmSettings): Promise<HelmSettings>
  systemInfo?(opts?: { versions?: boolean }): Promise<SystemInfo>
  setGateUrl?(url: string): Promise<SystemInfo>
  setGateToken?(token: string): Promise<SystemInfo>
  testGate?(): Promise<ConnectionTest>
  clearBrowserData?(): Promise<void>
  /** Show a file or folder in Finder. */
  reveal?(path: string): Promise<void>
  /** "Use project icon": the project's own icon, if it has one. */
  projectIcon?(dir: string): Promise<ProjectIcon | null>
  /** Is this path a folder? (checked in main) */
  pathKind?(path: string): Promise<PathKind>
  /** Pasted screenshot bytes -> a file Helm keeps (absolute path). */
  saveAttachment?(name: string, data: Uint8Array): Promise<string>
  /** Small data: URL preview of an image file (null = not an image). */
  thumbnail?(path: string): Promise<string | null>
  /** Real path of a file dropped from Finder ('' = none). */
  pathForFile?(file: File): string
  /** Silent Mac notification (main shows it only while Helm is not focused). */
  notify?(req: NotifyRequest): Promise<boolean>
  setBadge?(count: number): Promise<void>
  /** The user clicked a notification. Returns an unsubscribe function. */
  onNotificationClick?(listener: (chatId: string) => void): () => void
  revealFile?(path: string): Promise<void>
  copyText?(text: string): Promise<void>
  /** The picture viewer: the full picture, Copy picture (the image itself), Save as (null = cancelled). */
  loadPicture?(path: string): Promise<LoadedPicture | null>
  copyPicture?(ref: PictureRef): Promise<boolean>
  savePicture?(ref: PictureRef): Promise<string | null>
  /** Plan card "Save": write docs/plans/<slug>.md in the chat's folder; returns its path from that folder. */
  savePlan?(dir: string, title: string, text: string): Promise<string>
  /** How Helm thinks: which brains are ready (never a key), save a key, test it. */
  connectApiKey?(provider: ApiKeyProvider, key: string): Promise<ConnectApiKeyResult>
  /** Keys already on this computer: the maker and where, never the value. "Use it" connects one. */
  foundApiKeys?(): Promise<FoundApiKey[]>
  connectFoundApiKey?(provider: ApiKeyProvider): Promise<ConnectApiKeyResult>
  removeApiKey?(provider: KeyConnectionId): Promise<void>
  brainSetup?(force?: boolean): Promise<BrainSetup>
  setBrainKey?(provider: ProviderId, key: string): Promise<BrainSetup>
  testBrain?(provider: ProviderId, key?: string, server?: string): Promise<ConnectionTest>
  onBrainsChanged?(listener: (setup: BrainSetup) => void): () => void
  /** Subscriptions (ChatGPT...): install the vendor's official program if missing, then its own sign-in. */
  subscriptionAccounts?: HelmApi['subscriptionAccounts']
  /** "Control your Chrome" (Settings > Browser). */
  chrome?: HelmApi['chrome']
  connectSubscription?(id: LoginId, again?: boolean): Promise<SubscriptionState>
  /** The welcome's scan: one plan's program or the local servers, asked afresh. The answer is in `brains`. */
  scanAi?(what: ScanSource): Promise<void>
  /** Stop using a plan or a local server (nothing is signed out), or use a local server again. */
  useAi?(id: LoginId | LocalServerId, on: boolean): Promise<void>
  disconnectSubscription?(id: SubscriptionId): Promise<SubscriptionState>
  cancelSubscription?(id: LoginId): Promise<void>
  sendLoginCode?(code: string): Promise<boolean>
  onSubscriptionProgress?(listener: (p: SubscriptionProgress) => void): () => void
  /** First-run setup. */
  onboardingDefaults?(): Promise<{ name: string; platform: string }>
  finishOnboarding?(name: string, about: string): Promise<HelmSettings>
  openExternal?(url: string): Promise<void>
  /** No-folder chats: is the folder Helm's, does it hold files; remove it; old folders that moved. */
  chatFolder?(dir: string): Promise<{ managed: boolean; exists: boolean; hasFiles: boolean }>
  removeChatFolder?(dir: string, withFiles: boolean): Promise<{ removed: boolean; keptFiles: boolean }>
  folderMoves?(): Promise<{ from: string; to: string }[]>
  /** An automation run's task was deleted: main never brings it back. */
  dismissRun?(runId: string): Promise<void>
  /** Task monitor: recap from the chat's brain, its running commands, Stop, open a file. Missing = not wired (shots). */
  monitor?: HelmApi['monitor']
  generateChatTitle?: HelmApi['chat']['title']
  /** Split view: tell main how many panes ⌘W can close; main says when ⌘W closes one. */
  setPaneCount?(count: number): void
  onClosePane?(listener: () => void): () => void
}

export type { SkillRef }

/** Extra choices for one message. */
type VoiceTurn = Extract<EngineEvent, { type: 'live-speech' }>

export interface SendOptions {
  liveId?: string
  liveDeclined?: () => void
  /** Live: the user cancelled this earlier request of the running turn. */
  liveDrop?: string
  /** A request from a Live call, for the turn already running. */
  voice?: VoiceTurn['turn']
  continuation?: VoiceTurn
  /** Live already looked at these words on an open call. */
  judged?: boolean
  /** Skill chips sent with it (the brain reads their SKILL.md first). */
  skills?: SkillRef[]
  /** Send to this chat instead of the one on screen. */
  chatId?: string
  /** Plan mode for this message. */
  plan?: boolean
  /** Elements marked in the built-in browser. */
  annotations?: Annotation[]
  /** Text the user selected in the chat and asked about: sent as "> " blocks before the user's message. */
  quotes?: string[]
  /** The composer's intent chip (Sites / Automation): one hidden line goes in front for the brain. */
  intent?: ComposerIntent
  /** Goal mode: keep going by itself until the goal is met, at most this many turns. */
  goal?: { limit: number }
  /** Work together: a friend typed this into the chat (the bubble says who; the brain is told too). */
  from?: MessageAuthor
  /** A dot's turn the user did not type (a schedule, a watcher, the user's setup answers): shown as a divider with
* these words. */
  trigger?: string
  /** Who started a dot's turn (another dot, a group): kept on the user item for the group's thread. */
  dotSource?: DotSource
  /** `chatId` is not there yet: create this chat first (a dot's chat on its first turn). */
  create?: Chat
  /** Open a specified new chat and its first message together (the phone's New chat action). */
  openCreatedChat?: boolean
}

/** The parts of a message that ride along in the queue. */
/** A question (approval card) is waiting in this chat for Allow / Deny. */
const waitingApproval = (chat: Chat): boolean => chat.timeline.some((i) => i.kind === 'approval' && i.state === 'waiting')

type QueuedExtras = Pick<QueuedMessage, 'liveId' | 'skills' | 'plan' | 'annotations' | 'quotes' | 'goal' | 'from' | 'intent'>

function queuedExtras(o: QueuedExtras): QueuedExtras {
  return {
    ...(o.liveId ? { liveId: o.liveId } : {}),
    ...(o.from ? { from: o.from } : {}),
    ...(o.goal ? { goal: o.goal } : {}),
    ...(o.skills?.length ? { skills: o.skills } : {}),
    ...(o.plan ? { plan: true } : {}),
    ...(o.annotations?.length ? { annotations: o.annotations } : {}),
    ...(o.quotes?.length ? { quotes: o.quotes } : {}),
    ...(o.intent ? { intent: o.intent } : {})
  }
}

/** What an edit will undo, shown in the inline confirm before anything happens. */
export interface EditPreview {
  /** Later messages that will disappear (the user's and the brain's turns after the edited one). */
  laterTurns: number
  /** Files put back to how they were before the edited message. */
  restore: FileChange[]
  /** Files changed again since: left as they are. */
  kept: FileChange[]
}

export interface ScenarioFlags {
  vault?: import('@shared/logins').VaultView
  /** Menu to show open on first paint (screenshots). */
  openMenu?: MenuId
  /** Show tool rows expanded (screenshots). */
  toolsOpen?: boolean
  /** Composer text on first paint (screenshots: "/" opens the command menu). */
  composerText?: string
  /** Open this workspace's menu on first paint (screenshots); `picker` = its icon picker. */
  workspaceMenu?: string
  workspacePicker?: boolean
  /** Open this chat's sidebar menu on first paint (screenshots). */
  chatMenu?: string
  /** A new install: the first-run setup shows (screenshots). */
  newInstall?: boolean
}

/** A button on a toast ("Archived · Undo"). */
export interface ToastAction {
  label: string
  run: () => void
}

export interface Controller {
  state: AppState
  dispatch: (a: Action) => void
  ui: UiState
  setUi: (patch: Partial<UiState> | ((u: UiState) => Partial<UiState>)) => void
  health: Partial<Record<BrainId, EngineHealth>>
  refreshHealth: () => void
  reserveDraft: () => string
  createLiveChat: (plan: boolean) => string
  warmLiveChat: (id: string) => Promise<void>
  selectedChat: Chat | null
  activeProject: Project | null
  /** Send now (a new turn). opts.chatId omitted = the open chat (or a new one on the home screen). */
  send: (text: string, attachments?: string[], opts?: SendOptions) => Promise<void>
  /** Enter while it works: wait in the queue, sent by itself when the turn ends. */
  queueMessage: (text: string, attachments?: string[], opts?: SendOptions) => void
  /** ⌘Enter while it works: slip the message into the running turn. */
  steer: (text: string, attachments?: string[], opts?: SendOptions) => Promise<void>
  /** Queue row "Send now": steer it in if the chat is working, else send it. */
  sendQueuedNow: (chatId: string, itemId: string) => void
  /** Open a chat from anywhere (inbox, notification). */
  openChat: (chatId: string, passage?: ChatSource) => void
  /** Edit and resend: what will be rolled back (for the inline confirm). */
  previewEdit: (chat: Chat, userItemId: string) => Promise<EditPreview | null>
  /** Edit and resend: put back later turns' files, drop those messages, send the new text from that point. */
  editMessage: (chat: Chat, userItemId: string, text: string) => Promise<void>
  /** "Branch from here": a new chat in the same folder with the history up to this reply. */
  branchFrom: (chat: Chat, endItemId: string) => string | null
  /** Plan card buttons. */
  approvePlan: (chat: Chat, planId: string) => void
  revisePlan: (chat: Chat, planId: string) => void
  savePlan: (chat: Chat, planId: string) => Promise<void>
  stop: (chatId?: string) => void
  /** Goal bar's Stop: ends the goal and stops the turn it is on. */
  stopGoal: (chatId: string) => void
  /** /compact on that chat (the pane's own in split view), else the open one. */
  compact: (chatId?: string) => Promise<void>
  /** /clear: a fresh conversation, same task, an empty screen (default: the open chat). */
  clearChat: (chatId?: string) => void
  /** /undo: undo the newest turn that changed files. */
  undoLast: () => Promise<void>
  /** /help: the command list in the chat. */
  showHelp: () => void
  /** The / menu's skills and custom commands (null until first loaded). */
  commands: CommandCatalog | null
  refreshCommands: () => void
  /** A link in chat was clicked: local addresses open in the Browser panel. true = handled. */
  openLink: (href: string | undefined) => boolean
  /** Answer an "Ask for approval" card. */
  respond: (chatId: string, requestId: string, allow: boolean) => void
  /** Native folder dialog -> project. Returns the new/existing project id (null = cancelled). */
  /** Opens the Add workspace sheet: folder, name and look, nothing joins the list until Add. */
  openAddWorkspace: () => void
  /** The system's folder window; what he picks is opened (openFolder). Cancel changes nothing. */
  chooseFolder: (opts?: { stay?: boolean }) => Promise<void>
  /** A new chat in this folder, the cursor in its message box; a new folder joins the list. `stay` = only add it to the list. */
  openFolder: (path: string, opts?: { stay?: boolean }) => void
  host: HostBridge
  /** The folder a chat works in. */
  dirOf: (chat: Chat) => string | undefined
  /** Open the Changes panel on one turn's diff. */
  review: (turnId: string) => void
  undoTurn: (chat: Chat, turnId: string) => Promise<UndoResult | null>
  attachFiles: () => Promise<string[]>
  /** Delete a task. A no-folder chat's folder goes too when empty; `withFiles` also deletes the files it made. */
  deleteChat: (id: string, opts?: { withFiles?: boolean }) => void
  /** A no-folder chat whose folder holds files (Delete asks first). */
  chatHasFiles: (id: string) => Promise<boolean>
  /** Hide a finished chat and keep everything; shows "Archived · Undo". */
  archiveChat: (id: string) => void
  restoreChat: (id: string, opts?: { select?: boolean }) => void
  /** Which brains are ready on this computer (null until known). */
  brains: BrainSetup | null
  refreshBrains: (force?: boolean) => Promise<void>
  toast: string | null
  /** The toast's button ("Undo"), when it has one. */
  toastAction: ToastAction | null
  showToast: (msg: string, action?: ToastAction) => void
  flags: ScenarioFlags
  /** Split view: open a chat (or, null, a New Task) beside a pane. Explains itself when there is no room. */
  openSplit: (side: SplitSide, chatId?: string | null, paneId?: string) => void
  /** A chat dropped on a pane. */
  dropChat: (chatId: string, paneId: string, zone: DropZone) => void
  /** Close the focused pane (or this one); the next pane's message box takes the keyboard. */
  closeCurrentPane: (paneId?: string) => void
  /** ⌘⌥ arrows. */
  moveFocus: (move: FocusMove) => void
  /** The chat area's size in pixels (the split rules need it). */
  setSplitArea: (size: AreaSize) => void
}

const Ctx = createContext<Controller | null>(null)

/** One object for "no flags": a pane's controller must not look changed every render. */
const NO_FLAGS: ScenarioFlags = {}

/**
 * A split pane's own controller. A separate context on purpose: a nested provider of the SAME context
 * does not shield its consumers in React 19 (every change of the outer value still re-renders them),
 * and a pane must not re-render for another pane's chat. `use` is what lets a pane skip reading Ctx.
 */
const PaneCtx = createContext<Controller | null>(null)

/** The controller when there is one (components that also render outside the app, e.g. in tests). */
export function useMaybeController(): Controller | null {
  return use(PaneCtx) ?? use(Ctx)
}

/** Citation titles must follow renames and deletions outside the focused pane. */
export function useSourceChat(id: string) {
  return use(Ctx)?.state.chats[id]
}

export function useController(): Controller {
  const c = use(PaneCtx) ?? use(Ctx)
  if (!c) throw new Error('useController outside ControllerProvider')
  return c
}

const FOLDER_COLORS = ['#5ba4f7', '#e7a74e', '#7393ef', '#a98bf2', '#ec7aa4', '#66afe8']

export function folderColor(seed: string): string {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return FOLDER_COLORS[h % FOLDER_COLORS.length] as string
}

export function projectFromPath(path: string): Project {
  const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
  return { id: `proj_${Date.now().toString(36)}`, name, path, color: folderColor(name) }
}

/** After the new chat is drawn (its box is a new one per folder); the text, the files and the cursor's place are its draft's. */
function focusMessageBox(): void {
  requestAnimationFrame(() => {
    const box = 'textarea[aria-label="Message"]'
    ;(document.querySelector<HTMLElement>(`[data-pane-focused] ${box}`) ?? document.querySelector<HTMLElement>(box))?.focus({ preventScroll: true })
  })
}

const brainLabel = (b: BrainId) => BRAINS.find((x) => x.id === b)?.label ?? b

/** The hidden recap for the AI this chat is about to run on: what it missed while other AIs answered ('' = none). */
/**
 * The visible conversation for a Claude or plan chat (Google AI, ChatGPT), sent with each message. Main uses
 * it only when the program cannot open the earlier conversation (cleaned up, another account,
 * another computer): a fresh one then hears it, so the chat never dies (account-chat.ts accountContext).
 */
function subscriptionAccountContext(chat: Chat, state: AppState): string | undefined {
  const { model } = choiceOf(state, chat)
  if (chat.brain !== 'claude' && !(chat.brain === 'cli' && (model?.startsWith('gemini/') || model?.startsWith('chatgpt/')))) return undefined
  return freshHandoff(chat) || undefined
}

function recapFor(state: AppState, given: Chat): string {
  const chat = state.chats[given.id] ?? given
  const { model } = choiceOf(state, chat)
  return handoffNote(chat, chatKey(chat, model), resumableSession(chat, model))
}
const ipcMessage = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err))

export function ControllerProvider(props: {
  backend: ChatBackend
  host: HostBridge
  initialState?: AppState
  initialUi?: Partial<UiState>
  flags?: ScenarioFlags
  persist?: boolean
  children: ReactNode
}) {
  const { backend, host, persist = false } = props
  const [state, dispatch] = useReducer(reducer, props.initialState ?? INITIAL_STATE, reconcilePanes)
  // Before any composer draws: they read their half-typed message on their first render.
  useState(() => {
    if (persist) startSavingDrafts((id) => !!(props.initialState ?? INITIAL_STATE).chats[id])
    return null
  })
  const [ui, setUiState] = useState<UiState>({ ...INITIAL_UI, ...props.initialUi })
  /** The id reserved for the chat the New Chat screen will create. */
  const [voiceTurns, setVoiceTurns] = useState<(VoiceTurn & { steering?: boolean; tries?: number })[]>([])
  const draftChatId = useRef<string | null>(null)

  const reserveDraft = useCallback(() => {
    const s = stateRef.current
    return draftChatId.current ??= newConversation(newChatProject(s), s.draft).id
  }, [])
  const createLiveChat = useCallback((plan: boolean) => {
    const s = stateRef.current
    const chat = newConversation(newChatProject(s), s.draft, s.settings.models[s.draft.brain])
    if (draftChatId.current) chat.id = draftChatId.current
    draftChatId.current = null
    if (plan) setPlanMode(chat.id, true)
    dispatch({ type: 'chat/create', chat })
    return chat.id
  }, [])
  const [health, setHealth] = useState<Partial<Record<BrainId, EngineHealth>>>({})
  const [brains, setBrains] = useState<BrainSetup | null>(null)
  const brainsRef = useRef(brains)
  brainsRef.current = brains
  /** ChatGPT's Fast switch for this chat's next turn: the tier id, only when its model really has one. */
  const fastOf = (chat: Chat): { fast?: string } => {
    if (!chat.fast) return {}
    const tier = fastTierOf(brainsRef.current?.subscriptions, choiceOf(stateRef.current, chat).model)
    return tier ? { fast: tier.id } : {}
  }
  const [toast, setToast] = useState<string | null>(null)
  const [toastAction, setToastAction] = useState<ToastAction | null>(null)
  const stateRef = useRef(state)
  stateRef.current = state
  const startsAfterPaint = useRef(new Set<string>())
  /** Files changed by each chat's latest turn (from `changes` events), for the notification text. */
  const lastChanges = useRef(new Map<string, number>())

  const setUi = useCallback((patch: Partial<UiState> | ((u: UiState) => Partial<UiState>)) => {
    setUiState((u) => ({ ...u, ...(typeof patch === 'function' ? patch(u) : patch) }))
  }, [])

  useEffect(listenForSetup, [])

  // Engine events for every chat (+ a silent notification when one finishes or needs the user's OK).
  useEffect(() => {
    const stream = streamEvents((event) => {
      if (event.type === 'live-discard') {
        setVoiceTurns(list => list.filter(turn => !event.ids.includes(turn.id)))
      }
      if (event.type === 'live-speech' && event.turn) {
        setVoiceTurns(list => [...list, event])
        if (event.turn.followup) return
      }
      dispatch({ type: 'chat/engine-event', event })
      if (event.type === 'text-delta') return
      if (event.type === 'changes') lastChanges.current.set(event.chatId, fileCount(event))
      const note = notificationFor(stateRef.current, event, lastChanges.current)
      const g = stateRef.current.settings.general
      const wanted = g.notifications && (event.type === 'approval-request' ? g.notifyApprovals : g.notifyFinished)
      if (note && wanted && host.notify) void host.notify(note).catch(() => undefined)
      if (event.type === 'turn-done') lastChanges.current.delete(event.chatId)
    })
    const unsubscribe = backend.onEvent(stream.push)
    return () => {
      unsubscribe()
      stream.flush()
    }
  }, [backend, host])

  const pendingTitles = useRef(new Map<string, string>())
  useEffect(() => {
    const generate = host.generateChatTitle
    if (!generate) return
    for (const chat of Object.values(state.chats)) {
      const job = titleJob(chat)
      if (!job || pendingTitles.current.get(chat.id) === job.key) continue
      pendingTitles.current.set(chat.id, job.key)
      const finish = (title?: string) => {
        if (pendingTitles.current.get(chat.id) !== job.key) return
        pendingTitles.current.delete(chat.id)
        dispatch({ type: 'chat/title-result', id: chat.id, key: job.key, turn: job.turn, title })
      }
      void generate(job.request).then((text) => finish(generatedTitle(text)), () => finish())
    }
  }, [state.chats, host.generateChatTitle])

  // Dock badge = how many chats need the user.
  const needsCount = state.settings.general.dockBadge ? needsYouChats(state).length : 0
  useEffect(() => {
    if (host.setBadge) void host.setBadge(needsCount).catch(() => undefined)
  }, [needsCount, host])

  // Opening any chat leaves the Needs you inbox and any feature page.
  useEffect(() => {
    if (state.selectedChatId) setUiState((u) => (u.inbox || u.page ? { ...u, inbox: false, page: null } : u))
  }, [state.selectedChatId])

  // Brain health (drives the offline dot). Checked now, every 30 s, and when the picker opens.
  const refreshHealth = useCallback(() => {
    for (const b of BRAINS) {
      backend
        .health(b.id)
        .then((h) => setHealth((prev) => ({ ...prev, [b.id]: h })))
        .catch(() =>
          setHealth((prev) => ({ ...prev, [b.id]: { ok: false, detail: 'Tinihero could not check this brain', checkedAt: Date.now() } }))
        )
    }
  }, [backend])
  useEffect(() => {
    refreshHealth()
    const t = setInterval(refreshHealth, 30_000)
    return () => clearInterval(t)
  }, [refreshHealth])

  // Save settings to main and let it apply changes that affect the window.
  const savedSettings = useRef(state.settings)
  useEffect(() => {
    // Screenshot scenarios (persist off) never save their made-up settings.
    if (state.settings === savedSettings.current || !host.saveSettings || !persist) return
    const save = () => {
      savedSettings.current = state.settings
      void host.saveSettings?.(state.settings).catch(() => showToastRef.current('Tinihero could not save that setting.'))
    }
    const previous = savedSettings.current.appearance
    const next = state.settings.appearance
    // Apply the native backdrop and cursor with the renderer's preview. Keep the debounce for drags.
    if (savedSettings.current.general.chatSearch !== state.settings.general.chatSearch || previous.colorway !== next.colorway || previous.layout !== next.layout || previous.theme !== next.theme) {
      save()
      return
    }
    const t = setTimeout(save, 250)
    return () => clearTimeout(t)
  }, [state.settings, host, persist])

  // Remember projects and chats between launches (debounced). Only when something saved changed:
  // opening a chat or a page must not re-write every chat to storage (that stalls the next switch).
  const { projects, chats, draft, activeProjectId, groups, pinnedCollapsed, recentOrder } = state
  const savePending = useRef(false)
  const saveMounted = useRef(false)
  const searchRevision = useRef(state.searchRevision)
  useEffect(() => {
    if (!persist) return
    // After the debounce, wait for a quiet moment too, so a save never lands in the middle of a frame of streaming.
    let idle: number | undefined
    // The first run is the load itself: nothing has changed yet.
    if (saveMounted.current) savePending.current = true
    saveMounted.current = true
    const save = () => {
      savePending.current = false
      saveState(stateRef.current)
    }
    if (searchRevision.current !== state.searchRevision) {
      searchRevision.current = state.searchRevision
      save()
      return
    }
    const t = setTimeout(() => {
      if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(save, { timeout: 1000 })
      else save()
    }, 400)
    return () => {
      clearTimeout(t)
      if (idle !== undefined) cancelIdleCallback(idle)
    }
  }, [state.searchRevision, projects, chats, draft, activeProjectId, groups, pinnedCollapsed, recentOrder, persist])

  // A save still waiting for its quiet moment must not be lost when Helm quits.
  useEffect(() => {
    if (!persist) return
    const writeNow = () => {
      if (!savePending.current) return
      savePending.current = false
      saveState(stateRef.current, { sync: true })
    }
    window.addEventListener('pagehide', writeNow)
    return () => window.removeEventListener('pagehide', writeNow)
  }, [persist])

  // The split layout has its own small save.
  const { panes } = state
  useEffect(() => {
    if (!persist) return
    const t = setTimeout(() => savePanes(stateRef.current.panes), 300)
    return () => clearTimeout(t)
  }, [panes, persist])

  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showToast = useCallback((msg: string, action?: ToastAction) => {
    setToast(msg)
    setToastAction(action ?? null)
    clearTimeout(toastTimer.current)
    // A toast with a button stays long enough to reach it.
    toastTimer.current = setTimeout(() => {
      setToast(null)
      setToastAction(null)
    }, action ? 7000 : 3200)
  }, [])
  const showToastRef = useRef(showToast)

  const pendingFolders = useRef(new Map<string, Promise<string>>())
  const ensureChatFolder = useCallback((chat: Chat, title = chat.title) => {
    const existing = chatDir(stateRef.current, chat)
    if (existing) return Promise.resolve(existing)
    const pending = pendingFolders.current.get(chat.id)
    if (pending) return pending
    const folder = (host.newChatFolder?.(title) ?? Promise.resolve(`/tmp/helm-chats/${chat.id}`)).then(dir => {
      dispatch({ type: 'chat/set-dir', id: chat.id, dir })
      return dir
    })
    pendingFolders.current.set(chat.id, folder)
    void folder.catch(() => pendingFolders.current.delete(chat.id))
    return folder
  }, [host])
  useEffect(() => {
    for (const id of pendingFolders.current.keys())
      if (!state.chats[id] || chatDir(state, state.chats[id]!)) pendingFolders.current.delete(id)
  }, [state.chats, state.projects])

  /**
   * The chat's folder and a running brain with its current brain / access / model /
   * effort. A change of any of those restarts the brain on the same conversation
   * (resume), so a new model or effort applies to the next message.
   */
  const ensureEngine = useCallback(
    async (given: Chat, call = false, folderTitle?: string): Promise<void> => {
      // The newest copy (a chat created this tick is not in stateRef yet).
      const chat = stateRef.current.chats[given.id] ?? given
      const chatId = chat.id
      // Own copy: its folder may have been cleaned up since the last turn. Make it again.
      if (chat.copy) {
        const made = await copiesApi()?.ensure(chat.copy.id)
        if (made?.recreated) {
          const note = '(Note from Tinihero: Your private copy was removed and made again from the project as it is now. Your earlier changes are in the project if they were brought back; read the files before you edit.)'
          dispatch({ type: 'chat/add-note', id: chatId, note })
        }
      }
      const dir = await ensureChatFolder(chat, folderTitle)
      const { model, effort } = choiceOf(stateRef.current, chat)
      const { brain } = chat
      // Only this AI's own conversation code (never Claude's or Google AI's for ChatGPT): lib/handoff.ts.
      const session = resumableSession(chat, model)
      const engine = chat.engine
      const access = call ? 'ask' : chat.access
      // A pending cut (edit and resend, Branch from here) also needs a fresh start.
      if (!engine || engine.brain !== brain || engine.access !== access || engine.model !== model || engine.effort !== effort || chat.restart) {
        await backend.start({
          chatId,
          brain,
          projectDir: dir,
          access,
          model,
          ...(chat.keyModel === model && !call && !isDotChat(chat) ? { keyModel: model } : {}),
          effort,
          title: chat.title,
          ...(session ? { resumeSessionId: session } : {}),
          ...(chat.restart && session ? { resumeAt: chat.restart } : {})
        })
        dispatch({ type: 'chat/engine-started', id: chatId, brain, access, model, effort })
        // A cut is forgotten when the brain reports its new session (timeline.ts), not before:
        // a start that failed must cut again next time, never resume the uncut session.
      }
    },
    [backend, ensureChatFolder]
  )

  // While a call is open, Live judges what the user types there before anything else
  // sees it. A password stays out of the chat, and Live answers it itself.
  const onCall = useRef<string | undefined>(undefined)
  useEffect(() => {
    const api = window.helm?.liveVoice
    if (!api?.typed || !api.onStatus) return
    const set = (id?: string) => {
      onCall.current = id
      draftsOnCall(!!id)
    }
    const off = api.onStatus((s) => set(s?.chatId))
    void api.status?.().then((s) => { if (!onCall.current) set(s?.chatId) })
    return off
  }, [])
  const warmLiveChat = useCallback(async (id: string) => {
    const chat = stateRef.current.chats[id]
    if (!backend.warm || !chat || chat.running || chat.copy || chat.restart ||
        isArchived(chat) || isDotChat(chat)) return
    const { model, effort } = choiceOf(stateRef.current, chat)
    if (chat.brain !== 'claude' && !(chat.brain === 'cli' && parseSubscriptionModel(model)?.sub === 'chatgpt')) return
    const dir = await ensureChatFolder(chat)
    if (onCall.current !== id || stateRef.current.chats[id]?.running) return
    const session = resumableSession(chat, model)
    await backend.warm({ chatId: id, brain: chat.brain, projectDir: dir, access: chat.access, model, effort,
      title: chat.title, ...(session ? { resumeSessionId: session } : {}) })
  }, [backend, ensureChatFolder])
  const liveAnswers = useCallback((chatId: string | null | undefined, text: string, opts: SendOptions) => {
    const api = window.helm?.liveVoice
    if (!chatId || onCall.current !== chatId || !api?.typed || opts.liveId || opts.from || opts.trigger || opts.dotSource || opts.continuation) return
    return api.typed(chatId, text).catch(() => isPrivateLine(text, { call: true }) ? 'hide' as const : undefined).then((kind) => {
      if (kind) dispatch({ type: 'chat/live-typed', id: chatId, text: kind === 'hide' ? HIDDEN : text })
      return !!kind
    })
  }, [])

  const send = useCallback(
    async (text: string, attachments?: string[], opts: SendOptions = {}) => {
      const judged = !opts.judged && liveAnswers(opts.chatId ?? stateRef.current.selectedChatId, text, opts)
      if (judged && await judged) return
      const sentAt = Date.now()
      const skills = opts.skills ?? []
      const targetId = opts.chatId
      const s = stateRef.current
      let chat = targetId ? s.chats[targetId] : s.selectedChatId ? s.chats[s.selectedChatId] : undefined
      let creation: Chat | undefined
      if (targetId && !chat && opts.create?.id === targetId) {
        chat = opts.create
        creation = chat
      }
      if (targetId && !chat) return
      // Nothing starts an archived chat (a queued message, an automation, a goal): restore it first.
      if (chat && isArchived(chat)) return
      // A dot chat on the user's dots computer: the message goes there (it queues or steers there too).
      if (isRemoteChat(chat)) return void (await remoteSay(chat, text, opts.trigger, showToastRef.current))
      const isNew = !chat
      if (!chat) {
        chat = newConversation(newChatProject(s), s.draft, s.settings.models[s.draft.brain])
        // The id a brain was started ahead of time for (ChatManager.start claims that brain if everything still matches).
        if (draftChatId.current) chat = { ...chat, id: draftChatId.current }
        draftChatId.current = null
        creation = chat
      }
      if (chat.running && !opts.continuation) return
      const chatId = chat.id
      const personal = !opts.from && !opts.trigger && !opts.dotSource && !opts.liveId && !opts.continuation &&
        !chat.automation && !isDotChat(chat)
      // "Remember that ..." shows the Remember this? card and costs no turn. With memory off it is a normal message.
      const remember = personal && !attachments?.length && !opts.intent && !opts.goal && !skills.length && !opts.quotes?.length ? rememberText(text) : undefined
      if (remember && (await window.helm?.memory?.chat(chatId).catch(() => undefined))?.enabled) {
        try {
          await window.helm.memory.act({ kind: 'offer', chat: chatId, text: remember })
          if (creation) dispatch({ type: 'chat/create', chat: creation })
        } catch (e) {
          showToastRef.current(e instanceof Error ? e.message.replace(/^.*?: Error: /, '') : 'Could not suggest this note.')
        }
        return
      }
      const call = isDotChat(chat) && !!readDotCall(text)
      const annotations = opts.annotations?.length ? opts.annotations : undefined
      const quotes = opts.quotes?.length ? opts.quotes.map((q) => trimQuote(q)) : undefined
      // A plan message keeps plan mode on in its chat until Approve (or ⇧Tab / the pill's x).
      if (opts.plan) setPlanMode(chatId, true)
      const skillNames = skills.map((k) => k.name)
      // What this AI missed while another one answered (asked before the user's message joins the chat).
      // The fast path can already have drawn this request and some
      // successful steps. Recap only the turns before that row.
      const current = opts.continuation ? chat.timeline.findIndex(i => i.id === opts.liveId) : -1
      const prior = current < 0 ? chat : { ...chat, timeline: chat.timeline.slice(0, current) }
      const { model: recipient } = choiceOf(s, prior)
      if ((chat.keyModel === recipient || (chat.brain === 'cli' && planOf(recipient))) && (opts.liveId || opts.continuation || opts.trigger || opts.from || opts.dotSource)) {
        const plan = planOf(recipient)
        showToastRef.current(plan ? planChatsOnly(plan) : 'This request can’t use your API key.')
        return
      }
      const recap = current < 0 ? recapFor(s, chat) : handoffNote(prior, chatKey(prior, recipient), resumableSession(prior, recipient))
      const subscriptionContext = subscriptionAccountContext(prior, s)
      const userMessage: Extract<Action, { type: 'chat/user-message' }> = {
        type: 'chat/user-message',
        id: chatId,
        text,
        ...(attachments ? { attachments } : {}),
        ...(skillNames.length ? { skills: skillNames } : {}),
        ...(opts.plan ? { plan: true } : {}),
        ...(annotations ? { annotations } : {}),
        ...(quotes ? { quotes } : {}),
        ...(opts.intent ? { intent: opts.intent } : {}),
        ...(opts.goal ? { goal: opts.goal } : {}),
        ...(opts.from ? { from: opts.from } : {}),
        ...(opts.trigger ? { trigger: opts.trigger } : {}),
        ...(opts.dotSource ? { dotSource: opts.dotSource } : {})
      }
      const action: Action = creation
        ? { type: 'chat/first-message', chat: creation, message: userMessage, quiet: !!targetId && !opts.openCreatedChat }
        : userMessage
      if (!opts.continuation) dispatch(action)
      // The turn's events may land before the next render: they must already see the goal (no per-turn "Done").
      if (opts.goal) stateRef.current = reducer(stateRef.current, action)
      try {
        const firstWords = !opts.trigger && !chat.timeline.some((item) => item.kind === 'user' && !item.trigger && !item.goalTurn)
        // An AI that has not heard this conversation (a new chat, after /clear, another AI) starts with the user's notes.
        const fresh = !resumableSession(prior, recipient) || !visibleItems(chat).some((item) => item.kind === 'user')
        const folderTitle = creation?.titleProgress === 0 ? titleFromText(text) : undefined
        // Tell Helm uses the draft names before attaching clears them.
        const tellBases = opts.intent === 'knowledge' ? tellBaseNames(chatId) : []
        const copyProject = isNew && chat.projectId && wantsCopy(chat.projectId) ? chat.projectId : null
        if (copyProject) clearDraftCopy()
        if (s.settings.appearance.layout === 'codex' && firstWords && !opts.liveId && !(isDotChat(chat) && chat.brain === 'deepseek')) {
          startsAfterPaint.current.add(chatId)
          await afterPaint()
          if (!startsAfterPaint.current.delete(chatId)) return
        }
        // The "Own copy" chip on a new task: the private copy is made before the brain starts, and the brain runs in it.
        if (copyProject) {
          const projectDir = chatDir(stateRef.current, chat)
          const api = copiesApi()
          if (!api || !projectDir) throw new Error('Own copy is not available here.')
          const made = await api.create({ chatId, dir: projectDir, title: folderTitle ?? chat.title })
          const setCopy: Action = { type: 'chat/set-copy', id: chatId, copy: { id: made.id, cwd: made.cwd, branch: made.branch } }
          dispatch(setCopy)
          // ensureEngine below reads stateRef: make it see the copy now, not after the next render.
          stateRef.current = reducer(stateRef.current, setCopy)
          if (made.overLimit) showToastRef.current(`You have ${made.overLimit} copies with work not brought back. Review them in Settings > Copies.`)
        }
        // Knowledge bases picked on the home screen and "@Base name" in the text: attached before the brain starts.
        if (!isDotChat(chat)) await attachBeforeSend(chatId, text, isNew)
        await ensureEngine(chat, call, folderTitle)
        // A chat made by this send (the phone's, with its project note) may not be in stateRef yet.
        const note = (stateRef.current.chats[chatId] ?? creation)?.pendingNote
        if (note) dispatch({ type: 'chat/note-sent', id: chatId })
        const expanded = annotations ? expandAnnotations(text, annotations) : { text, attachments: [] }
        const files = [...(attachments ?? []), ...expanded.attachments]
        const body = call ? dotCallEngineText(expanded.text) : withIntent(withSkills(withQuotes(expanded.text, quotes), skills), opts.intent, tellBases)
        const told = opts.goal ? `${goalLine(opts.goal.limit)}\n\n${body}` : body
        // A friend typed it (Work together): the brain hears who is talking.
        const byFriend = opts.from ? `${friendPromptNote(opts.from.name)}\n\n${told}` : told
        const handover = opts.continuation?.turn
        const live = handover ? voiceNote(handover) : ''
        const prompt = [note, live, byFriend].filter(Boolean).join('\n\n')
        const said = recap ? `${recap}\n\n${prompt}` : prompt
        const recovery = !opts.liveId && !opts.continuation && !isDotChat(chat)
          ? prepareContextRecovery(prior, recipient, s.settings.general.autoCompactTokens, {
            text: said, replacePrefix: said.length - prompt.length, files, skillCount: skills.length, existingNote: subscriptionContext
          })
          : undefined
        await backend.send({
          chatId,
          ...(personal && (chat.brain !== 'cli' || parseSubscriptionModel(recipient)?.sub === 'chatgpt') && { memory: fresh ? 'first' as const : 'continue' as const }),
          ...(!opts.liveId && !opts.from && !opts.trigger && !opts.goal && !opts.dotSource && !isDotChat(chat) && { computerRequest: text }),
          ...(opts.liveId ? { liveId: opts.liveId } : { sentAt }),
          ...(recovery ? { contextRecovery: recovery } : {}),
          message: { text: said, ...(subscriptionContext ? { subscriptionContext } : {}), ...(files.length ? { attachments: files } : {}), ...(opts.plan ? { plan: true } : {}), ...fastOf(stateRef.current.chats[chatId] ?? chat) }
        })
      } catch (err) {
        if (opts.liveId) void window.helm.liveVoice?.failed(chatId, opts.liveId)
        dispatch({ type: 'chat/failed', id: chatId, message: `${brainLabel(chat.brain)} could not answer: ${ipcMessage(err)}` })
      }
    },
    [backend, ensureEngine, liveAnswers]
  )

  const steer = useCallback(
    async (text: string, attachments?: string[], opts: SendOptions = {}) => {
      const judged = !opts.judged && liveAnswers(opts.chatId ?? stateRef.current.selectedChatId, text, opts)
      if (judged) {
        if (await judged) return
        opts = { ...opts, judged: true }
      }
      const skills = opts.skills ?? []
      const s = stateRef.current
      const chatId = opts.chatId ?? s.selectedChatId
      const chat = chatId ? s.chats[chatId] : undefined
      if (!chat || !chatId) return
      if (isRemoteChat(chat)) return void (await remoteSay(chat, text, undefined, showToastRef.current))
      if (!chat.running) {
        if (opts.liveDrop) opts.liveDeclined?.()
        else await send(text, attachments, { ...opts, chatId })
        return
      }
      // The reply has been quiet (the silence clock): a slipped-in message is read only at the AI's next request, which
      // never comes while this one hangs. Stop the stuck reply first, then send it as a normal message.
      if (chat.waiting && chat.waiting.on !== 'tool' && !waitingApproval(chat) && !opts.liveDrop) {
        await backend.cancel(chatId).catch(() => undefined)
        const t0 = Date.now()
        while (stateRef.current.chats[chatId]?.running && Date.now() - t0 < 15_000) await new Promise((r) => setTimeout(r, 100))
        await send(text, attachments, { ...opts, chatId })
        return
      }
      const steerId = opts.liveId ?? `steer_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      const quotes = opts.quotes?.length ? opts.quotes.map((q) => trimQuote(q)) : undefined
      // A question is waiting: this message is the user's answer (main denies the card and the brain reads it at once).
      const answers = waitingApproval(chat)
      // The user's words already have their own bubble. The note to drop a job has none.
      if (!opts.liveDrop) dispatch({ type: 'chat/steer-message', id: chatId, steerId, text, ...(opts.liveId ? { liveSpeech: true } : {}), ...(attachments?.length ? { attachments } : {}), ...(quotes ? { quotes } : {}), ...(opts.from ? { from: opts.from } : {}), ...(answers ? { answers: true as const } : {}) })
      const expanded = opts.annotations?.length ? expandAnnotations(text, opts.annotations) : { text, attachments: [] }
      const files = [...(attachments ?? []), ...expanded.attachments]
      const steered = withSkills(withQuotes(expanded.text, quotes), skills)
      let ok = false
      try {
        // What was said on the call since the running turn began rides along.
        const row = chat.timeline.findIndex(i => i.id === opts.liveId)
        const prior = row < 0 ? chat : { ...chat, timeline: chat.timeline.slice(0, row) }
        const { model } = choiceOf(s, prior)
        const recap = opts.voice && !opts.liveDrop ? handoffNote(prior, chatKey(prior, model), resumableSession(prior, model)) : ''
        const prompt = opts.voice ? [recap, voiceNote(opts.voice), steered].filter(Boolean).join('\n\n') : opts.from ? `${friendPromptNote(opts.from.name)}\n\n${steered}` : steered
        ok = await backend.steer({ chatId, steerId, ...(opts.liveId ? { liveId: opts.liveId } : {}), message: { text: prompt, ...(files.length ? { attachments: files } : {}) } })
      } catch {
        ok = false
      }
      // Declined typed messages queue. Live keeps its words in the current call.
      if (!ok) {
        if (!opts.liveDrop) dispatch({ type: 'chat/steer-failed', id: chatId, steerId, extras: queuedExtras(opts) })
        opts.liveDeclined?.()
      }
    },
    [backend, send, liveAnswers]
  )

  const queueRef = useRef<(text: string, attachments?: string[], opts?: SendOptions) => void>(() => undefined)
  const queueMessage = useCallback(
    (text: string, attachments?: string[], opts: SendOptions = {}): void => {
      const judged = !opts.judged && liveAnswers(opts.chatId ?? stateRef.current.selectedChatId, text, opts)
      if (judged) return void judged.then((answered) => { if (!answered) queueRef.current(text, attachments, { ...opts, judged: true }) })
      const s = stateRef.current
      const target = opts.chatId ?? s.selectedChatId
      const chat = target ? s.chats[target] : undefined
      if (isRemoteChat(chat)) return void remoteSay(chat, text, undefined, showToastRef.current)
      if (!chat?.running) {
        void send(text, attachments, opts)
        return
      }
      // A queued message would wait behind the question forever: while one waits, the message answers it.
      if (waitingApproval(chat) && !opts.plan && !opts.goal) {
        void steer(text, attachments, opts)
        return
      }
      const id = `q_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      dispatch({ type: 'queue/add', id: chat.id, item: { id, text, at: Date.now(), ...(attachments?.length ? { attachments } : {}), ...queuedExtras(opts) } })
    },
    [send, steer, liveAnswers]
  )
  queueRef.current = queueMessage

  // Wait for React to apply the whole batch (including any new draft
  // and early computer steps) before the normal send reads this chat.
  useEffect(() => {
    if (!voiceTurns.length) return
    // A refused steer stays in this call only. Never put it in the typed
    // queue, persist it, or let a follow-up answer an approval card.
    const event = voiceTurns[0]!
    const { chatId, id, text, turn, steering, tries = 0 } = event
    const chat = state.chats[chatId]
    const remove = () => setVoiceTurns(list => list.filter(item => item.id !== id))
    if (steering) return
    if (!chat || isArchived(chat) || chat.remote) {
      remove()
      void window.helm.liveVoice?.failed(chatId, id)
      return
    }
    const opts = { chatId, liveId: id, ...(turn?.plan ? { plan: true } : {}) }
    const failed = () => { void window.helm.liveVoice?.failed(chatId, id) }
    if (turn?.drop && !chat.running) {
      // Nothing left to stop. Never start a turn just to say so.
      remove()
      failed()
      return
    }
    if (turn?.followup && chat.running) {
      // An open card, a silent service or a program that takes no message
      // mid-turn. The request keeps its place and gets the next turn.
      if (turn.plan || waitingApproval(chat) || chat.waiting || chat.compacting || tries >= 40) return
      setVoiceTurns(list => list.map(item => item.id === id ? { ...item, steering: true } : item))
      let declined = false
      void steer(text, undefined, { ...opts, voice: turn, liveDrop: turn.drop, liveDeclined: () => { declined = true } }).finally(() => {
        if (!declined) return remove()
        // The turn may still be starting, or have ended just now. Look again
        // shortly: it either takes this request or leaves it a turn of its own.
        setTimeout(() => setVoiceTurns(list => list.map(item => item.id === id ? { ...item, steering: false, tries: tries + 1 } : item)), 300)
      })
      return
    }
    remove()
    if (turn?.followup) dispatch({ type: 'chat/engine-event', event })
    void send(text, undefined, { ...opts, continuation: event })
  }, [voiceTurns, state.chats, send, steer])

  const previewEdit = useCallback(
    async (chat: Chat, userItemId: string): Promise<EditPreview | null> => {
      const plan = planRewind(chat, userItemId)
      if (!plan) return null
      const dir = chatDir(stateRef.current, chat)
      const plans: UndoPlan[] = []
      if (dir && host.undoPlan) {
        for (const turnId of plan.undoTurns) {
          plans.push(await host.undoPlan(dir, chat.id, turnId).catch(() => ({ restore: [], skip: [] })))
        }
      }
      const merged = mergeUndoPlans(plans)
      return { laterTurns: plan.laterTurns, restore: merged.restore, kept: merged.kept }
    },
    [host]
  )

  const editMessage = useCallback(
    async (chatIn: Chat, userItemId: string, text: string) => {
      const chat = stateRef.current.chats[chatIn.id] ?? chatIn
      if (chat.running) return
      const plan = planRewind(chat, userItemId)
      if (!plan) return
      const dir = chatDir(stateRef.current, chat)
      // 1. Put back every later turn's files (newest first), through the save points.
      if (dir && host.undo) {
        for (const turnId of plan.undoTurns) {
          try {
            await host.undo(dir, chat.id, turnId)
          } catch (err) {
            showToast(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Undo failed.')
          }
        }
      }
      // 2. Stop the brain and drop the messages; the next start cuts its session there.
      await backend.clear(chat.id).catch(() => undefined)
      const note = fallbackNote(plan.cut, chat.timeline.slice(0, plan.index), 'edit')
      const rewind: Action = {
        type: 'chat/rewind',
        id: chat.id,
        fromItem: userItemId,
        ...(plan.cut.kind === 'cut' ? { restart: plan.cut.at } : {}),
        ...(note ? { note } : {})
      }
      dispatch(rewind)
      // send() below reads stateRef: make it see the rewound chat now, not after the next render.
      stateRef.current = reducer(stateRef.current, rewind)
      // 3. Carry on from there with the new text.
      const { item } = plan
      await send(text, item.attachments, {
        chatId: chat.id,
        ...(item.plan ? { plan: true } : {}),
        ...(item.annotations?.length ? { annotations: item.annotations } : {}),
        ...(item.quotes?.length ? { quotes: item.quotes } : {}),
        ...(item.intent ? { intent: item.intent } : {}),
        ...(item.goalStart ? { goal: item.goalStart } : {})
      })
    },
    [backend, host, send, showToast]
  )

  const branchFrom = useCallback((chatIn: Chat, endItemId: string): string | null => {
    const s = stateRef.current
    const chat = s.chats[chatIn.id] ?? chatIn
    const picked = branchItems(chat, endItemId)
    if (!picked) return null
    const cut = cutFor(chat.brain, turnMarks(chat), picked.keep, !!chat.sessionId)
    const note = fallbackNote(cut, picked.items, 'branch')
    const base = newChat(chat.projectId, { brain: chat.brain, access: chat.access }, chat.title)
    const branch: Chat = {
      ...base,
      // A prefix, so the sidebar's truncated row still shows it is the branch.
      title: `Branch · ${chat.title.replace(/^Branch · /, '')}`,
      timeline: picked.items,
      branchedFrom: chat.id,
      ...(!searchableChat(chat) ? { chatSearch: false } : {}),
      // A branch from after a /clear opens just as empty of the old messages.
      ...(chat.hiddenThrough ? { hiddenThrough: chat.hiddenThrough } : {}),
      ...(chat.dir ? { dir: chat.dir } : {}),
      ...(chat.copy ? { copy: chat.copy } : {}),
      ...(cut.kind === 'cut' && chat.sessionId ? { sessionId: chat.sessionId, ...(chat.sessionOwner ? { sessionOwner: chat.sessionOwner } : {}), restart: cut.at, epoch: chat.epoch ?? 0 } : { epoch: (chat.epoch ?? 0) + 1 }),
      ...(note ? { pendingNote: note } : {})
    }
    dispatch({ type: 'chat/create', chat: branch })
    if (branch.sessionId) void window.helm?.memory?.act({ kind: 'branch', chat: branch.id, from: chat.id }).catch(() => undefined)
    showToast('Branched into a new chat. The first chat is unchanged.')
    return branch.id
  }, [showToast])

  const approvePlan = useCallback(
    (chat: Chat, planId: string) => {
      dispatch({ type: 'chat/plan-state', id: chat.id, planId, state: 'approved' })
      setPlanMode(chat.id, false)
      void send(PLAN_APPROVED_MESSAGE, undefined, { chatId: chat.id })
    },
    [send]
  )

  const sendQueuedNow = useCallback(
    (chatId: string, itemId: string) => {
      const chat = stateRef.current.chats[chatId]
      const item = chat?.queue?.find((q) => q.id === itemId)
      if (!chat || !item) return
      dispatch({ type: 'queue/remove', id: chatId, itemId })
      const opts = { chatId, ...queuedExtras(item) }
      // A plan or goal message never steers into a running turn: it waits for its own turn.
      if (chat.running && !item.plan && !item.goal) void steer(item.text, item.attachments, opts)
      else if (chat.running) dispatch({ type: 'queue/add', id: chatId, item })
      else void send(item.text, item.attachments, opts)
    },
    [send, steer]
  )

  // Goal mode: the next quiet turn. Same engine path as a normal send, so it follows the chat's access mode.
  const continueGoal = useCallback(
    async (chatId: string) => {
      const chat = stateRef.current.chats[chatId]
      const goal = chat?.goal
      if (!chat || goal?.status !== 'running' || chat.running || isArchived(chat)) return
      // A brain that lost the conversation (brain switch, a fresh restart) hears the goal again.
      const retell = !chat.sessionId || goal.toldEpoch !== (chat.epoch ?? 0)
      const message = goalContinueMessage(goal, goal.turn + 1, retell)
      const recap = recapFor(stateRef.current, chat)
      const subscriptionContext = subscriptionAccountContext(chat, stateRef.current)
      dispatch({ type: 'goal/continue', id: chatId })
      try {
        await ensureEngine(chat)
        const note = stateRef.current.chats[chatId]?.pendingNote
        if (note) dispatch({ type: 'chat/note-sent', id: chatId })
        const prompt = note ? `${note}\n\n${message}` : message
        const text = recap ? `${recap}\n\n${prompt}` : prompt
        const recovery = !isDotChat(chat) ? prepareContextRecovery(chat, choiceOf(stateRef.current, chat).model,
          stateRef.current.settings.general.autoCompactTokens, { text, replacePrefix: text.length - prompt.length, existingNote: subscriptionContext }) : undefined
        await backend.send({ chatId, ...(recovery ? { contextRecovery: recovery } : {}), message: { text, ...(subscriptionContext ? { subscriptionContext } : {}), ...fastOf(stateRef.current.chats[chatId] ?? chat) } })
      } catch (err) {
        dispatch({ type: 'chat/failed', id: chatId, message: `${brainLabel(chat.brain)} could not continue: ${ipcMessage(err)}` })
      }
    },
    [backend, ensureEngine]
  )
  // Auto-compact (lib/auto-compact.ts): right after a turn of this session ends, before a queued message or a
  // goal's next turn goes out (they wait on `compactHold`). Declared before those effects: same pass, same state.
  const turnRuns = useRef(new Map<string, 'turn' | 'compact'>())
  const compactHold = useRef(new Set<string>())
  useEffect(() => {
    const limit = state.settings.general.autoCompactTokens
    for (const c of Object.values(state.chats)) {
      if (c.running) {
        turnRuns.current.set(c.id, c.compacting ? 'compact' : 'turn')
        continue
      }
      const ran = turnRuns.current.get(c.id)
      turnRuns.current.delete(c.id)
      if (ran === 'compact') compactHold.current.delete(c.id)
      // Not after the user's Stop: the user is about to say something.
      if (ran !== 'turn' || c.timeline.at(-1)?.kind === 'stopped') continue
      // A dot: at half its model's window, in the background, nothing shown (dotCompactDue).
      const quiet = dotCompactDue(c, isArchived(c))
      if (c.keyModel && c.keyModel === c.model) continue
      if (!quiet && !autoCompactDue(c, limit, isArchived(c))) continue
      compactHold.current.add(c.id)
      dispatch({ type: 'chat/compact-start', id: c.id, auto: true, ...(quiet ? { quiet: true } : {}) })
      void (async () => {
        try {
          await ensureEngine(c)
          await backend.compact(c.id)
        } catch (err) {
          if (quiet) dispatch({ type: 'chat/compact-quiet-failed', id: c.id })
          else dispatch({ type: 'chat/failed', id: c.id, message: `Could not compact the earlier messages: ${ipcMessage(err)}` })
        }
      })()
    }
  }, [state.chats, state.settings.general.autoCompactTokens, backend, ensureEngine])

  const goalSending = useRef(new Set<string>())
  useEffect(() => {
    for (const c of Object.values(state.chats)) {
      // An archived chat never carries on by itself (docs/HANDOFF-find-archive.md).
      if (c.running || c.goal?.status !== 'running' || isArchived(c)) {
        goalSending.current.delete(c.id)
        continue
      }
      // Messages the user queued go first (they count as turns of the goal); an auto-compact before both.
      if ((c.queue?.length && !c.queuePaused) || goalSending.current.has(c.id) || compactHold.current.has(c.id)) continue
      goalSending.current.add(c.id)
      void continueGoal(c.id)
    }
  }, [state.chats, continueGoal])

  // A goal that ended or needs the user: one notification per outcome (not for the user's own Pause or Stop).
  const goalNotified = useRef<Map<string, string> | null>(null)
  useEffect(() => {
    const seen = (goalNotified.current ??= new Map(Object.values(state.chats).flatMap((c) => (c.goal ? [[c.id, goalNotice(c.goal)?.key ?? '']] : []))))
    const g = state.settings.general
    for (const c of Object.values(state.chats)) {
      if (!c.goal) continue
      const notice = goalNotice(c.goal)
      if ((seen.get(c.id) ?? '') === (notice?.key ?? '')) continue
      seen.set(c.id, notice?.key ?? '')
      if (notice && g.notifications && g.notifyFinished && host.notify) void host.notify({ chatId: c.id, title: c.title, body: notice.body }).catch(() => undefined)
    }
  }, [state.chats, state.settings.general, host])

  // The queue: when a turn ends, the oldest waiting message goes out by itself (not after Stop).
  const autoSending = useRef(new Set<string>())
  useEffect(() => {
    for (const c of Object.values(state.chats)) {
      if (c.running) {
        autoSending.current.delete(c.id)
        continue
      }
      const next = c.queue?.[0]
      if (!next || c.remote || c.queuePaused || isArchived(c) || autoSending.current.has(c.id) || compactHold.current.has(c.id)) continue
      autoSending.current.add(c.id)
      dispatch({ type: 'queue/remove', id: c.id, itemId: next.id })
      void send(next.text, next.attachments, { chatId: c.id, ...queuedExtras(next) })
    }
  }, [state.chats, send])

  // The chat on screen: its brain is up before the user presses Enter, when that is safe (ChatManager.warm decides).
  const onScreen = state.selectedChatId
  const warmChat = useCallback(
    async (chat: Chat, composing?: true) => {
      if (!backend.warm || chat.running || chat.copy || chat.restart || isArchived(chat)) return
      const dir = chatDir(stateRef.current, chat)
      const { model, effort } = choiceOf(stateRef.current, chat)
      const e = chat.engine
      if (!dir || (!composing && e && e.brain === chat.brain && e.access === chat.access && e.model === model && e.effort === effort)) return
      const session = resumableSession(chat, model)
      void backend.warm({ chatId: chat.id, brain: chat.brain, projectDir: dir, access: chat.access, model, ...(chat.keyModel === model ? { keyModel: model } : {}), effort, title: chat.title, composing, ...(session ? { resumeSessionId: session } : {}) }).catch(() => undefined)
    },
    [backend, host]
  )
  useEffect(() => {
    if (!onScreen || !backend.warm) return
    const again = atMostEvery(WARM_POKE_MS, () => {
      const chat = stateRef.current.chats[onScreen]
      if (chat) warmChat(chat)
    })
    const compose = atMostEvery(WARM_POKE_MS, () => {
      const chat = stateRef.current.chats[onScreen]
      if (chat) warmChat(chat, true)
    })
    const input = (e: Event) => { if (e.target instanceof HTMLTextAreaElement) compose() }
    // Not for chats the user only passes through.
    const first = window.setTimeout(again, WARM_AFTER_OPEN_MS)
    window.addEventListener('input', input)
    window.addEventListener('focus', again)
    return () => {
      window.clearTimeout(first)
      window.removeEventListener('input', input)
      window.removeEventListener('focus', again)
    }
  }, [backend, onScreen, warmChat])

  // The New Chat screen: the chat does not exist yet, so its id is reserved here and send() gives it to the chat it creates.
  // Only once the user focuses or types in the message box; sitting on this screen starts nothing.
  const onNewChatScreen = !onScreen && !state.settingsPage && !ui.page && !ui.inbox
  useEffect(() => {
    if (!onNewChatScreen || !backend.warm) return
    const poke = atMostEvery(WARM_POKE_MS, () => {
      const s = stateRef.current
      const projectId = newChatProject(s)
      if (!projectId || wantsCopy(projectId)) return
      const chat = newChat(projectId, s.draft, '', Date.now(), s.settings.models[s.draft.brain])
      draftChatId.current ??= chat.id
      warmChat({ ...chat, id: draftChatId.current }, true)
    })
    const onFocus = (e: Event) => {
      if (e.target instanceof HTMLTextAreaElement) poke()
    }
    window.addEventListener('input', onFocus)
    window.addEventListener('focusin', onFocus)
    return () => {
      window.removeEventListener('input', onFocus)
      window.removeEventListener('focusin', onFocus)
    }
  }, [backend, onNewChatScreen, warmChat])

  const openChat = useCallback(
    (chatId: string, passage?: ChatSource) => {
      const state = stateRef.current
      const opening = state.chats[chatId]
      if (!opening || isArchived(opening)) return
      const dotId = dotIdOfChat(chatId)
      if (dotId) {
        openDotsRoute({ state, dispatch, setUi }, { kind: 'chat', id: dotId, panel: 'activity' })
        return
      }
      dispatch({ type: 'chat/select', id: chatId })
      setUi({ inbox: false, page: null, passage })
    },
    [setUi]
  )

  // The user clicked a notification: open that chat.
  useEffect(() => host.onNotificationClick?.((chatId) => openChat(chatId)), [host, openChat])

  const revisePlan = useCallback((chat: Chat, planId: string) => {
    dispatch({ type: 'chat/plan-state', id: chat.id, planId, state: 'revised' })
    setPlanMode(chat.id, true)
    focusComposer()
  }, [])

  const savePlan = useCallback(
    async (chat: Chat, planId: string) => {
      const item = chat.timeline.find((i) => i.kind === 'plan' && i.id === planId)
      const dir = chatDir(stateRef.current, chat)
      if (!item || item.kind !== 'plan' || !dir || !host.savePlan) {
        showToast('Saving plans is not available here.')
        return
      }
      try {
        const path = await host.savePlan(dir, planHeadline(parsePlan(item.text)) || chat.title, item.text)
        dispatch({ type: 'chat/plan-state', id: chat.id, planId, savedPath: path })
        showToast(`Saved to ${path}`)
      } catch (err) {
        showToast(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Could not save the plan.')
      }
    },
    [host, showToast]
  )

  const cancelStarting = useCallback((id: string) => {
    if (!startsAfterPaint.current.delete(id)) return false
    dispatch({ type: 'chat/engine-event', event: { type: 'turn-done', chatId: id, reason: 'cancelled' } })
    return true
  }, [])

  const stop = useCallback((chatId?: string) => {
    const id = chatId ?? stateRef.current.selectedChatId
    if (id && isRemoteChat(stateRef.current.chats[id])) return void remoteCall('stop', [id], showToastRef.current)
    if (id && stateRef.current.chats[id]?.running && !cancelStarting(id)) void backend.cancel(id)
  }, [backend, cancelStarting])

  const stopGoal = useCallback(
    (chatId: string) => {
      const running = stateRef.current.chats[chatId]?.running
      dispatch({ type: 'goal/stop', id: chatId })
      if (running && !cancelStarting(chatId)) void backend.cancel(chatId)
    },
    [backend, cancelStarting]
  )

  const compact = useCallback(async (chatId?: string) => {
    const id = chatId ?? stateRef.current.selectedChatId
    const chat = id ? stateRef.current.chats[id] : undefined
    if (!chat) return showToast('Start a task first.')
    if (chat.running) return showToast('Wait for the AI to finish (or stop it) first.')
    if (!chat.sessionId) return showToast('Nothing to compress yet: this task has no conversation.')
    dispatch({ type: 'chat/compact-start', id: chat.id })
    try {
      await ensureEngine(chat)
      await backend.compact(chat.id)
    } catch (err) {
      dispatch({ type: 'chat/failed', id: chat.id, message: `Could not compress this chat: ${ipcMessage(err)}` })
    }
  }, [backend, ensureEngine, showToast])

  const clearChat = useCallback((chatId?: string) => {
    const id = chatId ?? stateRef.current.selectedChatId
    const chat = id ? stateRef.current.chats[id] : undefined
    if (!chat) return showToast('Start a task first.')
    if (chat.running) return showToast('Wait for the AI to finish (or stop it) first.')
    // The old brain process goes; the next message starts a new conversation in the same folder.
    void backend.clear(chat.id).catch(() => undefined)
    dispatch({ type: 'chat/clear', id: chat.id })
  }, [backend, showToast])

  const showHelp = useCallback(() => {
    const id = stateRef.current.selectedChatId
    if (id) dispatch({ type: 'chat/help', id })
  }, [])

  const [commands, setCommandsState] = useState<CommandCatalog | null>(null)
  // The skill rows' names follow the Skills page's (lib/skill-names.ts).
  const setCommands = useCallback((c: CommandCatalog | null) => {
    setSkillCatalog(c)
    setCommandsState(c)
  }, [])
  const refreshCommands = useCallback(() => {
    if (!host.listCommands) return
    host
      .listCommands()
      .then(setCommands)
      .catch(() => undefined)
  }, [host])
  useEffect(() => refreshCommands(), [refreshCommands])

  const openLink = useCallback(
    (href: string | undefined) => {
      const chatId = stateRef.current.selectedChatId
      if (!href || !chatId || !host.openInBrowser || !isLocalUrl(href)) return false
      setUi({ panel: 'browser' })
      void host.openInBrowser(chatId, href).catch(() => showToast('The browser could not open that address.'))
      return true
    },
    [host, setUi, showToast]
  )

  const respond = useCallback(
    (chatId: string, requestId: string, allow: boolean) => {
      if (isRemoteChat(stateRef.current.chats[chatId])) return void remoteCall('respond', [chatId, requestId, allow], showToast)
      void backend.respond({ chatId, requestId, allow }).catch(() => showToast('Tinihero could not send your answer. Try again.'))
    },
    [backend, showToast]
  )

  const openAddWorkspace = useCallback(() => setUi({ addWorkspace: {} }), [setUi])

  const openFolder = useCallback((path: string, { stay = false } = {}) => {
    const known = findWorkspace(stateRef.current.projects, path)
    const made = projectFromPath(path)
    const project: Project = known ?? { ...made, icon: { kind: 'folder', color: made.color } }
    if (!known) {
      dispatch({ type: 'project/add', project })
      // The project's own icon, when it has one and he has not given it another meanwhile.
      void host.projectIcon?.(path).then((icon) => {
        const now = stateRef.current.projects.find((p) => p.id === project.id)
        // Not in the state yet = the icon was found before the first draw.
        if (icon && (!now || now.icon === project.icon)) dispatch({ type: 'project/set-icon', id: project.id, icon })
      }).catch(() => undefined)
    }
    if (stay) return
    setUi({ page: null, pageProject: null, inbox: false })
    dispatch({ type: 'task/new', projectId: project.id })
    focusMessageBox()
  }, [dispatch, host, setUi])

  const choosingFolder = useRef(false)
  const chooseFolder = useCallback(async (opts?: { stay?: boolean }) => {
    if (choosingFolder.current) return
    if (!host.openProjectFolder) return showToast('The folder window is not connected yet.')
    choosingFolder.current = true
    try {
      const path = await host.openProjectFolder()
      if (path) openFolder(path, opts)
    } catch {
      showToast('Tinihero could not open the folder window. Drop the folder on the window instead.')
    } finally {
      choosingFolder.current = false
    }
  }, [host, openFolder, showToast])

  const dirOf = useCallback((chat: Chat) => chatDir(stateRef.current, chat), [])

  const review = useCallback((turnId: string) => setUi({ panel: 'changes', changesTurn: turnId }), [setUi])

  const undoTurn = useCallback(
    async (chat: Chat, turnId: string): Promise<UndoResult | null> => {
      const dir = chatDir(stateRef.current, chat)
      if (!dir || !host.undo) {
        showToast('Undo is not available here.')
        return null
      }
      try {
        const r = await host.undo(dir, chat.id, turnId)
        dispatch({ type: 'chat/undone', id: chat.id, turnId, outcome: r })
        return r
      } catch (err) {
        showToast(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Undo failed.')
        return null
      }
    },
    [host, showToast]
  )

  const undoLast = useCallback(async () => {
    const chat = stateRef.current.selectedChatId ? stateRef.current.chats[stateRef.current.selectedChatId] : undefined
    if (!chat) return showToast('Start a task first.')
    if (chat.running) return showToast('Wait for the AI to finish (or stop it) first.')
    const turn = [...chat.timeline].reverse().find((i) => i.kind === 'changes' && i.saved && i.files.length > 0 && !i.undone)
    if (!turn) return showToast('Nothing to undo: no turn changed files yet.')
    const r = await undoTurn(chat, turn.id)
    if (!r) return
    const kept = r.skipped.length ? ` Kept ${r.skipped.length} you changed since.` : ''
    showToast(r.restored.length ? `Put back ${r.restored.length} ${r.restored.length === 1 ? 'file' : 'files'}.${kept}` : `Nothing was put back.${kept}`)
  }, [showToast, undoTurn])

  const attachFiles = useCallback(async () => {
    if (!host.pickFiles) {
      showToast('Attaching files is not connected yet. It comes with the next build step.')
      return []
    }
    return host.pickFiles()
  }, [host, showToast])

  const deleteChat = useCallback(
    (id: string, opts: { withFiles?: boolean } = {}) => {
      const chat = stateRef.current.chats[id]
      const dir = chat ? chatDir(stateRef.current, chat) : undefined
      const folderShared = dir !== undefined && inUseByAnother(stateRef.current, id, dir)
      void backend
        .dispose(id)
        .catch(() => undefined)
        .then(async () => {
          if (dir && host.dropSavePoints) await host.dropSavePoints(dir, id).catch(() => undefined)
          // A no-folder chat: its folder goes when empty (or with its files when the user said so).
          // Another chat still works in it (an old helper worked in its task's folder): it stays.
          if (dir && chat && !chat.projectId && !folderShared && host.removeChatFolder) await host.removeChatFolder(dir, opts.withFiles === true).catch(() => undefined)
          // Its private copy goes too, unless it holds work not brought back or a branched chat still uses it.
          const copyId = chat?.copy?.id
          if (copyId && !Object.values(stateRef.current.chats).some((c) => c.id !== id && c.copy?.id === copyId)) {
            const r = await copiesApi()?.release(copyId).catch(() => null)
            if (r?.kept) showToastRef.current('Its private copy still has work. Find it in Settings > Copies.')
          }
        })
      if (chat?.automation) void host.dismissRun?.(chat.automation.runId).catch(() => undefined)
      clearDraft(id)
      dispatch({ type: 'chat/delete', id })
    },
    [backend, host]
  )

  const restoreChat = useCallback((id: string, opts: { select?: boolean } = {}) => {
    dispatch({ type: 'chat/restore', id, ...(opts.select ? { select: true } : {}) })
  }, [])

  const archiveChat = useCallback(
    (id: string) => {
      const s = stateRef.current
      const chat = s.chats[id]
      if (!chat || isArchived(chat) || !canArchive(chat)) return
      const wasOpen = s.selectedChatId === id
      // The brain closes (no idle process for a hidden chat); the saved session resumes on the next message.
      void backend.clear(id).catch(() => undefined)
      dispatch({ type: 'chat/archive', id, at: Date.now() })
      showToast('Archived', { label: 'Undo', run: () => {
          restoreChat(id, { select: wasOpen })
          showToast('Restored')
        } })
    },
    [backend, restoreChat, showToast]
  )

  const chatHasFiles = useCallback(
    async (id: string): Promise<boolean> => {
      const chat = stateRef.current.chats[id]
      const dir = chat ? chatDir(stateRef.current, chat) : undefined
      if (!dir || !chat || chat.projectId || !host.chatFolder || inUseByAnother(stateRef.current, id, dir)) return false
      const st = await host.chatFolder(dir).catch(() => null)
      return !!st?.managed && st.hasFiles
    },
    [host]
  )

  // Which brains are ready (Claude found + signed in, the user's keys). The shared model list follows it.
  const refreshBrains = useCallback(
    async (force = false) => {
      if (!host.brainSetup) return
      const setup = await host.brainSetup(force).catch(() => null)
      if (!setup) return
      applyBrainSetup(setup)
      setBrains(setup)
    },
    [host]
  )
  useEffect(() => {
    void refreshBrains()
    return host.onBrainsChanged?.((setup) => {
      applyBrainSetup(setup)
      setBrains(setup)
    })
  }, [host, refreshBrains])
  // A brain that is not set up is never the draft's: new tasks start on one that works.
  // Someone who never chose starts on the first thing they connect (before the paint, so no other model flashes by).
  const connections = useRef<string[] | null>(null)
  useLayoutEffect(() => {
    if (!brains) return
    const now = [...new Set(startRows(brains).map((r) => r.source))]
    const before = connections.current
    connections.current = now
    dispatch({ type: 'brains/checked', setup: brains, fresh: before ? now.filter((s) => !before.includes(s)) : [] })
  }, [brains])
  useEffect(() => {
    if (brains) refreshHealth()
  }, [brains])
  // Such a start on an API key says once that it is billed, like a pick does.
  const { startModel, defaultBrain } = state.settings.general
  const startId = startModel === 'auto' && defaultBrain === 'deepseek' ? state.settings.models.deepseek.keyModel : undefined
  useEffect(() => {
    if (startId && brains) explainBilling({ brains, showToast: showToastRef.current }, startId)
  }, [startId])

  // No-folder chats whose old flat folder moved into a day folder: follow it.
  useEffect(() => {
    void host.folderMoves?.().then((moves) => moves.length && dispatch({ type: 'chats/repath', moves })).catch(() => undefined)
  }, [host])

  /** Where the area's size last measured (Infinity until the area has drawn: no room rule yet). */
  const splitArea = useRef<AreaSize>({ w: Infinity, h: Infinity })
  const setSplitArea = useCallback((size: AreaSize) => {
    splitArea.current = size
  }, [])

  const leavePages = useCallback(() => setUi({ inbox: false, page: null }), [setUi])

  const openSplit = useCallback(
    (side: SplitSide, chatId: string | null = null, paneId?: string) => {
      const l = stateRef.current.panes
      // Already on screen: go there.
      const open = chatId ? paneOfChat(l, chatId) : null
      if (open) {
        dispatch({ type: 'split/focus', paneId: open.id })
        leavePages()
        return
      }
      if (paneCount(l) >= MAX_PANES) {
        showToast('Up to 4 chats at once')
        return
      }
      const target = paneId ?? l.focus
      if (!splitFits(l, target, side, splitArea.current)) {
        const across = side === 'left' || side === 'right'
        showToast(paneCount(l) === MAX_PANES - 1 ? 'Not enough room for 4 chats in this window' : across ? shortcut('Not enough width here. ⇧⌘D stacks it below instead') : 'Not enough height here')
        return
      }
      dispatch({ type: 'split/open', side, chatId, paneId: target, area: splitArea.current })
      leavePages()
    },
    [leavePages, showToast]
  )

  const dropChat = useCallback(
    (chatId: string, paneId: string, zone: DropZone) => {
      if (zone !== 'center') return openSplit(zone, chatId, paneId)
      dispatch({ type: 'split/replace', paneId, chatId })
      leavePages()
    },
    [leavePages, openSplit]
  )

  const focusComposerIn = useCallback((paneId: string) => {
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`[data-pane="${CSS.escape(paneId)}"] textarea[aria-label="Message"]`)?.focus({ preventScroll: true }))
  }, [])

  const closeCurrentPane = useCallback(
    (paneId?: string) => {
      const l = stateRef.current.panes
      const next = closePaneOf(l, paneId ?? l.focus)
      if (next === l) return
      dispatch({ type: 'split/close', ...(paneId ? { paneId } : {}) })
      focusComposerIn(next.focus)
    },
    [focusComposerIn]
  )

  const moveFocus = useCallback(
    (move: FocusMove) => {
      const next = moveFocusOf(stateRef.current.panes, move)
      if (next === stateRef.current.panes) return
      dispatch({ type: 'split/move-focus', move })
      focusComposerIn(next.focus)
    },
    [focusComposerIn]
  )

  // The screens' changes to a dot chat on the user's dots computer happen there (the next mirror brings them back).
  const dispatchOut = useCallback((a: Action) => {
    if ('id' in a && isRemoteChat(stateRef.current.chats[a.id ?? ''])) {
      if (a.type === 'chat/mark-done') void remoteCall('markDone', [a.id])
      if (a.type === 'chat/dot-setup-answer') void remoteCall('setupAnswer', [a.id, a.itemId, a.index, a.answer, a.sent])
      if (a.type === 'chat/mark-unread') void remoteCall('chatMenu', [dotIdOfChat(a.id), { kind: 'unread', unread: true }], showToastRef.current)
      if (a.type === 'chat/dot-react') {
        // The runner's confirmed reaction comes back on the mirror.
        void remoteCall('chatMenu', [dotIdOfChat(a.id), { kind: 'react', item: a.item, emoji: a.emoji }], showToastRef.current).then((why) => {
          if (typeof why === 'string') showToastRef.current(why)
        })
        return
      }
    }
    dispatch(a)
  }, [])

  const selectedChat = state.selectedChatId ? (state.chats[state.selectedChatId] ?? null) : null
  const activeProject = state.projects.find((p) => p.id === state.activeProjectId) ?? null

  const value = useMemo<Controller>(
    () => ({
      state,
      dispatch: dispatchOut,
      ui,
      setUi,
      health,
      refreshHealth,
      reserveDraft,
      createLiveChat,
      warmLiveChat,
      selectedChat,
      activeProject,
      send,
      queueMessage,
      steer,
      sendQueuedNow,
      openChat,
      previewEdit,
      editMessage,
      branchFrom,
      approvePlan,
      revisePlan,
      savePlan,
      stop,
      stopGoal,
      compact,
      clearChat,
      undoLast,
      showHelp,
      commands,
      refreshCommands,
      respond,
      openLink,
      openAddWorkspace,
      chooseFolder,
      openFolder,
      host,
      dirOf,
      review,
      undoTurn,
      attachFiles,
      deleteChat,
      chatHasFiles,
      archiveChat,
      restoreChat,
      brains,
      refreshBrains,
      toast,
      toastAction,
      showToast,
      flags: props.flags ?? NO_FLAGS,
      openSplit,
      dropChat,
      closeCurrentPane,
      moveFocus,
      setSplitArea
    }),
    [openSplit, dropChat, closeCurrentPane, moveFocus, setSplitArea, state, ui, setUi, health, refreshHealth, reserveDraft, createLiveChat, warmLiveChat, selectedChat, activeProject, send, queueMessage, steer, sendQueuedNow, openChat, previewEdit, editMessage, branchFrom, approvePlan, revisePlan, savePlan, stop, stopGoal, compact, clearChat, undoLast, showHelp, commands, refreshCommands, respond, openLink, openAddWorkspace, chooseFolder, openFolder, host, dirOf, review, undoTurn, attachFiles, deleteChat, chatHasFiles, archiveChat, restoreChat, brains, refreshBrains, toast, toastAction, showToast, props.flags]
  )

  return <Ctx.Provider value={value}>{props.children}</Ctx.Provider>
}

/**
 * The controller as one pane sees it: its own chat is "the open chat", and the value only
 * changes when something this pane shows changed. Another pane streaming never re-renders
 * this one (React skips every consumer when a context value stays the same object).
 * `state.chats` can lag for chats this pane does not show; actions always use the live state.
 */
export function PaneControllerScope({ base, chat, children }: { base: Controller; chat: Chat | null; children: ReactNode }) {
  const { state } = base
  const value = useMemo<Controller>(
    () => ({ ...base, selectedChat: chat, state: { ...state, selectedChatId: chat?.id ?? null } }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chat, state.settings, state.projects, state.draft, state.activeProjectId, state.settingsPage, state.panes, base.ui, base.health, base.commands, base.brains, base.toast, base.flags]
  )
  return <PaneCtx.Provider value={value}>{children}</PaneCtx.Provider>
}

/**
 * The silent notification for an engine event, or null. Finished turns and
 * approval requests only; a Stop the user pressed themselves never notifies.
 */
export function notificationFor(state: AppState, event: import('@shared/engine').EngineEvent, changes: Map<string, number>, now = Date.now()): NotifyRequest | null {
  const chat = state.chats[event.chatId]
  if (!chat) return null
  // Automation runs: main notifies (also when the window is closed), per the automation's own switches.
  if (chat.automation) return null
  if (event.type === 'approval-request') {
    return { chatId: chat.id, title: chat.title, body: `Needs your OK: ${event.title}` }
  }
  // The silence clock cut a quiet request: news, so the user does not find out 40 minutes later (once per turn).
  if (event.type === 'waiting' && event.wait?.restarted && !chat.waiting?.restarted && event.wait.on !== 'tool') {
    const who = chat.brain === 'claude' ? 'Claude' : 'The AI service'
    return { chatId: chat.id, title: chat.title, body: `${who} went quiet for ${quietFor(now - event.wait.since)}. Tinihero asked it again.` }
  }
  if (event.type !== 'turn-done' || event.reason === 'cancelled') return null
  // A goal's turns are quiet: only how it ends is news (the goalNotice effect above).
  if (chat.goal?.status === 'running') return null
  // A compress is not a turn: "Worked for" would count from the last message. Its divider says it; a failure still notifies.
  if (chat.compacting && event.reason === 'complete') return null
  if (event.reason === 'error' && chat.waiting?.restarted && chat.waiting.on !== 'tool') {
    return { chatId: chat.id, title: chat.title, body: `Stopped: no answer from the AI service for ${quietFor(now - chat.waiting.since)}. Try again in a few minutes.` }
  }
  if (event.reason === 'error') return { chatId: chat.id, title: chat.title, body: 'Stopped with a problem. Open it to see what happened.' }
  const started = lastTurnStart(chat)?.at
  const parts = ['Done']
  if (started !== undefined && now >= started) parts.push(`Worked for ${formatDuration(now - started)}`)
  const files = changes.get(chat.id) ?? 0
  if (files > 0) parts.push(`${files} ${files === 1 ? 'file' : 'files'} changed`)
  return { chatId: chat.id, title: chat.title, body: parts.join(' · ') }
}
