import type { AccountProvider } from '@shared/subscription-accounts'
import { withoutHelpers, type OldHelper } from '../lib/old-helpers'
import { applyOrder, cleanOrder } from '../lib/recent-order'
/**
 * App state: projects, chats, which chat is open, back/forward history.
 * A plain reducer so it is easy to test and reason about.
 */
import { DOT_CHAT_PREFIX, dotChatId, dotIdOfChat, type DotView, type DotSource } from '@shared/dots'
import { applyMirrorOps, type MirrorOp } from '@shared/dots-link'
import type { DotReaction } from '@shared/dot-menu'
import { DEFAULT_ACCESS, type AccessMode, type BrainId, type CutPoint, type EngineEvent } from '@shared/engine'
import { BRAIN_READY, EFFORT_LEVELS, carriedEffort, nearestEffort, normalizeChoice, parseEffort, readyBrain, type ModelChoice } from '@shared/models'
import { needsOwnPick, type BrainSetup } from '@shared/providers'
import { modelConnected, startRows, type StartModel } from '@shared/start-model'
import { DOTS_ENABLED } from '@shared/edition'
import { DEFAULT_SETTINGS, normalizeSettings, type DesktopMode, type HelmSettings } from '@shared/settings'
import type { ProjectIcon } from '@shared/project-icon'
import { hideGiven } from '../lib/private-words'
import { applyEvent, repairLocalTimelineIds, titleFromText, waitingApproval } from '../lib/timeline'
import { NEW_CHAT_TITLE, TITLE_TURNS, titleJob } from '../lib/chat-title'
import { capChanges, savedChat } from '../lib/saved-chat'
import { cleanDotUser, migrateDotCalls } from '../lib/dot-messages'
import { dotCallWireText, updateCall, type CallCheckpoint } from '@shared/dot-call'
import { EMPTY_HISTORY, forget, go, visit, current, type NavHistory } from '../lib/history'
import type { ChatCopyRef } from '@shared/copies'
import type { Chat, Project, SidebarGroup, PlanState, QueuedMessage, TimelineItem, UndoOutcome } from '../types'
import type { Annotation } from '@shared/annotate'
import type { AdoptRun } from '@shared/automations'
import type { ComposerIntent } from '../lib/intent'
import type { AddedSource, ChatMonitor, Recap } from '../features/monitor/types'
import type { MessageAuthor } from '@shared/together-chats'
import type { StatePatch } from '@shared/ipc'
import { LONG_DOT_TIMELINE, packDotChat, type SavedDotChat } from '@shared/saved-timeline'
import { chatKey, switchSession } from '../lib/handoff'
import {
  closePane,
  equalise,
  focusedPane,
  leaves,
  MAX_PANES,
  moveFocus,
  paneCount,
  paneOfChat,
  resizeSplit,
  restoreLayout,
  serializeLayout,
  setFocus,
  setPaneChat,
  singlePane,
  splitPane,
  stackPane,
  type AreaSize,
  type FocusMove,
  type PaneLayout,
  type SplitSide
} from '../lib/split-layout'
import { goalActive, GOAL_CONTINUE_TEXT, goalElapsed, goalHold, GOAL_OVER_NOTE, goalEdit, goalKeepGoing, goalPause, goalResume, goalStop, goalStatusLine, startGoal, type Goal } from '@shared/goal'

export interface Draft {
  brain: BrainId
  access: AccessMode
  /** ChatGPT's Fast switch on the new-task screen: the chat it starts keeps it. */
  fast?: boolean
}

export interface AppState {
  /** Save a change to the set of searchable chats without waiting for streaming to stop. */
  searchRevision?: number
  projects: Project[]
  chats: Record<string, Chat>
  /** null = the "new task" home screen. In split view: always the focused pane's chat. */
  selectedChatId: string | null
  /** Split view: which chats are side by side (one pane = the normal single view). */
  panes: PaneLayout
  /** The project a new task starts in (null = no folder: Helm makes one). */
  activeProjectId: string | null
  draft: Draft
  /**
   * The user's settings (main owns the file; the controller saves every change).
   * `settings.models` = the user's last model + effort per brain: the default for new
   * chats (and when a chat switches brain).
   */
  settings: HelmSettings
  /** The Settings area is open (null = closed). Not saved between launches. */
  settingsPage: SettingsPage | null
  subscriptionAdd?: AccountProvider
  history: NavHistory
  /** The Code sidebar's projects (name + colour, chats listed under them; types.ts SidebarGroup). */
  groups: SidebarGroup[]
  /** The sections sidebar's Pinned section is folded (it folds like a project). */
  pinnedCollapsed: boolean
  /** The user's own order of Recent tasks: chat ids, top first (lib/recent-order.ts). Empty = newest first, as ever. */
  recentOrder: string[]
}

export type SettingsPage =
  | 'logins'
  | 'my-details'
  | 'profile'
  | 'general'
  | 'needs-you'
  | 'copies'
  | 'subscriptions'
  | 'instructions'
  | 'commands'
  | 'browser'
  | 'computer'
  | 'connectors'
  | 'dictation'
  | 'task-monitor'
  | 'appearance'
  | 'island'
  | 'shortcuts'
  | 'together'
  | 'dots'
  | 'phone'
  | 'about'

export const INITIAL_STATE: AppState = {
  projects: [],
  chats: {},
  groups: [],
  pinnedCollapsed: false,
  recentOrder: [],
  selectedChatId: null,
  panes: singlePane(null, 'pane-1'),
  activeProjectId: null,
  draft: { brain: DEFAULT_SETTINGS.general.defaultBrain, access: DEFAULT_ACCESS },
  settings: DEFAULT_SETTINGS,
  settingsPage: null,
  history: EMPTY_HISTORY
}

/** The model + effort a chat runs with (old chats without one: the user's last choice for that brain). */
export function choiceOf(state: Pick<AppState, 'settings'>, chat: { brain: BrainId; model?: string; effort?: string; keyModel?: string }): ModelChoice {
  return normalizeChoice(chat.brain, chat.model ? { model: chat.model, keyModel: chat.keyModel, ...(chat.effort ? { effort: chat.effort } : {}) } : state.settings.models[chat.brain])
}

/** Set one brain's remembered model + effort. */
function withModels(state: AppState, brain: BrainId, choice: ModelChoice): AppState {
  return { ...state, settings: { ...state.settings, models: { ...state.settings.models, [brain]: choice } } }
}

function withStart(state: AppState, defaultBrain: BrainId, startModel: StartModel): AppState {
  const g = state.settings.general
  return g.defaultBrain === defaultBrain && g.startModel === startModel ? state
    : { ...state, settings: { ...state.settings, general: { ...g, defaultBrain, startModel } } }
}

/**
 * The settings the window starts with. Before 25.12.2026 every launch went back to a brain from Settings; now it is the
 * one the message box showed last. Such a profile takes that over once, from the draft saved with its chats.
 */
export function lastPick(settings: HelmSettings, draft: Draft): HelmSettings {
  const g = settings.general
  if (g.boxPick) return settings
  // No draft saved, or nothing was ever connected (then no model was shown): the stored one stays.
  const moved = draft !== INITIAL_STATE.draft && g.startModel !== 'none' && draft.brain in settings.models && draft.brain !== g.defaultBrain
  return { ...settings, general: { ...g, boxPick: true, ...(moved ? { defaultBrain: draft.brain, startModel: 'picked' as const } : {}) } }
}

/** Someone who never chose starts on what they connected; a start that works or was picked stays (@shared/start-model). */
function startOnConnected(state: AppState, setup: BrainSetup, fresh: readonly string[]): AppState {
  const { general, models, profile } = state.settings
  if (!profile.onboarded || general.startModel === 'picked') return state
  const start = general.defaultBrain
  if (!general.startModel) {
    // A profile from before this: anything he changed, used, or that works is his and stays as it is.
    const untouched = start === DEFAULT_SETTINGS.general.defaultBrain &&
      (Object.keys(models) as BrainId[]).every((b) => models[b].model === DEFAULT_SETTINGS.models[b].model && !models[b].keyModel)
    const works = BRAIN_READY[readyBrain(start)] || Object.values(state.chats).some((c) => c.brain === start && c.sessionId)
    if (!untouched || works) return withStart(state, start, 'picked')
  }
  const known = general.startModel ?? 'none'
  if (modelConnected(setup, start, models[start].model)) return withStart(state, start, 'auto')
  // After a start that worked, only something new counts: a login that is away for a moment moves nothing.
  const to = startRows(setup).find((r) => known === 'none' || fresh.includes(r.source))?.row
  if (!to) return withStart(state, start, known)
  const choice = normalizeChoice(to.brain, { model: to.model.id, keyModel: needsOwnPick(setup, to.model.id) ? to.model.id : undefined, effort: carriedEffort(to.brain, models[to.brain], to.model.id, general.effort) })
  const draftWorks = modelConnected(setup, state.draft.brain, models[state.draft.brain].model)
  const next = withStart(withModels(state, to.brain, choice), to.brain, 'auto')
  return draftWorks ? next : { ...next, draft: { ...next.draft, brain: to.brain } }
}

/** A model whose levels are known only now takes General's effort (an empty one was never picked). */
function withLevels(state: AppState): AppState {
  const base = state.settings.general.effort
  if (!base) return state
  return (Object.keys(state.settings.models) as BrainId[]).reduce((s, b) => {
    const choice = s.settings.models[b]
    const effort = choice.effort ? '' : nearestEffort(b, base, choice.model)
    return effort ? withModels(s, b, { ...choice, effort }) : s
  }, state)
}

interface UserMessageAction {
  type: 'chat/user-message'
  id: string
  text: string
  attachments?: string[]
  skills?: string[]
  at?: number
  plan?: boolean
  annotations?: Annotation[]
  quotes?: string[]
  intent?: ComposerIntent
  /** This message starts a goal with this turn limit. */
  goal?: { limit: number }
  /** Work together: a friend typed it. */
  from?: MessageAuthor
  /** A dot's turn the user did not type (a schedule, a watcher, the user's setup answers): a divider with these words.
* */
  trigger?: string
  /** Who started that turn (another dot, a group). */
  dotSource?: DotSource
}

export type Action =
  | { type: 'project/add'; project: Project }
  | { type: 'project/toggle'; id: string }
  /** New task home. projectId given = start there; omitted = keep the current choice. */
  | { type: 'task/new'; projectId?: string | null }
  | { type: 'chat/set-dir'; id: string; dir: string }
  /** Own copy: the chat's private worktree exists now. */
  | { type: 'chat/set-copy'; id: string; copy: ChatCopyRef }
  /** No-folder chats' old flat folders moved into day folders (main): point the chats at the new paths. */
  | { type: 'chats/repath'; moves: { from: string; to: string }[] }
  | { type: 'chat/undone'; id: string; turnId: string; outcome: UndoOutcome }
  | { type: 'chat/note-sent'; id: string }
  /** A friend's changes arrived: one quiet line in each chat that touched those files. */
  | { type: 'chat/together-note'; ids: string[]; text: string; noteId: string }
  /** The user created the automation an AI proposal card suggested: the card says Created. */
  | { type: 'chat/automation-created'; id: string; itemId: string; automationId: string }
  /** The user saved the instructions an AI card suggested: the card says Saved. */
  | { type: 'chat/instructions-saved'; id: string; itemId: string; at: number }
  /** A dot's setup card answered (index -> 'yes' | 'no' | the option the user picked); `sent` = told the dot. */
  | { type: 'chat/dot-setup-answer'; id: string; itemId: string; index?: number; answer?: string; sent?: boolean }
  /** The user pressed Undo on a dot-made card (the dot or group change was put back). */
  | { type: 'chat/dot-made-undone'; id: string; itemId: string }
  /** `quiet`: add it without opening it (a dot's chat lives on the Dots page). */
  | { type: 'chat/create'; chat: Chat; quiet?: boolean }
  | { type: 'chat/first-message'; chat: Chat; message: UserMessageAction; quiet: boolean }
  | { type: 'chat/dot-call'; id: string; device: string; checkpoint: CallCheckpoint; at: number; create?: Chat }
  /** An automation run became a task (built from its events; never switches the screen to it). */
  | { type: 'chat/adopt'; adopt: AdoptRun }
  | { type: 'chat/select'; id: string }
  | { type: 'nav'; delta: -1 | 1 }
  | { type: 'chat/rename'; id: string; title: string }
  | { type: 'chat/title-result'; id: string; key: string; turn: number; title?: string | undefined }
  | { type: 'chat/delete'; id: string }
  /** A dot chat on the user's dots computer, as it is there now (features/dots/remote.ts); `chat: null` = gone. */
  | { type: 'chat/mirror'; id: string; chat: Chat | null }
  | { type: 'chat/mirror-patch'; id: string; head: Omit<Chat, 'timeline'>; ops: MirrorOp[] }
  /** Hide it and keep everything. A running chat cannot be archived. */
  | { type: 'chat/archive'; id: string; at: number }
  /** Back in the sidebar exactly as it was. `select` = open it too (Undo on the chat the user was in). */
  | { type: 'chat/restore'; id: string; select?: boolean }
  /** Pin to the top of its list (Recent tasks / its workspace), or unpin. */
  | { type: 'chat/search'; id: string; enabled: boolean }
  | { type: 'chat/pin'; id: string; pinned: boolean }
  /** ChatGPT's Fast switch (id undefined = the new-task draft). */
  | { type: 'chat/set-fast'; id?: string; fast: boolean }
  /** "Mark as unread": bold again and back in Needs you. */
  | { type: 'chat/mark-unread'; id: string }
  | { type: 'chat/dot-react'; id: string; item: string; emoji: DotReaction | null }
  | UserMessageAction
  /** A goal's quiet next turn: a divider instead of the user's bubble. */
  | { type: 'goal/continue'; id: string; at?: number }
  /** Pause: at once between turns; mid-turn the running turn finishes first. */
  | { type: 'goal/pause'; id: string; at?: number }
  /** Cancels a Pause that is waiting for the turn to finish. */
  | { type: 'goal/keep-going'; id: string }
  /** Resume a paused goal, with `add` more turns if it used them all up. */
  | { type: 'goal/resume'; id: string; add?: number; at?: number }
  /** Edit the goal's words: applies from the next turn. */
  | { type: 'goal/edit'; id: string; text: string }
  | { type: 'goal/stop'; id: string; at?: number }
  /**
   * Edit and resend: drop the timeline from item `fromItem` on. `restart` = cut the
   * brain's session there on the next start; otherwise start fresh (new epoch), with
   * `note` (a short summary of the kept history) told with the next message.
   */
  | { type: 'chat/rewind'; id: string; fromItem: string; restart?: CutPoint; note?: string }
  /** The engine was started with the chat's `restart` cut: forget it. */
  | { type: 'chat/restarted'; id: string }
  | { type: 'chat/plan-state'; id: string; planId: string; state?: PlanState; savedPath?: string }
  | { type: 'chat/set-brain'; id: string | null; brain: BrainId }
  | { type: 'chat/set-access'; id: string | null; access: AccessMode }
  /** What is connected was checked. `fresh` = the connections (StartRow.source) that were not there at the check before. */
  | { type: 'brains/checked'; setup: BrainSetup; fresh: readonly string[] }
  /** Pick a model (for a brain; picking another brain's model switches brain too). id null = the new-task draft. */
  /** The set-up chat (components/onboarding): ready-made lines, and the AI that answers from now on. */
  | { type: 'chat/ready-made'; id: string; items: TimelineItem[]; ai?: { brain: BrainId; choice: ModelChoice } }
  | { type: 'chat/set-model'; id: string | null; brain: BrainId; model: string; billKey?: boolean; /** Its own effort (a Dot's pick); else the chat's carries over. */ effort?: string }
  | { type: 'chat/set-effort'; id: string | null; effort: string }
  /** /clear: a fresh conversation in the same chat (the brain forgets, the goal ends, the screen empties; the old items stay saved). */
  | { type: 'chat/clear'; id: string }
  /** "Show" on the line a /clear leaves: the hidden items come back above its divider. */
  | { type: 'chat/show-cleared'; id: string }
  | { type: 'chat/compact-start'; id: string; auto?: boolean; quiet?: boolean }
  /** A dot's quiet compact could not run: back to rest, nothing shown (the next turn tries again). */
  | { type: 'chat/compact-quiet-failed'; id: string }
  | { type: 'chat/help'; id: string }
  | { type: 'settings/open'; page: SettingsPage | null; subscriptionAdd?: AccountProvider }
  | { type: 'desktop-mode/open'; mode: DesktopMode }
  | { type: 'settings/set'; settings: HelmSettings }
  /** Settings > General > Effort: for every model, in new chats. */
  | { type: 'settings/effort'; effort: string }
  | { type: 'settings/buddy'; name: HelmSettings['appearance']['buddyPicture'] }
  | { type: 'project/set-icon'; id: string; icon: ProjectIcon | null }
  | { type: 'project/rename'; id: string; name: string }
  /** Remove from Helm (never the user's files): its chats keep their folder and move to Recent tasks. */
  | { type: 'project/remove'; id: string }
  | { type: 'group/add'; group: SidebarGroup }
  | { type: 'group/rename'; id: string; name: string }
  | { type: 'group/set-color'; id: string; color: string }
  | { type: 'group/toggle'; id: string }
  | { type: 'pinned/toggle' }
  /** The user dragged a chat to a new place in Recent tasks: the whole list as it now stands. Only ids, no chat
* changes. */
  | { type: 'recent/order'; order: string[] }
  | { type: 'group/remove'; id: string }
  /** Where a chat is listed: a sidebar project, or null (its folder's section, or Chats). Never where it runs. */
  | { type: 'chat/move-group'; id: string; groupId: string | null }
  | { type: 'chat/engine-started'; id: string; brain: BrainId; access: AccessMode; model?: string; effort?: string }
  | { type: 'chat/engine-event'; event: EngineEvent }
  | { type: 'chat/failed'; id: string; message: string }
  /** Tell the brain something with its next message. */
  | { type: 'chat/add-note'; id: string; note: string }
  /** ⌘Enter while it works: the message shows at once, marked "not read yet". */
  | { type: 'chat/steer-message'; liveSpeech?: boolean; id: string; steerId: string; text: string; attachments?: string[]; quotes?: string[]; at?: number; from?: MessageAuthor; answers?: true }
  /** The brain could not take the steer (the turn just ended): it goes to the queue instead. */
  | { type: 'chat/steer-failed'; id: string; steerId: string; extras?: Omit<QueuedMessage, 'id' | 'text' | 'at' | 'attachments'> }
  | { type: 'queue/add'; id: string; item: QueuedMessage }
  /** Typed on a Live call and answered by Live itself. `text` is already hidden if it was a password. */
  | { type: 'chat/live-typed'; id: string; text: string; at?: number }
  | { type: 'queue/remove'; id: string; itemId: string }
  /** Needs you: "Mark done" (read, nothing left to do). */
  | { type: 'chat/mark-done'; id: string }
  /** Task monitor: open or close the panel on this chat (remembered per chat). */
  | { type: 'monitor/open'; id: string; open: boolean }
  /** Task monitor: Helm opened it by itself for this one job. */
  | { type: 'monitor/open-for-job'; id: string; job: string }
  /** Task monitor: the "where we left off" recap was made (cached on the chat). */
  | { type: 'monitor/recap'; id: string; recap: Recap }
  /** Task monitor "+": a source for this task (the brain hears about it with the next message). */
  | { type: 'monitor/add-source'; id: string; source: AddedSource }
  | { type: 'monitor/remove-source'; id: string; sourceId: string }
  /** Split a pane (default: the focused one) with a chat or, chatId null, a New Task. */
  | { type: 'split/open'; side: SplitSide; chatId: string | null; paneId?: string; area?: AreaSize }
  /** A chat dragged onto a pane's middle: it replaces what the pane shows. */
  | { type: 'split/replace'; paneId: string; chatId: string }
  | { type: 'split/focus'; paneId: string }
  | { type: 'split/move-focus'; move: FocusMove }
  /** Close a pane (default: the focused one). The chat stays in the sidebar. */
  | { type: 'split/close'; paneId?: string }
  | { type: 'split/resize'; splitId: string; ratio: number; area: AreaSize }
  | { type: 'split/equalise'; splitId: string }
  | { type: 'split/stack'; paneId: string }

let seq = 0
const uid = (p: string) => `${p}_${Date.now().toString(36)}${(++seq).toString(36)}`

export function newChat(projectId: string | null, draft: Draft, text: string, at = Date.now(), choice?: ModelChoice): Chat {
  const c = normalizeChoice(draft.brain, choice)
  return {
    id: uid('chat'),
    projectId,
    title: titleFromText(text),
    brain: draft.brain,
    access: draft.access,
    ...c,
    ...(draft.fast ? { fast: true } : {}),
    timeline: [],
    running: false,
    needsYou: false,
    createdAt: at,
    updatedAt: at
  }
}

export function newConversation(projectId: string | null, draft: Draft, choice?: ModelChoice): Chat {
  return { ...newChat(projectId, draft, NEW_CHAT_TITLE, Date.now(), choice), titleProgress: 0 }
}

export function newDotChat(v: DotView): Chat {
  const chat = newChat(null, { brain: v.brain, access: 'full' }, v.name, Date.now(), v.model ? { model: v.model, effort: v.effort } : undefined)
  return { ...chat, id: dotChatId(v.id), title: v.name, dir: v.dir }
}

function patchChat(state: AppState, id: string, fn: (c: Chat) => Chat): AppState {
  const chat = state.chats[id]
  if (!chat) return state
  const next = fn(chat)
  return next === chat ? state : { ...state, chats: { ...state.chats, [id]: next } }
}

function codeSettings(settings: HelmSettings): HelmSettings {
  const appearance = settings.appearance
  return appearance.layout === 'codex' && appearance.desktopMode === 'dots'
    ? { ...settings, appearance: { ...appearance, desktopMode: 'code' } }
    : settings
}

/** An answer that waited on the user was looked at: off the Needs you list, into today's handled ones. */
const seen = (c: Chat): Chat => (c.needsYou ? { ...c, needsYou: false, handledAt: Date.now() } : c)

function select(state: AppState, id: string, history: NavHistory): AppState {
  const chat = state.chats[id]
  if (!chat) return state
  return patchChat(
    { ...state, selectedChatId: id, activeProjectId: chat.projectId, history, settingsPage: null, settings: isDotChat(chat) ? state.settings : codeSettings(state.settings) },
    id,
    seen
  )
}

/** Chats leaving the app (deleted, archived): their panes go too. The last pane stays, as a New Task. */
function withoutPanesOf(panes: PaneLayout, gone: Set<string>): PaneLayout {
  let next = panes
  for (const p of leaves(panes.root)) {
    if (p.chatId && gone.has(p.chatId)) next = next.root.kind === 'pane' ? setPaneChat(next, p.id, null) : closePane(next, p.id)
  }
  return next
}

/** After a change of which pane is focused: the app's "open chat" follows it. */
function followFocus(state: AppState, panes: PaneLayout, visited = false): AppState {
  const chatId = focusedPane(panes).chatId
  const base = { ...state, panes, settingsPage: null, selectedChatId: chatId }
  if (!chatId) return base
  const chat = state.chats[chatId]
  if (!chat) return base
  const opened = { ...base, activeProjectId: chat.projectId, history: visited ? visit(state.history, chatId) : state.history }
  return patchChat(opened, chatId, seen)
}

/**
 * The one link between the old "selected chat" and the panes: whatever opened a chat
 * (sidebar, a notification, Back, a new task) lands in the focused pane; a chat already
 * open in another pane just takes the focus there.
 */
export function reconcilePanes(state: AppState): AppState {
  const focused = focusedPane(state.panes)
  if (focused.chatId === state.selectedChatId) return state
  const existing = state.selectedChatId ? paneOfChat(state.panes, state.selectedChatId) : null
  if (existing) return { ...state, panes: setFocus(state.panes, existing.id) }
  return { ...state, panes: setPaneChat(state.panes, focused.id, state.selectedChatId) }
}

export function reducer(state: AppState, action: Action): AppState {
  const next = applyAction(state, action)
  if (next === state) return state
  switch (action.type) {
    case 'chat/search':
    case 'chat/first-message':
    case 'chat/create':
    case 'chat/delete':
    case 'chat/archive':
    case 'chat/clear':
    case 'chat/rewind':
      return reconcilePanes({ ...next, searchRevision: (state.searchRevision ?? 0) + 1 })
    default: return reconcilePanes(next)
  }
}

function applyAction(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'project/add': {
      const existing = state.projects.find((p) => p.path === action.project.path)
      if (existing) return { ...state, activeProjectId: existing.id, selectedChatId: null }
      return {
        ...state,
        projects: [...state.projects, action.project],
        activeProjectId: action.project.id,
        selectedChatId: null
      }
    }
    case 'project/toggle':
      return {
        ...state,
        projects: state.projects.map((p) => (p.id === action.id ? { ...p, collapsed: !p.collapsed } : p))
      }
    case 'task/new': {
      const projectId = action.projectId !== undefined ? action.projectId : state.activeProjectId
      return {
        ...state,
        selectedChatId: null,
        settingsPage: null,
        settings: codeSettings(state.settings),
        activeProjectId: projectId,
        projects: state.projects.map((p) => (p.id === projectId && p.collapsed ? { ...p, collapsed: false } : p))
      }
    }
    case 'chat/create': {
      const withChat = { ...state, chats: { ...state.chats, [action.chat.id]: action.chat } }
      if (action.quiet) return withChat
      return select(withChat, action.chat.id, visit(state.history, action.chat.id))
    }
    case 'chat/first-message':
      return applyAction(applyAction(state, { type: 'chat/create', chat: action.chat, quiet: action.quiet }), action.message)
    case 'chat/dot-call': {
      const chat = state.chats[action.id] ?? action.create
      if (!chat || chat.remote || !isDotChat(chat)) return state
      const calls = chat.calls ?? []
      const previous = calls.find((call) => call.call === action.checkpoint.call)
      const anchor = chat.timeline.findLast((item) => item.kind === 'user' || item.kind === 'text')?.id
      const updated = updateCall(previous, action.checkpoint, action.device, action.at, anchor)
      if (!updated || updated === previous) return state
      const next = previous ? calls.map((call) => call === previous ? updated : call) : [...calls, updated]
      return { ...state, chats: { ...state.chats, [chat.id]: { ...chat, calls: next } } }
    }
    case 'chat/adopt': {
      const chat = adoptedChat(action.adopt)
      // Already here (a second hello): keep what the live events built.
      if (state.chats[chat.id]) return state
      return { ...state, chats: { ...state.chats, [chat.id]: chat } }
    }
    case 'chat/select':
      return select(state, action.id, visit(state.history, action.id))
    case 'nav': {
      const history = go(state.history, action.delta)
      const id = current(history)
      return id && history !== state.history ? select(state, id, history) : state
    }
    case 'chat/rename': {
      const title = action.title.trim()
      return title ? patchChat(state, action.id, ({ titleProgress: _auto, ...c }) => ({ ...c, title })) : state
    }
    case 'chat/title-result':
      return patchChat(state, action.id, (c) => {
        const job = titleJob(c)
        if (job?.key !== action.key || job.turn !== action.turn) return c
        const title = action.title ?? job.fallback ?? c.title
        const revised = job.turn > 1 && title.toLowerCase() !== c.title.toLowerCase()
        return { ...c, title: revised || job.turn === 1 ? title : c.title, titleProgress: revised ? TITLE_TURNS : job.turn }
      })
    case 'chat/search':
      return patchChat(state, action.id, c => ({ ...c, chatSearch: action.enabled }))
    case 'chat/pin':
      return patchChat(state, action.id, (c) => {
        if (!!c.pinned === action.pinned) return c
        if (action.pinned) return { ...c, pinned: true }
        const { pinned: _p, ...rest } = c
        return rest
      })
    case 'chat/dot-react':
      return patchChat(state, action.id, (c) => {
        if (!dotIdOfChat(c.id) || !c.timeline.some((it) => it.id === action.item && it.kind === 'text' && it.done)) return c
        if ((c.dotReactions?.[action.item] ?? null) === action.emoji) return c
        const dotReactions = { ...c.dotReactions }
        if (action.emoji) dotReactions[action.item] = action.emoji
        else delete dotReactions[action.item]
        return { ...c, dotReactions }
      })
    case 'chat/mark-unread':
      return patchChat(state, action.id, (c) => (c.needsYou ? c : { ...c, needsYou: true }))
    case 'chat/delete': {
      if (!state.chats[action.id]) return state
      const gone = state.chats[action.id]
      const { [action.id]: _gone, ...chats } = state.chats
      const history = forget(state.history, action.id)
      const wasSelected = state.selectedChatId === action.id
      const panes = withoutPanesOf(state.panes, new Set([action.id]))
      const selected = panes === state.panes ? (wasSelected ? null : state.selectedChatId) : focusedPane(panes).chatId
      const focusChat = selected ? chats[selected] : undefined
      return {
        ...state,
        chats,
        history,
        panes,
        selectedChatId: selected,
        activeProjectId: focusChat ? focusChat.projectId : wasSelected ? (gone?.projectId ?? state.activeProjectId) : state.activeProjectId
      }
    }
    case 'chat/archive': {
      const chat = state.chats[action.id]
      if (!chat || chat.archivedAt !== undefined || !canArchive(chat)) return state
      // The brain is closed when it is archived (controller); the next message resumes the conversation.
      const { engine: _engine, ...rest } = chat
      const history = forget(state.history, action.id)
      const wasSelected = state.selectedChatId === action.id
      const panes = withoutPanesOf(state.panes, new Set([action.id]))
      const selected = panes === state.panes ? (wasSelected ? null : state.selectedChatId) : focusedPane(panes).chatId
      const focusChat = selected ? state.chats[selected] : undefined
      return {
        ...state,
        // A goal never carries on by itself after Restore: it waits for Resume.
        chats: { ...state.chats, [action.id]: { ...rest, ...(rest.goal?.status === 'running' ? { goal: goalPause(rest.goal, false, action.at) } : {}), archivedAt: action.at } },
        history,
        panes,
        selectedChatId: selected,
        activeProjectId: focusChat ? focusChat.projectId : wasSelected ? chat.projectId : state.activeProjectId
      }
    }
    case 'chat/restore': {
      const chat = state.chats[action.id]
      if (!chat || chat.archivedAt === undefined) return state
      const { archivedAt: _a, ...rest } = chat
      const next = { ...state, chats: { ...state.chats, [action.id]: rest } }
      return action.select ? select(next, action.id, visit(state.history, action.id)) : next
    }
    case 'chat/user-message': {
      const at = action.at ?? Date.now()
      const item: TimelineItem = {
        kind: 'user',
        id: uid('user'),
        text: action.text,
        at,
        ...(action.attachments?.length ? { attachments: action.attachments } : {}),
        ...(action.skills?.length ? { skills: action.skills } : {}),
        ...(action.plan ? { plan: true } : {}),
        ...(action.annotations?.length ? { annotations: action.annotations } : {}),
        ...(action.quotes?.length ? { quotes: action.quotes } : {}),
        ...(action.intent ? { intent: action.intent } : {}),
        ...(action.goal ? { goalStart: action.goal } : {}),
        ...(action.from ? { from: action.from } : {}),
        ...(action.trigger ? { trigger: action.trigger } : {}),
        ...(action.dotSource ? { dotSource: action.dotSource } : {})
      }
      return patchChat(state, action.id, (c) => {
        const { queuePaused: _p, live: _l, turnTokens: _t, waiting: _w, activity: _a, ...rest } = c
        // A new goal, or a message of the user's while one runs (the turn counts toward its limit).
        const goal = action.goal ? startGoal(action.text, action.goal.limit, at, item.id, c.epoch ?? 0) : c.goal?.status === 'running' ? { ...c.goal, turn: c.goal.turn + 1 } : c.goal
        // The AI this turn goes to (a later AI that missed it gets a recap: lib/handoff.ts).
        const { model } = choiceOf(state, c)
        const by = chatKey(c, model)
        const titleModel = c.titleProgress !== undefined && c.titleProgress < TITLE_TURNS ? { titleModel: model } : {}
        return { ...rest, timeline: [...c.timeline, { ...cleanDotUser(item), by, ...titleModel }], running: true, needsYou: false, updatedAt: at, ...(goal ? { goal } : {}) }
      })
    }
    case 'goal/continue': {
      const at = action.at ?? Date.now()
      return patchChat(state, action.id, (c) => {
        if (c.goal?.status !== 'running' || c.running) return c
        const turn = c.goal.turn + 1
        const { edited: _told, verdict: _v, ...goal } = c.goal
        const { queuePaused: _p, live: _l, turnTokens: _t, waiting: _w, activity: _a, ...rest } = c
        const item: TimelineItem = { kind: 'user', id: uid('user'), text: GOAL_CONTINUE_TEXT, at, goalTurn: { turn, limit: goal.limit }, by: chatKey(c, choiceOf(state, c).model) }
        return { ...rest, goal: { ...goal, turn, toldEpoch: c.epoch ?? 0 }, timeline: [...c.timeline, item], running: true, needsYou: false, updatedAt: at }
      })
    }
    case 'goal/pause':
      return patchGoal(state, action.id, (g, c) => goalPause(g, c.running, action.at ?? Date.now()))
    case 'goal/keep-going':
      return patchGoal(state, action.id, (g) => goalKeepGoing(g))
    case 'goal/resume':
      return patchGoal(state, action.id, (g) => goalResume(g, action.add ?? 0, action.at ?? Date.now()))
    case 'goal/edit':
      return patchGoal(state, action.id, (g) => goalEdit(g, action.text))
    case 'goal/stop':
      return patchChat(state, action.id, (c) => {
        if (!goalActive(c.goal)) return c
        const goal = goalStop(c.goal, action.at ?? Date.now())
        return {
          ...c,
          goal,
          pendingNote: [c.pendingNote, GOAL_OVER_NOTE].filter(Boolean).join('\n'),
          timeline: [...c.timeline, { kind: 'marker', id: uid('mark'), label: goalStatusLine(goal) }]
        }
      })
    case 'chat/steer-message': {
      const item: TimelineItem = {
        kind: 'user',
        id: action.steerId,
        text: action.text,
        at: action.at ?? Date.now(),
        steer: 'pending',
        ...(action.liveSpeech ? { liveSpeech: true } : {}),
        ...(action.answers ? { answers: true as const } : {}),
        ...(action.attachments?.length ? { attachments: action.attachments } : {}),
        ...(action.quotes?.length ? { quotes: action.quotes } : {}),
        ...(action.from ? { from: action.from } : {})
      }
      return patchChat(state, action.id, c => {
        const existing = action.liveSpeech && c.timeline.some(i => i.id === action.steerId)
        const timeline = existing ? c.timeline.map(i => i.id === action.steerId ? item : i) : [...c.timeline, cleanDotUser(item)]
        return { ...c, timeline, updatedAt: item.at ?? c.updatedAt }
      })
    }
    case 'chat/steer-failed':
      return patchChat(state, action.id, (c) => {
        // The engine can decline after turn-done has already marked the optimistic bubble as read.
        const item = c.timeline.find((i) => i.kind === 'user' && i.id === action.steerId && i.steer)
        if (!item || item.kind !== 'user') {
          if (!c.queue?.some((q) => q.id === action.steerId)) return c
          return { ...c, queue: c.queue.map((q) => q.id === action.steerId ? { ...q, ...action.extras } : q) }
        }
        if (item.liveSpeech) return { ...c, timeline: c.timeline.map(i => i === item ? { ...item, steer: undefined } : i) }
        const text = item.voiceCallId ? dotCallWireText(item.voiceCallId, item.text) : item.text
        const queued: QueuedMessage = {
          id: item.id, text, ...(item.at !== undefined ? { at: item.at } : {}),
          ...(item.attachments?.length ? { attachments: item.attachments } : {}),
          ...(item.quotes?.length ? { quotes: item.quotes } : {}), ...(item.from ? { from: item.from } : {}),
          ...action.extras
        }
        const queue = [queued, ...(c.queue ?? [])].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
        return { ...c, timeline: c.timeline.filter((i) => i !== item), queue }
      })
    case 'chat/live-typed':
      return patchChat(state, action.id, (c) => {
        const at = action.at ?? Date.now()
        const chat = hideGiven(c, action.text)
        return { ...chat, timeline: [...chat.timeline, { kind: 'user', id: uid('user'), text: action.text, at }], updatedAt: at }
      })
    case 'queue/add':
      return patchChat(state, action.id, (c) => ({ ...c, queue: [...(c.queue ?? []), action.item] }))
    case 'queue/remove':
      return patchChat(state, action.id, (c) => {
        if (!c.queue?.some((q) => q.id === action.itemId)) return c
        const queue = c.queue.filter((q) => q.id !== action.itemId)
        const { queue: _q, queuePaused: _p, ...rest } = c
        return queue.length ? { ...rest, queue, ...(c.queuePaused ? { queuePaused: true } : {}) } : rest
      })
    case 'chat/mark-done':
      return patchChat(state, action.id, seen)
    case 'chat/mirror': {
      const had = state.chats[action.id]
      if (!action.chat) {
        if (!had?.remote) return state
        const { [action.id]: _gone, ...chats } = state.chats
        return { ...state, chats }
      }
      // A chat of this Mac with the same id is never overwritten (it moves only through Move).
      if (had && !had.remote) return state
      return { ...state, chats: { ...state.chats, [action.id]: migrateDotCalls({ ...action.chat, id: action.id, remote: true }) } }
    }
    case 'chat/mirror-patch':
      return patchChat(state, action.id, (chat) => {
        if (!chat.remote) return chat
        const ops = action.ops.map((op) => ({
          ...op,
          items: (op.items as TimelineItem[]).map((item) => item.kind === 'user' ? cleanDotUser(item) : item)
        }))
        const timeline = ops.length ? applyMirrorOps(chat.timeline, ops) : chat.timeline
        return { ...action.head, id: chat.id, timeline, remote: true }
      })
    case 'chat/set-brain':

      return action.id
        ? patchChat(state, action.id, (c) => {
            if (c.brain === action.brain) return c
            // A different brain cannot resume the other brain's session (nor cut it): it is parked, and the
            // new brain gets back its own earlier one in this chat, if any (lib/handoff.ts).
            const choice = state.settings.models[action.brain]
            return { ...switchSession(c, action.brain, choice.model, choiceOf(state, c).model), brain: action.brain, keyModel: choice.keyModel, ...choice }
          })
        : { ...state, draft: { ...state.draft, brain: action.brain } }
    case 'chat/ready-made':
      return patchChat(state, action.id, (c) => {
        const ai = action.ai
        const on = ai ? { ...switchSession(c, ai.brain, ai.choice.model, choiceOf(state, c).model), brain: ai.brain, keyModel: ai.choice.keyModel, ...ai.choice } : c
        return { ...on, timeline: [...on.timeline, ...action.items], updatedAt: Date.now() }
      })
    case 'chat/set-model': {

      const chat = action.id ? state.chats[action.id] : undefined
      const current = chat ? choiceOf(state, chat) : state.settings.models[action.brain]
      const sameBrain = chat ? chat.brain === action.brain : state.draft.brain === action.brain
      // Effort carries over within a brain; another brain starts from its own last effort.
      const from = sameBrain ? current : state.settings.models[action.brain]
      const choice = normalizeChoice(action.brain, { model: action.model, keyModel: action.billKey ? action.model : undefined, effort: parseEffort(action.brain, action.effort ?? '', action.model) ?? carriedEffort(action.brain, from, action.model, state.settings.general.effort) })
      // Changing a running chat cannot opt other chats into key billing, and a Dot's model is only its own.
      const remembered = action.id && (choice.keyModel || (chat && isDotChat(chat))) ? state : withModels(state, action.brain, choice)
      // What he picks for a new chat is his start from now on. Inside a chat only a change to the start's own AI counts.
      const { startModel, defaultBrain } = state.settings.general
      const next = !action.id ? withStart(remembered, action.brain, 'picked')
        : remembered !== state && startModel && action.brain === defaultBrain ? withStart(remembered, defaultBrain, 'picked') : remembered
      if (!action.id) return { ...next, draft: { ...state.draft, brain: action.brain } }
      // Another brain, or another subscription's program on the same brain (Google AI -> ChatGPT): its own conversation.
      return patchChat(next, action.id, (c) => ({ ...switchSession(c, action.brain, choice.model, choiceOf(state, c).model), brain: action.brain, keyModel: choice.keyModel, ...choice }))
    }
    case 'brains/checked': {

      const next = withLevels(startOnConnected(state, action.setup, action.fresh))
      // A brain that is not set up is never the draft's: new tasks start on one that works, and on his pick again once it is back.
      const pick = next.settings.general
      const brain = pick.boxPick && BRAIN_READY[pick.defaultBrain] ? pick.defaultBrain : readyBrain(next.draft.brain)
      return brain === next.draft.brain ? next : { ...next, draft: { ...next.draft, brain } }
    }
    case 'chat/set-fast': {
      if (!action.id) {
        const { fast: _f, ...draft } = state.draft
        return { ...state, draft: action.fast ? { ...draft, fast: true } : draft }
      }
      return patchChat(state, action.id, (c) => {
        if (!!c.fast === action.fast) return c
        const { fast: _f, ...rest } = c
        return action.fast ? { ...rest, fast: true } : rest
      })
    }
    case 'chat/set-effort': {

      const chat = action.id ? state.chats[action.id] : undefined
      const brain = chat ? chat.brain : state.draft.brain
      const current = chat ? choiceOf(state, chat) : state.settings.models[brain]
      const choice = normalizeChoice(brain, { ...current, effort: action.effort })
      const next = action.id && (choice.keyModel || (chat && isDotChat(chat))) ? state : withModels(state, brain, choice)
      return action.id ? patchChat(next, action.id, (c) => ({ ...c, ...choice })) : next
    }
    case 'chat/clear':
      return patchChat(state, action.id, (c) => {
        const { sessionId: _s, sessionOwner: _o, parked: _p, engine: _e, usage: _u, pendingNote: _n, restart: _r, goal: _g, ...rest } = c
        const { plan: _plan, recap: _recap, ...monitor } = c.monitor ?? {}
        // A /clear right after a /clear re-uses its divider; an empty chat needs none.
        const last = c.timeline.at(-1)
        const marker = last?.kind === 'marker' && last.label === CLEAR_LABEL ? last : c.timeline.length ? ({ kind: 'marker', id: uid('mark'), label: CLEAR_LABEL } as const) : undefined
        return {
          ...rest,
          ...(c.monitor ? { monitor } : {}),
          // The new conversation does not hold the old turns: edits above this line start fresh with a summary.
          epoch: (c.epoch ?? 0) + 1,
          timeline: marker && marker !== last ? [...c.timeline, marker] : c.timeline,
          ...(marker ? { hiddenThrough: marker.id } : {})
        }
      })
    case 'chat/show-cleared':
      return patchChat(state, action.id, ({ hiddenThrough: _h, ...c }) => c)
    case 'chat/compact-start':
      return patchChat(state, action.id, (c) => ({ ...c, running: true, compacting: true, needsYou: false, ...(action.auto ? { autoCompact: true } : {}), ...(action.quiet ? { quietCompact: true } : {}) }))
    case 'chat/compact-quiet-failed':
      return patchChat(state, action.id, (c) => {
        const { quietCompact: _q, autoCompact: _a, ...rest } = c
        return { ...rest, running: false, compacting: false }
      })
    case 'chat/help':
      return patchChat(state, action.id, (c) => ({ ...c, timeline: [...c.timeline, { kind: 'help', id: uid('help') }] }))
    case 'settings/open':
      if (!DOTS_ENABLED && action.page === 'dots') return state
      return { ...state, settingsPage: action.page, subscriptionAdd: action.subscriptionAdd }
    case 'desktop-mode/open': {
      if (!DOTS_ENABLED && action.mode === 'dots') return state
      const appearance = state.settings.appearance
      if (appearance.desktopMode === action.mode && state.settingsPage === null) return state
      return { ...state, settingsPage: null, settings: { ...state.settings, appearance: { ...appearance, desktopMode: action.mode } } }
    }
    case 'settings/buddy': {
      const appearance = { ...state.settings.appearance, buddyPicture: action.name }
      return { ...state, settings: { ...state.settings, appearance } }
    }
    case 'settings/set': {
      let settings = normalizeSettings(action.settings)
      const old = state.settings.general
      // Only the message box picks a model: after the first-run setup no settings page can change one, or the effort of one.
      if (state.settings.profile.onboarded) {
        const { startModel: _s, boxPick: _b, effort: _e, ...rest } = settings.general
        const { startModel, boxPick, effort, defaultBrain } = old
        settings = {
          ...settings, models: state.settings.models,
          general: { ...rest, defaultBrain, ...(startModel ? { startModel } : {}), ...(boxPick ? { boxPick } : {}), ...(effort ? { effort } : {}) }
        }
      }
      // A new default access shows at once on the New Task screen.
      const access = settings.general.defaultAccess
      return { ...state, settings, draft: access !== old.defaultAccess ? { ...state.draft, access } : state.draft }
    }
    case 'settings/effort': {
      if (!EFFORT_LEVELS.some((e) => e.id === action.effort)) return state
      const { general, models } = state.settings
      const set = (b: BrainId): ModelChoice => ({ ...models[b], effort: nearestEffort(b, action.effort, models[b].model) })
      // A chat from before chats had their own model reads the remembered one: it keeps what it has now.
      const chats = Object.values(state.chats).some((c) => !c.model)
        ? Object.fromEntries(Object.entries(state.chats).map(([id, c]) => [id, c.model ? c : { ...c, ...choiceOf(state, c) }])) : state.chats
      return { ...state, chats, settings: { ...state.settings, general: { ...general, effort: action.effort }, models: { claude: set('claude'), deepseek: set('deepseek'), cli: set('cli') } } }
    }
    case 'project/set-icon':
      return {
        ...state,
        projects: state.projects.map((p) => {
          if (p.id !== action.id) return p
          if (!action.icon) {
            const { icon: _i, ...rest } = p
            return rest
          }
          return { ...p, icon: action.icon }
        })
      }
    case 'project/rename': {
      const name = action.name.trim()
      return name ? { ...state, projects: state.projects.map((p) => (p.id === action.id ? { ...p, name } : p)) } : state
    }
    case 'group/add':
      return { ...state, groups: [...state.groups, action.group] }
    case 'group/rename': {
      const name = action.name.trim()
      return name ? { ...state, groups: state.groups.map((g) => (g.id === action.id ? { ...g, name } : g)) } : state
    }
    case 'group/set-color':
      return { ...state, groups: state.groups.map((g) => (g.id === action.id ? { ...g, color: action.color } : g)) }
    case 'group/toggle':
      return { ...state, groups: state.groups.map((g) => (g.id === action.id ? { ...g, collapsed: !g.collapsed } : g)) }
    case 'pinned/toggle':
      return { ...state, pinnedCollapsed: !state.pinnedCollapsed }
    case 'recent/order': {
      const order = cleanOrder(action.order)
      return order.length === state.recentOrder.length && order.every((id, i) => id === state.recentOrder[i]) ? state : { ...state, recentOrder: order }
    }
    case 'group/remove': {
      // Its chats go back to where they were listed before (their folder's section, or Chats).
      const chats: Record<string, Chat> = {}
      for (const c of Object.values(state.chats)) {
        if (c.groupId === action.id) {
          const { groupId: _g, ...rest } = c
          chats[c.id] = rest
        } else chats[c.id] = c
      }
      return { ...state, chats, groups: state.groups.filter((g) => g.id !== action.id) }
    }
    case 'chat/move-group': {
      const chat = state.chats[action.id]
      if (!chat || (action.groupId && !state.groups.some((g) => g.id === action.groupId))) return state
      const { groupId: _g, ...rest } = chat
      return { ...state, chats: { ...state.chats, [chat.id]: action.groupId ? { ...rest, groupId: action.groupId } : rest } }
    }
    case 'project/remove': {
      const project = state.projects.find((p) => p.id === action.id)
      if (!project) return state
      const chats: Record<string, Chat> = {}
      for (const c of Object.values(state.chats)) {
        // The chat keeps working in the same folder, now as a Recent task.
        chats[c.id] = c.projectId === project.id ? { ...c, projectId: null, dir: project.path } : c
      }
      return {
        ...state,
        chats,
        projects: state.projects.filter((p) => p.id !== action.id),
        activeProjectId: state.activeProjectId === action.id ? null : state.activeProjectId
      }
    }
    case 'chat/set-access':
      return action.id
        ? patchChat(state, action.id, (c) => ({ ...c, access: action.access }))
        : { ...state, draft: { ...state.draft, access: action.access } }
    case 'chat/engine-started':
      return patchChat(state, action.id, (c) => ({
        ...c,
        engine: {
          brain: action.brain,
          access: action.access,
          ...(action.model !== undefined ? { model: action.model } : {}),
          ...(action.effort !== undefined ? { effort: action.effort } : {})
        }
      }))
    case 'chat/engine-event': {
      const e = action.event
      return patchChat(state, e.chatId, (c) => {
        const next = applyEvent(e.type === 'live-speech' && !e.preview ? hideGiven(c, e.text, e.id) : c, e)
        if (e.type === 'live-speech' && e.turn) {
          const { model } = choiceOf(state, c)
          const timeline = next.timeline.map(item => item.kind === 'user' && item.id === e.id
            ? { ...item, by: chatKey(c, model), titleModel: model } : item)
          return { ...next, timeline }
        }
        // An automation run is news only when it failed (its history is on the Automations page).
        // A chat in a pane is on screen: nothing unread about it.
        // A goal between its quiet turns is not news either.
        if (e.type === 'turn-done' && !paneOfChat(state.panes, c.id) && e.reason !== 'cancelled' && (!c.automation || e.reason === 'error') && next.goal?.status !== 'running') {
          return { ...next, needsYou: true }
        }
        return next
      })
    }
    case 'chat/set-dir':
      return patchChat(state, action.id, (c) => ({ ...c, dir: action.dir }))
    case 'chat/set-copy':
      return patchChat(state, action.id, (c) => ({ ...c, copy: action.copy }))
    case 'chats/repath': {
      const to = new Map(action.moves.map((m) => [m.from, m.to]))
      let changed = false
      const chats = Object.fromEntries(
        Object.entries(state.chats).map(([id, c]) => {
          const next = c.dir ? to.get(c.dir) : undefined
          if (!next) return [id, c]
          changed = true
          return [id, { ...c, dir: next }]
        })
      )
      return changed ? { ...state, chats } : state
    }
    case 'chat/undone': {
      const names = action.outcome.restored
      return patchChat(state, action.id, (c) => ({
        ...c,
        timeline: c.timeline.map((i) => (i.kind === 'changes' && i.id === action.turnId ? { ...i, undone: action.outcome } : i)),
        ...(names.length
          ? {
              pendingNote: [
                c.pendingNote,
                `(Note from Tinihero: The user pressed Undo on your changes. These files are back to how they were before that turn: ${names.join(', ')}. Read them again before you edit them.)`
              ]
                .filter(Boolean)
                .join('\n')
            }
          : {})
      }))
    }
    case 'chat/rewind':
      return patchChat(state, action.id, (c) => {
        const at = c.timeline.findIndex((i) => i.id === action.fromItem)
        if (at < 0) return c
        // Parked conversations of other AIs may hold the turns that go: they are not taken back.
        const { engine: _engine, restart: _oldCut, sessionId, sessionOwner, parked: _parked, needsYou: _n, ...rest } = c
        const note = [action.note, c.pendingNote].filter(Boolean).join('\n')
        const timeline = c.timeline.slice(0, at)
        const { goal: oldGoal, ...noGoal } = rest
        const goal = oldGoal ? goalAfterRewind(oldGoal, timeline) : undefined
        return {
          ...noGoal,
          ...(goal ? { goal } : {}),
          timeline,
          running: false,
          needsYou: false,
          ...(action.restart ? { restart: action.restart, ...(sessionId ? { sessionId, ...(sessionOwner ? { sessionOwner } : {}) } : {}) } : { epoch: (c.epoch ?? 0) + 1 }),
          ...(note ? { pendingNote: note } : {})
        }
      })
    case 'chat/restarted':
      return patchChat(state, action.id, (c) => {
        if (!c.restart) return c
        const { restart: _r, ...rest } = c
        return rest
      })
    case 'chat/plan-state':
      return patchChat(state, action.id, (c) => ({
        ...c,
        timeline: c.timeline.map((i) =>
          i.kind === 'plan' && i.id === action.planId
            ? { ...i, ...(action.state ? { state: action.state } : {}), ...(action.savedPath ? { savedPath: action.savedPath } : {}) }
            : i
        )
      }))
    case 'chat/automation-created':
      return patchChat(state, action.id, (c) => ({
        ...c,
        timeline: c.timeline.map((i) => (i.kind === 'automation' && i.id === action.itemId ? { ...i, createdId: action.automationId } : i))
      }))
    case 'chat/dot-made-undone':
      return patchChat(state, action.id, (c) => ({ ...c, timeline: c.timeline.map((it) => (it.kind === 'dot-made' && it.id === action.itemId ? { ...it, undone: true } : it)) }))
    case 'chat/dot-setup-answer':
      return patchChat(state, action.id, (c) => ({
        ...c,
        timeline: c.timeline.map((i) =>
          i.kind === 'dot-setup' && i.id === action.itemId
            ? { ...i, ...(action.index !== undefined && action.answer !== undefined ? { answers: { ...i.answers, [action.index]: action.answer } } : {}), ...(action.sent ? { sent: true } : {}) }
            : i
        )
      }))
    case 'chat/instructions-saved':
      return patchChat(state, action.id, (c) => ({
        ...c,
        timeline: c.timeline.map((i) => (i.kind === 'instructions' && i.id === action.itemId ? { ...i, savedAt: action.at } : i))
      }))
    case 'chat/together-note':
      return action.ids.reduce(
        (st, id) =>
          patchChat(st, id, (c) => {
            // Mid-answer it goes just before the text being written, so that text keeps streaming into its own bubble.
            const at = c.running ? Math.max(0, c.timeline.length - 1) : c.timeline.length
            return { ...c, timeline: [...c.timeline.slice(0, at), { kind: 'together-note', id: `${action.noteId}-${id}`, text: action.text }, ...c.timeline.slice(at)] }
          }),
        state
      )
    case 'chat/note-sent':
      return patchChat(state, action.id, (c) => {
        if (!c.pendingNote) return c
        const { pendingNote: _n, ...rest } = c
        return rest
      })
    case 'chat/failed':
      return patchChat(state, action.id, (c) => ({
        ...c,
        running: false,
        compacting: false,
        // A turn that could not even start: the loop must not try again by itself.
        ...(c.goal?.status === 'running' ? { goal: goalHold(c.goal, 'error', Date.now()) } : {}),
        timeline: [...c.timeline, { kind: 'error', id: uid('err'), message: action.message, fatal: false }]
      }))
    case 'monitor/open':
      return patchChat(state, action.id, (c) => (c.monitor?.open === action.open ? c : withMonitor(c, { open: action.open })))
    case 'monitor/open-for-job':
      return patchChat(state, action.id, (c) => withMonitor(c, { openedFor: action.job }))
    case 'monitor/recap':
      return patchChat(state, action.id, (c) => withMonitor(c, { recap: action.recap }))
    case 'monitor/add-source':
      return patchChat(state, action.id, (c) => {
        if (c.monitor?.sources?.some((x) => x.value === action.source.value)) return c
        const what = action.source.kind === 'url' ? 'web page' : 'file'
        const note = `(Note from Tinihero: The user added a ${what} as a source for this task: ${action.source.value}. Read it when it helps.)`
        return { ...withMonitor(c, { sources: [...(c.monitor?.sources ?? []), action.source] }), pendingNote: [c.pendingNote, note].filter(Boolean).join('\n') }
      })
    case 'monitor/remove-source':
      return patchChat(state, action.id, (c) => withMonitor(c, { sources: (c.monitor?.sources ?? []).filter((x) => x.id !== action.sourceId) }))
    case 'chat/add-note':
      return patchChat(state, action.id, (c) => ({ ...c, pendingNote: [c.pendingNote, action.note].filter(Boolean).join('\n') }))
    case 'split/open': {
      // Already on screen: go to it instead of opening it twice.
      const existing = action.chatId ? paneOfChat(state.panes, action.chatId) : null
      if (existing) return followFocus(state, setFocus(state.panes, existing.id))
      if (paneCount(state.panes) >= MAX_PANES) return state
      if (action.chatId && !state.chats[action.chatId]) return state
      return followFocus(state, splitPane(state.panes, action.paneId ?? state.panes.focus, action.side, action.chatId, action.area ? { area: action.area } : {}), action.chatId !== null)
    }
    case 'split/replace': {
      const existing = paneOfChat(state.panes, action.chatId)
      if (existing) return followFocus(state, setFocus(state.panes, existing.id))
      if (!state.chats[action.chatId]) return state
      return followFocus(state, setFocus(setPaneChat(state.panes, action.paneId, action.chatId), action.paneId), true)
    }
    case 'split/focus': {
      if (state.panes.focus === action.paneId) return state
      const panes = setFocus(state.panes, action.paneId)
      return panes === state.panes ? state : followFocus(state, panes)
    }
    case 'split/move-focus': {
      const panes = moveFocus(state.panes, action.move)
      return panes === state.panes ? state : followFocus(state, panes)
    }
    case 'split/close': {
      const panes = closePane(state.panes, action.paneId ?? state.panes.focus)
      return panes === state.panes ? state : followFocus(state, panes)
    }
    case 'split/resize': {
      const panes = resizeSplit(state.panes, action.splitId, action.ratio, action.area)
      return panes === state.panes ? state : { ...state, panes }
    }
    case 'split/equalise':
      return { ...state, panes: equalise(state.panes, action.splitId) }
    case 'split/stack': {
      const panes = stackPane(state.panes, action.paneId)
      return panes === state.panes ? state : { ...state, panes }
    }
  }
}

function patchGoal(state: AppState, id: string, fn: (g: Goal, c: Chat) => Goal): AppState {
  return patchChat(state, id, (c) => {
    if (!goalActive(c.goal)) return c
    const goal = fn(c.goal, c)
    return goal === c.goal ? c : { ...c, goal }
  })
}

/** After edit and resend: gone with its first message (the resend starts it again), else paused and recounted. */
function goalAfterRewind(goal: Goal, timeline: readonly TimelineItem[]): Goal | undefined {
  const start = timeline.findIndex((i) => i.id === goal.startItem)
  if (start < 0) return undefined
  const turn = timeline.slice(start).filter((i) => i.kind === 'user' && !i.steer).length
  if (goal.status === 'stopped') return { ...goal, turn }
  const { verdict: _v, pauseAfterTurn: _p, endedAt: _e, ...rest } = goal
  return { ...goalHold(rest, 'user', Date.now()), turn, recent: [] }
}

function withMonitor(c: Chat, patch: Partial<ChatMonitor>): Chat {
  return { ...c, monitor: { ...c.monitor, ...patch } }
}

/* ---------- selectors ---------- */

/** Pinned chats first (they keep the list's own order among themselves). */
const pinnedFirst = (a: Chat, b: Chat) => Number(!!b.pinned) - Number(!!a.pinned)

/** Archived: only the Archive page shows it, and nothing starts it (queue, send). */
export const isArchived = (c: Pick<Chat, 'archivedAt'>): boolean => c.archivedAt !== undefined

/** A chat that is working must be stopped first. */
export const canArchive = (chat: Chat): boolean => !chat.running

/** The Archive page, last archived first. */
export const archivedChats = (state: AppState): Chat[] =>
  Object.values(state.chats)
    .filter(isArchived)
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0))

/** The sidebar project a chat is listed under (a removed one counts as none). */
export const groupOf = (state: AppState, chat: Chat): SidebarGroup | undefined =>
  chat.groupId ? state.groups.find((g) => g.id === chat.groupId) : undefined

/** A sidebar project's chats, pinned first, then newest first. */
export const groupChats = (state: AppState, groupId: string): Chat[] =>
  Object.values(state.chats)
    .filter((c) => c.groupId === groupId && !c.automation && !isArchived(c) && !isDotChat(c) && state.groups.some((g) => g.id === groupId))
    .sort((a, b) => pinnedFirst(a, b) || b.updatedAt - a.updatedAt)

export const chatsOf = (state: AppState, projectId: string): Chat[] =>
  Object.values(state.chats)
    .filter((c) => c.projectId === projectId && !isArchived(c))
    .sort((a, b) => pinnedFirst(a, b) || b.createdAt - a.createdAt)

/** The sections sidebar's Pinned section: every pinned chat, newest first. */
export const pinnedChats = (state: AppState): Chat[] =>
  Object.values(state.chats)
    .filter((c) => c.pinned && !c.automation && !isArchived(c) && !isDotChat(c))
    .sort((a, b) => b.updatedAt - a.updatedAt)

/** A dot's own chat (`dot_<id>`): it lives under Dots, never in the task lists. */
export const isDotChat = (c: Pick<Chat, 'id'>): boolean => c.id.startsWith(DOT_CHAT_PREFIX)

/** "Recent tasks": chats without a project folder, pinned first, then newest first (automation runs have their own group). */
export const recentChats = (state: AppState, limit = 30): Chat[] =>
  Object.values(state.chats)
    .filter((c) => !c.automation && !isArchived(c) && !isDotChat(c) && (c.projectId === null || !state.projects.some((p) => p.id === c.projectId)))
    .sort((a, b) => pinnedFirst(a, b) || b.updatedAt - a.updatedAt)
    .slice(0, limit)

/** "Recent tasks" as the sections sidebar lists them: every one, in the user's own order where the user made one
* (lib/recent-order.ts). */
export const orderedRecentChats = (state: AppState): Chat[] => applyOrder(recentChats(state, Infinity), state.recentOrder)

/** Automation runs (the sidebar's "Automations" group), newest first. */
export const automationChats = (state: AppState, limit = 8): Chat[] =>
  Object.values(state.chats)
    .filter((c) => !!c.automation && !isArchived(c))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)

/** A run's task: the user's prompt as the first message, then every engine event at its real time. */
export function adoptedChat(a: AdoptRun): Chat {
  const s = a.seed
  let chat: Chat = {
    id: s.chatId,
    projectId: null,
    dir: s.dir,
    title: s.title,
    brain: s.brain,
    access: s.access,
    ...(s.model ? { model: s.model } : {}),
    ...(s.effort ? { effort: s.effort } : {}),
    timeline: [{ kind: 'user', id: uid('user'), text: s.prompt, at: s.createdAt }],
    running: a.run.status === 'running' || a.run.status === 'needs-you' || a.run.status === 'queued',
    needsYou: false,
    createdAt: s.createdAt,
    updatedAt: s.createdAt,
    automation: s.automation
  }
  for (const e of a.events) chat = applyEvent(chat, e, e.at)
  return chat
}

/** The folder a chat works in (its own copy, the project folder, or its own chat folder). */
export const chatDir = (state: AppState, chat: Chat): string | undefined =>
  chat.copy?.cwd ?? (chat.projectId ? state.projects.find((p) => p.id === chat.projectId)?.path : undefined) ?? chat.dir

/** Does another chat work in this folder too? Then it stays when this one is deleted. */
export const inUseByAnother = (state: AppState, id: string, dir: string): boolean =>
  Object.values(state.chats).some((c) => c.id !== id && chatDir(state, c) === dir)

/** Navigation uses the turn lifecycle, independent of the engine's progress events. */
export function chatWorkState(state: AppState, chat: Chat | null): 'waiting' | 'running' | 'idle' {
  if (!chat) return 'idle'
  if (waitingApproval(chat)) return 'waiting'
  return chat.running ? 'running' : 'idle'
}

const needsYouByChats = new WeakMap<AppState['chats'], Chat[]>()

/**
 * Chats waiting on the user: an open approval card, or a turn that finished while he looked elsewhere.
 */
/** Answers that waited on the user and were looked at, newest first (the Needs you page's History). */
export function handledChats(state: AppState): Chat[] {
  return Object.values(state.chats)
    .filter((c) => !isArchived(c) && !!c.handledAt && !c.needsYou && !c.running)
    .sort((a, b) => b.handledAt! - a.handledAt!)
}

export function needsYouChats(state: AppState): Chat[] {
  const cached = needsYouByChats.get(state.chats)
  if (cached) return cached
  const waiting = Object.values(state.chats)
    .filter((c) => !isArchived(c) && (c.needsYou || waitingApproval(c)))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  needsYouByChats.set(state.chats, waiting)
  return waiting
}

/* ---------- saving between launches ---------- */

const CLEAR_LABEL = 'Started a fresh conversation. The AI no longer sees the messages above.'
const STORAGE_KEY = 'helm.state.v1'
/** Separate from the big chats blob: moving a divider must not re-write every chat. */
const PANES_KEY = 'helm.panes.v1'

/** Remember the split (one pane or only empty ones = nothing to remember). */
export function savePanes(layout: PaneLayout): void {
  try {
    const saved = serializeLayout(layout)
    if (saved) localStorage.setItem(PANES_KEY, JSON.stringify(saved))
    else localStorage.removeItem(PANES_KEY)
  } catch {
    // Storage blocked: the split just is not remembered.
  }
}

function loadPanes(chats: Record<string, Chat>): PaneLayout | null {
  try {
    const raw = localStorage.getItem(PANES_KEY)
    return raw ? restoreLayout(JSON.parse(raw), (id) => {
      const chat = chats[id]
      return !!chat && !isArchived(chat) && !isDotChat(chat)
    }) : null
  } catch {
    return null
  }
}

/**
 * Where the chats are kept. Main's SQLite file when the app is around (window.helm.state), else the
 * window's localStorage (tests, the browser). The first launch with the file finds it empty and takes
 * the chats from localStorage; the first save then puts them in the file and leaves the old blob renamed.
 */
const mainStore = () => (typeof window !== 'undefined' ? window.helm?.state : undefined)
/** The chats came from localStorage this launch: the first save sends every one of them to main. */
let movingFromLocal = false
const MOVED_KEY = `${STORAGE_KEY}.moved`

function readSaved(): string | null {
  const local = localStorage.getItem(STORAGE_KEY)
  const main = mainStore()
  if (!main) return local
  let fromMain: string | null = null
  try {
    fromMain = main.loadSync()
  } catch {
    // Main has no store here: the window keeps its own.
  }
  if (fromMain && /"chats":\{[^}]/.test(fromMain)) return fromMain
  if (local) movingFromLocal = true
  return local ?? fromMain
}

export function loadState(): AppState {
  try {
    const raw = readSaved()
    if (!raw) return INITIAL_STATE
    const saved = JSON.parse(raw) as Partial<AppState>
    const chats: Record<string, Chat> = {}
    for (const c of Object.values(saved.chats ?? {})) {
      // A turn cannot survive a restart: show it as stopped, and start the engine fresh.
      const { engine: _engine, compacting: _compacting, autoCompact: _auto, quietCompact: _quiet, live: _live, turnTokens: _tokens, waiting: _waiting, activity: _activity, ...rest } = c
      // Saved before file lists were capped: thousands of file names in one card are a count from here on.
      const trimmed = capChanges(isDotChat(rest) ? migrateDotCalls(rest) : repairLocalTimelineIds(rest))
      // Reuse the normal provider switch so the next message carries the visible history.
      const current = trimmed
      const restored = c.running ? applyEvent({ ...current, running: true }, { type: 'turn-done', chatId: c.id, reason: 'cancelled' }) : current
      // A goal never keeps going by itself after a restart: it waits for Resume. Its clock stops at the
      // last thing that happened in the chat, so the time Helm was closed does not count.
      if (c.goal?.status === 'running') {
        const { activeSince: _since, ...goal } = restored.goal!
        chats[c.id] = { ...restored, goal: { ...goal, status: 'paused', reason: 'restart', activeMs: goalElapsed(c.goal, c.updatedAt) } }
      } else chats[c.id] = restored
    }
    const panes = loadPanes(chats)
    const focusChat = panes ? focusedPane(panes).chatId : null
    return {
      ...INITIAL_STATE,
      projects: saved.projects ?? [],
      groups: Array.isArray(saved.groups) ? saved.groups.filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string' && typeof g.color === 'string') : [],
      pinnedCollapsed: saved.pinnedCollapsed === true,
      recentOrder: cleanOrder(saved.recentOrder),
      chats: withoutHelpers(chats, (saved as { helpers?: Record<string, OldHelper> }).helpers),
      draft: saved.draft ?? INITIAL_STATE.draft,
      activeProjectId: focusChat ? chats[focusChat]!.projectId : (saved.activeProjectId ?? null),
      ...(panes ? { panes, selectedChatId: focusChat } : {})
    }
  } catch {
    return INITIAL_STATE
  }
}

/** The JSON of each chat, kept for as long as that chat object lives: a chat is replaced, never changed in place. */
const chatJson = new WeakMap<object, string>()
const chatJsonNoCode = new WeakMap<object, string>()
const dotJson = new WeakMap<Chat, SavedDotChat>()
/** localStorage said it is full once: from now on no code cards are remembered (never the whole app's memory). */
let savedCodeOff = false

/** The same text as JSON.stringify of the saved fields, but only chats that changed are turned into JSON again. */
export function serializeState(state: AppState, noCode = savedCodeOff): string {
  const { projects, chats, draft, activeProjectId } = state
  const cache = noCode ? chatJsonNoCode : chatJson
  const chatParts: string[] = []
  for (const [id, chat] of Object.entries(chats)) {
    if (chat.remote) continue
    let json = cache.get(chat)
    if (json === undefined) {
      json = JSON.stringify(savedChat(chat, noCode))
      cache.set(chat, json)
    }
    chatParts.push(`${JSON.stringify(id)}:${json}`)
  }
  const fields = [`"projects":${JSON.stringify(projects)}`, `"chats":{${chatParts.join(',')}}`]
  for (const [key, value] of [['draft', draft], ['activeProjectId', activeProjectId], ['groups', state.groups], ['pinnedCollapsed', state.pinnedCollapsed], ['recentOrder', state.recentOrder]] as const) {
    const text = JSON.stringify(value)
    if (text !== undefined) fields.push(`"${key}":${text}`)
  }
  return `{${fields.join(',')}}`
}

/** The JSON of each chat as main last got it (by id), so a save sends only what changed. */
const sentChats = new Map<string, string | SavedDotChat>()
const sentMeta = new Map<string, string>()

/** What main has not got yet: changed chats, gone chats, and the small rest when it changed. */
function patchFor(state: AppState, everything: boolean): { patch: StatePatch; chats: Map<string, string | SavedDotChat>; meta: Map<string, string> } {
  const chats = new Map<string, string | SavedDotChat>()
  const meta = new Map<string, string>()
  const patch: StatePatch = {}
  for (const [id, chat] of Object.entries(state.chats)) {
    if (chat.remote) continue
    if (id.startsWith(DOT_CHAT_PREFIX) && chat.timeline.length >= LONG_DOT_TIMELINE) {
      let packed = dotJson.get(chat)
      if (!packed) {
        packed = packDotChat(savedChat(chat))
        dotJson.set(chat, packed)
      }
      chats.set(id, packed)
      if (everything || sentChats.get(id) !== packed) (patch.dotChats ??= {})[id] = packed
      continue
    }
    let json = chatJson.get(chat)
    if (json === undefined) {
      json = JSON.stringify(savedChat(chat))
      chatJson.set(chat, json)
    }
    chats.set(id, json)
    if (everything || sentChats.get(id) !== json) (patch.chats ??= {})[id] = json
  }
  for (const id of sentChats.keys()) if (!chats.has(id)) (patch.removed ??= []).push(id)
  for (const [key, value] of [['projects', state.projects], ['draft', state.draft], ['activeProjectId', state.activeProjectId], ['groups', state.groups], ['pinnedCollapsed', state.pinnedCollapsed], ['recentOrder', state.recentOrder]] as const) {
    const json = JSON.stringify(value)
    if (json === undefined) continue
    meta.set(key, json)
    if (everything || sentMeta.get(key) !== json) (patch.meta ??= {})[key] = json
  }
  return { patch, chats, meta }
}

function remember(chats: Map<string, string | SavedDotChat>, meta: Map<string, string>): void {
  sentChats.clear()
  for (const [k, v] of chats) sentChats.set(k, v)
  sentMeta.clear()
  for (const [k, v] of meta) sentMeta.set(k, v)
  if (movingFromLocal) {
    movingFromLocal = false
    // The old blob stays for one launch under another name: a safety net, nothing reads it.
    try {
      const old = localStorage.getItem(STORAGE_KEY)
      if (old) localStorage.setItem(MOVED_KEY, old)
      localStorage.removeItem(STORAGE_KEY)
    } catch {
      // Storage blocked: the old blob just stays.
    }
  }
}

function saveLocal(state: AppState): void {
  try {
    localStorage.setItem(STORAGE_KEY, serializeState(state))
  } catch {
    if (savedCodeOff) return // Storage full or blocked: the app keeps working, it just will not remember.
    // The code cards are the one thing here that can be thrown away: chats must keep saving.
    savedCodeOff = true
    try {
      localStorage.setItem(STORAGE_KEY, serializeState(state))
    } catch {
      // Still no room: as above.
    }
  }
}

/**
 * Save the chats. With the app around, only what changed goes to main (sync on the way out of the
 * window, else without waiting); without it, or when main says no, the whole state goes to localStorage.
 */
export function saveState(state: AppState, opts: { sync?: boolean } = {}): void {
  const main = mainStore()
  if (!main) return saveLocal(state)
  const everything = movingFromLocal || sentChats.size === 0
  const { patch, chats, meta } = patchFor(state, everything)
  if (!patch.chats && !patch.dotChats && !patch.removed && !patch.meta) return
  if (opts.sync) {
    let ok = false
    try {
      ok = main.saveSync(patch)
    } catch {
      ok = false
    }
    if (ok) remember(chats, meta)
    else saveLocal(state)
    return
  }
  main
    .save(patch)
    .then((ok) => {
      if (ok) remember(chats, meta)
      else saveLocal(state)
    })
    .catch(() => saveLocal(state))
}
