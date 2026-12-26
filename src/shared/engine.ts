/**
 * THE ENGINE CONTRACT.
 *
 * Every "brain" Helm can drive (Claude via the official CLI, DeepSeek via Pi,
 * the FakeEngine for tests) implements `Engine`. The main process only ever
 * talks to brains through this file, and the renderer only ever sees the
 * `EngineEvent` union below (forwarded over IPC, see ./ipc.ts).
 *
 * Changing this file affects every builder. Treat it as integration-owned:
 * add fields in a backwards-compatible way.
 */

import type { BrowserAccess } from './browser'
import type { SitesAccess } from './sites'
import type { KnowledgeAccess, KnowledgeCitation } from './knowledge'
import type { AutomationProposal } from './automations'
import type { OmittedChanges } from './file-changes'
import type { InstructionsProposal } from './instructions'
import type { DotMade, SetupProposal } from './dots'
import type { DotMemoryContext, DotMemorySaved } from './dot-memory'
import type { ComputerAccess, ComputerShot, SetupStep } from './computer'
import type { StepCode } from './step-code'

/** Which brain a chat runs on. */
/** 'cli' = a subscription (ChatGPT, Google AI, Copilot) on the vendor's official program (./subscriptions.ts). */
export type BrainId = 'claude' | 'deepseek' | 'cli'

export interface BrainInfo {
  id: BrainId
  /** Short name for the brain picker. */
  label: string
  /** Model name shown next to the label, e.g. "DeepSeek-V4.1-Flash". */
  model: string
}

export const BRAINS: readonly BrainInfo[] = [
  { id: 'claude', label: 'Claude', model: 'Claude' },
  { id: 'deepseek', label: 'DeepSeek', model: 'DeepSeek-V4.1-Flash' },
  { id: 'cli', label: 'ChatGPT', model: 'ChatGPT' }
] as const

/**
 * Access level for a chat. Both have the whole computer.
 * - `full`: "Bypass permissions": nothing waits for a card, from any source (the default for new chats).
 * - `ask`:  "Ask for approval": before an edit, a command or a risky step an
 *           `approval-request` waits for the answer. Reading and searching (and the
 *           built-in browser) never ask.
 */
export type AccessMode = 'full' | 'ask'
export const DEFAULT_ACCESS: AccessMode = 'full'
/** The two modes as people read them, everywhere. */
export const ACCESS_TEXT: Record<AccessMode, { label: string; hint: string }> = {
  full: { label: 'Bypass permissions', hint: 'Does everything without asking' },
  ask: { label: 'Ask for approval', hint: 'Asks before file changes, commands and risky steps' }
}

/** What kind of step a tool call is; drives the icon in the "Ran 4 tools" fold. */
export type ToolKind = 'read' | 'write' | 'edit' | 'bash' | 'search' | 'computer' | 'other'

export interface StarterSkillsAccess {
  /** The built-in skills folder (real files, outside the asar). Only reading inside it skips approval. */
  dir: string
  /** More folders whose reading never asks: the skill market's `~/Helm/Skills`. */
  extraDirs?: string[]
  /** The few lines added to the system prompt. */
  note: string
  /** Last on the AI's PATH, so the built-in skills that run Node still work on a computer with no Node: `nodePath` is Helm's Electron as Node. */
  nodeFallback?: { binDir: string; nodePath: string }
  /** Python must not write __pycache__ next to scripts it runs: these live inside the signed app. */
  noPythonCache?: boolean
}

/** A chat Tinihero starts by itself to read and answer once. */
export interface ReaderRole {
  name: string
}

export interface StartChatOptions {
  memory?: { url: string; headers: Record<string, string>; runDir: string
    /** What a new conversation is told of the user's notes, again (the earlier conversation was gone). */
    begin?: () => Promise<string> }
  /** Explicit API billing selection for this task. Never inferred from readiness. */
  keyModel?: string
  /** Helm's own id for this chat (stable across app restarts). Every event carries it. */
  chatId: string
  /** Absolute path of the project folder the brain works in (its cwd). */
  projectDir: string
  access: AccessMode
  /**
   * Resume an earlier conversation: the `sessionId` the engine reported in a
   * previous `session` event. Omit to start fresh.
   */
  resumeSessionId?: string
  /** Model (engine-specific: Claude `--model` alias, Pi model id). See ./models.ts. Omit = the brain's default. */
  model?: string
  /** Effort / thinking level (Claude `--effort`, Pi `--thinking`). See ./models.ts. Omit = the brain's default. */
  effort?: string
  liveMode?: 'fast'
  pilotOnly?: boolean
  helperReady?: () => void
  chatSearch?: import('./chat-search').ChatSearchAccess
  /** Let the native Codex engine prepare a summary in the background on supported models. */
  backgroundCompact?: boolean
  /**
   * Helm's instructions (the editable `~/Helm/instructions.md`). The engine puts them
   * first in the system prompt, then the browser lines, then the project's CLAUDE.md /
   * AGENTS.md. Omit = the built-in default (src/shared/starter-note.md).
   */
  instructions?: string
  /**
   * A dot's chat (shared/dots.ts): its tool (propose_setup) is listed, and every tool call and
   * command goes to the shell guard, which stops sending, posting and spending for the user's OK.
   */
  /** `memory` = what this message is given from the dot's memory (DotMemoryFeed puts it in front of the words). */
  dot?: { id: string; setup?: boolean; memory?: (message: string) => DotMemoryContext }
  /**
   * The built-in browser's control API. When set, the engine gives its AI the
   * browser tools (Claude: helm-browser MCP server; Pi: `helm-browser` on PATH)
   * and the browser lines of the starter note. Undefined = no browser.
   */
  browser?: BrowserAccess
  /**
   * Sites' control API. When set, the engine gives its AI the sites tools (Claude:
   * helm-sites MCP server; Pi: `helm-sites` on PATH) and their note: start/stop dev servers through Helm.
   */
  sites?: SitesAccess
  /**
   * Knowledge bases attached to this chat (or its workspace). When set, the engine
   * gives its AI knowledge_search / knowledge_read (Claude: helm-knowledge MCP
   * server; Pi: `helm-knowledge` on PATH) and 2-3 note lines naming the bases.
   */
  knowledge?: KnowledgeAccess
  /**
   * Work together's file locks (src/main/together/locks.ts): the base URL of Helm's local
   * lock endpoint. When set, the engine asks it before every file edit (Claude: a
   * PreToolUse HTTP hook; Pi: Helm's helm-locks extension) and a refusal reaches the AI
   * as one plain line ("Parker's Helm is editing app/page.tsx; wait or ask").
   */
  locks?: LocksAccess
  /** The shell guard: keystrokes from the shell are refused, deleting outside the task asks first. */
  guard?: GuardAccess
  /** Helm's built-in skills that are on: the note every chat gets, and the folder that reads never ask about. */
  starterSkills?: StarterSkillsAccess
  /** Helm's own bundled document writer, for Pi on machines without a shell. */
  documentTool?: { nodePath: string; script: string }
  /**
   * Computer use (Mac): the `computer` tool (Claude: helm-computer MCP server; Pi:
   * `helm-computer` on PATH + a short note). Main's ComputerService enforces its safety.
   */
  computer?: ComputerAccess
  /** Why `computer` is missing (Settings off, not on this computer, a chat that only reads): told to the AI so it says so instead of guessing. */
  computerOff?: string
  /** Connectors that are on for this chat (both brains; never a chat that only reads). */
  connectors?: ConnectorLaunch
  /** This chat only reads (a Repo Wiki page writer): a short note, and only reading/searching tools (+ the browser). */
  reader?: ReaderRole
  /**
   * Start from `resumeSessionId` CUT at this point, always as a NEW session (the
   * old session stays as it was). Used by "edit and resend" and "Branch from here".
   * Built from the `turn-mark` events (see src/shared/rewind.ts).
   */
  resumeAt?: CutPoint
}

/**
 * A chat's connectors. `servers()` reads the user's Claude Code config fresh each time the
 * brain starts; the definitions can hold tokens, so never log them or put them on a
 * command line (they go in a private file under `runDir`).
 */
export interface ConnectorLaunch {
  /** Claude: the --mcp-config entries (signed-in servers carry a headersHelper, never a token). */
  servers(): Promise<Record<string, Record<string, unknown>>> | Record<string, Record<string, unknown>>
  /** The process started with this `servers()` answer is gone: its headersHelper gets no more headers. */
  release?(servers: Record<string, Record<string, unknown>>): void
  runDir: string
  /** The environment Claude Code expands `${VAR}` in a definition from (Pi chats expand them the same way). */
  env?(): Record<string, string | undefined>
  /** The chat's resolved server set with fresh sign-in headers (`ConnectorService.resolvedServers`): what Pi registers. */
  resolve?(): Promise<import('./connectors').ResolvedServer[]>
}

/**
 * Helm's shell guard (src/main/shell-guard): the endpoint both brains ask before a command runs
 * (engines append `/claude/<chatId>` or `/pi/<chatId>`). `cage`: a hidden test run of a real model on the
 * fake Mac, where nothing but the computer tool can run.
 */
export interface GuardAccess {
  url: string
  cage?: boolean
  /** Claude's hook: a Node runtime (Helm's own Electron) and the script it runs. */
  runner?: GuardHookRunner
  /** What helm-tools needs to judge this chat's commands by itself (undefined = every command goes to Helm). */
  judge?: (chatId: string) => string | undefined
}

export interface GuardHookRunner {
  node: string
  script: string
  /** helm-tools, when it is there: the same hook without starting Electron for every command. */
  native?: string
  /** With `native`: the rules run in the hook, and only a command that needs a card reaches Helm. */
  judge?: string
  /** With `native`: the local socket or pipe of the guard's server. */
  socket?: string
}

/** Work together: Helm's local lock endpoint (engines append `/claude/<chatId>` or `/pi/<chatId>`). */
export interface LocksAccess {
  url: string
}

/**
 * Where to cut a conversation. Each engine reads its own field:
 * - Claude: `after` = keep through the turn whose mark had this `after`
 *   (`--resume <id> --resume-session-at <uuid> --fork-session`). Missing = nothing kept: a fresh session.
 * - Pi: `before` = drop the turn whose mark had this `before` and everything after it
 *   (Pi's `fork` command). Missing = keep everything (a plain copy, `--fork <file>`).
 */
export interface CutPoint {
  after?: string
  before?: string
}

/** Where a turn sits in the engine's own session, reported once per turn (`turn-mark`). */
export interface TurnMark {
  /** Claude: uuid of the last message of the turn. */
  after?: string
  /** Pi: entry id of the turn's user message. */
  before?: string
}

export interface UserMessage {
  /** Local context for this engine only. Kept out of the visible message, titles and handoffs. */
  memoryBlock?: string
  text: string
  /** The visible chat, used only when the program (Claude, ChatGPT, Google AI) cannot open the earlier conversation. */
  subscriptionContext?: string
  /** Absolute paths of files the user attached. */
  attachments?: string[]
  /**
   * Plan mode for this turn: the brain may only read and must answer with a plan
   * (Claude: permission mode "plan" + ExitPlanMode; Pi: read-only tools + a plan
   * instruction). The plan arrives as a `plan` event.
   */
  plan?: boolean
  /**
   * ChatGPT's Fast switch: the speed tier to ask for this turn (Codex `serviceTier`, "priority").
   * Absent = normal speed. Other brains ignore it.
   */
  fast?: string
}

export interface EngineHealth {
  /** false = show the small offline dot next to this brain in the picker. */
  ok: boolean
  /** Plain-English reason when not ok (e.g. "Tailscale is off"). Never contains secrets. */
  detail?: string
  /** Epoch ms when the check ran. */
  checkedAt: number
  /**
   * Per model, when a brain runs several providers (the Pi brain): a model whose
   * key is missing or whose server is unreachable shows "Offline" on its own row.
   */
  models?: Record<string, { ok: boolean; detail?: string }>
}

/** Why a turn ended. */
export type TurnEndReason = 'complete' | 'cancelled' | 'error'

/**
 * What a running turn has been waiting on with nothing happening. Sent as `waiting` once a turn has been
 * quiet for a minute, again when this changes, and `null` when work shows again.
 */
export interface TurnWait {
  /** model = a reply from the AI service; thinking = the model is thinking (it shows no words); tool = a step still running. */
  on: 'model' | 'thinking' | 'tool'
  /** Epoch ms of the last real progress: the screen counts the quiet time from here. */
  since: number
  /** on 'tool': the step's title ("Run npm run build"). */
  tool?: string
  /** The brain itself is trying the request again: try `attempt` (2 = the first retry). */
  attempt?: number
  /** ...of at most this many tries, when the brain says. */
  of?: number
  /** Helm cut the quiet request and asked the AI to carry on (once per turn). */
  restarted?: boolean
}

/**
 * Raw signs of life from a brain while a turn runs (engines send them; ChatManager's silence
 * clock reads them). Only `thinking` and `writing` reach the screen (B2: real work shown as work).
 */
export type TurnActivity =
  /** A request to the AI service started (or started again). */
  | { kind: 'request' }
  /** The AI service only said "still here" (a keep-alive): NOT progress. */
  | { kind: 'keepalive' }
  /** The model opened or closed a thinking block (the user's Opus shows no thinking words, only this). */
  | { kind: 'thinking'; open: boolean }
  /** The model is writing a tool call: `lines` of it so far (a long file in one write). */
  | { kind: 'writing'; tool: string; file?: string; lines: number }
  /** The brain retries the request itself (Claude's `api_retry`, Pi's `auto_retry_start`). */
  | { kind: 'retry'; attempt: number; of?: number; error?: string }
  /** A tool is still running (Claude's `tool_progress` heartbeat). NOT progress. */
  | { kind: 'tool-wait'; tool: string; seconds: number }
  /** When the plain steps of a request happened, for the timing log (main's turn-timing.ts). Never progress, never on screen. */
  | ({ kind: 'timing' } & TimingMark)

export type TimingMark =
  /** The request left Helm. `level` = the thinking level in it ('none' = no such field). */
  | { mark: 'request'; level?: string }
  /** The first real data of the reply (keep-alives do not count). */
  | { mark: 'first-sign' }
  /** Thinking opened or closed, on an engine that shows it nowhere else. */
  | { mark: 'thinking'; open: boolean }
  /** What one reply cost: all it wrote, and how much of that was thinking when the service says so. */
  | { mark: 'tokens'; reply: string; output: number; thinking?: number }

/** Why a plain answer took long: the longer of the wait for the model's first output and its thinking (over 5 s only). */
export interface SlowStart {
  on: 'model' | 'thinking'
  ms: number
}

/**
 * Everything a brain streams back while it works. Every event carries `chatId`
 * so one IPC channel can serve many chats at once.
 */
export type EngineEvent =
  /** Waiting requests that were cancelled, or lines she never got to say. */
  | { type: 'live-discard'; chatId: string; ids: string[] }
  | { type: 'live-speech'; chatId: string; id: string; text: string; preview?: boolean
      /** Continue this same row with the selected chat model, or steer its current turn. */
      turn?: { completed: string[]; followup: boolean; plan: boolean; background: true
        /** The user cancelled this earlier request of the running turn. Pass that on. It is not a new task. */
        drop?: string
        /** Why the fast model passed it on, and the window it had in front. */
        reason?: string; resume?: string; desktop?: true; view?: { app: string; text: string } } }
  /** The engine's own session id (store it; pass back as `resumeSessionId` to resume). */
  | { type: 'session'; chatId: string; sessionId: string; replacesContext?: true
      /** The earlier conversation was gone: this one was told the visible chat (true) or starts empty (false). */
      reloaded?: boolean }
  /** A chunk of assistant text. Append `text` to message `messageId`. */
  | { type: 'text-delta'; chatId: string; messageId: string; text: string }
  /** An assistant message is complete. `text` is the full final text of that message. */
  | {
      type: 'message-done'; chatId: string; messageId: string; text: string
      chatSources?: import('./chat-search').ChatSource[]
      computerQuestion?: string
      /** The model the server says answered (its reply's `model`), when it names one (shared/served-model.ts). */
      servedBy?: string
    }
  /** A tool call began. `title` is short ("Read package.json"), `detail` optional (command, path...). */
  | {
      type: 'tool-start'
      chatId: string
      id: string
      kind: ToolKind
      title: string
      detail?: string
      /** The engine's own tool name ("Read", "bash", "mcp__helm-browser__navigate"...): the task monitor counts by it. */
      tool?: string
      /** An edit or write: the code it is about to change (the chat's live code card). */
      code?: StepCode
    }
  /**
   * A tool call finished. `summary` is one short line ("42 lines", "exit 1"). `title` = a
   * better title known only now (computer steps: "Clicked in Finder"); it replaces the start's.
   * `code` = the same change with real line numbers, when the brain reports them.
   */
  | { type: 'tool-end'; chatId: string; id: string; ok: boolean; summary?: string; title?: string; detail?: string; code?: StepCode }
  /**
   * Context meter: how full the brain's context window is. `turnOutputTokens` = what the
   * model has written so far this turn, when the brain really reports it (the live line).
   */
  | { type: 'usage'; chatId: string; usedTokens: number; limitTokens: number; turnOutputTokens?: number }
  /** Something went wrong. `fatal` = the chat cannot continue without restarting. Never contains secrets. */
  | { type: 'error'; chatId: string; message: string; fatal?: boolean; contextOverflow?: true; /** The maker refused the login: the chat offers to log in again. */ loginAgain?: 'claude'; /** A monthly plan is used up: the chat offers the maker's API key. */ planLimit?: true }
  | { type: 'computer-note'; chatId: string; message: string; restartChrome?: string }
  | { type: 'subscription-switch'; chatId: string; message: string }
  /**
   * "Ask for approval": the brain wants to edit a file or run a command and is waiting.
   * Answer with `EngineChat.respond(requestId, allow)`. `toolId` links it to the
   * matching `tool-start` row when the engine knows it.
   */
  | {
      type: 'approval-request'
      chatId: string
      requestId: string
      kind: ToolKind
      title: string
      detail?: string
      toolId?: string
      /** Card heading instead of "<brain> wants to <noun>" (computer use: "Helm wants to use your computer"). */
      heading?: string
      /** The Allow button's words ("Send form"). */
      allowLabel?: string
      /**
       * A dot needs the user in its own computer (the dots computer): the card offers Take control
       * instead of Allow; Done answers it allowed, Cancel denied (shared/dot-screen.ts).
       */
      takeover?: true
    }
  /** An approval request was answered (by the user, or auto-denied because the turn was stopped). */
  | { type: 'approval-done'; chatId: string; requestId: string; allowed: boolean }
  /**
   * What this turn changed in the chat's folder, from Helm's git save points
   * (added by ChatManager, not by engines). Sent just before `turn-done`.
   * `saved` = a save point exists, so Undo works. `note` explains a missing one.
   */
  | { type: 'changes'; chatId: string; turnId: string; saved: boolean; files: FileChange[]; note?: string; omitted?: OmittedChanges }
  /**
   * The conversation was shrunk (/compact). Token counts when the engine knows them
   * (Claude: pre/post tokens; Pi: tokensBefore / estimatedTokensAfter).
   */
  | { type: 'compacted'; chatId: string; tokensBefore?: number; tokensAfter?: number }
  /**
   * Live "files changed so far" while a turn runs (added by ChatManager from the
   * save point, not by engines). Drives the status capsule above the composer.
   */
  | { type: 'changes-live'; chatId: string; files: number; adds: number; dels: number }
  /** A message sent with `EngineChat.steer()` reached the brain mid-turn (it is reading it now). */
  | { type: 'steered'; chatId: string; steerId: string }
  /** Where this turn sits in the engine's session (for edit-and-resend and branching). Sent before `turn-done`. */
  | { type: 'turn-mark'; chatId: string; mark: TurnMark }
  /** Knowledge-base sources the AI used this turn (added by ChatManager before `turn-done`): citation chips under the answer. */
  | { type: 'knowledge-sources'; chatId: string; sources: KnowledgeCitation[] }
  /**
   * Plan mode: the brain's finished plan (markdown). `messageId` = an assistant text
   * message that IS the plan (the screen shows the plan card instead of it).
   */
  | { type: 'plan'; chatId: string; text: string; messageId?: string }
  /**
   * The brain's working plan (task monitor's checklist). Claude: its TaskCreate /
   * TaskUpdate tools; Pi: the `helm-plan` command. `replace` = this is the whole
   * plan now; `merge` = add or update these items by id (status 'removed' drops one).
   */
  | { type: 'todos'; chatId: string; mode: 'replace' | 'merge'; items: TodoItem[] }
  /**
   * The brain suggested a scheduled automation (`propose_automation`). Nothing is
   * created: the chat shows a proposal card (Create automation / Edit first).
   * `id` = the tool call's id (one card per call).
   */
  | { type: 'automation-proposal'; chatId: string; id: string; proposal: AutomationProposal }
  /**
   * The brain suggested new Helm instructions (`propose_instructions`). Nothing is
   * saved: the chat shows the instructions card (Save instructions / Edit first).
   */
  | { type: 'instructions-proposal'; chatId: string; id: string; proposal: InstructionsProposal }
  /**
   * A dot's setup interview (`propose_setup`, dots' chats only): cards the user confirms one by one
   * (shared/dots.ts). Nothing is saved until the user presses a button. `id` = the tool call's id.
   */
  | { type: 'dot-setup'; chatId: string; id: string; proposal: SetupProposal }
  /** A dot made or changed a dot or a group with its tools: the card in its chat (Open, Undo). */
  | { type: 'dot-made'; chatId: string; id: string; made: DotMade }
  /** A dot saved, fixed or forgot a memory line: the quiet "Saved to memory" line in its chat. */
  | { type: 'dot-memory'; chatId: string; id: string; saved: DotMemorySaved }
  /** Computer use took a screenshot (main's ComputerService): a compact card in the chat + the task monitor's Screen. */
  | { type: 'computer-shot'; chatId: string; shot: ComputerShot }
  /**
   * ChatGPT (Codex) finished generating an image. `path` is the file Codex saved
   * (or one Helm wrote from the inline bytes). The chat shows the picture.
   */
  | { type: 'generated-image'; chatId: string; id: string; path: string }
  /** The AI tried computer use without the Mac's permissions: the chat shows the Set up card. */
  | { type: 'computer-setup'; chatId: string; missing: SetupStep[] }
  /** Signs of life from the brain (see TurnActivity). Engines send them; only thinking/writing reach the screen. */
  | { type: 'activity'; chatId: string; activity: TurnActivity }
  /** The silence clock (added by ChatManager, not by engines): what a quiet turn waits on, `null` = work shows again. */
  | { type: 'waiting'; chatId: string; wait: TurnWait | null }
  /** The turn is over (always the last event of a `send` or `compact`). */
  | { type: 'turn-done'; chatId: string; reason: TurnEndReason; /** The chat's own AI never saw this turn. */ pilot?: true; /** Added by ChatManager. */ slow?: SlowStart }

export type TodoStatus = 'pending' | 'in_progress' | 'done' | 'removed'

/** One item of the brain's plan. On `merge`, a missing `text` / `status` keeps the old one (new items: '' / pending). */
export interface TodoItem {
  id: string
  text?: string
  status?: TodoStatus
}

/**
 * The plan lines both brains get (after Helm's instructions). Short on purpose:
 * a plan for multi-step work only, never for a simple question.
 */
export const PLAN_NOTE_CLAUDE = 'For multi-step work, find the helm-plan checklist with ToolSearch. Send the full list and update it as steps start and finish.'

export const PLAN_NOTE_PI = `## Plan
- Several steps: keep a short plan (3-7 items) the user watches as a checklist: \`helm-plan set "First" "Second" ...\` once, then \`helm-plan start 2\` / \`helm-plan done 2\` as you go (\`helm-plan help\`). Not for simple questions or one-step jobs.`

/**
 * The reply guide is shared by the command-line engines and Pi, for Code chats and Dots. Every request
 * carries it: keep it lean.
 */
export const REPLY_GUIDE = `## Replies
- Lead with the answer. Plain words, short paragraphs; bullets for real lists, numbered steps for an order, tables for comparisons. No filler; emoji only if the user does.
- While working, one short line only when the plan changes or there is news (at most every four to six steps), in the past tense ("Found the store list on their site."), never "I will".
- Rich blocks in chat: fence \`sheet\` (CSV with a header, or JSON {title, columns, rows}), \`chart\` (JSON {title, type: line|bar|area|pie, labels, series: [{name, values}]}), \`html\` (a small self-contained tool or animation, no external files), \`svg\` (a diagram with a viewBox and a title).`

/** One file a turn changed. */
export interface FileChange {
  /** Path from the git repo's top folder (what git and Undo use). */
  path: string
  /** Path from the chat's own folder (what the screen shows). */
  name: string
  status: 'added' | 'modified' | 'deleted'
  adds: number
  dels: number
  binary?: boolean
  /** Size of a document or other chat attachment when the turn finished. */
  bytes?: number
}

/** What the bottom bar shows about a chat's folder. */
export interface WorkspaceInfo {
  exists: boolean
  isRepo: boolean
  /** Current branch (or short commit id when detached). */
  branch?: string
  /** A folder Helm made for a chat without a project (~/Helm/Chats/...). */
  helmManaged: boolean
}

export type EngineEventType = EngineEvent['type']

export type EmitEvent = (event: EngineEvent) => void

/** One live conversation with a brain, inside one project folder. */
export interface EngineChat {
  readonly chatId: string
  /** Start the process ahead of the first message, sending nothing to the model. Quiet: a failure just means the first send starts it. */
  warm?(forLive?: boolean): void
  /** Latest session id reported by the engine (undefined until the first `session` event). */
  readonly sessionId: string | undefined
  /**
   * Send a user message and run one turn. Events stream through the `emit`
   * callback given to `startChat`. Resolves after the `turn-done` event was
   * emitted. Problems are reported as `error` events, not thrown, except when
   * a turn is already running (that throws `ChatBusyError`).
   */
  send(message: UserMessage): Promise<void>
  /**
   * Answer an `approval-request`. Emits `approval-done`. Unknown or already
   * answered ids are ignored. Pending requests are denied automatically when the
   * turn is cancelled or the chat is disposed.
   */
  respond(requestId: string, allow: boolean): Promise<void>
  /**
   * Shrink the conversation to save context (/compact). Runs like a turn: emits
   * `compacted` (or an `error` that says why not), then `turn-done`. Throws
   * `ChatBusyError` while a turn runs.
   */
  compact(): Promise<void>
  /**
   * Steer: slip a message into the RUNNING turn without stopping it. The brain
   * reads it at its next step (after the current tool calls) and a `steered`
   * event follows. Returns false when there is no running turn to steer (send
   * it normally instead). Optional: engines without it cannot steer.
   */
  steer?(message: UserMessage, steerId: string): Promise<boolean>
  /**
   * The user typed a message while an approval waited: every open approval of this chat is answered
   * Deny, telling the brain `reason` where the protocol can carry it. Returns how many there were.
   */
  denyPending?(reason: string): Promise<number>
  /** Stop the running turn (if any). Results in `turn-done` with reason `cancelled`. */
  cancel(): Promise<void>
  /**
   * The silence clock: the brain's request has been quiet too long. `{ note }` = cut the quiet
   * request and carry on in the SAME turn with this hidden note; `{ error }` = end the turn with
   * this error (reason `error`, so the user's queued messages go out). Optional: without it ChatManager
   * sends the error itself and stops the turn.
   */
  unstick?(how: { note: string } | { error: string }): Promise<void>
  /** Kill any child process and free resources. The chat cannot be used afterwards. */
  dispose(): Promise<void>
  /** The brain's child process id while it runs (task monitor: the commands it started). Optional. */
  childPid?(): number | undefined
}

/**
 * One question outside the chat for a recap, title or Live advice.
 * Return plain text and keep no session.
 */
export interface OneShotRequest {
  prompt: string
  /** The chat's model. Claude uses Haiku except for Live advice. */
  model?: string
  /** Folder to run in (a scratch folder: the brain reads nothing). */
  cwd: string
  timeoutMs?: number
  /** Titles and Live advice use a Claude account login even when the chat has an Anthropic key. */
  purpose?: 'title' | 'live'
}

/** A brain. One instance per brain; it can run many chats at once. */
export interface Engine {
  readonly brain: BrainId
  /** An open chat of this engine can be started ahead of its first message, with no side effects (ChatManager.warm). */
  readonly warms?: boolean
  /** Cheap reachability check (binary present, logged in, gate reachable...). Drives the offline dot. */
  health(): Promise<EngineHealth>
  /** Open a chat (fresh, or resumed when `opts.resumeSessionId` is set). Does not send anything yet. */
  startChat(opts: StartChatOptions, emit: EmitEvent): Promise<EngineChat>
  /** One cheap question (see OneShotRequest). Rejects with a plain message. Optional. */
  oneShot?(req: OneShotRequest): Promise<string>
  /** Release engine-owned processes after the last chat closes. */
  dispose?(): Promise<void>
}

/** What a brain is told when the user presses Deny (both engines). */
export const DENIED_MESSAGE = 'The user said no to this. Do not try it another way; ask them what they want instead.'
/** The Deny given when the user sends a message while an approval waits (the message itself is steered in right
* after). */
export const ANSWERED_BY_MESSAGE = 'The user did not allow this. Instead they sent you a message, which comes next: read it and do what it says.'
/** The tool row's summary for a denied step. */
export const DENIED_SUMMARY = 'Not allowed'

export class ChatBusyError extends Error {
  constructor(chatId: string) {
    super(`Chat ${chatId} is already running a turn`)
    this.name = 'ChatBusyError'
  }
}

/** Percent (0-100, whole number) for the context meter. */
export function usagePercent(usedTokens: number, limitTokens: number): number {
  if (limitTokens <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((usedTokens / limitTokens) * 100)))
}
