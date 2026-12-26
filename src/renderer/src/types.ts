/**
 * Renderer data model: projects (folders), chats, and the chat timeline the
 * screen draws. Engine events are folded into this shape by lib/timeline.ts.
 */
import type { AccessMode, BrainId, CutPoint, FileChange, ToolKind, TurnMark, TurnWait } from '@shared/engine'
import type { ChatMonitor } from './features/monitor/types'
import type { ProjectIcon } from '@shared/project-icon'
import type { Annotation } from '@shared/annotate'
import type { KnowledgeCitation } from '@shared/knowledge'
import type { AutomationProposal } from '@shared/automations'
import type { InstructionsProposal } from '@shared/instructions'
import type { DotReaction } from '@shared/dot-menu'
import type { DotMade, DotSource, SetupProposal } from '@shared/dots'
import type { DotMemorySaved } from '@shared/dot-memory'
import type { StoredCall } from '@shared/dot-call'
import type { ComputerShot, SetupStep } from '@shared/computer'
import type { ComposerIntent } from './lib/intent'
import type { ChatPicture } from './features/pictures/chat-pictures'
import type { Goal } from '@shared/goal'
import type { ChatCopyRef } from '@shared/copies'
import type { OmittedChanges } from '@shared/file-changes'
import type { StepCode } from '@shared/step-code'
import type { MessageAuthor } from '@shared/together-chats'

export interface Project {
  id: string
  name: string
  /** Absolute folder path the brain works in. */
  path: string
  /** Folder icon color (one of FOLDER_COLORS). */
  color: string
  /** The user's own icon for this workspace (tinted folder, line icon, emoji, or the project's own icon). */
  icon?: ProjectIcon
  /** Chats under this project are folded away in the sidebar. */
  collapsed?: boolean
}

export type ToolStatus = 'running' | 'ok' | 'failed' | 'stopped'

export interface ToolStep {
  id: string
  kind: ToolKind
  title: string
  detail?: string
  status: ToolStatus
  summary?: string
  /** The engine's own tool name (task monitor counts). Missing on old saves. */
  tool?: string
  /** Epoch ms the step started / ended (live timer, "Processed for 13.4s"). */
  startedAt?: number
  endedAt?: number
  /** An edit or write: the lines it changed (the chat's code card). Missing on old saves: the plain row. */
  code?: StepCode
  /** Pictures this step took. Only on a chat being drawn (lib/step-pictures.ts), never saved. */
  pictures?: ChatPicture[]
}

export type TimelineItem =
  | {
      kind: 'user'
      id: string
      text: string
      attachments?: string[]
      /** Skill chips the user sent with it (names); the brain was told to read their SKILL.md. */
      skills?: string[]
      at?: number
      /** Sent in plan mode. */
      plan?: boolean
      /** Elements marked in the built-in browser (shown as chips; expanded for the brain). */
      annotations?: Annotation[]
      /** Text the user selected in the chat and asked about (shown muted above the user's text; sent as "> " blocks). */
      quotes?: string[]
      /** The intent chip it was sent with (Sites / Automation); the brain got one hidden line for it. */
      intent?: ComposerIntent
      /** This message started a goal with this turn limit (the bubble wears a Goal chip; edit and resend keeps it). */
      goalStart?: { limit: number }
      /** A quiet "keep going" turn of a goal: drawn as a small divider, never as the user's bubble. */
      goalTurn?: { turn: number; limit: number }
      /**
       * A dot's turn that the user did not type: a schedule or a watcher started it, or it carries the user's
       * answers to setup cards. Drawn as a divider with these words; `text` is what the AI was told.
       */
      trigger?: string
      /** A dot's turn another dot (or a group) started: who sent it (a dot id or 'you') and the group it was said in. */
      dotSource?: DotSource
      /** Matches a phone's voice turn, while text holds only the spoken words. */
      voiceCallId?: string
      /** Where this turn sits in the brain's session (edit and resend, Branch from here). */
      mark?: TurnMark
      /** The chat's `epoch` when the mark was made (an old epoch's marks are useless). */
      epoch?: number
      /** The AI this turn was sent to (`sessionKey`, src/shared/handoff.ts). Missing on old saves. */
      by?: string
      /** Spoken directly to the private computer lane. */
      liveSpeech?: true
      /** Model selected for this turn when the chat is still eligible for an automatic title. */
      titleModel?: string
      /**
       * Steered in while the brain worked (⌘Enter): 'pending' = sent, not read yet;
       * 'landed' = the brain read it here. Steered messages do not start a turn.
       */
      steer?: 'pending' | 'landed'
      /** Work together: a friend typed this into the chat (the bubble says who). Missing = its owner. */
      from?: MessageAuthor
      /** Sent while a question waited: it answered that question (Deny, with this message for the brain). */
      answers?: true
    }
  /** Plan mode: the brain's plan, drawn as the Plan card. */
  | { kind: 'plan'; id: string; text: string; state: PlanState; savedPath?: string }
  /** `raw` = the text as streamed while a goal's verdict block is being hidden from `text` (gone once done). */
  | {
      kind: 'text'; id: string; text: string; done: boolean; raw?: string; computerQuestion?: string
      chatSources?: import('@shared/chat-search').ChatSource[]
      /** The model its server said answered (shared/served-model.ts), shown under the reply. */
      servedBy?: string
    }
  | { kind: 'tools'; id: string; steps: ToolStep[]; startedAt?: number; endedAt?: number }
  | { kind: 'computer-note'; id: string; message: string; restartChrome?: string }
  | { kind: 'subscription-switch'; id: string; message: string }
  | { kind: 'error'; id: string; message: string; fatal: boolean; planLimit?: true; loginAgain?: 'claude' }
  | { kind: 'stopped'; id: string }
  /** A quiet line across the chat: "Started a fresh conversation" (/clear), "Conversation compressed ..." (/compact). */
  | { kind: 'marker'; id: string; label: string }
  /** /help: the list of / commands, shown in the chat (never sent to the brain). */
  | { kind: 'help'; id: string }
  /** End of a finished turn: "Worked for 12s" (Codex). `slow` = what a slow plain answer waited on. */
  | { kind: 'worked'; id: string; ms: number; slow?: import('@shared/engine').SlowStart }
  /** Work together: a friend's changes to files this chat touched arrived with a sync. */
  | { kind: 'together-note'; id: string; text: string }
  /** "Ask for approval": the brain wants to edit or run something. `id` = the engine's request id. */
  | { kind: 'approval'; id: string; toolKind: ToolKind; title: string; detail?: string; state: ApprovalState; heading?: string; allowLabel?: string; takeover?: true }
  /** Computer use took a screenshot: a compact card (the picture loads from main by id). */
  | { kind: 'screen'; id: string; shot: ComputerShot }
  /** Computer use needs the Mac's permissions: the Set up card. */
  | { kind: 'computer-setup'; id: string; missing: SetupStep[] }
  /**
   * What a turn changed (from Helm's git save points). `id` = the turn id.
   * No files + a note = "no save point here" (shown once per chat).
   */
  | { kind: 'changes'; id: string; files: FileChange[]; saved: boolean; note?: string; undone?: UndoOutcome; omitted?: OmittedChanges }
  /** Knowledge-base sources the answer used: small citation chips under it. */
  | { kind: 'sources'; id: string; sources: KnowledgeCitation[] }
  /**
   * The brain suggested an automation (propose_automation): the proposal card.
   * `id` = the tool call id. `createdId` = the user created it (the card says Created).
   */
  | { kind: 'automation'; id: string; proposal: AutomationProposal; createdId?: string }
  /** The AI's suggested instructions (propose_instructions). `savedAt` = the user saved them (the card says Saved). */
  | { kind: 'instructions'; id: string; proposal: InstructionsProposal; savedAt?: number }
  /**
   * A dot's setup cards (propose_setup). `answers[i]` = the user's answer to card i: 'yes' (Connect /
   * Confirm / Keep / Save), 'no' (Not now), or the option the user picked on a question card.
   * `sent` = the user's answers went back to the dot as one message.
   */
  | { kind: 'dot-setup'; id: string; proposal: SetupProposal; answers?: Record<number, string>; sent?: boolean }
  /** A dot made or changed a dot or a group (its tools): Open, Undo. `undone` = the user pressed Undo. */
  | { kind: 'dot-made'; id: string; made: DotMade; undone?: boolean }
  /** A dot saved, fixed or forgot a memory line (the quiet "Saved to memory" line). */
  | { kind: 'dot-memory'; id: string; saved: DotMemorySaved }
  /** Only in chats an older version saved (nothing makes one now): a screenshot file. Drawn on its step (lib/step-pictures.ts). */
  | { kind: 'roblox-shot'; id: string; path: string; at: number }
  /** ChatGPT generated an image (`path` is the file on this computer). */
  | { kind: 'generated-image'; id: string; path: string; /** Only when drawn: the turn's pictures behind this last one (lib/turn-pictures.ts). */ more?: readonly { id: string; path: string }[] }
  /** Only in chats an older version saved: console lines the AI read. Drawn as a step (lib/step-pictures.ts). */
  | { kind: 'roblox-console'; id: string; lines: { at: number; kind: 'output' | 'warning' | 'error'; text: string }[] }
  /** Goal mode: the brain said the goal is met (`summary` = its own one line). */
  | { kind: 'goal-reached'; id: string; goal: string; summary: string; turns: number; ms: number }

/** A message typed while the brain works (Enter): sent by itself when the turn ends. */
/** A skill chip in the composer (the brain is told to read its SKILL.md first). */
export interface SkillRef {
  name: string
  path: string
}

export interface QueuedMessage {
  liveId?: string
  id: string
  text: string
  at?: number
  attachments?: string[]
  /** Skill chips picked with it (sent with it, like a normal send). */
  skills?: SkillRef[]
  /** Queued in plan mode: it goes out as a plan message (never steered into a running turn). */
  plan?: boolean
  /** Queued as a goal: it starts one when it goes out (never steered into a running turn). */
  goal?: { limit: number }
  /** Elements marked in the built-in browser. */
  annotations?: Annotation[]
  intent?: ComposerIntent
  /** Text selected in the chat and asked about. */
  quotes?: string[]
  /** Work together: the friend who typed it. */
  from?: MessageAuthor
}

/** Live "files changed so far" of the running turn. */
export interface LiveChanges {
  files: number
  adds: number
  dels: number
}

/** open = waiting for Approve / Revise; approved = building; revised = the user asked for changes. */
export type PlanState = 'open' | 'approved' | 'revised'

export interface UndoOutcome {
  restored: string[]
  skipped: string[]
}

export type ApprovalState = 'waiting' | 'allowed' | 'denied'

export interface Usage {
  usedTokens: number
  limitTokens: number
  /** Model that reported the usage. Older saved counts may predate this field. */
  model?: string
  /** Instructions + tool definitions, measured from this session's first usage report (context popover). */
  fixed?: number
  /** The brain `fixed` was measured on (another brain = use the reference size). */
  fixedBrain?: BrainId
}

/** What the model is doing that shows no words yet (B2: real work shown as work). */
export interface ChatActivity {
  thinkingSince?: number
  writing?: { tool: string; file?: string; lines: number }
}

/**
 * A project in the Code sidebar: a name and a colour that
 * groups chats. Only where a chat is LISTED (Chat.groupId); where it runs (its folder) never changes.
 */
export interface SidebarGroup {
  id: string
  name: string
  color: string
  collapsed?: boolean
}

export interface Chat {
  keyModel?: string
  /** Off blocks both directions of past chat search. Missing on older chats means on. */
  chatSearch?: boolean
  private?: boolean
  incognito?: boolean
  /** Reactions to finished dot messages, keyed by timeline item id. */
  dotReactions?: Record<string, DotReaction>
  id: string
  calls?: StoredCall[]
  /** null = a chat without a project folder (it runs in its own ~/Helm/Chats folder). */
  projectId: string | null
  /** Listed under this sidebar project (SidebarGroup) instead of its folder's section or Chats. */
  groupId?: string
  /** The folder Helm made for a no-folder chat (set on first send). */
  dir?: string
  /** Own copy: this chat works in a private git worktree of its project (chatDir returns it). */
  copy?: ChatCopyRef
  /** Told to the brain with the next message (e.g. "the user undid your changes"). */
  pendingNote?: string
  /** A dot's chat that runs on the user's dots computer (shared/dots-link.ts): mirrored here, never saved, never run
* here. */
  remote?: true
  title: string
  /** Number of early exchanges checked for a title. Absent for manually named and older chats. */
  titleProgress?: number
  brain: BrainId
  access: AccessMode
  /** Model + effort for this chat (see src/shared/models.ts). Missing (old saves) = the user's last choice for the
* brain. */
  model?: string
  effort?: string
  /** ChatGPT's Fast switch is on for this chat (used only when its model offers Fast). */
  fast?: boolean
  timeline: TimelineItem[]
  /** A turn is running right now. */
  running: boolean
  /** Finished while the user was looking elsewhere: waiting on their answer. */
  needsYou: boolean
  /** When the user last looked at (or marked done) an answer that waited on the user: the Needs you page counts and
* lists these. */
  handledAt?: number
  /** Pinned to the top of its sidebar list (right-click > Pin to top). */
  pinned?: boolean
  /** Archived at this time: hidden everywhere but the Archive page, everything kept (`isArchived` in store.ts). */
  archivedAt?: number
  usage?: Usage
  /** Messages waiting to be sent when the running turn ends (oldest first). */
  queue?: QueuedMessage[]
  /** The user pressed Stop: the queue waits for the user instead of sending by itself. */
  queuePaused?: boolean
  /** Files changed so far in the running turn (status capsule). */
  live?: LiveChanges
  /** Output tokens of the running turn, when the brain really reports them (the live line). */
  turnTokens?: number
  /** The silence clock: what this running turn has waited on with nothing happening (main's `waiting` event). */
  waiting?: TurnWait
  /** Real work with no words yet, for the live line: thinking since (ms), a tool call being written. */
  activity?: ChatActivity
  /** Engine session id, for resuming after a restart. Only ever handed to the AI that made it (`sessionOwner`). */
  sessionId?: string
  /** The AI that made `sessionId` (`sessionKey`, src/shared/handoff.ts). Missing on old saves = the chat's AI. */
  sessionOwner?: string
  /** Conversation codes of AIs this chat switched away from, by `sessionKey`: taken back if the user returns to one. */
  parked?: Record<string, string>
  /** A /compact is running (the chat is `running` too). */
  compacting?: boolean
  /** That compact started by itself (Settings > General > Compact long chats): its divider says so quietly. */
  autoCompact?: boolean
  /** A dot's compact in the background (lib/auto-compact.ts dotCompactDue): no divider, no status, no error shown. */
  quietCompact?: boolean
  /** Brain + access + model + effort the engine chat was started with (undefined = not started). */
  engine?: { brain: BrainId; access: AccessMode; model?: string; effort?: string }
  /** The model the server last said answered, and the model the chat asked for then (the button's tooltip). */
  servedBy?: { model: string; for?: string }
  /**
   * Bumped whenever the brain's session no longer holds the old turns (brain
   * switched, fresh restart): marks from an older epoch cannot be cut at.
   */
  epoch?: number
  /** /clear: the id of its divider. Everything up to and including it stays saved but off the screen until Show. */
  hiddenThrough?: string
  /** The next engine start must cut the session here (set by edit and resend / Branch from here). */
  restart?: CutPoint
  /** This chat was branched from that chat. */
  branchedFrom?: string
  /** An automation run (main ran it; Automations page + the sidebar's Automations group). */
  automation?: { id: string; runId: string; name: string }
  /** Task monitor: the brain's plan, the cached recap, added sources, panel open (saved with the chat). */
  monitor?: ChatMonitor
  /** Goal mode: the goal and its turn count (it stays after it ends, for the task monitor). */
  goal?: Goal
  createdAt: number
  updatedAt: number
}
