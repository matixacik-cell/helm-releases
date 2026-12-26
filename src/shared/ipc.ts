/**
 * IPC contract between the main process and the renderer.
 * The preload script (src/preload/index.ts) exposes `HelmApi` as `window.helm`.
 */
import type { ChromeStatus } from './chrome'
import type { ArtifactPath, ArtifactPreview } from './artifacts'
import type { UpdateFailure } from './update-failure'
import type { TokenActivity } from './token-activity'
import type { SavedDotChat } from './saved-timeline'
import type {
  AccessMode,
  BrainId,
  CutPoint,
  EngineEvent,
  EngineHealth,
  FileChange,
  UserMessage,
  WorkspaceInfo
} from './engine'
import type { HelmBrowserApi } from './browser'
import type { HelmSitesApi } from './sites'
import type { HelmCopiesApi } from './copies'
import type { HelmTerminalApi } from './terminal'
import type { HelmKnowledgeApi } from './knowledge'
import type { ProjectIcon } from './project-icon'
import type { ConnectionTest, HelmSettings, SystemInfo } from './settings'
import type { ApiKeyProvider, ConnectApiKeyResult, FoundApiKey, KeyConnectionId } from './api-key-providers'
import type { BrainSetup, ProviderId } from './providers'
import type { LocalServerId, ScanSource } from './local-servers'
import type { AccountSignInProgress, SubscriptionAccountAction, SubscriptionAccountsView } from './subscription-accounts'
import type { LoginId, SubscriptionId, SubscriptionProgress, SubscriptionState } from './subscriptions'
import type { WikiApi } from './wiki'
import type { ComputerSetupState, ComputerStatus, ComputerTest } from './computer'
import type { ConnectorsApi } from './connectors'
import type { SkillMarketApi } from './skill-market'
import type { DictationErrorCode, DictationEvent, DictationStart, DictationStatus, ModelKind, SmartResult, SpeechModelStatus } from './dictation'
import type { AutomationsApi } from './automations'
import type { DotsApi } from './dots'
import type { DotsRemoteApi } from './dots-link'
import type { HeroComputerApi } from './hero-computer'
import type { TogetherApi } from './together'
import type { FriendChatsApi } from './together-chats'
import type { PhoneLinkApi } from './phone-link'
import type { IslandHostApi } from './island'
import type { PicturesApi } from './pictures'
import type { BuddyPacks } from './buddy'

/** IPC channel names. invoke = renderer asks, main answers. push = main -> renderer. */
/** What a path on disk is (symlinks followed); `missing` also covers unreadable paths. */
export type PathKind = 'folder' | 'file' | 'missing'

export const IPC = {
  /** invoke() -> AppInfo */
  vault: 'helm:settings:vault',
  appInfo: 'helm:app:info',
  /** invoke({ color, symbolColor }) -> void. Windows only: recolor the caption buttons (title bar overlay). */
  appTitleBar: 'helm:app:title-bar',
  /** invoke(brain: BrainId) -> EngineHealth */
  engineHealth: 'helm:engine:health',
  /** invoke(host: string) -> string | null (a public site's own favicon as a data: URL, for source chips) */
  webFavicon: 'helm:web:favicon',
  /** invoke(StartChatRequest) -> StartChatResult */
  chatStart: 'helm:chat:start',
  chatWarm: 'helm:chat:warm',
  /** invoke(SendRequest) -> void (resolves when the turn ends) */
  chatSend: 'helm:chat:send',
  /** invoke(ChatTitleRequest) -> string (background title on the chat's provider) */
  chatTitle: 'helm:chat:title',
  /** invoke(RespondRequest) -> void (answer an approval-request) */
  chatRespond: 'helm:chat:respond',
  /** invoke(chatId: string) -> void (resolves when the compaction ends; events like a turn) */
  chatCompact: 'helm:chat:compact',
  /** invoke(SteerRequest) -> boolean (false = nothing running to steer) */
  chatSteer: 'helm:chat:steer',
  /** invoke(chatId: string) -> void */
  chatCancel: 'helm:chat:cancel',
  /** invoke(chatId: string) -> void (the chat is deleted) */
  chatDispose: 'helm:chat:dispose',
  /** invoke(chatId: string) -> void (/clear: close the brain, forget the conversation; the chat stays) */
  chatClear: 'helm:chat:clear',
  /** push: EngineEvent[], for every chat, at most one message per frame (main's ChatEventBatcher) */
  chatEvents: 'helm:chat:events',
  /** invoke(RecapRequest) -> string (task monitor: a 2-3 line recap from the chat's brain; one cheap call, no tools) */
  monitorRecap: 'helm:monitor:recap',
  /** invoke(chatId) -> MonitorProcess[] (commands the chat's brain is running now) */
  monitorProcesses: 'helm:monitor:processes',
  /** invoke({ chatId, pid }) -> boolean (stop one of those commands and what it started) */
  monitorStopProcess: 'helm:monitor:stop-process',
  /** invoke(path) -> void (open a file the task made in its default app; never programs or scripts) */
  monitorOpenFile: 'helm:monitor:open-file',
  /** invoke() -> string | null (absolute folder path, null = cancelled) */
  dialogOpenFolder: 'helm:dialog:open-folder',
  /** invoke() -> string[] (absolute file paths, [] = cancelled) */
  dialogPickFiles: 'helm:dialog:pick-files',
  /** invoke(title: string) -> string (a RESERVED ~/Helm/Chats/<yyyy-mm-dd>/<slug> path; made when the AI works) */
  workspaceNewChatFolder: 'helm:workspace:new-chat-folder',
  /** invoke(dir: string) -> WorkspaceInfo */
  workspaceInfo: 'helm:workspace:info',
  /** invoke(dir: string) -> ChatFolderState (a no-folder chat's folder: managed? has files?) */
  workspaceChatFolder: 'helm:workspace:chat-folder',
  /** invoke({ dir, withFiles }) -> { removed, keptFiles } (a deleted no-folder chat's folder) */
  workspaceRemoveChatFolder: 'helm:workspace:remove-chat-folder',
  /** invoke() -> FolderMove[] (old flat chat folders moved into day folders) */
  workspaceFolderMoves: 'helm:workspace:folder-moves',
  /** invoke(OpenInRequest) -> void (show the folder in Finder / VS Code / Terminal) */
  workspaceOpenIn: 'helm:workspace:open-in',
  /** invoke(TurnRequest & {path?}) -> string (unified diff of one turn) */
  changesDiff: 'helm:changes:diff',
  /** invoke(TurnRequest) -> UndoPlan */
  changesUndoPlan: 'helm:changes:undo-plan',
  /** invoke(TurnRequest) -> UndoResult */
  changesUndo: 'helm:changes:undo',
  /** invoke(DropRequest) -> void (chat deleted: forget its save points) */
  changesDrop: 'helm:changes:drop',
  /** invoke() -> CommandCatalog (the user's skills + enabled plugins' skills + ~/Helm/commands, read fresh each time)
* */
  commandsList: 'helm:commands:list',
  /** invoke(name) -> string (the Skills page's "New command": ~/Helm/commands/<name>.md from a template, opened in the user's
* editor) */
  skillsNewCommand: 'helm:skills:new-command',
  /** invoke(path) -> void (open a SKILL.md or command .md in the user's default editor) */
  skillsOpen: 'helm:skills:open',
  /** invoke(path) -> string | null (Profile photo: a square 256 px JPEG data: URL of that image) */
  profilePhoto: 'helm:profile:photo',
  /** invoke() -> TokenActivity (never waits; a background read starts if due) */
  tokenActivityGet: 'helm:token-activity:get',
  /** main -> renderer: TokenActivity, when a read has news */
  tokenActivityChanged: 'helm:token-activity:changed',
  /** invoke() -> InstructionsInfo */
  memory: 'helm:memory',
  memoryChanged: 'helm:memory:changed',
  instructionsGet: 'helm:instructions:get',
  /** invoke(text: string) -> InstructionsInfo */
  instructionsSave: 'helm:instructions:save',
  /** invoke() -> InstructionsInfo (back to the built-in default) */
  instructionsReset: 'helm:instructions:reset',
  /** invoke(dir) -> ProjectIcon | null ("Use project icon": favicon, app icon) */
  workspaceProjectIcon: 'helm:workspace:project-icon',
  workspacePathKind: 'helm:workspace:path-kind',
  /** sendSync() -> string | null: the saved chats as one JSON text (state-store.ts), null when none are saved yet */
  stateLoad: 'helm:state:load',
  /** invoke(StatePatch) -> true: the changed chats, the gone ones, the small rest */
  stateSave: 'helm:state:save',
  /** sendSync(StatePatch) -> true: the same, for the moment the window goes away */
  stateSaveSync: 'helm:state:save-sync',
  /** invoke() -> HelmSettings */
  settingsGet: 'helm:settings:get',
  buddyLoad: 'helm:buddy:load',
  buddyChoose: 'helm:buddy:choose',
  buddyFinish: 'helm:buddy:finish',
  buddyRemove: 'helm:buddy:remove',
  /** invoke() -> BuddyPacks: the `buddy/` folder in user data, and Helm's built-in hero */
  buddyPack: 'helm:buddy:pack',
  buddyPackRemove: 'helm:buddy:pack-remove',
  /** invoke(HelmSettings) -> HelmSettings (validated, saved, side effects applied) */
  settingsSave: 'helm:settings:save',
  /** invoke() -> SystemInfo */
  settingsSystemInfo: 'helm:settings:system-info',
  /** invoke(url: string) -> SystemInfo (writes DEEPSEEK_GATE_URL to Helm's .env; the saved key goes along) */
  settingsSetGateUrl: 'helm:settings:set-gate-url',
  /** invoke(token: string) -> SystemInfo (saves the gate key encrypted; never echoed) */
  settingsSetGateToken: 'helm:settings:set-gate-token',
  /** invoke() -> ConnectionTest (DeepSeek gate) */
  settingsTestGate: 'helm:settings:test-gate',
  /** invoke() -> void (cookies, cache and storage of the built-in browser) */
  settingsClearBrowserData: 'helm:settings:clear-browser-data',
  /** invoke(force?: boolean) -> BrainSetup (which brains are ready; never a key) */
  brainsSetup: 'helm:brains:setup',
  /** invoke({ provider, key }) -> BrainSetup (saves the key in Helm's .env; '' removes it; never echoed) */
  brainsConnectApiKey: 'helm:brains:connect-api-key',
  /** invoke() -> FoundApiKey[] (keys already on this computer: the maker and the variable's name, never the value) */
  brainsFoundApiKeys: 'helm:brains:found-api-keys',
  /** invoke(provider) -> ConnectApiKeyResult ("Use it": checks and saves the found key like a pasted one) */
  brainsConnectFoundApiKey: 'helm:brains:connect-found-api-key',
  brainsRemoveApiKey: 'helm:brains:remove-api-key',
  brainsSetKey: 'helm:brains:set-key',
  /** invoke({ provider, key? }) -> ConnectionTest (one free request that checks the key) */
  brainsTest: 'helm:brains:test',
  /** invoke(ScanSource): ask one of them afresh; the answer comes as brainsChanged, then this resolves */
  brainsScan: 'helm:brains:scan',
  /** invoke({ id, on }): stop using a plan or a local server, or use a local server again. Never signs anything out. */
  brainsUse: 'helm:brains:use',
  /** push: BrainSetup (keys or settings changed) */
  brainsChanged: 'helm:brains:changed',
  /** invoke(LoginId) -> SubscriptionState (install the official program if missing, then its own sign-in) */
  subsConnect: 'helm:subs:connect',
  /** invoke(SubscriptionId) -> SubscriptionState (the program's own sign-out) */
  subsDisconnect: 'helm:subs:disconnect',
  /** invoke(LoginId) -> void (stop a running Connect) */
  subsCancel: 'helm:subs:cancel',
  /** invoke(code) -> boolean (the code Claude's page gave, for the login that is waiting) */
  subsCode: 'helm:subs:code',
  /** push: SubscriptionProgress (what Connect is doing) */
  subsProgress: 'helm:subs:progress',
  subsAccounts: 'helm:subs:accounts',
  subsAccountAction: 'helm:subs:account-action',
  subsAccountProgress: 'helm:subs:account-progress',
  /** invoke() -> OnboardingDefaults (suggested name, platform) */
  onboardingDefaults: 'helm:onboarding:defaults',
  /** invoke({ name, about }) -> HelmSettings (writes the instructions, marks the setup done) */
  onboardingFinish: 'helm:onboarding:finish',
  /** invoke(url) -> void (opens an https link in the real browser: install / key pages) */
  openExternal: 'helm:app:open-external',
  /** invoke(path: string) -> void (show a file or folder in Finder) */
  revealPath: 'helm:app:reveal-path',
  /** invoke(SaveAttachmentRequest) -> string (absolute path of the saved file) */
  attachSave: 'helm:attach:save',
  /** invoke(path: string) -> string | null (small data: URL preview of an image file) */
  attachThumb: 'helm:attach:thumb',
  /** invoke(NotifyRequest) -> boolean (true = a notification was shown) */
  notifyShow: 'helm:notify:show',
  /** push: chatId of the notification the user clicked */
  notifyClicked: 'helm:notify:clicked',
  /** invoke(count: number) -> void (Dock badge = Needs you count) */
  appBadge: 'helm:app:badge',
  /** invoke(path: string) -> void (show a file in Finder) */
  fileReveal: 'helm:file:reveal',
  artifactOpen: 'helm:artifact:open',
  artifactReveal: 'helm:artifact:reveal',
  artifactPreview: 'helm:artifact:preview',
  /** invoke(text: string) -> void */
  clipboardWrite: 'helm:clipboard:write',
  /** invoke(SavePlanRequest) -> string (path of the written docs/plans/<slug>.md, from the chat folder) */
  plansSave: 'helm:plans:save',
  /** send (renderer -> main, no answer): the screen for a `shots` capture is ready */
  shotReady: 'helm:shots:ready',
  /** Split view: how many panes ⌘W can close (renderer -> main) / close the focused one (main -> renderer). */
  splitPaneCount: 'helm:split:pane-count',
  splitClosePane: 'helm:split:close-pane',
  /** push: UpdateState (auto-update: idle / downloading / ready / error) */
  updateState: 'update:state',
  /** invoke() -> UpdateState (the current one, for a renderer that loads late) */
  updateGet: 'update:get',
  /** invoke() -> void ("Restart to update": quit, swap in the new version, relaunch) */
  updateInstall: 'update:install',
  /** invoke() -> UpdateCheck (the gear menu's "Check for updates": checks now, waits for the answer) */
  updateCheck: 'update:check',
  /** invoke(): opens the releases page in the browser (the card's "Download the installer") */
  updateOpenDownload: 'update:open-download',
  /** invoke(): shows the update log in Finder / Explorer */
  updateRevealLog: 'update:reveal-log'
} as const

/** Auto-update state (src/main/updater). `ready` = downloaded AND signature-checked: show the popup. */
export interface UpdateState {
  state: 'idle' | 'downloading' | 'ready' | 'error'
  /** The new version (downloading / ready). */
  version?: string
  /** The raw reason (error only). Goes in the update log; the screen shows `failure`'s sentence. */
  detail?: string
  /** What kind of failure (error only). */
  failure?: UpdateFailure
  /** Where the raw reason was written (error only). */
  logPath?: string
  /** ready: "Restart to update" was pressed and waits for the running task. */
  waiting?: boolean
  /** downloading: bytes so far and in all (the progress card). */
  received?: number
  total?: number
  /** downloading: all bytes are here, Helm's signature is being checked. */
  verifying?: boolean
}

/** "Check for updates": the state after checking, and whether this copy can update at all (dev copies cannot). */
export interface UpdateCheck extends UpdateState {
  enabled: boolean
  /** The running version. */
  current: string
}

export type IpcChannel = (typeof IPC)[keyof typeof IPC]

/** Windows title bar overlay colors (CSS colors, e.g. '#1c1d1c'). */
export interface TitleBarColors {
  color: string
  symbolColor: string
}

export interface AppInfo {
  version: string
  platform: string
  /** Set when running under `npm run shots`; the renderer should render this UI state. */
  scenario: string | null
  /** true when chats run on the FakeEngine (tests, shots, HELM_FAKE_ENGINE=1). */
  fakeEngine: boolean
}

export interface StartChatRequest {
  /** Explicit API billing selection for this task. Never inferred from readiness. */
  keyModel?: string
  /** A scheduled automation run: it may read knowledge bases but never save to them. */
  noKnowledgeAdd?: boolean
  /** Leave empty to let main create one. */
  chatId?: string
  brain: BrainId
  projectDir: string
  access: AccessMode
  resumeSessionId?: string
  /** Cut the resumed conversation here, as a new session (edit and resend, Branch from here). */
  resumeAt?: CutPoint
  model?: string
  effort?: string
  liveMode?: 'fast'
  /** The chat's title (Work together labels its commits with it: "Morgan via Helm: <title>"). */
  title?: string
}

/** A short question outside the chat session (see OneShotRequest). */
export interface ChatTitleRequest {
  brain: BrainId
  model?: string
  prompt: string
}

export type RecapRequest = ChatTitleRequest

/** A command a chat's brain is running (task monitor > Background). */
export interface MonitorProcess {
  pid: number
  /** What it runs, as typed ("npm run dev"). */
  command: string
  /** Epoch ms, when known. */
  startedAt?: number
}

export interface StartChatResult {
  chatId: string
}

export interface SendRequest {
  memory?: 'first' | 'continue'
  /** The user's own words, before the chat prompt acquires notes and history. */
  computerRequest?: string
  sentAt?: number
  /** Check that the call still owns this request after the model starts up. */
  liveId?: string
  chatId: string
  message: UserMessage
  contextRecovery?: import('./context-recovery').ContextRecovery
}

export interface SteerRequest {
  liveId?: string
  chatId: string
  /** Helm's id for this steered message (the `steered` event carries it back). */
  steerId: string
  message: UserMessage
}

/** A pasted or dropped image/file that has no path yet (bytes from the clipboard). */
export interface SaveAttachmentRequest {
  /** File name to keep (e.g. "Screenshot 2026-11-06.png"); sanitised by main. */
  name: string
  data: Uint8Array
}

export interface NotifyRequest {
  chatId: string
  title: string
  body: string
}

export interface RespondRequest {
  chatId: string
  requestId: string
  allow: boolean
}

/** One turn of one chat, in the chat's folder. */
export interface TurnRequest {
  dir: string
  chatId: string
  turnId: string
  /** Diff only: one file (repo-relative path). */
  path?: string
}

export interface UndoPlan {
  restore: FileChange[]
  skip: FileChange[]
}

export interface UndoResult {
  /** Files put back (chat-folder-relative). */
  restored: string[]
  /** Files left alone because they changed again since that turn. */
  skipped: string[]
}

export interface SavePlanRequest {
  /** The chat's folder. */
  dir: string
  /** Used for the file name (docs/plans/<slug>.md). */
  title: string
  /** The plan, markdown. */
  text: string
}

export type OpenInApp = 'finder' | 'vscode' | 'terminal'
export interface OpenInRequest {
  dir: string
  app: OpenInApp
}

/** One of the user's Claude skills (`~/.claude/skills/<folder>/SKILL.md`). */
export interface SkillInfo {
  /** From the frontmatter `name:`, else the folder name. */
  name: string
  /** From the frontmatter `description:`, else the first line of text. May be empty. */
  description: string
  /** Absolute path of the SKILL.md (the model reads it when the user uses the skill). */
  path: string
  /** The whole description when `description` had to be shortened (the Skills page shows it). */
  details?: string
  /** The Claude Code plugin it comes from ("claude-seo"); missing = the user's own ~/.claude/skills. */
  source?: string
  /** That plugin's marketplace ("agricidaniel-claude-seo"). */
  marketplace?: string
  /** One of Helm's own built-in skills (`skills/`, @shared/starter-skills). */
  helm?: true
  /** Installed from the skill market (`~/Helm/Skills/<name>`, @shared/skill-market). */
  market?: true
  /** The GitHub owner it comes from ("anthropics"): market skills, and built-ins copied from upstream. */
  publisher?: string
  /** That owner is a company (its logo) or a person (GitHub's logo). */
  publisherKind?: 'company' | 'person'
}

/** One custom command: `~/Helm/commands/<name>.md`; its text becomes the prompt. */
export interface CustomCommand {
  name: string
  description: string
  path: string
  /** The prompt text (frontmatter removed). */
  body: string
}

export interface CommandCatalog {
  skills: SkillInfo[]
  commands: CustomCommand[]
  /** Where custom commands live (shown in /help). */
  commandsDir: string
}

export interface OnboardingDefaults {
  /** Suggested first name (git user.name or the computer account's name; '' = none). */
  name: string
  platform: string
}

export interface InstructionsInfo {
  text: string
  /** Absolute path of instructions.md. */
  path: string
  /** The built-in default (for "Reset to default" and the "changed" state). */
  defaultText: string
}

/** What the screen sends main to save: changed chats by id (their JSON), chats that are gone, and the small rest as JSON. */
export interface StatePatch {
  chats?: Record<string, string>
  dotChats?: Record<string, SavedDotChat>
  removed?: string[]
  meta?: Record<string, string>
}

/** Shape of `window.helm` in the renderer. */
export interface HelmApi {
  vault?(req: import('./logins').VaultRequest): Promise<import('./logins').VaultView>
  app: {
    info(): Promise<AppInfo>
    /** Tell `npm run shots` the current screen is ready to photograph. No-op outside shots. */
    shotReady(): void
    /** Windows: paint the caption buttons (min / max / close) in Helm's colors. No-op elsewhere. */
    setTitleBar?(colors: TitleBarColors): Promise<void>
    /** Split view: panes on screen, so ⌘W closes a pane instead of the window while there are several. */
    setPaneCount(count: number): void
    onClosePane(listener: () => void): () => void
  }
  engines: {
    health(brain: BrainId): Promise<EngineHealth>
  }
  /** Source chips: a site's own favicon (data: URL), fetched by main (the page may not load remote images). */
  web?: {
    favicon(host: string): Promise<string | null>
  }
  chat: {
    start(req: StartChatRequest): Promise<StartChatResult>
    /** The chat on screen: have its brain running before the first message, when that is safe. */
    warm(req: StartChatRequest & { composing?: true }): Promise<void>
    send(req: SendRequest): Promise<void>
    title(req: ChatTitleRequest): Promise<string>
    /** Slip a message into the running turn (⌘Enter). false = not running. */
    steer(req: SteerRequest): Promise<boolean>
    /** Answer an "Ask for approval" approval-request. */
    respond(req: RespondRequest): Promise<void>
    /** /compact: shrink the conversation (resolves when done). */
    compact(chatId: string): Promise<void>
    cancel(chatId: string): Promise<void>
    dispose(chatId: string): Promise<void>
    /** /clear: a fresh conversation in the same chat (helpers' cards stay; running helpers stop). */
    clear(chatId: string): Promise<void>
    /** Subscribe to events of every chat. Returns an unsubscribe function. */
    onEvent(listener: (event: EngineEvent) => void): () => void
    /** The same events a frame at a time: one crossing into the page per frame. */
    onEvents(listener: (events: EngineEvent[]) => void): () => void
  }
  /** Task monitor. */
  monitor: {
    recap(req: RecapRequest): Promise<string>
    processes(chatId: string): Promise<MonitorProcess[]>
    stopProcess(chatId: string, pid: number): Promise<boolean>
    openFile(path: string): Promise<void>
  }
  /** Settings area (gear in the sidebar footer). */
  /** The chats between launches (main's state-store.ts). Missing in tests: the screen then uses localStorage. */
  state: {
    loadSync(): string | null
    save(patch: StatePatch): Promise<boolean>
    saveSync(patch: StatePatch): boolean
  }
  settings: {
    get(): Promise<HelmSettings>
    buddyLoad(): Promise<string | null>
    buddyChoose(): Promise<{ id: string; url: string } | null>
    buddyFinish(id: string, accepted: boolean): Promise<HelmSettings['appearance']['buddyPicture']>
    buddyRemove(): Promise<void>
    buddyPack(): Promise<BuddyPacks>
    buddyPackRemove(): Promise<void>
    save(settings: HelmSettings): Promise<HelmSettings>
    /** `versions`: also run `claude --version` and `pi --version` (Settings > About only; they start the programs). */
    systemInfo(opts?: { versions?: boolean }): Promise<SystemInfo>
    setGateUrl(url: string): Promise<SystemInfo>
    setGateToken(token: string): Promise<SystemInfo>
    testGate(): Promise<ConnectionTest>
    clearBrowserData(): Promise<void>
    reveal(path: string): Promise<void>
  }
  /** How Helm thinks: brains, the user's API keys (write-only), connection tests. */
  brains: {
    setup(force?: boolean): Promise<BrainSetup>
    /** `provider` = the maker. The answer says whether the key was its monthly plan or an API key. */
    connectApiKey(provider: ApiKeyProvider, key: string): Promise<ConnectApiKeyResult>
    /** Keys already on this computer (never the value), and the click that uses one. */
    foundApiKeys(): Promise<FoundApiKey[]>
    connectFoundApiKey(provider: ApiKeyProvider): Promise<ConnectApiKeyResult>
    removeApiKey(provider: KeyConnectionId): Promise<void>
    setKey(provider: ProviderId, key: string): Promise<BrainSetup>
    test(provider: ProviderId, key?: string, server?: string): Promise<ConnectionTest>
    onChanged(listener: (setup: BrainSetup) => void): () => void
    /** Connect a subscription (ChatGPT...): installs the vendor's program if needed, then its own sign-in in the browser. */
    connect(id: LoginId, again?: boolean): Promise<SubscriptionState>
    scan(what: ScanSource): Promise<void>
    use(id: LoginId | LocalServerId, on: boolean): Promise<void>
    disconnect(id: SubscriptionId): Promise<SubscriptionState>
    cancelConnect(id: LoginId): Promise<void>
    /** The code Claude's page gave back; false = that cannot be the code. */
    loginCode(code: string): Promise<boolean>
    onProgress(listener: (p: SubscriptionProgress) => void): () => void
  }
  /** "Control your Chrome" (Settings > Browser, shared/chrome.ts). */
  chrome: {
    status(): Promise<ChromeStatus>
    /** Writes the user's copy of Helm for Chrome and shows it in Finder/Explorer. */
    showExtension(): Promise<ChromeStatus>
    stop(): Promise<ChromeStatus>
    resume(): Promise<ChromeStatus>
    onStatus(listener: (s: ChromeStatus) => void): () => void
  }
  subscriptionAccounts: {
    get(refresh?: boolean): Promise<SubscriptionAccountsView>
    act(action: SubscriptionAccountAction): Promise<SubscriptionAccountsView>
    onProgress(listener: (progress: AccountSignInProgress) => void): () => void
  }
  /** First-run setup. */
  onboarding: {
    defaults(): Promise<OnboardingDefaults>
    finish(req: { name: string; about: string }): Promise<HelmSettings>
    openExternal(url: string): Promise<void>
  }
  /** Native macOS dialogs. */
  dialog: {
    openFolder(): Promise<string | null>
    pickFiles(): Promise<string[]>
  }
  /** The chat's folder: scratch folders for no-folder chats, branch info, open in Finder. */
  workspace: {
    newChatFolder(title: string): Promise<string>
    chatFolder(dir: string): Promise<{ managed: boolean; exists: boolean; hasFiles: boolean }>
    removeChatFolder(dir: string, withFiles: boolean): Promise<{ removed: boolean; keptFiles: boolean }>
    folderMoves(): Promise<{ from: string; to: string }[]>
    info(dir: string): Promise<WorkspaceInfo>
    openIn(req: OpenInRequest): Promise<void>
    projectIcon(dir: string): Promise<ProjectIcon | null>
    /** What is at this path: a drop only takes folders. */
    pathKind(path: string): Promise<PathKind>
  }
  /** Git save points: what a turn changed, its diff, and Undo. */
  changes: {
    diff(req: TurnRequest): Promise<string>
    undoPlan(req: TurnRequest): Promise<UndoPlan>
    undo(req: TurnRequest): Promise<UndoResult>
    drop(req: { dir: string; chatId: string }): Promise<void>
  }
  /** The / menu: the user's skills and custom commands. */
  commands: {
    list(): Promise<CommandCatalog>
  }
  /** Settings > Profile. */
  profile: {
    photo(path: string): Promise<string | null>
  }
  /** Profile's Activity grid: tokens per day across every model. */
  tokenActivity: {
    get(): Promise<TokenActivity>
    onChange(listener: (activity: TokenActivity) => void): () => void
  }
  /** The Skills page. */
  skills: {
    newCommand(name: string): Promise<string>
    open(path: string): Promise<void>
  }
  /** Helm's instructions (the system prompt every new chat starts with). */
  memory: import('./memory').MemoryApi
  instructions: {
    get(): Promise<InstructionsInfo>
    save(text: string): Promise<InstructionsInfo>
    reset(): Promise<InstructionsInfo>
  }
  /** Plan mode: save a plan into the chat's folder. */
  plans: {
    save(req: SavePlanRequest): Promise<string>
  }
  /** The built-in browser panel (see src/shared/browser.ts). */
  browser: HelmBrowserApi
  /** Sites page: web projects + their dev servers (src/main/sites). */
  sites: HelmSitesApi
  /** Own copy: each chat's private git worktree (src/main/copies). */
  copies: HelmCopiesApi
  /** Bottom Terminal panel (src/main/terminal). */
  terminal: HelmTerminalApi
  /** Knowledge bases (src/shared/knowledge.ts). */
  knowledge: HelmKnowledgeApi
  /** Pasted / dropped screenshots and files for the composer. */
  attach: {
    /** Save clipboard bytes as a file Helm keeps; returns its absolute path. */
    save(req: SaveAttachmentRequest): Promise<string>
    /** A preview (data: URL) of an image file, longest side `box` px (default 160). null when it is not an image. */
    thumbnail(path: string, box?: number): Promise<string | null>
    /** The real path of a file dropped from Finder ('' when it has none). */
    pathForFile(file: File): string
  }
  /** Silent Mac notifications + the Dock badge. */
  notify: {
    /** Shown only while Helm is not the focused app; never makes a sound. */
    show(req: NotifyRequest): Promise<boolean>
    /** `image` (Windows): a drawn badge (PNG data: URL) for the taskbar button's overlay icon. */
    setBadge(count: number, image?: string): Promise<void>
    /** The user clicked a notification: open that chat. */
    onClicked(listener: (chatId: string) => void): () => void
  }
  files: {
    reveal(path: string): Promise<void>
    openArtifact(file: ArtifactPath): Promise<boolean>
    revealArtifact(file: ArtifactPath): Promise<void>
    previewArtifact(file: ArtifactPath): Promise<ArtifactPreview>
  }
  clipboard: {
    writeText(text: string): Promise<void>
  }
  /** The picture viewer: full picture, Copy picture, Save as (src/shared/pictures.ts). */
  pictures: PicturesApi
  /** Repo Wiki (src/shared/wiki.ts). */
  wiki: WikiApi
  /** Work together (src/shared/together.ts): share / join a project with a friend. */
  together: TogetherApi
  /** Shared chats (src/shared/together-chats.ts): a friend's chats in a shared workspace. */
  friendChats: FriendChatsApi
  /** Settings > Phone: Helm on the user's iPhone over Tailscale (src/shared/phone-link.ts). */
  phone: PhoneLinkApi
  /** Dictation (src/shared/dictation.ts). */
  liveVoice?: import('./live-voice').VoiceApi
  dictation?: {
    status(fresh?: boolean): Promise<DictationStatus>
    request(what: 'mic' | 'speech'): Promise<DictationStatus>
    openPrivacy(what: 'mic' | 'speech'): Promise<void>
    warm(language: string): Promise<void>
    start(s: DictationStart): Promise<{ ok: true } | { ok: false; code: DictationErrorCode }>
    stop(id: string): Promise<void>
    cancel(id: string): Promise<void>
    smart(text: string, hints?: string[]): Promise<SmartResult>
    /** Windows: the speech model (progress arrives through onModel). */
    downloadModel(kind: ModelKind): Promise<void>
    cancelModel(kind: ModelKind): Promise<void>
    removeModel(kind: ModelKind): Promise<SpeechModelStatus | undefined>
    onModel(listener: (kind: ModelKind, s: SpeechModelStatus) => void): () => void
    onEvent(listener: (e: DictationEvent) => void): () => void
  }
  /** Computer use (src/shared/computer.ts): Settings > Computer use and the screenshot cards. */
  computer?: {
    status(): Promise<ComputerStatus>
    test(): Promise<ComputerTest>
    /** Same as setup(), then the status. */
    request(what: 'accessibility' | 'screen'): Promise<ComputerStatus>
    shotImage(id: string): Promise<string | null>
    restartChrome?(token: string): Promise<boolean>
    stop(): Promise<void>
    /** Open the System Settings pane for the first missing permission. */
    setup(): Promise<ComputerSetupState>
    setupCancel(): Promise<void>
    onSetup(listener: (s: ComputerSetupState) => void): () => void
    /** Windows: check the helper (helm-tools.exe) again, then the status. */
    retry(): Promise<ComputerStatus>
    /** The helper's check changed (Windows: checking, ready, blocked): ask for the status again. */
    onChanged(listener: () => void): () => void
  }
  /** Connectors (src/shared/connectors.ts): the user's MCP servers, switched on or off for Claude. */
  connectors: ConnectorsApi
  /** The skill market (src/shared/skill-market.ts): Skills > Browse, installs in ~/Helm/Skills. */
  skillMarket: SkillMarketApi
  /** Automations: scheduled tasks (src/shared/automations.ts). */
  automations: AutomationsApi
  /** Dots (shared/dots.ts): helpers that work on their own. */
  dots?: DotsApi
  /** The user's dots computer (shared/dots-link.ts, main/dots/remote.ts). */
  dotsRemote?: DotsRemoteApi
  /** Setting up the Heroes' own computer (shared/hero-computer.ts, main/hero-computer/). */
  heroComputer?: HeroComputerApi
  /** The Dynamic Island (src/shared/island.ts): this window's snapshot out, island actions in. */
  island: IslandHostApi
  /** Auto-update: the "Helm <v> is ready, Restart to update" popup. */
  update?: {
    get(): Promise<UpdateState>
    install(): Promise<void>
    /** Check right now (the gear menu's "Check for updates"). */
    check(): Promise<UpdateCheck>
    onState(listener: (state: UpdateState) => void): () => void
    /** The card's "Download the installer". */
    openDownload(): Promise<void>
    /** The card's "Show log". */
    revealLog(): Promise<void>
  }
}
