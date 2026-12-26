/**
 * Electron main process. Integration-owned.
 * - Normal run (`npm run dev`, or the packaged Helm.app): opens the Helm window.
 * - Shots run (`npm run shots`, env HELM_SHOTS=1): NO visible window, no dock icon;
 *   renders offscreen, saves PNGs, quits. See src/main/shots.ts.
 * - Hidden run (env HELM_HIDDEN=1, used by the e2e test): the real app with real
 *   engines, but never on screen: no dock icon, offscreen rendering, muted, no
 *   native dialogs (HELM_TEST_FOLDER / HELM_TEST_FILES answer them).
 */
import { planBinDir } from './plan'
import { guardReplyFrames, registerReplyPreview } from './reply-preview'
import { automationBinDir } from './automations/tool'
import { backgroundOf, processTableFromOs, readProcessTable, stopNativeProcs, stopUnder } from './monitor/processes'
import { findHelmTools, helmToolsPath, linkNativeTools, setHelmTools } from './native-tools'
import { HelmToolsCheck } from './helm-tools-check'
import { COMPUTER_IPC } from '@shared/computer'
import { dirname, isAbsolute, join } from 'node:path'
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, safeStorage, screen, session, shell } from 'electron'
import { ANSWERED_BY_MESSAGE, type BrainId, type EngineEvent, type UserMessage } from '@shared/engine'
import { IPC, type AppInfo, type ChatTitleRequest, type NotifyRequest, type RecapRequest, type OpenInRequest, type RespondRequest, type SaveAttachmentRequest, type SavePlanRequest, type SendRequest, type StartChatRequest, type SteerRequest, type StatePatch, type TitleBarColors, type TurnRequest } from '@shared/ipc'
import { generateChatTitle } from './chat-title'
import { beginTurn, chatsRoot, dropChatRefs, endTurn, initChatRepo, peekTurn, planUndo, turnDiff, undoTurn, workspaceInfo, type TurnCheckpoint } from './checkpoints'
import { pathKind } from './path-kind'
import { resolveArtifact } from './artifact-files'
import { previewArtifact } from './artifact-preview'
import type { ArtifactPath } from '@shared/artifacts'
import { saveAttachment, thumbnail } from './attachments'
import { copyPicture, loadPicture, pictureRef, savePicture } from './pictures'
import { PICTURES_IPC } from '@shared/pictures'
import { Notifier } from './notifications'
import { timingsFromEnv } from './turn-watch'
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir, hostname, tmpdir } from 'node:os'
import { startBrowser, type HelmBrowser } from './browser'
import { ChatManager } from './chat-manager'
import { ChatEventBatcher } from './chat-event-batcher'
import { startSites, type HelmSites } from './sites'
import { closePictureWindows, isPictureWindow, takeSitePicture } from './sites/take-picture'
import { startCopies, type HelmCopies } from './copies'
import { startTerminal, type HelmTerminal } from './terminal'
import { MemoryService } from './memory/service'
import type { MemoryAction } from '@shared/memory'
import { startKnowledge, type HelmKnowledge } from './knowledge'
import { KNOWLEDGE_IPC } from '@shared/knowledge'
import { ServedModels } from './served-models'
import { ChromeControl } from './chrome'
import { CHROME_IPC } from '@shared/chrome'
import PAGE_AGENT_SOURCE from './browser/page-agent.js?raw'
import { createEngineRegistry, parseFakeOffline } from './engines'
import { Worker } from 'node:worker_threads'
import { TokenActivityService, claudeHistoryDir } from './token-activity/service'
import { VOICE, type VoiceOwner, type VoiceStatus, type VoiceLevels } from '@shared/live-voice'
import { computerStepSummaries } from './computer/chat-output'
import { SpeechTargets } from './computer/live/spoken-target'
import { gateModels } from './computer/live/model'
import { callWindows, installedApps, startVoice } from './computer/live/voice'
import { envFileCandidates, loadHelmEnv, takeGateKeys, takeVoiceKeys } from './env-file'
import { loadSettings, saveSettings, withTestCompact } from './settings-store'
import { applyWindowMaterial, windowSurface } from './window-material'
import { startFloatingDock, type FloatingDock } from './dock-window'
import { TITLE_BAR_TRANSPARENT, titleBarColor, titleBarHeight } from './title-bar'
import { ChatSearch } from './chat-search/service'
import { StateStore } from './state-store'
import { findProjectIcon } from './project-icon'
import { helmHome, listCustomCommands, listSkills, skillsDir } from './helm-home'
import { BROWSER_PARTITION } from './browser/manager'
import { normalizeGateUrl } from './engines/pi/config'
import { isAbsolutePath, normalizeSettings, type HelmSettings, type SystemInfo, type ConnectionTest } from '@shared/settings'
import type { ProjectIcon } from '@shared/project-icon'

declare const __HELM_SOURCE_DIR__: string
import { readShotsConfig, runShots } from './shots'
import { dockIconPath } from './dockIcon'
import { registerSkillsIpc } from './skills/ipc'
import { registerSkillMarketIpc } from './skill-market/ipc'
import { SkillMarket } from './skill-market/service'
import { githubEndpoints } from './skill-market/github'
import { SKILL_SOURCES } from '@shared/skill-sources'
import { STARTER_SKILLS } from '@shared/starter-skills'
import { SKILL_MARKET_IPC } from '@shared/skill-market'
import { starterSkillsAccess } from './skills/starter'
import { BuddyPicture } from './buddy-picture'
import { BuddyPackFolder, heroFolder } from './buddy-pack'
import { registerProfileIpc } from './profile-photo'
import { commandsDir, ensureCommandsDir, instructionsPath, readInstructions, resetInstructions, saveInstructions } from './helm-home'
import { currentAppName, renderStarterNote, upgradeStarterNote } from '@shared/starter-note'
import { Brains } from './brains'
import { registerVault } from './logins/ipc'
import { classifier } from './logins/intent'
import { createLoginBox, type BoxLook } from './logins/box'
import { sealer } from './logins/seal'
import { Vault } from './logins/store'
import type { ConnectApiKeyResult } from '@shared/api-key-providers'
import { ApiKeyStore, encryptedKeyStorage, macKeyStorage, type KeyStorage } from './api-key-store'
import { availableShells } from './terminal/manager'
import { SubscriptionService } from './subscriptions/service'
import { LocalServerFinder } from './local-servers'
import { localServer, type LocalServerId, type ScanSource } from '@shared/local-servers'
import type { SubscriptionAccountAction } from '@shared/subscription-accounts'
import { subscriptionInfo, type LoginId, type SubscriptionId } from '@shared/subscriptions'
import { ChatFolders, chatFolderState, migrateFlatChatFolders, readFolderMoves } from './chat-folders'
import { applyBrainSetup } from '@shared/models'
import { OpenRouterModels, openRouterBaseUrl } from './openrouter-models'
import { OwnServerModels } from './own-server-models'
import { brainReady, GATE_MODEL_ID, PROVIDERS, type BrainSetup, type ProviderId } from '@shared/providers'
import { launchCommand, nodeRunnerPath, runQuiet, windowsBaseEnv } from './platform'
import { profileDefaults } from './profile'
import { savePlan } from './plans'
import { startUpdater, type HelmUpdater, type QuitPlan } from './updater'
import { leftoverProcesses } from './updater/leftovers'
import { appBundleOf, startInstallScript } from './updater/mac'
import { bundleVersion, forgetStrayCopies, homeCandidates, openWhenGone } from './updater/handoff'
import { canWriteDir, chooseHome, homeDecision, homeLine, realish } from './updater/home'
import { writePending } from './updater/pending'
import { finishRename, renameBlocked, renamedNow, renameNeeded, startRename } from './updater/rename'
import { createUpdateLog } from './updater/log'
import { startWiki, type HelmWiki } from './wiki'
import { knowledgeAdapter } from './wiki/knowledge-adapter'
import { WIKI_IPC, type WikiEvent } from '@shared/wiki'
import { startAutomations, type AutomationService } from './automations'
import { ControlServer } from './browser/control-server'
import { browserBinDir } from './browser/engine-glue'
import { AUTO_UPDATES_ENABLED, DATA_NAME, DOTS_COMPUTER_ENABLED, DOTS_ENABLED, EDITION, DOT_NAME } from '@shared/edition'
import { billsKey, isDeepSeekDotModel } from '@shared/providers'
import { randomUUID } from 'node:crypto'
import { LiveTrace, measureHandover, timingLog } from './computer/live/timing'
import { GateHealth, resilientPilot } from './computer/live/backup'
import { ChatCompletions, reflexRoute, type ReflexBrain } from './computer/live/provider'
import { DotTools } from './dots/tools'
import { DotComputerRelay } from './dots/computer-relay'
import { GuardAsks } from './dots/asks'
import { startDots, type DotService } from './dots'
import { RemoteDots } from './dots/remote'
import { startHeroComputer } from './hero-computer'
import { DOTS_REMOTE_IPC, type DotsCall, type DotsHome } from '@shared/dots-link'
import { DOTS_IPC, dotIdOfChat, type DotsState } from '@shared/dots'
import { runArg } from '@shared/automations'
import { Favicons } from './favicons'
import { TogetherService } from './together/service'
import { ChatShare } from './together/chats/share'
import { FRIEND_CHATS_IPC, type FriendMsg } from '@shared/together-chats'
import { readBakedTogetherConfig, resolveTogetherConfig } from './together/config'
import { TOGETHER_IPC, TOGETHER_PUSH } from '@shared/together'
import { extractCode } from '@shared/together-code'
import { startFakeTogether, type FakeTogether } from './together-fake'
import { startComputer, type HelmComputer } from './computer'
import { ConnectorService, programsOn } from './connectors/service'
import { HelmConnectorStore } from './connectors/store'
import { RegistryCache } from './connectors/registry'
import { HeadersEndpoint, headersHelperCommand } from './connectors/headers'
import { IconCache } from './connectors/icons'
import { runGh } from './together/github-publish'
import { buildChildEnv } from './engines/claude/launch'
import { CONNECTORS_IPC, type ConnectorRef, type ConnectorSelection, type CustomServer } from '@shared/connectors'
import { startDictation } from './dictation'
import type { DictationService } from './dictation/service'
import { DICTATION_IPC } from '@shared/dictation'
import { ShellGuardServer } from './shell-guard/server'
import { startIsland, type IslandService } from './island'
import { computerName, startPhoneLink, type PhoneLink } from './phone'
import { cursorTheme } from './computer/cursor-html'
import { firstWindow, MIN_WINDOW, minimumWindow, readSavedWindow, rememberWindow } from './window-size'
import { macMenu, zoomKeys } from './window-zoom'

const shots = readShotsConfig(process.env)
const hidden = process.env.HELM_HIDDEN === '1'
const offscreen = shots !== null || hidden
/**
 * Test only (`scripts/e2e-window-chrome.mjs`): a hidden run whose page is drawn in a REAL macOS window, parked outside
 * every display and never active. Offscreen rendering has no native window, so it can never test what macOS does with a
 * mouse press (the title-bar drag areas).
 */
const parked = hidden && process.platform === 'darwin' && process.env.HELM_TEST_PARKED_WINDOW === '1'
/**
 * Closing the window keeps Helm running (hides it). Off in shots/tests, except the hidden quit
 * test (`HELM_TEST_REAL_CLOSE=1`), which needs the real app's close rules.
 */
const keepOnClose = !offscreen || (hidden && process.env.HELM_TEST_REAL_CLOSE === '1')
const useFakeEngine = shots !== null || process.env.HELM_FAKE_ENGINE === '1'
/** Pixel density of offscreen rendering (2 = Retina screenshots). */
const offscreenScale = shots ? shots.scale : Number(process.env.HELM_SCALE || 2)
/**
 * Started by the OS scheduler for an automation (`--run-automation <id>`): no window
 * on screen and no Dock icon until the user opens Helm; quits when the run is done.
 */
const launchRun = shots ? null : runArg(process.argv)
let headless = launchRun !== null
if (headless && process.platform === 'darwin') {
  try {
    app.setActivationPolicy('accessory')
  } catch {
    app.dock?.hide()
  }
}

// Tests run against a scratch profile so they never touch his real chats or settings.
// Screenshot runs ALWAYS do (a scenario's made-up settings must never be saved over his).

if (process.env.HELM_USER_DATA) app.setPath('userData', process.env.HELM_USER_DATA)
else if (shots) app.setPath('userData', mkdtempSync(join(tmpdir(), 'helm-shots-')))
// Said out loud, not left to Electron's default: a renamed product must keep opening today's folder.
else if (app.isPackaged) app.setPath('userData', join(app.getPath('appData'), DATA_NAME))

if (offscreen) {
  // Belt and braces: never show anything on the user's screen in shots or tests.
  app.dock?.hide()
  // HELM_TEST_GPU=1 (a parked window only): real GPU drawing, for speed numbers that mean something.
  const voiceGpu = hidden && process.env.HELM_FAKE_VOICE === '1'
  if (!((parked || voiceGpu) && process.env.HELM_TEST_GPU === '1')) app.disableHardwareAcceleration()
}

// Helm's own .env (DEEPSEEK_GATE_TOKEN / DEEPSEEK_GATE_URL) before any health check.
// Only key NAMES are ever logged.
const envLoad = loadHelmEnv(
  envFileCandidates({
    explicit: process.env.HELM_ENV_FILE,
    userData: app.getPath('userData'),
    appPath: app.getAppPath(),
    packaged: app.isPackaged
  })
)
const voiceKeys = takeVoiceKeys(process.env)
const gateKeys = takeGateKeys(process.env)
const pilotOverride = process.env.HELM_LIVE_PILOT
delete process.env.HELM_LIVE_PILOT
if (hidden && process.env.HELM_VOICE_FIXTURE) {
  app.commandLine.appendSwitch('mute-audio')
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.HELM_VOICE_FIXTURE + '%noloop')
}
if (envLoad.keys.length > 0) process.stdout.write(`helm: loaded ${envLoad.keys.join(', ')} from .env\n`)

// Settings (Settings area). Tests run on a scratch profile, so this is their own file.
const settingsFile = join(app.getPath('userData'), 'settings.json')
/** An install from before the first-run setup existed (the user's Mac): it never sees the setup and keeps its
* instructions. */
const existingInstall = existsSync(settingsFile) || existsSync(instructionsPath())
let settings: HelmSettings = loadSettings(settingsFile)
const buddy = new BuddyPicture(app.getPath('userData'), settings.appearance.buddyPicture)
settings.appearance.buddyPicture = buddy.current
// To the Trash, so a removed pack can come back. A hidden test run never touches the Trash.
const buddyPack = new BuddyPackFolder(
  app.getPath('userData'),
  heroFolder({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
  (path) => hidden ? rm(path, { recursive: true }) : shell.trashItem(path)
)
// Hidden test runs use fresh scratch profiles: they skip the setup unless a test asks for it.
// The picker that opens the first time Together does: hidden test runs skip it, like the first-run setup.
if (process.env.HELM_HIDDEN === '1' && process.env.HELM_FORCE_AVATAR_PICK !== '1') settings.profile.avatarPrompted = true
if (!settings.profile.onboarded && (existingInstall || process.env.HELM_HIDDEN === '1') && process.env.HELM_FORCE_ONBOARDING !== '1') {
  settings = saveSettings(settingsFile, { ...settings, profile: { ...settings.profile, name: settings.profile.name || profileDefaults().name, onboarded: true } })
}
/** The gate's address is still saved in this file; keys an older version saved in it move to the vault. */
const envFileForWrites = process.env.HELM_ENV_FILE || join(app.getPath('userData'), '.env')
const envFiles = (): string[] =>
  envFileCandidates({ explicit: process.env.HELM_ENV_FILE, userData: app.getPath('userData'), appPath: app.getAppPath(), packaged: app.isPackaged })

/** The default instructions for this user ("the user" until they gave a name). */
const defaultInstructions = (): string => renderStarterNote(settings.profile.name)

/** Node-mode children (Pi, the browser tools) run here: no Dock icon on macOS. */
const NODE_RUNNER = nodeRunnerPath(process.execPath)
// Until the binary has proven it runs here, everything uses the TypeScript way (Windows computer use stays off).
// Antivirus on a school PC can hold a new unsigned program for a while: 2 tries of 30 s on Windows, again when a chat
// starts and on Settings > Computer use's Try again; every try is a line in <userData>/native-tools.log.
const testVerifyMs = process.env.HELM_HIDDEN === '1' && Number(process.env.HELM_TOOLS_VERIFY_MS) > 0 ? Number(process.env.HELM_TOOLS_VERIFY_MS) : undefined
const helmTools = new HelmToolsCheck({
  find: () => findHelmTools({ resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
  onProven: (exe) => {
    setHelmTools(exe)
    linkNativeTools(join(app.getPath('userData'), 'native-bin'))
  },
  onChange: (state) => {
    if (state === 'failed') process.stderr.write('helm: the native tools did not start here; using the TypeScript tools (see native-tools.log)\n')
    // Later, not now: the first change comes while this file is still loading (before the window code exists).
    setImmediate(() => broadcast(COMPUTER_IPC.changed, null))
  },
  logFile: join(app.getPath('userData'), 'native-tools.log'),
  ...(testVerifyMs ? { timeoutMs: testVerifyMs, chatEveryMs: 0 } : {})
})
void helmTools.check('startup')

/** OpenRouter's public model list (cached), for the picker and Pi's models.json. */
const openrouterModels = new OpenRouterModels({ cacheFile: join(app.getPath('userData'), 'openrouter-models.json') })
/** Subscriptions on the vendors' official programs (ChatGPT via Codex): install, own sign-in, state. */
const subscriptions = new SubscriptionService({
  userData: app.getPath('userData'),
  nodeRunner: NODE_RUNNER,
  appVersion: app.getVersion(),
  progress: (p) => broadcast(IPC.subsProgress, p),
  accountProgress: (p) => broadcast(IPC.subsAccountProgress, p)
})
/** Hidden runs only ever see the stand-ins they name, never a real Ollama or LM Studio. */
const localServers = new LocalServerFinder({
  file: join(app.getPath('userData'), 'local-servers.json'),
  ...(hidden ? { addresses: { ...(process.env.HELM_OLLAMA_URL ? { ollama: process.env.HELM_OLLAMA_URL } : {}), ...(process.env.HELM_LMSTUDIO_URL ? { lmstudio: process.env.HELM_LMSTUDIO_URL } : {}) } } : {})
})
/** Which brains are ready on this machine; keys stay in here (never in process.env). */
const modelFixture = hidden && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(process.env.HELM_API_KEY_MODELS_FIXTURE ?? '')
  ? process.env.HELM_API_KEY_MODELS_FIXTURE : undefined
const loginProtector = sealer(process.platform === 'win32' ? async () => {
  if (helmTools.state() === 'checking') await helmTools.check('startup')
  const file = helmToolsPath()
  // The first save makes the key inside the chip, which can take several seconds.
  return file ? { file, args: ['seal'], env: windowsBaseEnv(process.env), timeoutMs: 30_000 } : undefined
} : join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), '.cache/seal'), 'helm-seal'))
/** An encrypted file in the profile: the provider keys, and the connectors' logins. Fake runs keep nothing. */
async function secretStorage<T extends object>(name: string): Promise<KeyStorage<T>> {
  if (modelFixture || useFakeEngine) return { available: () => true, read: () => ({}) as T, write: () => {} }
  const file = join(app.getPath('userData'), name)
  const legacy = encryptedKeyStorage<T>(file, safeStorage)
  return process.platform === 'darwin' ? macKeyStorage(file, loginProtector, legacy) : legacy
}
const providerStorage = async () => new ApiKeyStore(await secretStorage('api-keys.enc'))
/** How a maker's monthly plan sees this app: by its own name, always (Kimi's rules ask for it). */
const planUserAgent = `Tinihero/${app.getVersion()}`
const brains = new Brains({
  userAgent: planUserAgent,
  ...(modelFixture ? { fetchImpl: (input, init) => {
    const url = new URL(String(input))
    // The stand-in is every maker at once: it hears which address was meant.
    return fetch(`${modelFixture}${url.pathname}${url.search}`, { ...init, headers: { ...(init?.headers as Record<string, string>), 'x-asked-host': url.host } })
  } } : {}),
  ...(openrouterModels ? { openrouterModels } : {}),
  ...({ ownServerModels: new OwnServerModels(join(app.getPath('userData'), 'own-server-models.json')) }),
  ...(subscriptions ? { subscriptions } : {}),
  ...(localServers ? { local: localServers } : {}),
  envFiles,
  gate: gateKeys,
  writeFile: envFileForWrites,
  settings: () => settings,
  resourcesPath: process.resourcesPath,
  appPath: app.getAppPath(),
  nodePath: NODE_RUNNER,
  // A hidden run (tests, pictures) never starts the user's shell: its start files hold real keys.
  shell: () => offscreen || process.platform === 'win32' ? null : availableShells()[0]?.path ?? null
})
let brainSetup: BrainSetup | null = null
/** What each model name really answered as (shared/served-model.ts): a new name reaches the window at once. */
const servedModels = new ServedModels(join(app.getPath('userData'), 'served-models.json'), () => {
  if (!brainSetup) return
  brainSetup = { ...brainSetup, served: servedModels.all() }
  broadcast(IPC.brainsChanged, brainSetup)
})
/** Re-read the setup, point the shared model list at it and tell the window. */
async function refreshBrains(force = false): Promise<BrainSetup> {
  // The fake brain (shots, HELM_FAKE_ENGINE) pretends everything is set up.

  if (!useFakeEngine) {
    const setup = publishBrainSetup({ ...await brains.setup(force), served: servedModels.all() })
    void brains.refreshModels().then((changed) => { if (changed) void refreshApiConnections() })
    refreshOwnServer()
    return setup
  }
  const apiKeys = brains.apiKeyConnections()
  const openrouter = brains.secureOpenRouterModels()
  // An own server saved in Settings is offered too, under the model name the user gave it.
  const custom = brains.ownServer()
  refreshOwnServer()
  return publishBrainSetup({ claude: { path: 'claude', loggedIn: true, authMethod: 'claude.ai', auth: 'login' },
    keys: [...new Set([...apiKeys.map((key) => key.provider), ...(custom ? ['custom' as const] : [])])], apiKeys, keyTails: brains.keyTails(), gate: true, custom, pi: true, gitBash: true,
    ...(openrouter ? { openrouter: { models: openrouter } } : {}) })
}

/** The user's own server may have new models (`ollama pull`): ask it, and tell the window when it does. */
function refreshOwnServer(): void {
  void brains.refreshOwnServer().then((changed) => { if (changed) void refreshApiConnections() })
}

function publishBrainSetup(setup: BrainSetup): BrainSetup {
  brainSetup = setup
  applyBrainSetup(setup)
  broadcast(IPC.brainsChanged, setup)
  return setup
}

/** Tell the window what is known now, without asking any program. */
const publishKnown = async () => useFakeEngine ? refreshBrains() : publishBrainSetup({ ...await brains.setup('known'), served: servedModels.all() })

/** A verified catalog is ready now, even while a subscription probe is still running. */
async function refreshApiConnections(): Promise<BrainSetup> {
  if (!brainSetup || useFakeEngine) return refreshBrains()
  const keys = brains.configuredProviders()
  const openrouter = brains.secureOpenRouterModels()
  return publishBrainSetup({ ...brainSetup, keys, keyTails: brains.keyTails(), apiKeys: brains.apiKeyConnections(), custom: brains.ownServer(),
    openrouter: openrouter ? { models: openrouter } : keys.includes('openrouter') ? brainSetup.openrouter ?? null : null })
}

/** Where no-folder chats go: the test knob, else the user's setting, else ~/Helm/Chats. */
function chatsBase(): string {
  return process.env.HELM_CHATS_DIR || settings.general.chatsDir || chatsRoot()
}

/** No-folder chats: reserved day/slug paths, made only when the AI works (chat-folders.ts). */
const STARTUP_SWEEP_DELAY_MS = 4000
const chatFolders = new ChatFolders(chatsBase, join(app.getPath('userData'), 'chat-folders.json'))
const folderMovesFile = join(app.getPath('userData'), 'chat-folder-moves.json')

let floatingDock: FloatingDock | null = null

/**
 * Settings > Appearance > Theme mode: the Mac draws the title bar, traffic
 * lights and scrollbars to match, and "System" follows the Mac's own setting
 * (the renderer reads it through prefers-color-scheme).
 */
function applyTheme(): void {
  try {
    nativeTheme.themeSource = settings.appearance.theme
    const bg = nativeTheme.shouldUseDarkColors ? '#242624' : '#f3f4f2'
    // The Dynamic Island and Helm's cursor windows stay transparent.
    for (const w of BrowserWindow.getAllWindows()) {
      if (w === mainWindow) applyWindowMaterial(w, settings.appearance, nativeTheme.shouldUseDarkColors)
      // Windows: neither does the floating dock (its page paints the pill).
      else if (!island?.isIsland(w) && !computer?.owns(w) && !(process.platform === 'win32' && floatingDock?.owns(w))) w.setBackgroundColor(bg)
    }
  } catch {
    // not fatal: the page still themes itself
  }
  // Helm's cursor follows the theme live (accent + light/dark).
  computer?.retheme()
  applyDockIcon()
}

/**
 * The Dock icon follows Helm's theme while it runs (dark theme -> dark icon; System
 * follows the Mac, live). Never in hidden/test/shots mode: those never touch the Dock.
 */
let dockIconShown = ''
function applyDockIcon(): void {
  if (offscreen || process.platform !== 'darwin' || !app.dock) return
  const file = dockIconPath({ dark: nativeTheme.shouldUseDarkColors, packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() })
  if (file === dockIconShown || !existsSync(file)) return
  try {
    app.dock.setIcon(file)
    dockIconShown = file
  } catch {
    // not fatal: the bundle's own icon stays
  }
}

/** Launch at login: only for the real, installed app (dev and tests would register the wrong binary). */
function applyLoginItem(again = false): void {
  if (!app.isPackaged || offscreen) return
  try {
    if (app.getLoginItemSettings().openAtLogin !== settings.general.launchAtLogin || (again && settings.general.launchAtLogin)) {
      app.setLoginItemSettings({ openAtLogin: settings.general.launchAtLogin })
    }
  } catch {
    // not fatal: the switch just does not stick
  }
}

const versions: Partial<Record<'claude' | 'pi', string | null>> = {}
async function toolVersion(which: 'claude' | 'pi'): Promise<string | null> {
  if (versions[which] !== undefined) return versions[which]!
  const l = which === 'claude' ? brains.claudeLauncher() : brains.pi()
  if (!l) return (versions[which] = null)
  const c = launchCommand(l, ['--version'], NODE_RUNNER)
  const env: Record<string, string> = { ...(process.env as Record<string, string>), ...c.env }
  const r = await runQuiet(c.command, c.args, { env, timeoutMs: 15_000 })
  return (versions[which] = r.failed ? null : (r.stdout.trim().split(/\r?\n/)[0] ?? null))
}

/**
 * Folders and versions for Settings. The version starts the whole program (Claude Code: slow
 * and memory-hungry on a busy Mac), so only Settings > About asks for them; every other page gets
 * the ones already known (opening Settings lagged).
 */
async function systemInfo(withVersions = false): Promise<SystemInfo> {
  const [claudeVersion, piVersion] = withVersions ? await Promise.all([toolVersion('claude'), undefined]) : [versions.claude, versions.pi]
  const devDocs = join(app.getAppPath(), 'docs')
  const srcDocs = typeof __HELM_SOURCE_DIR__ === 'string' ? join(__HELM_SOURCE_DIR__, 'docs') : ''
  return {
    appVersion: app.getVersion(),
    electron: process.versions.electron ?? '',
    node: process.versions.node ?? '',
    claudeVersion,
    piVersion,
    gateUrl: normalizeGateUrl(brains.gate().baseUrl),
    tokenSet: brains.gate().saved,
    envFile: envFileForWrites,
    helmHome: helmHome(),
    chatsDir: chatsBase(),
    commandsDir: commandsDir(),
    skillsDir: skillsDir(),
    instructionsFile: instructionsPath(),
    userData: app.getPath('userData'),
    docsDir: !app.isPackaged && existsSync(devDocs) ? devDocs : srcDocs && existsSync(srcDocs) ? srcDocs : null
  }
}

/** "Use project icon": the project's own icon as a small data: URL. */
function projectIcon(dir: string): ProjectIcon | null {
  const found = findProjectIcon(dir)
  if (!found) return null
  try {
    if (found.type === 'svg') {
      const svg = readFileSync(found.path)
      if (svg.length > 48 * 1024) return null
      return { kind: 'image', src: `data:image/svg+xml;base64,${svg.toString('base64')}` }
    }
    const img = nativeImage.createFromPath(found.path)
    if (img.isEmpty()) return null
    const size = img.getSize()
    const small = size.width > 64 || size.height > 64 ? img.resize({ width: 64, height: 64, quality: 'best' }) : img
    return { kind: 'image', src: small.toDataURL() }
  } catch {
    return null
  }
}

/** Profile's token grid: a background reader of the history files. Test runs read only a scratch Claude folder. */
const tokenActivity = new TokenActivityService({
  cachePath: join(app.getPath('userData'), 'token-activity', 'cache.json'),
  sources: {
    claudeDir: claudeHistoryDir(process.env, offscreen),
    piSessionsDir: join(app.getPath('userData'), 'pi-sessions'),
    ledgerFile: join(app.getPath('userData'), 'token-activity', 'engine-ledger.jsonl')
  },
  startThread: (workerData) => new Worker(join(__dirname, 'token-activity-worker.js'), { workerData }),
  onChange: (activity) => broadcast(IPC.tokenActivityChanged, activity)
})

const getEngine = createEngineRegistry({
  useFake: useFakeEngine,
  ...(subscriptions ? { subscriptions } : {}),
  recordSpend: (spend) => tokenActivity.record(spend),
  piAgentDir: join(app.getPath('userData'), 'pi-agent'),
  fakeOffline: parseFakeOffline(process.env.HELM_FAKE_OFFLINE),
  // The official program is subscription-only. Old key-mode profiles must choose
  // a billing route before any existing Claude session can use a login.
  claudeRuntime: () => ({
    launcher: settings.brains.claudeAuth === 'login' ? brains.claudeLauncher() : null,
    nodePath: NODE_RUNNER,
    gitBash: brains.gitBash(),
    promptDir: join(app.getPath('userData'), 'prompts'),
    automationTool: { binDir: automationBinDir(unpackedAppPath()), nodePath: NODE_RUNNER },
    checklistScript: join(planBinDir(unpackedAppPath()), 'helm-checklist-mcp.mjs')
  }),
  piProviders: {
    key: (p: ProviderId) => brains.key(p),
    gate: () => brains.gate(),
    apiKeys: () => brains.apiKeyConnections(),
    ...(modelFixture ? { apiKeyFixtureBase: modelFixture } : {}),
    userAgent: planUserAgent,
    custom: () => brains.ownServer(),
    ...(localServers ? { local: () => localServers.known() } : {}),
    ...({ served: servedModels }),
    launcher: () => {
      const l = brains.pi()
      return l ? { launcher: l, nodePath: NODE_RUNNER } : null
    },
    gitBash: () => brains.gitBash(),
    openrouter: () => {
      if (!brains.key('openrouter')) return null
      const verified = brains.secureOpenRouterModels()
      const baseUrl = modelFixture ?? (!verified && process.env.HELM_OPENROUTER_URL ? openRouterBaseUrl() : undefined)
      return { ...(baseUrl ? { baseUrl } : {}), models: verified ?? openrouterModels?.cached() ?? [] }
    }
  },
  piPlanTool: {
    binDir: planBinDir(unpackedAppPath()),
    nodePath: process.execPath,
    plansDir: join(app.getPath('userData'), 'pi-plans')
  },
  piAutomationTool: { binDir: automationBinDir(unpackedAppPath()), nodePath: NODE_RUNNER },
  ...(subscriptions ? { cli: {
    codex: () => subscriptions.codexLaunch(),
    acp: (id) => subscriptions.acpLaunch(id),
    state: (id, fresh) => subscriptions.state(id, fresh),
    appVersion: app.getVersion(),
    // What a program really answered when Helm had to start a conversation over (turns.log).
    log: (line) => writeTurnLog(`${new Date().toISOString()} ${line}`)
  } } : {})
})
// Hidden tests may use saved logins only on purpose, and only with a scratch profile.
const testVault = hidden && process.env.HELM_TEST_VAULT === '1' && !!process.env.HELM_USER_DATA
const vault = (testVault || (!offscreen && !useFakeEngine)) && (process.platform === 'darwin' || process.platform === 'win32')
  // Only an old Mac Helm wrote this file with safeStorage.
  ? new Vault(join(app.getPath('userData'), 'logins.enc'),
    loginProtector, process.platform === 'darwin' ? safeStorage : undefined) : undefined
let mainWindow: BrowserWindow | null = null
let browser: HelmBrowser | null = null
/** "Control your Chrome" (Settings > Browser): the AI's browser commands go to the user's own Chrome while it is on. */
const chromeControl = new ChromeControl({
  userData: app.getPath('userData'),
  source: join(unpackedAppPath(), 'src', 'main', 'chrome', 'extension'),
  pageAgent: PAGE_AGENT_SOURCE,
  enabled: () => settings.browser.chromeControl,
  onStatus: (s) => broadcast(CHROME_IPC.changed, s)
})
let sites: HelmSites | null = null
let copies: HelmCopies | null = null
let terminal: HelmTerminal | null = null
let chatSearch: ChatSearch | undefined
let knowledge: HelmKnowledge | null = null
let wiki: HelmWiki | null = null
let togetherFake: FakeTogether | null = null
let quitting = false
let updater: HelmUpdater | null = null
let computer: HelmComputer | null = null
const connectorsDir = join(app.getPath('userData'), 'connectors')
// Sign-in tokens and keys in the same encrypted storage as the provider keys. docs/HANDOFF-connectors.md.
const connectorStore = new HelmConnectorStore(connectorsDir, {
  open: () => secretStorage(join('connectors', 'secrets.enc')),
  // What an older version wrote on Windows.
  decrypt: (data) => safeStorage.decryptString(data)
})
const connectorHeaders = new HeadersEndpoint((name, url) => connectors.headersFor(name, url))
const connectors: ConnectorService = new ConnectorService({
  home: () => homedir(),
  env: () => buildChildEnv(process.env),
  settings: () => settings.connectors,
  runDir: join(app.getPath('userData'), 'connectors-run'),
  store: connectorStore,
  icons: new IconCache(join(connectorsDir, 'icons')),
  registry: new RegistryCache(join(connectorsDir, 'registry.json'), process.env.HELM_MCP_REGISTRY_URL ? { url: process.env.HELM_MCP_REGISTRY_URL, allowLoopback: hidden } : {}),
  signInChanged: (name, signedIn) => {
    if (signedIn) dots?.appSignedIn(name)
    else dots?.appNeedsSignIn(name)
  },
  ghToken: async () => {
    const r = await runGh(homedir(), ['auth', 'token'])
    return r.ok ? r.stdout.trim() : null
  },
  // Hidden test runs never open the user's browser: they follow the sign-in page themselves (the fake approves at once).
  openUrl: (url) => {
    if (!hidden) return void shell.openExternal(url)
    testSink.external.push(url)
    void fetch(url).catch(() => undefined)
  },
  headersHelper: (servers) => {
    if (!connectorHeaders?.url) return null
    const { file, release } = connectorHeaders.grant(servers, join(app.getPath('userData'), 'connectors-run'))
    return { command: headersHelperCommand(file, { node: NODE_RUNNER, script: join(unpackedAppPath(), 'src', 'main', 'connectors', 'bin', 'helm-mcp-headers.mjs') }), release }
  },
  programs: () => programsOn(buildChildEnv(process.env).PATH ?? '')
})
/** Skills > Browse and installed market skills (`~/Helm/Skills`). Test knobs: HELM_GITHUB_API / _CODELOAD, HELM_SKILL_SOURCES. */
const skillMarket = new SkillMarket({
  // Screenshot runs never read the user's real ~/Helm/Skills (their profile is a temp folder).
  skillsDir: shots ? join(app.getPath('userData'), 'Skills') : join(helmHome(), 'Skills'),
  cacheDir: join(app.getPath('userData'), 'skill-market'),
  sources: skillSources(),
  github: githubEndpoints(),
  // An install never takes the name of a built-in, the user's own skill or the user's own command (it would hide it).
  takenNames: () => [...STARTER_SKILLS.map((s) => s.name), ...listSkills(skillsDir()).map((s) => s.name), ...listCustomCommands(commandsDir()).map((c) => c.name)],
  onChanged: () => broadcast(SKILL_MARKET_IPC.changed, null),
  // The list shipped inside Helm (built at package time); tests point HELM_SKILL_SNAPSHOT at their own.
  snapshot: process.env.HELM_SKILL_SNAPSHOT?.trim() || (app.isPackaged ? join(process.resourcesPath, 'skill-market-snapshot.json') : join(app.getAppPath(), 'build', 'skill-market-snapshot.json')),
  log: (line) => console.log(line)
})
/** Installed market skills for a new chat. Never throws: a broken skill folder must not stop chats from starting. */
function marketAccess(): { dir: string; skills: ReturnType<SkillMarket['installed']>['skills'] } | undefined {
  try {
    const m = skillMarket.installed()
    return { dir: m.dir, skills: m.skills }
  } catch (err) {
    console.log(`[skill-market] installed skills could not be read: ${err instanceof Error ? err.message : err}`)
    return undefined
  }
}
/** The editable list (`@shared/skill-sources`); tests swap it for a JSON file. */
function skillSources() {
  const file = process.env.HELM_SKILL_SOURCES?.trim()
  // Hidden test runs never reach the real GitHub: no sources unless a test points at a fake one.
  if (!file && (hidden || shots) && !process.env.HELM_GITHUB_API) return []
  if (!file) return SKILL_SOURCES
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as typeof SKILL_SOURCES
  } catch {
    return []
  }
}
let dictation: DictationService | null = null
let liveVoice: ReturnType<typeof startVoice> | undefined
let micGeneration = 0
const dictationLog: Record<string, unknown>[] = []
let island: IslandService | null = null
let phoneLink: PhoneLink | null = null
function startPhone(): void {
  if (phoneLink || shots) return
  phoneLink = startPhoneLink({ ipcMain, dataDir: app.getPath('userData'), enabled: () => settings.phone.enabled, push: broadcast, hidden, projectsDir: () => join(helmHome(), 'Projects'), siteOn: (port) => sites?.manager.siteOn(port) ?? null })
  app.on('will-quit', () => void phoneLink?.stop())
}

function sendToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    // The island gets its own small view (src/main/island), never the app's event stream.
    if (!win.isDestroyed() && !callWindows.has(win) && !isPictureWindow(win) && !island?.isIsland(win)) win.webContents.send(channel, payload)
  }
}

/** Chat events reach the windows once per frame, not once per token. */
const chatEvents = new ChatEventBatcher((events) => sendToWindows(IPC.chatEvents, events))
const computerChatEvent = computerStepSummaries()

function broadcast(channel: string, payload: unknown): void {
  // Anything else stays in order with the chat events sent before it.
  chatEvents.flush()
  sendToWindows(channel, payload)
}

let automations: AutomationService | null = null
/** Dots (dots/service.ts): helpers with their own chat, job, memory, schedules and watchers. */
let dots: DotService | null = null
/** The user's dots computer (dots/remote.ts): while the user's dots run there, the Dots screens and calls go to it.
* */
let dotsRemote: RemoteDots | null = null
const dotRelay = new DotComputerRelay(() => dotsRemote, forwardChatEvent)
const dotAsks = new GuardAsks(forwardChatEvent)
const dotTools = new DotTools({
  service: () => dots,
  computers: () => dotRelay,
  resolve: (selection, dir) => connectors.resolvedServers(selection, dir),
  env: () => buildChildEnv(process.env),
  ask: (chatId, card, signal) => dotAsks.ask(chatId, card, signal),
  emit: forwardChatEvent
})
const dotControl = new ControlServer(dotTools, { scoped: true, socket: false })
let dotControlReady: Promise<unknown> | undefined
/**
 * One line per turn (the silence clock's view: how long, first word, quiet stretches, retries, how it ended), so
 * the next freeze is on record. No prompt text, no keys. Rolled over at 1 MB (one older file kept).
 */
const turnsLog = join(app.getPath('userData'), 'turns.log')
function writeTurnLog(line: string): void {
  try {
    if (existsSync(turnsLog) && statSync(turnsLog).size > 1_000_000) renameSync(turnsLog, `${turnsLog}.1`)
    appendFileSync(turnsLog, `${line}\n`)
  } catch {
    // a log line is never worth an error
  }
}

/** Where the seconds went, chats and computer jobs alike: one writer per profile (computer/live/timing.ts). */
const writeTiming = timingLog(app.getPath('userData'))

/** Every chat event to the screen (engines and ChatManager). */
function forwardChatEvent(event: EngineEvent): void {
  const trace = computer?.service.trace(event.chatId)
  if (trace?.typed && event.type === 'turn-done') trace.mark(event.reason === 'cancelled' ? 'cancelled' : 'written')
  if (trace?.typed && (event.type === 'tool-start' || event.type === 'text-delta')) trace.firstOutput()
  automations?.record(event)
  dots?.record(event)
  together?.record(event)
  chatEvents.push(computerChatEvent(event))
}
// Only the chat's own model can end spoken background work or name its latest
// step. Computer steps from the same chat come from elsewhere.
function forwardModelEvent(event: EngineEvent): void {
  liveVoice?.modelEvent(event)
  forwardChatEvent(event)
}
// Preserve provenance across async engine startup without passing call IDs to providers.
let pilotHealth: GateHealth | undefined
let computerPilot: ((id: string, trace?: LiveTrace) => ReflexBrain | undefined) | undefined
const voiceRequests = new WeakMap<object, string>()
const computerRequests = new WeakMap<object, string>()

const memory = new MemoryService(app.getPath('userData'), chat => broadcast(IPC.memoryChanged, chat))
const shellGuard: ShellGuardServer | null = useFakeEngine ? null : new ShellGuardServer({
  workspaceOf: (chatId) => chats.requestOf(chatId)?.projectDir,
  accessOf: (chatId) => (chats.requestOf(chatId)?.access === 'ask' ? 'ask' : 'full'),
  ask: (chatId, card, gone) => (computer ? computer.service.askShell(chatId, card, gone) : Promise.resolve(false)),
  // A dot's chat: sending, posting and spending always wait for his Allow (shared/dot-gate.ts).
  isDot: (chatId) => dots?.isDot(chatId) ?? false,
  // Hidden test runs only: a short wait, to see what the brain is told when nobody answers the card.
  ...(hidden && Number(process.env.HELM_GUARD_WAIT_MS) > 0 ? { waitMs: Number(process.env.HELM_GUARD_WAIT_MS) } : {}),
  cage: hidden && process.env.HELM_BRAIN_CAGE === '1',
  noTempExemption: hidden && process.env.HELM_GUARD_NO_TEMP === '1'
})
const chats = new ChatManager(
  getEngine,
  forwardModelEvent,
  // Fake chats (shots) never get the browser or save points: nothing real to drive or change.
  {
    // The silence clock: a quiet model request is cut after 5 minutes (HELM_STALL_MS in tests), each turn logged.
    turnWatch: { timings: timingsFromEnv(), log: writeTurnLog },
    timing: writeTiming,
    memory,
    chatSearch: () => chatSearch,
    backgroundCompact: () => settings.general.autoCompactTokens > 0,
    browserAccess: () => (useFakeEngine ? undefined : browser ? { ...browser.access, ...(settings.browser.chromeControl ? { chrome: true } : {}) } : undefined),
    // The user's ~/Helm/instructions.md (created from the default on first use), read when a brain starts.
    instructions: () => (shots ? undefined : currentAppName(readInstructions(instructionsPath(), defaultInstructions()).text)),
    documentTool: { nodePath: NODE_RUNNER, script: join(unpackedAppPath(), 'out', 'main', 'document-cli.js') },
    // Helm's built-in skills: the switches on the Skills page decide what a new brain is told.
    starterSkills: () => (shots ? undefined : starterSkillsAccess(starterDir(), settings.commands.disabledSkills, { binDir: join(unpackedAppPath(), 'src', 'main', 'skills', 'bin'), nodePath: NODE_RUNNER }, marketAccess())),
    // Sites: the AI starts/stops dev servers through Helm (helm-sites), never by hand.
    sitesAccess: () => (useFakeEngine ? undefined : sites?.access),
    // Computer use (Mac, Settings > Computer use on): the `computer` tool in every chat.
    liveChat: id => liveVoice?.chatId === id,
    helperReady: (model, ms) => new LiveTrace(randomUUID(), model, line => computer?.service.logPhase(line))
      .mark('helper_ready', 'brain', Date.now(), ms),
    computerAccess: () => (useFakeEngine || !settings.computer.enabled || !computer || computer.unavailable() ? undefined : computer.access),
    // Off: the AI hears why and what the user can do (Windows: the helper blocked or still being checked).
    computerOff: () => (!computer ? 'not on this computer' : (computer.offReason() ?? (!settings.computer.enabled ? 'switched off: the user turns it on in Settings > Computer use, then sends the message again' : undefined))),
    // A chat that starts without it: Windows checks its helper (helm-tools.exe) again, so the next message can have it.
    computerRecheck: () => computer?.recheck(),
    // Settings > Connectors: only the MCP servers the user switched on, read fresh from the user's Claude Code config.
    ...(useFakeEngine
      ? {}
      : {
          connectors: {
            selection: (dir: string) => connectors.selection(dir),
            launch: (selection: ConnectorSelection, dir: string) => connectors.launch(selection, dir)
          }
        }),
    // A dot's chat: its job and memory note, its own connectors, propose_setup, the send rule (dots/service.ts).
    dots: {
      isDot: (chatId) => dots?.isDot(chatId) ?? false,
      rememberSteer: (chatId, text) => dots?.rememberOwnerMessage(chatId, text),
      launch: (chatId, brain, capabilities) => dots?.launch(chatId, brain === 'deepseek' ? 'pi' : brain === 'cli' ? 'other' : 'claude', capabilities),
      capabilities: async (chatId, brain) => {
        await dotControlReady
        const id = dotIdOfChat(chatId)
        const dot = id ? dots?.get(id) : undefined
        if (dot) await dotRelay.prepare(dot)
        return dotTools.capabilities(chatId, brain !== 'deepseek' || !isDeepSeekDotModel(dot?.model))
      },
      browser: (chatId, capabilities) => {
        const address = dotControl.address
        if (!address) return undefined
        return {
          ...address, token: dotControl.tokenFor(chatId), binDir: browserBinDir(unpackedAppPath()), nodePath: NODE_RUNNER,
          handoff: capabilities.computer, dot: { browser: capabilities.computer, terminal: capabilities.terminal, desktop: capabilities.desktop }
        }
      }
    },
    // Knowledge bases attached to a chat or its workspace: knowledge_search / knowledge_read + citation chips.
    knowledge: {
      // A chat in its own copy still gets the knowledge bases attached to its workspace.
      access: (chatId, dir, add) => (useFakeEngine ? undefined : knowledge?.chatHooks.access(chatId, copies?.service.workspaceOf(dir) ?? dir, add)),
      key: (chatId, dir) => (useFakeEngine ? '' : (knowledge?.chatHooks.key(chatId, copies?.service.workspaceOf(dir) ?? dir) ?? '')),
      citations: (chatId) => knowledge?.chatHooks.citations(chatId) ?? []
    },
    ...(useFakeEngine ? {} : { lazyFolders: chatFolders }),
    // Work together: edits ask Helm first (a friend's Helm may be editing that file).
    locks: () => (useFakeEngine ? undefined : together?.locksAccess()),
    guard: shellGuard ? () => {
      const native = helmToolsPath()
      return shellGuard.access({
        node: NODE_RUNNER,
        script: join(unpackedAppPath(), 'src', 'main', 'shell-guard', 'bin', 'helm-guard-hook.mjs'),
        ...(native ? { native } : {})
      })
    } : undefined,
    hooks: {
      beforeTurn: async (id) => {
        await together?.beforeTurn(id)
        await dotRelay.start(id)
      },
      onTurnStart: (id, message) => {
        const liveId = voiceRequests.get(message)
        if (liveId && !liveVoice?.owns(id, liveId)) throw Error('Live was stopped.')
        liveVoice?.modelStarted(id, liveId)
        dotTools.start(id)
        dots?.onTurnStart(id, message.text)
        computer?.service.onTurnStart(id)
        computer?.service.setPromptRequest(id, liveId ? liveVoice?.requestWords(id, liveId) : computerRequests.get(message))
        copies?.service.onTurnStart(id)
        together?.onTurnStart(id)
      },
      onTurnEnd: async (id) => {
        dotTools.end(id)
        dotRelay.end(id)
        // First: it registers synchronously, so a screen reading the copy right after turn-done waits for the fix to finish.
        const copyDone = copies?.service.onTurnEnd(id).catch(() => undefined)
        computer?.service.onChatTurnEnd(id)
        await together?.onTurnEnd(id).catch(() => undefined)
        await copyDone
      },
      onCancel: (id) => {
        dotTools.end(id)
        dotRelay.end(id)
        computer?.service.onCancel(id)
      },
      onDispose: (id) => {
        if (liveVoice?.chatId === id) void liveVoice.off()
        if (/^[\w-]{1,128}$/.test(id)) subscriptions?.files.clearCodexContinuation(id)
        void memory.forget(id)
        chatSearch?.forget(id)
        knowledge?.store.forgetChat(id)
        computer?.service.onDispose(id)
      }
    },
    ...(useFakeEngine
      ? {}
      : {
          saver: {
            begin: async (chatId: string, dir: string) => {
              return beginTurn(chatId, dir, { lazy: chatFolders.isLazy(dir) })
            },
            end: async (t: unknown) => {
              const cp = t as TurnCheckpoint
              return { turnId: cp.turnId, ...(await endTurn(cp)) }
            },
            peek: (t: unknown) => peekTurn(t as TurnCheckpoint)
          }
        })
  }
)

/**
 * Work together (src/main/together): shared projects, their live rooms, git auto-sync and
 * file locks. The realtime project: <userData>/.env (or the test environment), then the baked config (src/main/together/config.ts).
 */
/** Tests only: HELM_TOGETHER_FLOOD="files,bytes" (smaller flood limits) and HELM_TOGETHER_PUSH_LIMIT_MS (a push's time limit). */
function togetherTestKnobs(): { syncOptions?: { limits?: { maxFiles: number; maxBytes: number }; pushLimitMs?: (bytes: number) => number } } {
  const [files, bytes] = (process.env.HELM_TOGETHER_FLOOD ?? '').split(',').map(Number)
  const limit = Number(process.env.HELM_TOGETHER_PUSH_LIMIT_MS)
  const limits = files! > 0 && bytes! > 0 ? { maxFiles: files!, maxBytes: bytes! } : undefined
  if (!limits && !(limit > 0)) return {}
  return { syncOptions: { ...(limits ? { limits } : {}), ...(limit > 0 ? { pushLimitMs: () => limit } : {}) } }
}

/** Tests: HELM_FAKE_TOGETHER=1 swaps Work together for canned shared projects (src/main/together-fake.ts). */
const fakeTogetherOn = process.env.HELM_FAKE_TOGETHER === '1'
/**
 * Shared chats (src/main/together/chats): friends see and type into each other's chats of a shared
 * workspace. It rides in the same rooms; its keys and friends live in <userData>/together-chats.json.
 */
let chatShare: ChatShare | null = shots || fakeTogetherOn
  ? null
  : new ChatShare({
      dataDir: app.getPath('userData'),
      me: () => ({ id: together?.personId() ?? '', name: settings.profile.name || profileDefaults().name }),
      friendsCanType: () => settings.together.friendsType,
      push: broadcast
    })
let together: TogetherService | null = shots || fakeTogetherOn
  ? null
  : new TogetherService({
      dataDir: app.getPath('userData'),
      ...(chatShare ? { guest: chatShare } : {}),
      projectsDir: () => join(helmHome(), 'Projects'),
      realtime: resolveTogetherConfig(process.env, readBakedTogetherConfig(__dirname)),
      name: () => settings.profile.name || profileDefaults().name,
      avatar: () => ({ color: settings.profile.avatarColor, shape: settings.profile.avatarShape, character: settings.profile.avatarCharacter, body: settings.profile.avatarBody }),
      chats,
      push: broadcast,
      // The friend's GitHub invite page.
      openExternal: (url) => (hidden ? void testSink.external.push(url) : void shell.openExternal(url)),
      // A chat on its own private copy still shows its Helm as working in the shared project.
      workspaceOf: (dir) => copies?.service.workspaceOf(dir),
      ...togetherTestKnobs(),
      ...(Number(process.env.HELM_TOGETHER_SYNC_MS) > 0 ? { syncIntervalMs: Number(process.env.HELM_TOGETHER_SYNC_MS) } : {})
    })

/**
 * A helm://join/<code> link (the Share sheet's link): the Join sheet opens with the code in it.
 * Before the window is listening (a link that launched Helm) it waits until the window asks.
 */
const isEditionLink = (url: string): boolean => url.toLowerCase().startsWith(`${EDITION.protocol}://join/`)
let pendingJoin: string | null = null
let joinListening = false
function openJoinLink(url: string | undefined): boolean {
  if (!url || !isEditionLink(url)) return false
  const code = extractCode(url)
  if (!code) return false
  if (joinListening) broadcast(TOGETHER_PUSH.openJoin, { code })
  else pendingJoin = code
  showWindow()
  return true
}

/**
 * Answer an approval card, wherever it came from: computer use's and the shell guard's own cards (computer:<id>) belong
 * to its service, the rest to the brain. The window's buttons and the island's go through here alike.
 */
async function respondAny(chatId: string, requestId: string, allow: boolean): Promise<void> {
  if (dotAsks.respond(requestId, allow) || computer?.service.respond(requestId, allow)) return
  const relayed = dotRelay.respond(chatId, requestId, allow)
  if (relayed) { await relayed; return }
  await chats.respond(chatId, requestId, allow)
}

/**
 * A message sent while the turn runs. If a question is waiting (any card: the brain's, the shell guard's, computer use's),
 * the message is the user's answer, like Claude Code: it goes in first, then every waiting card is answered Deny with a
 * reason that points at it, so the brain reads it right away and carries on instead of waiting behind the card.
 */
async function steerOrAnswer(chatId: string, steerId: string, message: UserMessage): Promise<boolean> {
  computer?.service.setPromptRequest(chatId)
  const ok = await chats.steer(chatId, steerId, message)
  if (!ok) return false
  computer?.service.denyChat(chatId, ANSWERED_BY_MESSAGE)
  await chats.denyPending(chatId, ANSWERED_BY_MESSAGE)
  return true
}

/** Silent notifications + Dock badge. Hidden test runs only record them (see notifications.ts). */
const notifier = new Notifier({
  getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
  hidden: offscreen,
  clickedChannel: IPC.notifyClicked,
  showNative: (opts, onClick) => {
    if (!Notification.isSupported()) return false
    const n = new Notification({ title: opts.title, body: opts.body, silent: true })
    n.on('click', () => {
      liveNotes.delete(n)
      onClick()
    })
    n.on('close', () => liveNotes.delete(n))
    liveNotes.add(n) // keep a reference, or the click handler is garbage-collected
    n.show()
    return true
  },
  setDockBadge: (text) => app.dock?.setBadge(text),
  focusApp: () => app.focus({ steal: true })
})
const liveNotes = new Set<Notification>()
/** Hidden runs: what would have gone to the user's clipboard / Finder (never touched in tests). */
/** `pictures`: what Copy picture put on the clipboard in a hidden run (a path, or `data:` for screenshot bytes). */
const testSink: { clipboard: string[]; pictures: string[]; revealed: string[]; badges: string[]; opened: string[]; external: string[]; shown: number } = { clipboard: [], pictures: [], revealed: [], badges: [], opened: [], external: [], shown: 0 }

/** The browser tools must be real files outside the asar archive in the packaged app. */
/** Helm's built-in skills: real files next to the asar when packed, the repo's `skills/` in dev. */
function starterDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'skills') : join(app.getAppPath(), 'skills')
}

function unpackedAppPath(): string {
  return app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked')
}

async function pickFolder(): Promise<string | null> {
  if (hidden) return process.env.HELM_TEST_FOLDER || null
  const win = mainWindow ?? undefined
  const opts: Electron.OpenDialogOptions = {
    title: 'Choose a folder',
    buttonLabel: 'Choose',
    properties: ['openDirectory', 'createDirectory']
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled ? null : (r.filePaths[0] ?? null)
}

async function pickFiles(): Promise<string[]> {
  if (hidden) return (process.env.HELM_TEST_FILES ?? '').split(',').filter(Boolean)
  const win = mainWindow ?? undefined
  const opts: Electron.OpenDialogOptions = { title: 'Attach files', buttonLabel: 'Attach', properties: ['openFile', 'multiSelections'] }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled ? [] : r.filePaths
}

/** Knowledge page "Add files" / "Add a folder" (Windows cannot pick both in one dialog). */
async function pickKnowledge(mode: 'files' | 'folder'): Promise<string[]> {
  if (hidden) return (process.env.HELM_TEST_KNOWLEDGE ?? '').split(',').filter(Boolean)
  const win = mainWindow ?? undefined
  const opts: Electron.OpenDialogOptions =
    mode === 'folder'
      ? { title: 'Add a folder to the knowledge base', buttonLabel: 'Add', properties: ['openDirectory', 'multiSelections'] }
      : { title: 'Add files to the knowledge base', buttonLabel: 'Add', properties: ['openFile', 'multiSelections'] }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled ? [] : r.filePaths
}

/** Show a chat's folder in Finder (Explorer), VS Code or Terminal. Never in hidden test runs. */
async function openIn(req: OpenInRequest): Promise<void> {
  const dir = String(req.dir)
  if (!existsSync(dir)) throw new Error('That folder is gone.')
  if (hidden) return
  if (req.app === 'finder') {
    await shell.openPath(dir)
    return
  }
  if (isWin) return openInWindows(req.app, dir)
  const appName = req.app === 'vscode' ? 'Visual Studio Code' : 'Terminal'
  await new Promise<void>((resolve, reject) =>
    execFile('/usr/bin/open', ['-a', appName, dir], (err) => (err ? reject(new Error(`${appName} could not open it.`)) : resolve()))
  )
}

/**
 * Windows: VS Code through its `code` command (installed with VS Code, on PATH), else
 * the default install folder; the terminal is Windows Terminal (wt.exe) in that folder,
 * else PowerShell. Started detached and without a console flash.
 */
function openInWindows(appId: OpenInRequest['app'], dir: string): Promise<void> {
  const launch = (cmd: string, args: string[], opts: { cwd?: string; shell?: boolean } = {}) =>
    new Promise<boolean>((resolve) => {
      try {
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, ...opts })
        child.once('error', () => resolve(false))
        child.once('spawn', () => {
          child.unref()
          resolve(true)
        })
      } catch {
        resolve(false)
      }
    })
  if (appId === 'vscode') {
    const local = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe') : ''
    return (async () => {
      if (local && existsSync(local) && (await launch(local, [dir]))) return
      // `code` is a .cmd shim: it needs the shell; the folder is quoted for spaces.
      if (await launch('code', [`"${dir}"`], { shell: true })) return
      throw new Error('VS Code could not open it. Is it installed?')
    })()
  }
  return (async () => {
    if (await launch('wt.exe', ['-d', dir])) return
    if (await launch('powershell.exe', ['-NoExit'], { cwd: dir })) return
    throw new Error('The terminal could not open it.')
  })()
}

/** Windows taskbar badge: the drawn count as the taskbar button's overlay icon (null clears it). */
function setTaskbarBadge(text: string, image: string | undefined): void {
  if (offscreen) {
    testSink.badges.push(text)
    return
  }
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  try {
    const icon = text && image ? nativeImage.createFromDataURL(image) : null
    win.setOverlayIcon(icon && !icon.isEmpty() ? icon : null, text ? `${text} tasks need you` : '')
  } catch {
    // not fatal: no badge
  }
}

function registerIpc(): void {
  registerVault(vault, () => mainWindow)
  ipcMain.handle(IPC.appInfo, (): AppInfo => ({
    version: app.getVersion(),
    // Shots and hidden tests can render the Windows look on a Mac: HELM_FAKE_PLATFORM=win32.
    platform: ((useFakeEngine || hidden) && process.env.HELM_FAKE_PLATFORM) || process.platform,
    scenario: shots?.scenario ?? null,
    fakeEngine: useFakeEngine
  }))
  ipcMain.handle(IPC.engineHealth, (_e, brain: BrainId) => getEngine(brain).health())
  ipcMain.handle(IPC.tokenActivityGet, () => tokenActivity.get())
  // Shots (fake brain) stay offline: chips show the plain globe.
  const favicons = useFakeEngine ? null : new Favicons(join(app.getPath('userData'), 'favicons'))
  ipcMain.handle(IPC.webFavicon, (_e, host: unknown) => (favicons && typeof host === 'string' ? favicons.get(host) : null))
  const voiceControl = (e: Electron.IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    return win && e.senderFrame === e.sender.mainFrame && (win === mainWindow || island?.isIsland(win))
  }
  const stopChat = (chatId: string) => {
    if (liveVoice?.chatId === chatId && liveVoice.stopJob()) return
    return chats.cancel(chatId)
  }
  ipcMain.handle(VOICE.mute, (e, muted) => {
    if (voiceControl(e) && typeof muted === 'boolean') liveVoice?.mute(muted)
  })
  ipcMain.handle(COMPUTER_IPC.restartChrome, (e, token: unknown) => {
    if (e.sender !== mainWindow?.webContents || e.senderFrame !== e.sender.mainFrame || typeof token !== 'string') return false
    return computer?.service.restartChrome(token) ?? false
  })
  ipcMain.handle(VOICE.end, e => { if (voiceControl(e)) return liveVoice?.off() })
  ipcMain.handle(VOICE.stop, e => {
    if (voiceControl(e) && liveVoice?.chatId) return stopChat(liveVoice.chatId)
  })
  ipcMain.handle(VOICE.status, e => e.sender === mainWindow?.webContents ? liveVoice?.status ?? null : null)
  ipcMain.handle(VOICE.failed, (e, chatId: string, id: string, removed?: boolean) => {
    if (e.sender === mainWindow?.webContents) liveVoice?.modelFailed(chatId, id, removed)
  })
  ipcMain.handle(VOICE.context, (e, owner: VoiceOwner) => {
    if (e.sender === mainWindow?.webContents && e.senderFrame === e.sender.mainFrame) liveVoice?.context(owner)
  })
  ipcMain.handle(VOICE.typed, (e, chatId: string, text: string) => {
    if (e.sender === mainWindow?.webContents && e.senderFrame === e.sender.mainFrame && typeof text === 'string') return liveVoice?.typed(chatId, text)
  })
  ipcMain.on(VOICE.bubble, (e, chatId: string, id: string) => {
    if (e.sender === mainWindow?.webContents && e.senderFrame === e.sender.mainFrame) liveVoice?.bubble(chatId, id)
  })
  ipcMain.on(VOICE.warm, e => {
    if (e.sender === mainWindow?.webContents && e.senderFrame === e.sender.mainFrame) liveVoice?.warm()
  })
  ipcMain.handle(VOICE.toggle, (e, request?: VoiceOwner, pressedAt?: number) => {
    if (!liveVoice || e.sender !== mainWindow?.webContents || e.senderFrame !== e.sender.mainFrame) return
    if (!request) return liveVoice.off()
    if (typeof request.chatId !== 'string' || !request.chatId || !['ask', 'full'].includes(request.access)) return
    if (chats.isPlanning(request.chatId)) request.plan = true
    micGeneration++
    return liveVoice.start(request, pressedAt)
  })
  ipcMain.handle(IPC.chatStart, (_e, req: StartChatRequest) => chats.start(req))
  ipcMain.handle(IPC.chatWarm, (_e, req: StartChatRequest & { composing?: true }) => chats.warm(req))
  ipcMain.handle(IPC.chatSend, async (_e, req: SendRequest) => {
    if (typeof req.computerRequest === 'string') computerRequests.set(req.message, req.computerRequest)
    if (req.liveId) {
      if (chats.requestOf(req.chatId)?.keyModel) throw Error('Live cannot use a personal API key.')
      if (!liveVoice?.owns(req.chatId, req.liveId)) {
        if (!computer?.service.liveSession(req.chatId)) chatEvents.push({ type: 'turn-done', chatId: req.chatId, reason: 'cancelled' })
        return
      }
      voiceRequests.set(req.message, req.liveId)
      const trace = liveVoice.requestTrace(req.chatId, req.liveId)
      if (trace) measureHandover(req.message, trace)
    }
    const service = computer?.service
    if (!req.liveId && service && settings.computer.enabled && req.sentAt)
      service.prepareTyped(req.chatId, req.sentAt, chats.requestOf(req.chatId)?.model ?? 'unknown')
    return chats.send(req.chatId, req.message, req.liveId ? undefined : req.contextRecovery, req.memory, req.liveId ? undefined : req.sentAt)
  })
  ipcMain.handle(IPC.chatSteer, async (_e, req: SteerRequest) => {
    if (!req.liveId) return steerOrAnswer(req.chatId, String(req.steerId), req.message)
    const { chatId, liveId } = req
    if (chats.requestOf(chatId)?.keyModel || !liveVoice?.owns(chatId, liveId) || chats.isPlanning(chatId)) return false
    // A follow-up never answers or dismisses a card. Only the original
    // spoken-answer checks can do that.
    if (!useFakeEngine && settings.computer.enabled) computer?.service.noteMarks(chatId, req.message)
    computer?.service.setPromptRequest(chatId, liveVoice.requestWords(chatId, liveId))
    const accepted = await chats.steer(chatId, liveId, req.message)
    if (!accepted) computer?.service.setPromptRequest(chatId)
    if (accepted && liveVoice?.owns(chatId, liveId)) {
      if (chats.isWorking(chatId)) liveVoice.modelStarted(chatId, liveId)
      else liveVoice.modelFailed(chatId, liveId)
    }
    return accepted
  })
  ipcMain.handle(IPC.chatRespond, (_e, req: RespondRequest) => respondAny(req.chatId, String(req.requestId), req.allow === true))
  ipcMain.handle(IPC.chatCompact, (_e, chatId: string) => chats.compact(String(chatId)))
  ipcMain.handle(IPC.chatCancel, (_e, chatId: string) => stopChat(chatId))
  ipcMain.handle(IPC.chatClear, async (_e, chatId: string) => {
    if (liveVoice?.chatId === chatId) await liveVoice.off()
    return chats.clear(String(chatId))
  })
  ipcMain.handle(IPC.chatTitle, async (_e, req: ChatTitleRequest) => {
    const cwd = join(app.getPath('temp'), 'helm-chat-title')
    mkdirSync(cwd, { recursive: true })
    return generateChatTitle(req, cwd, (brain, question) => chats.oneShot(brain, question))
  })
  // Task monitor: the recap (one cheap call in a scratch folder, no tools), the brain's running commands.
  ipcMain.handle(IPC.monitorRecap, async (_e, req: RecapRequest) => {
    const brain: BrainId = req?.brain === 'deepseek' || req?.brain === 'cli' ? req.brain : 'claude'
    const prompt = String(req?.prompt ?? '').slice(0, 12_000)
    if (!prompt.trim()) throw new Error('Nothing to recap.')
    const cwd = join(app.getPath('temp'), 'helm-recap')
    mkdirSync(cwd, { recursive: true })
    return chats.oneShot(brain, { prompt, cwd, ...(typeof req.model === 'string' ? { model: req.model } : {}) })
  })
  ipcMain.handle(IPC.monitorProcesses, async (_e, chatId: string) => {
    const root = chats.childPid(String(chatId))
    return root === undefined ? [] : backgroundOf(await readProcessTable(), root)
  })
  ipcMain.handle(IPC.monitorOpenFile, async (_e, path: string) => {
    const p = String(path ?? '')
    if (!existsSync(p) || !statSync(p).isFile()) throw new Error('That file is gone.')
    // Open documents, pages and pictures; never run a program or script.
    if (/\.(app|exe|com|bat|cmd|ps1|sh|command|scpt|applescript|jar|pkg|dmg|msi|lnk|vbs|js|mjs|cjs|py|rb|pl)$/i.test(p)) throw new Error('Tinihero only opens documents and pictures. Use Show in Finder for this one.')
    if (hidden) testSink.opened.push(p)
    else {
      const err = await shell.openPath(p)
      if (err) throw new Error(err)
    }
  })
  ipcMain.handle(IPC.monitorStopProcess, async (_e, req: { chatId: string; pid: number }) => {
    const root = chats.childPid(String(req?.chatId))
    return root === undefined || !Number.isInteger(req?.pid) ? false : stopUnder(root, req.pid)
  })
  ipcMain.handle(IPC.chatDispose, async (_e, chatId: string) => {
    if (liveVoice?.chatId === chatId) await liveVoice.off()
    await chats.dispose(chatId)
    browser?.manager.disposeChat(chatId)
  })
  // A no-folder chat gets a RESERVED <day>/<slug> path; the folder itself appears only when the AI works.
  ipcMain.handle(IPC.workspaceNewChatFolder, (_e, title: string) => chatFolders.reserve(String(title ?? '')))
  ipcMain.handle(IPC.workspaceChatFolder, (_e, dir: string) => chatFolderState(chatsBase(), String(dir ?? '')))
  ipcMain.handle(IPC.workspaceRemoveChatFolder, (_e, req: { dir: string; withFiles: boolean }) => chatFolders.removeSoon(String(req?.dir ?? ''), req?.withFiles === true))
  ipcMain.handle(IPC.workspaceFolderMoves, () => readFolderMoves(folderMovesFile))
  ipcMain.handle(IPC.workspaceProjectIcon, (_e, dir: string) => projectIcon(String(dir)))
  ipcMain.handle(IPC.workspacePathKind, (_e, path: unknown) => pathKind(path))
  // The chats between launches: one SQLite file here, written by main, so the screen never writes a
  // multi-megabyte blob on its own thread and never hits the browser's storage cap.
  let stateStore: StateStore | null = null
  const stateDb = (): StateStore | null => {
    if (stateStore) return stateStore
    try {
      stateStore = new StateStore(join(app.getPath('userData'), 'helm-state.sqlite'))
      if (!useFakeEngine) {
        chatSearch = new ChatSearch({
          file: stateStore.file,
          nodePath: NODE_RUNNER,
          script: join(unpackedAppPath(), 'src', 'main', 'chat-search', 'bin', 'chats.mjs'),
          enabled: () => settings.general.chatSearch,
          shared: () => together?.list().map(p => p.workspace) ?? []
        })
        chatSearch.changed()
      }
    } catch (e) {
      console.error('[helm] chats cannot be saved here:', e instanceof Error ? e.message : e)
    }
    return stateStore
  }
  ipcMain.on(IPC.stateLoad, (e) => {
    try {
      e.returnValue = stateDb()?.load() ?? null
    } catch (err) {
      console.error('[helm] saved chats could not be read:', err instanceof Error ? err.message : err)
      e.returnValue = null
    }
  })
  const savePatch = (patch: unknown): boolean => {
    const db = stateDb()
    if (!db || !patch || typeof patch !== 'object') return false
    db.save(patch as StatePatch)
    chatSearch?.changed()
    return true
  }
  ipcMain.handle(IPC.stateSave, (_e, patch: unknown) => savePatch(patch))
  ipcMain.on(IPC.stateSaveSync, (e, patch: unknown) => {
    try {
      e.returnValue = savePatch(patch)
    } catch {
      e.returnValue = false
    }
  })
  app.on('will-quit', () => { chatSearch?.close(); stateStore?.close() })
  ipcMain.handle(IPC.buddyLoad, () => buddy.load())
  ipcMain.handle(IPC.buddyChoose, () => buddy.choose(async (extensions) => {
    if (hidden) return process.env.HELM_TEST_FILES
    const opts: Electron.OpenDialogOptions = {
      title: 'Choose picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions }]
    }
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
    return result.canceled ? undefined : result.filePaths[0]
  }))
  ipcMain.handle(IPC.buddyFinish, (_e, id, accepted) => buddy.finish(id, accepted === true))
  ipcMain.handle(IPC.buddyRemove, () => buddy.remove())
  ipcMain.handle(IPC.buddyPack, () => buddyPack.load())
  ipcMain.handle(IPC.buddyPackRemove, () => buddyPack.remove())
  ipcMain.handle(IPC.settingsGet, () => withTestCompact(settings))
  ipcMain.handle(IPC.settingsSave, (_e, next: unknown) => {
    const oldName = settings.profile.name
    const oldAvatarColor = settings.profile.avatarColor
    const oldAvatarShape = settings.profile.avatarShape
    const oldAvatarCharacter = settings.profile.avatarCharacter
    const oldAvatarBody = settings.profile.avatarBody
    const oldServer = JSON.stringify(settings.brains.custom ?? null)
    // The renderer may edit preferences but cannot redirect a gateway key.
    settings = saveSettings(settingsFile, next)
    if (settings.profile.name !== oldName || settings.profile.avatarColor !== oldAvatarColor || settings.profile.avatarShape !== oldAvatarShape || settings.profile.avatarCharacter !== oldAvatarCharacter || settings.profile.avatarBody !== oldAvatarBody) together?.profileChanged()
    applyLoginItem()
    applyTheme()
    island?.apply()
    liveVoice?.apply()
    phoneLink?.apply()
    void chromeControl.apply()
    if (JSON.stringify(settings.brains.custom ?? null) !== oldServer) void chats.forgetStaleWarm()
    void refreshBrains()
    return settings
  })
  ipcMain.handle(CHROME_IPC.status, () => chromeControl.status())
  // The user's copy of Helm for Chrome, written fresh; Finder/Explorer shows it (hidden runs never open one).
  ipcMain.handle(CHROME_IPC.showExtension, () => {
    const dir = chromeControl.showExtension()
    if (!hidden) shell.showItemInFolder(join(dir, 'manifest.json'))
    return chromeControl.status()
  })
  ipcMain.handle(CHROME_IPC.stop, () => (chromeControl.setStopped(true), chromeControl.status()))
  ipcMain.handle(CHROME_IPC.resume, () => (chromeControl.setStopped(false), chromeControl.status()))
  ipcMain.handle(IPC.settingsSystemInfo, (_e, withVersions: unknown) => systemInfo(withVersions === true))
  connectors.sweep()
  void connectorHeaders?.start().catch(() => undefined)
  ipcMain.handle(CONNECTORS_IPC.list, (_e, dir: unknown) => connectors.list(typeof dir === 'string' && isAbsolutePath(dir) ? dir : null))
  ipcMain.handle(CONNECTORS_IPC.check, (_e, ref: ConnectorRef) => {
    const dir = typeof ref?.dir === 'string' && isAbsolutePath(ref.dir) ? ref.dir : undefined
    const scope = ref?.scope === 'project' ? 'project' : ref?.scope === 'helm' ? 'helm' : 'user'
    return connectors.check({ scope, name: String(ref?.name ?? ''), ...(dir ? { dir, fingerprint: ref?.fingerprint } : {}) })
  })
  ipcMain.handle(CONNECTORS_IPC.market, () => connectors.market())
  ipcMain.handle(CONNECTORS_IPC.refreshRegistry, () => connectors.refreshRegistry(true))
  ipcMain.handle(CONNECTORS_IPC.install, (_e, req: unknown) => {
    const r = typeof req === 'object' && req !== null ? (req as Record<string, unknown>) : {}
    const keys = typeof r.keys === 'object' && r.keys !== null ? (r.keys as Record<string, string>) : undefined
    return connectors.install({ id: String(r.id ?? ''), ...(keys ? { keys } : {}) })
  })
  const changesConnectors = async <T>(result: T | Promise<T>): Promise<T> => {
    const done = await result
    await chats.forgetStaleWarm()
    return done
  }
  ipcMain.handle(CONNECTORS_IPC.signIn, (_e, name: unknown) => changesConnectors(connectors.signIn(String(name ?? ''))))
  ipcMain.handle(CONNECTORS_IPC.cancelSignIn, (_e, name: unknown) => connectors.cancelSignIn(String(name ?? '')))
  ipcMain.handle(CONNECTORS_IPC.setKeys, (_e, name: unknown, values: unknown) =>
    changesConnectors(connectors.setKeys(String(name ?? ''), typeof values === 'object' && values !== null ? (values as Record<string, string>) : {}))
  )
  ipcMain.handle(CONNECTORS_IPC.remove, (_e, name: unknown) => changesConnectors(connectors.remove(String(name ?? ''))))
  ipcMain.handle(CONNECTORS_IPC.addCustom, (_e, input: unknown) =>
    connectors.addCustom(Array.isArray(input) ? (input as CustomServer[]) : { json: String((input as { json?: unknown } | null)?.json ?? '') })
  )
  ipcMain.handle(CONNECTORS_IPC.icon, (_e, id: unknown) => connectors.icon(String(id ?? '')))
  ipcMain.handle(CONNECTORS_IPC.parseJson, (_e, text: unknown) => {
    const { parsed: _defs, ...view } = connectors.parseJson(String(text ?? ''))
    return view
  })
  ipcMain.handle(CONNECTORS_IPC.chatState, (_e, chatId: unknown) => ({ started: chats.connectorsOf(String(chatId)) }))
  ipcMain.handle(CONNECTORS_IPC.restartChat, (_e, chatId: unknown) => chats.restartConnectors(String(chatId)))
  ipcMain.handle(IPC.settingsSetGateUrl, async (_e, url: string) => {
      const clean = String(url ?? '').trim()
      if (clean && !/^https?:\/\/[^\s]+$/i.test(clean)) throw new Error('That does not look like a web address (http://...).')
      await brains.setGateUrl(clean)
      void refreshBrains()
      return systemInfo()
    })
    ipcMain.handle(IPC.settingsSetGateToken, async (_e, token: string) => {
      await brains.setGateKey(String(token ?? ''))
      void refreshBrains()
      return systemInfo()
    })
    ipcMain.handle(IPC.settingsTestGate, async (): Promise<ConnectionTest> => {
      const t0 = Date.now()
      const h = await getEngine('deepseek').health()
      const g = h.models?.[GATE_MODEL_ID] ?? h
      return g.ok ? { ok: true, detail: `Connected in ${Date.now() - t0} ms` } : { ok: false, detail: g.detail ?? 'Tinihero cannot reach DeepSeek.' }
    })
  ipcMain.handle(IPC.brainsSetup, (_e, force: boolean) => refreshBrains(force === true))
  const connected = async (result: ConnectApiKeyResult) => {
      await chats.forgetStaleWarm()
      if (result.ok) await refreshApiConnections()
      return result
    }
    ipcMain.handle(IPC.brainsConnectApiKey, async (_e, req: { provider: string; key: string }) =>
      connected(await brains.connectApiKey(req?.provider, typeof req?.key === 'string' ? req.key : '')))
    ipcMain.handle(IPC.brainsFoundApiKeys, () => brains.foundApiKeys())
    ipcMain.handle(IPC.brainsConnectFoundApiKey, async (_e, req: { provider: string }) =>
      connected(await brains.connectFoundApiKey(String(req?.provider ?? ''))))
    ipcMain.handle(IPC.brainsRemoveApiKey, async (_e, provider: string) => {
      await brains.removeApiKey(provider)
      await chats.forgetStaleWarm()
      await refreshApiConnections()
    })
  ipcMain.handle(IPC.brainsSetKey, async (_e, req: { provider: ProviderId; key: string }) => {
    if (!PROVIDERS.some((p) => p.id === req?.provider)) throw new Error('Unknown provider.')
    await brains.saveKey(req.provider, String(req.key ?? ''))
    await chats.forgetStaleWarm()
    return refreshBrains()
  })
  if (subscriptions) {
    ipcMain.handle(IPC.brainsScan, async (_e, what: ScanSource) => {
      if (what !== 'claude' && what !== 'local' && !subscriptionInfo(what)?.available) return
      if (!useFakeEngine) await brains.scan(what)
      await publishKnown()
    })
    ipcMain.handle(IPC.brainsUse, async (_e, req: { id: LoginId | LocalServerId; on: boolean }) => {
      const local = localServer(req?.id)
      if (local) localServers?.setOff(local.id, req.on !== true)
      else if (!req.on && (req.id === 'claude' || subscriptionInfo(req.id)?.available)) subscriptions.stopUsing(req.id as LoginId)
      await chats.forgetStaleWarm()
      await publishKnown()
    })
    ipcMain.handle(IPC.subsConnect, async (_e, id: LoginId, again?: boolean) => {
      if (id !== 'claude' && !subscriptionInfo(id)?.available) throw new Error('This subscription is not supported yet.')
      try {
        return await subscriptions.connect(id, again === true)
      } finally {
        // Claude's own status is kept a minute: a fresh look turns its row at once. The other programs are not waited for.
        if (id === 'claude' && !useFakeEngine) await brains.claudeStatus(true)
        await publishKnown()
      }
    })
    ipcMain.handle(IPC.subsDisconnect, async (_e, id: SubscriptionId) => {
      if (!subscriptionInfo(id)?.available) throw new Error('This subscription is not supported yet.')
      const st = await subscriptions.disconnect(id)
      await refreshBrains()
      return st
    })
    ipcMain.handle(IPC.subsAccounts, (_e, refresh: boolean) => subscriptions.accountView(refresh === true))
    ipcMain.handle(IPC.subsAccountAction, async (_e, action: SubscriptionAccountAction) => {
      const view = await subscriptions.accountAction(action)
      if (action.kind === 'add' || action.kind === 'remove' || action.kind === 'enable') void refreshBrains()
      return view
    })
    ipcMain.handle(IPC.subsCancel, (_e, id: LoginId) => subscriptions.cancel(id))
    ipcMain.handle(IPC.subsCode, (_e, code: unknown) => subscriptions.loginCode(typeof code === 'string' ? code : ''))
  }
  ipcMain.handle(IPC.brainsTest, (_e, req: { provider: ProviderId; key?: string; server?: string }) => brains.test(req.provider, typeof req?.key === 'string' ? req.key : undefined, typeof req?.server === 'string' ? req.server : undefined))
  ipcMain.handle(IPC.onboardingDefaults, () => ({ name: settings.profile.name || profileDefaults().name, platform: process.platform }))
  ipcMain.handle(IPC.onboardingFinish, async (_e, req: { name: string; about: string }) => {
    const name = String(req?.name ?? '').replace(/[\r\n]/g, ' ').trim().slice(0, 60)
    const about = String(req?.about ?? '').slice(0, 2000)
    settings = saveSettings(settingsFile, { ...settings, profile: { ...settings.profile, name, onboarded: true } })
    // Their instructions start from the generic note with their name and "about you" (editable later).
    saveInstructions(instructionsPath(), renderStarterNote(name, about), defaultInstructions())
    // The app opens now; a slow program of theirs answers later.
    await publishKnown()
    return settings
  })
  ipcMain.handle(IPC.openExternal, async (_e, url: string) => {
    const u = String(url ?? '')
    if (!/^https?:\/\//i.test(u)) throw new Error('Only web links open.')
    if (offscreen) return void testSink.external.push(u)
    await shell.openExternal(u)
  })
  ipcMain.handle(IPC.settingsClearBrowserData, async () => {
    const s = session.fromPartition(BROWSER_PARTITION)
    await s.clearStorageData()
    await s.clearCache()
  })
  ipcMain.handle(IPC.revealPath, async (_e, p: string) => {
    const path = String(p ?? '')
    if (!isAbsolute(path) || !existsSync(path)) throw new Error('That file or folder is gone.')
    if (hidden) return
    if (statSync(path).isDirectory()) await shell.openPath(path)
    else shell.showItemInFolder(path)
  })
  ipcMain.handle(IPC.workspaceInfo, (_e, dir: string) => {
    const d = String(dir)
    // A no-folder chat that has not needed its folder yet is fine, not "missing".
    if (chatFolders.isLazy(d) && !existsSync(d)) return { exists: true, isRepo: false, helmManaged: true }
    return workspaceInfo(d)
  })
  ipcMain.handle(IPC.workspaceOpenIn, (_e, req: OpenInRequest) => openIn(req))
  ipcMain.handle(IPC.changesDiff, (_e, r: TurnRequest) => turnDiff(r.dir, r.chatId, r.turnId, r.path))
  ipcMain.handle(IPC.changesUndoPlan, (_e, r: TurnRequest) => planUndo(r.dir, r.chatId, r.turnId))
  ipcMain.handle(IPC.changesUndo, (_e, r: TurnRequest) => undoTurn(r.dir, r.chatId, r.turnId))
  ipcMain.handle(IPC.changesDrop, (_e, r: { dir: string; chatId: string }) => dropChatRefs(r.dir, r.chatId))
  registerSkillsIpc({ ipcMain, shell, hidden, opened: testSink.opened, starterDir: starterDir(), market: () => (marketAccess()?.skills ?? []).map((k) => ({ name: k.name, description: k.description, path: k.path, ...(k.repo ? { publisher: k.repo.split('/')[0]!, publisherKind: k.ownerKind ?? 'person' } : {}) })) })
  registerSkillMarketIpc(ipcMain, skillMarket, pickFolder)
  if (!headless && !shots) skillMarket.start()
  registerProfileIpc(ipcMain, (p) => nativeImage.createFromPath(p))
  ipcMain.handle(IPC.memory, async (e, action: MemoryAction) => {
    if (e.senderFrame !== e.sender.mainFrame || e.sender !== mainWindow?.webContents) throw Error('Open Memory in the main window.')
    if (action.kind === 'open') {
      if (!hidden && await shell.openPath(memory.store.folder)) throw Error('Could not open the memory folder.')
      return
    }
    if (action.kind === 'choose') {
      if (hidden) return
      const result = await dialog.showOpenDialog({ title: 'Choose a folder just for memory notes', properties: ['openDirectory', 'createDirectory'] })
      const folder = result.filePaths[0]
      if (!result.canceled && folder) await memory.store.run(() => memory.store.choose(folder))
      return
    }
    return memory.action(action)
  })
  ipcMain.handle(IPC.instructionsGet, () => readInstructions(instructionsPath(), defaultInstructions()))
  ipcMain.handle(IPC.instructionsSave, (_e, text: string) => saveInstructions(instructionsPath(), String(text ?? ''), defaultInstructions()))
  ipcMain.handle(IPC.instructionsReset, () => resetInstructions(instructionsPath(), defaultInstructions()))
  ipcMain.handle(IPC.attachSave, (_e, req: SaveAttachmentRequest) =>
    saveAttachment(app.getPath('userData'), String(req?.name ?? ''), req?.data instanceof Uint8Array ? req.data : new Uint8Array(0))
  )
  ipcMain.handle(IPC.attachThumb, (_e, path: string, box?: number) => thumbnail(nativeImage, String(path ?? ''), typeof box === 'number' && box >= 32 && box <= 1024 ? Math.round(box) : 160))
  // The picture viewer: full picture, Copy picture, Save as (src/main/pictures.ts).
  ipcMain.handle(PICTURES_IPC.load, (_e, path: string) => loadPicture(nativeImage, String(path ?? '')))
  ipcMain.handle(PICTURES_IPC.copy, (_e, raw: unknown) => {
    const ref = pictureRef(raw)
    if (!ref) return false
    // Never overwrite the user's real clipboard from a test run.
    return copyPicture(nativeImage, ref, async (png) => {
      if (offscreen) return void testSink.pictures.push('path' in ref ? ref.path : 'data:')
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
    })
  })
  ipcMain.handle(PICTURES_IPC.save, async (_e, raw: unknown) => {
    const ref = pictureRef(raw)
    if (!ref) throw new Error('That picture is gone.')
    return savePicture(ref, app.getPath('downloads'), async (defaultPath) => {
      // Hidden runs answer the save sheet with HELM_TEST_SAVE_AS (unset = the user cancelled).
      if (hidden) return process.env.HELM_TEST_SAVE_AS || null
      const opts: Electron.SaveDialogOptions = { title: 'Save picture', defaultPath, buttonLabel: 'Save' }
      const r = mainWindow ? await dialog.showSaveDialog(mainWindow, opts) : await dialog.showSaveDialog(opts)
      return r.canceled || !r.filePath ? null : r.filePath
    })
  })
  ipcMain.handle(IPC.notifyShow, (_e, req: NotifyRequest) => notifier.show(req))
  ipcMain.handle(IPC.appBadge, (_e, count: number, image?: string) => {
    notifier.setBadge(count)
    if (isWin) setTaskbarBadge(notifier.badge, typeof image === 'string' ? image : undefined)
  })
  ipcMain.handle(IPC.appTitleBar, (_e, c: TitleBarColors) => {
    if (!isWin || !mainWindow || mainWindow.isDestroyed() || offscreen) return
    const color = titleBarColor(c?.color)
    const symbolColor = titleBarColor(c?.symbolColor)
    if (!color || !symbolColor) return
    titleBarColors = { color, symbolColor }
    try {
      mainWindow.setTitleBarOverlay({ color, symbolColor, height: titleBarHeight(settings.appearance.layout) })
    } catch {
      // older Windows builds without window controls overlay: nothing to recolor
    }
  })
  ipcMain.handle(IPC.fileReveal, (_e, path: string) => {
    const p = String(path ?? '')
    if (!existsSync(p)) throw new Error('That file is gone.')
    if (hidden) testSink.revealed.push(p)
    else shell.showItemInFolder(p)
  })
  ipcMain.handle(IPC.artifactOpen, async (_e, file: ArtifactPath) => {
    const { path } = await resolveArtifact(file)
    if (offscreen) {
      if (process.env.HELM_TEST_ARTIFACT_NO_APP === '1') return false
      testSink.opened.push(path)
      return true
    }
    return shell.openPath(path).then((error) => error === '', () => false)
  })
  ipcMain.handle(IPC.artifactReveal, async (_e, file: ArtifactPath) => {
    const { path } = await resolveArtifact(file)
    if (offscreen) testSink.revealed.push(path)
    else shell.showItemInFolder(path)
  })
  ipcMain.handle(IPC.artifactPreview, (_e, file: ArtifactPath) => previewArtifact(file))
  ipcMain.handle(IPC.clipboardWrite, (_e, text: string) => {
    // Never overwrite the user's real clipboard from a test run.
    if (offscreen) testSink.clipboard.push(String(text ?? ''))
    else clipboard.writeText(String(text ?? ''))
  })
  ipcMain.handle(IPC.plansSave, (_e, r: SavePlanRequest) => savePlan(String(r?.dir ?? ''), String(r?.title ?? ''), String(r?.text ?? '')))
  if (!fakeTogetherOn) ipcMain.handle(TOGETHER_IPC.list, () => together?.list() ?? [])
  // The window's together bridge is listening: hand it a link that came in before.
  ipcMain.handle(TOGETHER_PUSH.takePendingJoin, () => {
    joinListening = true
    const code = pendingJoin
    pendingJoin = null
    return code
  })
  if (!fakeTogetherOn) {
    ipcMain.handle(TOGETHER_IPC.share, (_e, req: { workspace: string }) => requireTogether().share(req))
    ipcMain.handle(TOGETHER_IPC.join, (_e, req: { code: string; folder?: string; githubUser?: string }) => requireTogether().join(req))
    ipcMain.handle(TOGETHER_IPC.leave, (_e, req: { workspace: string }) => requireTogether().leave(req))
    ipcMain.handle(TOGETHER_IPC.syncNow, (_e, req: { workspace: string }) => requireTogether().syncNow(req))
    ipcMain.handle(TOGETHER_IPC.resolve, (_e, req: { workspace: string }) => requireTogether().resolve(req))
    ipcMain.handle(TOGETHER_PUSH.channelStatus, () => requireTogether().checkChannel())
    ipcMain.handle(TOGETHER_PUSH.readiness, (_e, req: { workspaces: string[] }) => requireTogether().readiness(req))
    ipcMain.handle(TOGETHER_PUSH.signInNeeded, (_e, req: { repo: string | null }) => requireTogether().signInNeeded(req))
    ipcMain.handle(TOGETHER_PUSH.meId, () => requireTogether().personId())
    ipcMain.handle(TOGETHER_PUSH.githubStatus, () => requireTogether().githubStatus())
    ipcMain.handle(TOGETHER_PUSH.publishGithub, (_e, req: { workspace: string }) => requireTogether().publishGithub(req))
    ipcMain.handle(TOGETHER_PUSH.renewCode, (_e, req: { workspace: string }) => requireTogether().renewCode(req))
    ipcMain.handle(TOGETHER_PUSH.cancelJoin, () => requireTogether().cancelJoin())
    ipcMain.handle(TOGETHER_PUSH.decideHeld, (_e, req: { workspace: string; share: boolean }) => requireTogether().decideHeld(req))
  }
  // Shared chats (empty answers where Work together is off: screenshots, the canned test projects).
  ipcMain.handle(FRIEND_CHATS_IPC.links, () => chatShare?.links() ?? [])
  ipcMain.handle(FRIEND_CHATS_IPC.friends, () => chatShare?.friends() ?? [])
  ipcMain.handle(FRIEND_CHATS_IPC.send, (_e, req: { workspace: string; to: string; msg: FriendMsg }) => chatShare?.send(req) ?? { ok: false, why: 'offline' })
  ipcMain.handle(IPC.dialogOpenFolder, () => pickFolder())
  ipcMain.handle(IPC.dialogPickFiles, () => pickFiles())
  if (!shots) {
    automations = startAutomations({
      ipcMain,
      chats,
      dataDir: app.getPath('userData'),
      reserveFolder: (title) => chatFolders.reserve(title),
      push: broadcast,
      notify: (req) => void notifier.show(req),
      notificationsOn: () => settings.general.notifications,
      exe: process.execPath,
      installed: app.isPackaged && !offscreen,
      test: offscreen,
      onIdle: () => quitIfHeadlessIdle(),
      // A dot's schedule: the turn runs in that dot's own chat.
      runDot: (a, trigger) => (dots ? dots.runDot(a, trigger) : Promise.resolve({ reason: 'error' as const, error: `${DOT_NAME.Dots} are not running.` }))
    })
  }
  if (!shots && DOTS_ENABLED) {
    dotControlReady = dotControl.start().catch((e) => writeTurnLog(`${DOT_NAME.Dot} tools could not start: ${String(e)}`))
    app.on('will-quit', () => void dotControl.stop())
  }
  if (!shots && DOTS_COMPUTER_ENABLED) {
    // The computer a person sets up inside the app, and the SSH line to it (src/main/hero-computer).
    const heroComputer = startHeroComputer({
      ipcMain, brains, push: broadcast, userData: app.getPath('userData'),
      resources: app.isPackaged ? process.resourcesPath : null, appPath: app.getAppPath(), test: offscreen,
      storage: () => secretStorage('hero-computer.enc'),
      owner: () => settings.profile.name,
      openUrl: (url) => { if (offscreen) testSink.external.push(url); else void shell.openExternal(url) },
      log: (line) => writeTurnLog(line),
      remote: {
        pairThrough: (address, code) => dotsRemote!.pairThrough(address, code),
        pairedThrough: (address) => dotsRemote?.pairedThrough(address) ?? false
      }
    })
    app.on('will-quit', () => heroComputer.stop())
    const testPairPort = offscreen ? /^127\.0\.0\.1:(\d{1,5})$/.exec(process.env.HELM_DOTS_TEST_TARGET ?? '') : null
    dotsRemote = new RemoteDots({
      ...(testPairPort ? { pairingTarget: () => ({ host: '127.0.0.1', port: Number(testPairPort[1]) }) } : {}),
      computerEvent: (e) => dotRelay.onEvent(e),
      computerOffline: () => { dotRelay.offline(); dots?.hello() },
      file: join(app.getPath('userData'), 'dots-remote.json'),
      tunnel: heroComputer.tunnel,
      name: hostname().replace(/\.local$/i, ''),
      push: broadcast,
      local: {
        state: () => dots?.state() ?? { dots: [] },
        exportAll: () => dots?.exportAll() ?? { dots: [], watchState: {} },
        ownerMemory: () => dots?.ownerMemory().export(),
        automations: () => (automations?.state().automations ?? []).filter((a) => !!a.dot) as unknown as Record<string, unknown>[],
        remove: async (id) => dots?.remove(id),
        hello: () => dots?.hello()
      },
      log: (line) => writeTurnLog(line)
    })
    void computerName().then((n) => dotsRemote?.setName(n))
    app.on('will-quit', () => dotsRemote?.stop())
    const remote = dotsRemote
    void heroComputer.resume()
    ipcMain.handle(DOTS_REMOTE_IPC.status, () => remote.status())
    ipcMain.handle(DOTS_REMOTE_IPC.pair, (_e, req: { host: string; port: number; code: string }) => remote.pair(req))
    ipcMain.handle(DOTS_REMOTE_IPC.requestPair, () => remote.requestPair())
    ipcMain.handle(DOTS_REMOTE_IPC.pairTarget, () => remote.findPairingTarget())
    ipcMain.handle(DOTS_REMOTE_IPC.pendingPairs, () => remote.pendingPairs())
    ipcMain.handle(DOTS_REMOTE_IPC.approvePair, (_e, id: string) => remote.approvePair(String(id)))
    ipcMain.handle(DOTS_REMOTE_IPC.setHome, (_e, home: DotsHome) => remote.setHome(home))
    ipcMain.handle(DOTS_REMOTE_IPC.move, (_e, chats: unknown[]) => remote.move(chats))
    ipcMain.handle(DOTS_REMOTE_IPC.localCount, () => remote.localCount())
    ipcMain.handle(DOTS_REMOTE_IPC.forget, () => remote.forget())
    ipcMain.handle(DOTS_REMOTE_IPC.call, (_e, req: { method: DotsCall; args: unknown[] }) => remote.call(req?.method, Array.isArray(req?.args) ? req.args : []))
    ipcMain.handle(DOTS_REMOTE_IPC.screenOpen, async (_e, req: { dot: string; control: boolean; maxWidth: number }) => {
      const dot = dots?.get(req?.dot)
      if (!remote.active && dot) await dotRelay.prepare(dot)
      const target = remote.active ? req?.dot : dotRelay.remoteId(req?.dot)
      if (!target) throw new Error(`This ${DOT_NAME.Dot} does not have a connected computer.`)
      remote.openScreen(target, req?.control === true, Number.isFinite(req?.maxWidth) ? Math.max(320, Math.min(2560, req.maxWidth)) : 1280)
    })
    ipcMain.on(DOTS_REMOTE_IPC.screenInput, (_e, m: unknown) => remote.screenInput(m))
    ipcMain.on(DOTS_REMOTE_IPC.screenClose, () => remote.closeScreen())
    // The Dots computer page: its dots' computers with this Mac's ids (this Mac's own dots use
    // computers there too: attached first, then named back).
    ipcMain.handle(DOTS_REMOTE_IPC.computers, async () => {
      if (!remote.active) await Promise.all((dots?.state().dots ?? []).filter((d) => !dotRelay.remoteId(d.id)).map((d) => dotRelay.prepare(d).catch(() => undefined)))
      const all = await remote.listComputers()
      const mine = all.dots.flatMap((c) => {
        const dot = remote.active ? c.dot : dotRelay.localId(c.dot)
        return dot ? [{ ...c, dot }] : []
      })
      return { host: all.host, dots: mine }
    })
    ipcMain.handle(DOTS_REMOTE_IPC.thumbsOpen, (_e, ids: unknown) => {
      const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string').slice(0, 24) : []
      remote.openThumbs(list.flatMap((dot) => {
        const target = remote.active ? dot : dotRelay.remoteId(dot)
        return target ? [[dot, target] as const] : []
      }))
    })
    ipcMain.on(DOTS_REMOTE_IPC.thumbsClose, () => remote.closeThumbs())
  }
  if (!shots && DOTS_ENABLED) {
    const remote = dotsRemote
    dots = startDots({
      ipcMain,
      dataDir: app.getPath('userData'),
      root: () => join(helmHome(), 'Dots'),
      owner: () => settings.profile.name,
      billsKey: (model) => billsKey({ keyTails: brains.keyTails() }, model),
      emit: forwardChatEvent,
      // While the user's dots run on the dots computer, this Mac's own (if any are left) stay off the screens and run no turns.
      push: (channel, payload) => {
        if (remote?.active && (channel === DOTS_IPC.changed || channel === DOTS_IPC.turn)) return
        if (channel === DOTS_IPC.changed && remote?.supportsLocalComputer) {
          broadcast(channel, { ...(payload as DotsState), computers: true })
        } else broadcast(channel, payload)
      },
      ...(remote ? { route: (method, args) => remote.route(method, args), hello: () => remote.hello() } : {}),
      automations: () => automations,
      connectorNames: async () => {
        const list = await connectors.list(null)
        return [...list.helm, ...list.user].map((c) => c.name)
      },
      reconnect: (name) => connectors.signIn(name).then((result) => {
        if (!result.ok && !result.cancelled) dots?.signInFailed(name, result.detail)
      }),
      resolve: (sel, dir) => connectors.resolvedServers(sel, dir),
      env: () => buildChildEnv(process.env),
      home: homedir(),
      log: (line) => writeTurnLog(line)
    })
  }
}

function requireTogether(): TogetherService {
  if (!together) throw new Error('Work together is not available here.')
  return together
}

/** A headless launch (the OS started Helm for a run) quits once nothing is running and the user never opened it. */
function quitIfHeadlessIdle(): void {
  if (!headless) return
  setTimeout(() => {
    // Give the hidden window a moment to save the new task; never quit under a new run.
    if (headless && (automations?.activeRuns ?? 0) === 0 && chats.runningTurns === 0) {
      quitting = true
      app.quit()
    }
  }, 2_000).unref?.()
}

/** The user opened Helm while it ran an automation headless: become the normal app. */
function becomeNormal(): void {
  if (!headless) return
  headless = false
  startPhone()
  if (process.platform === 'darwin') {
    try {
      app.setActivationPolicy('regular')
    } catch {
      // older macOS: the dock call below does it
    }
    void app.dock?.show()
  }
  if (isWin && mainWindow && !mainWindow.isDestroyed()) mainWindow.setSkipTaskbar(false)
}

/** Bring the window forward (a second launch, the Dock). */
function showWindow(): void {
  const w = mainWindow
  becomeNormal()
  if (!w || w.isDestroyed() || offscreen) return
  if (w.isMinimized()) w.restore()
  w.show()
  w.focus()
}

const isWin = process.platform === 'win32'
/** Windows' caption buttons: a transparent overlay (src/main/title-bar.ts), symbols in the theme's colour. */
let titleBarColors = { color: TITLE_BAR_TRANSPARENT, symbolColor: nativeTheme.shouldUseDarkColors ? '#c8c9c7' : '#3c3d3c' }

/** Windows' (hidden) app menu: the edit shortcuts plus reload/devtools-free basics. */
function windowsMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close', accelerator: 'CmdOrCtrl+W' }, { role: 'quit', accelerator: 'CmdOrCtrl+Q' }] }
  ])
}

/** Where the window opens and how small it may get (window-size.ts). Hidden runs keep one fixed size, whatever display is attached. */
function windowPlace(file: string): Electron.BrowserWindowConstructorOptions & { maximized?: boolean } {
  if (offscreen) {
    // Shots may go below the minimum (a side-by-side at another app's window size); a real window never does.
    const { width, height } = shots?.sizes[0] ?? { width: 1440, height: 900 }
    return { width, height, minWidth: Math.min(MIN_WINDOW.width, ...(shots?.sizes ?? []).map((z) => z.width)), minHeight: Math.min(MIN_WINDOW.height, ...(shots?.sizes ?? []).map((z) => z.height)), useContentSize: true }
  }
  const saved = readSavedWindow(file)
  const area = (saved ? screen.getDisplayMatching(saved) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())).workArea
  const min = minimumWindow(area)
  return { ...firstWindow(saved, area), minWidth: min.width, minHeight: min.height, maximized: saved?.maximized === true }
}

function createWindow(): BrowserWindow {
  const windowFile = join(app.getPath('userData'), 'window.json')
  const { maximized, ...place } = windowPlace(windowFile)
  const win = new BrowserWindow({
    ...place,
    show: false,
    title: EDITION.name,
    ...(parked ? { enableLargerThanScreen: true, acceptFirstMouse: true } : {}),
    backgroundColor: windowSurface(settings.appearance, nativeTheme.shouldUseDarkColors),
    ...(process.platform === 'darwin' ? { visualEffectState: 'followWindow' as const } : {}),
    // Mac: traffic lights inset at the top left. Windows: no frame; Windows draws its own
    // caption buttons (minimise, maximise, close) at the top right in Helm's colors
    // (the renderer sends the theme's colors through IPC.appTitleBar).
    ...(isWin
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: { ...titleBarColors, height: titleBarHeight(settings.appearance.layout) },
          autoHideMenuBar: true,
          // Dev only: the installed .exe carries build/icon.ico itself.
          ...(!app.isPackaged ? { icon: join(app.getAppPath(), 'build', 'icon.ico') } : {})
        }
      : { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 18 } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: offscreen && !parked ? (offscreenScale !== 1 ? { deviceScaleFactor: offscreenScale } : true) : false,
      backgroundThrottling: !offscreen
    }
  })
  applyWindowMaterial(win, settings.appearance, nativeTheme.shouldUseDarkColors)
  if (offscreen) win.webContents.setAudioMuted(true)
  else rememberWindow(win, windowFile)
  zoomKeys(win)

  // Open external links in the real browser, never inside Helm.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) {
      if (offscreen) testSink.external.push(url)
      else void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  guardReplyFrames(win.webContents)
  // The app never navigates away from its own page.
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  })
  // Split view: with several panes on screen ⌘W closes the focused pane, not the window. Caught here
  // because this runs before both the page and the menu's own ⌘W; the page does the closing.
  let paneCount = 1
  ipcMain.on(IPC.splitPaneCount, (e, n: unknown) => {
    if (e.sender === win.webContents && typeof n === 'number') paneCount = n
  })
  win.webContents.on('before-input-event', (e, input) => {
    const mod = isWin ? input.control && !input.meta : input.meta && !input.control
    if (paneCount > 1 && input.type === 'keyDown' && mod && !input.alt && !input.shift && input.key.toLowerCase() === 'w') {
      e.preventDefault()
      win.webContents.send(IPC.splitClosePane)
    }
  })
  // Windows: Ctrl+Q quits straight from the window's key input. The frameless window keeps its
  // menu bar hidden, and the menu's accelerator alone did not quit in the Windows test (it never
  // sees keys in an offscreen window); the key is handled here once, before the page or the menu.
  if (isWin) {
    win.webContents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.control && !input.alt && !input.shift && !input.meta && input.key.toLowerCase() === 'q') {
        e.preventDefault()
        app.quit()
      }
    })
  }

  if (!offscreen && !headless) {
    win.once('ready-to-show', () => {
      win.show()
      if (maximized) win.maximize()
    })
  }
  if (parked) {
    win.once('ready-to-show', () => {
      const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)) - 6000
      win.showInactive()
      win.setBounds({ x: left, y: 100, width: 1440, height: 900 })
    })
  }
  // Headless (an automation run): the window works hidden; showing it (Dock, notification) makes Helm normal.
  if (headless && isWin) win.setSkipTaskbar(true)
  win.on('show', () => becomeNormal())
  // Closing the window hides it (chats keep running, the browser keeps its pages);
  // clicking the dock icon brings it back. Cmd+Q really quits.
  win.on('close', (e) => {
    // Windows has no Dock to bring a hidden window back: closing quits (chats resume from
    // their sessions next time), except while a turn is running: then it only minimises
    // to the taskbar so the work finishes.
    if (isWin && !quitting && keepOnClose) {
      if (chats.runningTurns > 0) {
        e.preventDefault()
        win.minimize()
      }
      return
    }
    if (!quitting && keepOnClose) {
      e.preventDefault()
      win.hide()
    }
  })

  const query = shots ? { scenario: shots.scenario } : undefined
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl && !offscreen) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), query ? { query } : undefined)
  }
  return win
}

/**
 * Hidden runs only: a PNG of the window WITH the browser page drawn in. Offscreen
 * views are not part of the window's capturePage(), so the page is captured on
 * its own and copied into the window's pixels at the panel's position.
 */
async function captureWithBrowser(): Promise<Buffer> {
  const win = mainWindow
  if (!win) throw new Error('no window')
  const shot = await win.webContents.capturePage()
  const shown = browser?.manager.visibleView()
  if (!shown) return shot.toPNG()
  // Offscreen pages paint into the top-left of their frame (see BrowserManager.setBounds).
  const page = await shown.webContents.capturePage({ x: 0, y: 0, width: shown.bounds.width, height: shown.bounds.height })
  const size = shot.getSize()
  const scale = size.width / win.getContentSize()[0]!
  const dest = { x: Math.round(shown.bounds.x * scale), y: Math.round(shown.bounds.y * scale) }
  const w = Math.min(Math.round(shown.bounds.width * scale), size.width - dest.x)
  const h = Math.min(Math.round(shown.bounds.height * scale), size.height - dest.y)
  if (w <= 0 || h <= 0 || page.isEmpty()) return shot.toPNG()
  const pagePixels = page.resize({ width: w, height: h, quality: 'best' }).toBitmap()
  const out = Buffer.from(shot.toBitmap())
  for (let row = 0; row < h; row++) {
    pagePixels.copy(out, ((dest.y + row) * size.width + dest.x) * 4, row * w * 4, (row + 1) * w * 4)
  }
  return nativeImage.createFromBitmap(out, { width: size.width, height: size.height }).toPNG()
}

// Notifications and the taskbar group need the app's own id.
if (isWin) app.setAppUserModelId(EDITION.appId)
// One Helm at a time (per profile): a second launch brings the first window forward, and an
// automation the OS starts while Helm runs (`--run-automation <id>`) runs in this one.
// Mac: Helm has ONE home (src/main/updater/home.ts: /Applications/Helm.app, or ~/Applications). A copy
// started anywhere else (a backup, Downloads, the dmg, App Translocation) never keeps running beside it:
// home same or newer = open the home and quit; home older = copy this version into the home (the old one
// kept as a zip) and reopen the home; nothing installed = offer "Move to Applications" once the app is ready.
// Hidden test runs only when a test names the install paths (a worker's build must never touch the user's installed
// Helm).
let offerMoveTo: string | null = null
if (AUTO_UPDATES_ENABLED && !shots && !headless && process.platform === 'darwin' && (hidden ? !!process.env.HELM_INSTALL_PATHS : app.isPackaged)) {
  const running = runningBundle()
  const home = chooseHome(running, homeCandidates(), bundleVersion, canWriteDir)
  const homeVersion = bundleVersion(home)
  const d = homeDecision(running, app.getVersion(), home, homeVersion)
  const write = (action: string) => createUpdateLog(join(app.getPath('userData'), 'update.log')).write(`start: ${homeLine(running, app.getVersion(), home, homeVersion, action)}`)
  if (d.kind === 'open') {
    write(hidden ? 'the home is the same or newer (hidden run: not opening it)' : 'opening the home instead')
    if (!hidden) openWhenGone(home)
    app.exit(0)
  } else if (d.kind === 'replace' && running) {
    write(`installing ${app.getVersion()} into ${home} (the old one is kept as a zip)${hidden ? '' : ', then opening it'}`)
    moveIntoHome(running, home, homeVersion)
    app.exit(0)
  } else if (d.kind === 'offer-move') {
    offerMoveTo = home
  }
}
/** This copy's .app, symlinks resolved (compared with the home), or null outside an .app. */
function runningBundle(): string | null {
  const b = appBundleOf(app.getPath('exe'))
  return b ? realish(b) : null
}
/** Copies this running copy into Helm's home once it has quit (the swap script), and reopens the home. */
function moveIntoHome(running: string, home: string, homeVersion: string | null): void {
  const userData = app.getPath('userData')
  const workDir = join(userData, 'updates')
  writePending(workDir, { from: homeVersion ?? 'none', to: app.getVersion(), at: Date.now(), installPath: home })
  startInstallScript({ workDir, home, from: running, mode: 'copy', relaunch: !hidden, backupDir: join(dirname(userData), 'Tinihero-backups.noindex') })
}
/** First start from the dmg or Downloads (nothing installed yet): the usual one-click "Move to Applications". */
async function offerMove(home: string): Promise<boolean> {
  const running = runningBundle()
  if (!running) return false
  const log = (action: string) => createUpdateLog(join(app.getPath('userData'), 'update.log')).write(`start: ${homeLine(running, app.getVersion(), home, null, action)}`)
  // Hidden test runs answer by themselves (HELM_TEST_MOVE=no = "Not now").
  const move = hidden
    ? process.env.HELM_TEST_MOVE !== 'no'
    : (
        await dialog.showMessageBox({
          type: 'question',
          message: 'Move Tinihero to your Applications folder?',
          detail: `Tinihero updates itself in ${dirname(home)}. It will reopen from there.`,
          buttons: ['Move to Applications', 'Not now'],
          defaultId: 0,
          cancelId: 1
        })
      ).response === 0
  if (!move) {
    log('Move to Applications: not now (updates still install into the home)')
    return false
  }
  log(`Move to Applications: installing into ${home}${hidden ? '' : ', then opening it'}`)
  moveIntoHome(running, home, null)
  return true
}
/** Installed under the old file name (updater/rename.ts): true = the script renames and reopens the app once this copy has exited. */
function renameOwnApp(): boolean {
  if (!AUTO_UPDATES_ENABLED || shots || headless || pendingJoin || process.platform !== 'darwin') return false
  if (hidden ? !process.env.HELM_INSTALL_PATHS || process.env.HELM_TEST_RENAME !== '1' : !app.isPackaged) return false
  const running = runningBundle()
  const rename = renameNeeded(running, chooseHome(running, homeCandidates(), bundleVersion, canWriteDir))
  if (!rename) return false
  const workDir = join(app.getPath('userData'), 'updates')
  const { write } = createUpdateLog(join(app.getPath('userData'), 'update.log'))
  try {
    const why = renameBlocked(rename, app.getVersion(), workDir)
    write(why ? `rename: the name stays, ${why}` : `rename: ${rename.from} becomes ${rename.to}${hidden ? '' : ', then it opens there'}`)
    if (why) return false
    startRename({ ...rename, workDir, version: app.getVersion(), relaunch: !hidden })
    return true
  } catch (err) {
    write(`rename: could not start: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}
if (!shots && !app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', (_e, argv) => {
  const id = runArg(argv)
  if (id) {
    automations?.triggerFromOs(id)
    return
  }
  if (openJoinLink(argv.find(isEditionLink))) return
  showWindow()
})
// Mac: a helm://join/... link was clicked (Helm running or just launched).
app.on('open-url', (e, url) => {
  e.preventDefault()
  openJoinLink(url)
})

void app.whenReady().then(async () => {
  registerReplyPreview(session.defaultSession)
  if (offerMoveTo && (await offerMove(offerMoveTo))) return app.exit(0)
  if (renameOwnApp()) return app.exit(0)
  // Windows: no visible menu bar, but keep the edit roles so Ctrl+C / Ctrl+V / Ctrl+Z work.
  if (isWin) Menu.setApplicationMenu(windowsMenu())
  else Menu.setApplicationMenu(macMenu(() => mainWindow))
  if (!headless) await memory.start().catch(() => process.stderr.write('Memory tools unavailable.\n'))
  await Promise.all([brains.installStore(providerStorage), connectorStore.open()])
  registerIpc()
  // Which brains are ready (Claude found + signed in, the user's keys): before any chat starts.
  void refreshBrains()
  // Auto-update (src/main/updater): quiet background check, popup when a verified update is ready.
  if (AUTO_UPDATES_ENABLED) {
    updater = startUpdater({
      app,
      ipcMain,
      broadcast,
      hidden,
      shots: shots !== null,
      isBusy: isHelmBusy,
      openExternal: (url) => (hidden ? void testSink.external.push(url) : void shell.openExternal(url)),
      revealFile: (p) => (hidden ? void testSink.revealed.push(p) : shell.showItemInFolder(p)),
      capture: () => captureWithBrowser()
    })
    // Running from Helm's home (after every install): macOS forgets other Helm.app copies once per version.
    const running = runningBundle()
    if (process.platform === 'darwin' && app.isPackaged && !hidden && running && chooseHome(running, homeCandidates(), bundleVersion, canWriteDir) === running) {
      const t = setTimeout(() => void forgetStrayCopies({ running, version: app.getVersion(), workDir: join(app.getPath('userData'), 'updates'), log: (l) => updater?.note(l), keep: [running] }), 30_000)
      t.unref?.()
    }
  }
  // Logging out or shutting down: an installer would be cut off half way, so that quit installs nothing.
  powerMonitor.on('shutdown', () => (osEnding = true))
  const updatesDir = join(app.getPath('userData'), 'updates')
  const renamed = process.platform === 'darwin' && !shots ? renamedNow(runningBundle(), updatesDir) : null
  // macOS keeps the path of a login item: register it again under the new one.
  applyLoginItem(!!renamed)
  // A moment later, so the Dock has seen the new name by itself first.
  if (renamed) setTimeout(() => void finishRename(renamed, { workDir: updatesDir, dock: !hidden, log: (l) => updater?.note(l) }), hidden ? 500 : 8_000).unref?.()
  // Sets the Dock icon too (light or dark, also in `npm run dev`, whose own icon is
  // Electron's). With theme "System" it switches live when the Mac does.
  applyTheme()
  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) applyWindowMaterial(mainWindow, settings.appearance, nativeTheme.shouldUseDarkColors)
    applyDockIcon()
    computer?.retheme()
  })
  mainWindow = createWindow()
  if (voiceKeys) {
    mainWindow.webContents.on('before-input-event', (_, input) => { if (input.type === 'keyDown') liveVoice?.quiet() })
    mainWindow.webContents.on('before-mouse-event', (_, input) => { if (input.type === 'mouseDown') liveVoice?.quiet() })
    mainWindow.webContents.on('render-process-gone', () => void liveVoice?.off())
    mainWindow.webContents.on('did-start-navigation', (_, _url, _isInPlace, isMainFrame, _frameProcessId, _frameRoutingId) => {
      if (isMainFrame && !_isInPlace) void liveVoice?.off()
    })
    mainWindow.on('closed', () => void liveVoice?.off())
  }
  // The floating dock (src/main/dock-window.ts): a real window, so never in offscreen runs, but in a parked test window.
  if ((process.platform === 'darwin' || isWin) && (!offscreen || parked)) {
    const owner = mainWindow
    const dock = startFloatingDock({
      app: owner,
      preload: join(__dirname, '../preload/dock.js'),
      page: process.env.ELECTRON_RENDERER_URL && !offscreen ? { url: process.env.ELECTRON_RENDERER_URL } : { file: join(__dirname, '../renderer/dock.html') },
      forceRoom: parked && process.env.HELM_TEST_DOCK_ROOM === '1'
    })
    floatingDock = dock
    owner.on('closed', () => {
      dock.dispose()
      floatingDock = null
    })
  }
  // Windows: the island's windows and a site's picture must not keep Helm alive after its window closed (window-all-closed).
  mainWindow.on('closed', () => {
    island?.stop()
    closePictureWindows()
  })
  mainWindow.on('session-end', () => (osEnding = true))

  if (shots) {
    try {
      const files = await runShots(mainWindow, shots)
      for (const f of files) process.stdout.write(`shot: ${f}\n`)
      await chats.disposeAll()
      app.exit(0)
    } catch (err) {
      process.stderr.write(`shots failed: ${err instanceof Error ? err.message : String(err)}\n`)
      app.exit(1)
    }
    return
  }

  // No-folder chats: the old flat <date>-<slug> folders move into day folders (once), and
  // empty chat / day folders left by a crash or an old version are swept.
  if (!useFakeEngine) {
    try {
      const moves = migrateFlatChatFolders(chatsBase(), folderMovesFile)
      if (moves.length) process.stdout.write(`helm: moved ${moves.length} chat folder(s) into day folders\n`)
    } catch (err) {
      process.stderr.write(`helm: chat folder tidy-up failed: ${err instanceof Error ? err.message : String(err)}\n`)
    }
    // Sweeping empty folders can wait until the window is up.
    setTimeout(() => {
      chatFolders.sweepSoon().catch((err: unknown) => process.stderr.write(`helm: chat folder tidy-up failed: ${err instanceof Error ? err.message : String(err)}\n`))
    }, STARTUP_SWEEP_DELAY_MS).unref()
  }

  // ~/Helm/commands (with its README) and ~/Helm/instructions.md exist from the first run.
  try {
    ensureCommandsDir(commandsDir())

    const instructions = readInstructions(instructionsPath(), defaultInstructions())

    // Still the old, longer default (never edited): the lean one, same name and "about" lines. Every request carries it.
    const upgraded = upgradeStarterNote(instructions.text)
    if (upgraded) saveInstructions(instructions.path, upgraded, instructions.defaultText)
  } catch (err) {
    process.stderr.write(`helm: could not set up ~/Helm: ${err instanceof Error ? err.message : String(err)}\n`)
  }

  try {
    browser = await startBrowser({
      window: mainWindow,
      ipcMain,
      appPath: unpackedAppPath(),
      nodePath: NODE_RUNNER, // the tools run on Helm's own Electron as Node
      offscreen,
      offscreenScale,
      muted: offscreen,
      attachmentsDir: join(app.getPath('userData'), 'attachments'),
      chrome: { active: () => chromeControl.active, runner: chromeControl.runner }
    })
    void chromeControl.apply()
    app.on('will-quit', () => void chromeControl.dispose())
  } catch (err) {
    process.stderr.write(`helm: built-in browser failed to start: ${err instanceof Error ? err.message : String(err)}\n`)
  }

  // Own copy: a chat's private git worktree (Settings > Copies).
  if (!shots) copies = startCopies({ ipcMain, dataDir: app.getPath('userData'), emit: broadcast, parkChat: (id) => chats.park(id) })

  // Sites (dev servers) and the Terminal panel. Both are killed on quit (no leftover servers or shells).
  try {
    sites = await startSites({
      ipcMain,
      appPath: unpackedAppPath(),
      nodePath: NODE_RUNNER,
      emit: broadcast,
      reveal: (dir) => (hidden ? void testSink.revealed.push(dir) : shell.showItemInFolder(dir)),
      openExternal: (url) => (hidden ? void testSink.external.push(url) : void shell.openExternal(url)),
      picturesDir: join(app.getPath('userData'), 'site-pictures'),
      takePicture: takeSitePicture,
      onDown: (id) => phoneLink?.siteDown(id)
    })
  } catch (err) {
    process.stderr.write(`helm: sites failed to start: ${err instanceof Error ? err.message : String(err)}\n`)
  }
  terminal = startTerminal({ ipcMain, emit: broadcast })

  // HELM_FAKE_TOGETHER=1 (tests): canned shared projects + people instead of Work together (folder: HELM_FAKE_TOGETHER_DIRS).
  if (fakeTogetherOn) {
    const gitDir = process.env.HELM_FAKE_TOGETHER_DIRS?.trim() || undefined
    const fakeChannel = process.env.HELM_FAKE_TOGETHER_CHANNEL
    togetherFake = startFakeTogether({ ipcMain, emit: broadcast, gitDir, joinDir: (name) => join(helmHome(), 'Projects', name), ...(fakeChannel === 'offline' || fakeChannel === 'not-set-up' ? { channel: fakeChannel } : {}) })
  }

  try {
    knowledge = await startKnowledge({
      ipcMain,
      // Shots never touch the user's real ~/Helm/Knowledge.
      root: process.env.HELM_KNOWLEDGE_DIR?.trim() || (shots ? mkdtempSync(join(tmpdir(), 'helm-shots-knowledge-')) : join(helmHome(), 'Knowledge')),
      appPath: unpackedAppPath(),
      nodePath: NODE_RUNNER,
      dirOf: (chatId) => chats.requestOf(chatId)?.projectDir,
      profileDir: app.getPath('userData'),
      pickPaths: (mode) => pickKnowledge(mode),
      reveal: (p) => {
        if (hidden) testSink.revealed.push(p)
        else if (existsSync(p) && statSync(p).isDirectory()) void shell.openPath(p)
        else shell.showItemInFolder(p)
      },
      openPath: (p) => {
        if (hidden) testSink.revealed.push(p)
        else void shell.openPath(p)
      },
      emit: (bases) => broadcast(KNOWLEDGE_IPC.changed, bases)
    })
  } catch (err) {
    process.stderr.write(`helm: knowledge bases failed to start: ${err instanceof Error ? err.message : String(err)}\n`)
  }

  // Work together: rooms of shared projects, git sync, file locks (before any chat starts).
  try {
    await together?.start()
  } catch (err) {
    process.stderr.write(`helm: work together failed to start: ${err instanceof Error ? err.message : String(err)}\n`)
  }
  // helm://join/<code> links open Helm's Join sheet (the installed app only: dev and tests would register the wrong binary).
  if (app.isPackaged && !offscreen) {
    try {
      if (!app.isDefaultProtocolClient(EDITION.protocol)) app.setAsDefaultProtocolClient(EDITION.protocol)
    } catch {
      // not fatal: the code still works when pasted
    }
  }
  openJoinLink(process.argv.find(isEditionLink))

  // Repo Wiki: its page writers are their own read-only chats (never in the sidebar).
  try {
    wiki = startWiki({
      ipcMain,
      getEngine,
      root: () => join(helmHome(), 'Wiki'),
      instructions: () => (shots ? undefined : currentAppName(readInstructions(instructionsPath(), defaultInstructions()).text)),
      emit: (e: WikiEvent) => broadcast(WIKI_IPC.event, e),
      reveal: (p) => {
        if (hidden) testSink.revealed.push(p)
        else shell.showItemInFolder(p)
      },
      openFolder: async (p) => {
        if (hidden) testSink.revealed.push(p)
        else await shell.openPath(p)
      },
      onFocus: (l) => app.on('browser-window-focus', l),
      noClock: shots !== null,
      // Citation: the wiki's pages become a knowledge base attached to the workspace (knowledge_search finds them).
      knowledge: knowledgeAdapter({
        syncFolder: (x) => (knowledge ? knowledge.syncFolder(x) : Promise.reject(new Error('Knowledge bases are not running.'))),
        removeFolder: (id) => knowledge?.removeFolder(id)
      })
    })
  } catch (err) {
    process.stderr.write(`helm: repo wiki failed to start: ${err instanceof Error ? err.message : String(err)}\n`)
  }

  // Warm up for the first chat. After a failure, access() will try again before starting the engine.
  await shellGuard?.start().catch((err: Error) => process.stderr.write(`helm: ${err.message} (${String(err.cause)})\n`))

  // Dictation: the speech helper starts when a composer warms it (Mic hover, or the shortcut).
  if (!shots) {
    dictation = startDictation({
      ipcMain,
      emit: (e) => broadcast(DICTATION_IPC.event, e),
      openExternal: (url) => shell.openExternal(url),
      enabled: () => settings.dictation.enabled,
      beforeStart: async () => {
        const version = ++micGeneration
        if (liveVoice) await liveVoice.off()
        return version === micGeneration
      },
      smartEnabled: () => settings.dictation.smart,
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
      nodeRunner: NODE_RUNNER,
      log: process.env.HELM_HIDDEN ? (e) => void dictationLog.push(e) : undefined,
      userData: app.getPath('userData'),
      emitModel: (kind, status) => broadcast(DICTATION_IPC.model, { kind, status }),
      fetch: (url, init) => net.fetch(url, init)
    })
  }

  // Computer use (Mac): the helper warms before Live starts; Helm's cursor and the global Esc only while Helm is in control.
  if (!shots) {
    try {
      // One isolated, in-memory Chromium connection pool for the lane. Negotiates HTTP/2 where offered.
      const reflexNet = session.fromPartition('helm-computer-live', { cache: false })
      const computerRoute = () => {
        if (!settings.computer.live || process.platform !== 'darwin' || process.env.HELM_TEST_WINDOWS_COMPUTER === '1') return
        if (offscreen && !(process.env.HELM_COMPUTER_HELPER && process.env.HELM_BRAIN_CAGE === '1')) return
        const { baseUrl, key } = brains.gate()
        return reflexRoute(pilotOverride ? { HELM_LIVE_PILOT: pilotOverride } : { DEEPSEEK_GATE_URL: baseUrl, DEEPSEEK_GATE_TOKEN: key })
      }
      const gateModel: { accepted?: string } = {}
      const gate = (id: string, trace?: LiveTrace) => {
        const route = computerRoute()
        if (route) return new ChatCompletions(route, id, (url, init) => reflexNet.fetch(String(url), init), gateModel, trace)
      }
      const health = pilotHealth = new GateHealth(async signal => {
        if (!settings.computer.enabled) return true
        const check = gate(randomUUID())
        return !check || check.probe(signal)
      })
      computerPilot = (chatId, trace) => {
        if (liveVoice?.chatId !== chatId) return
        const pilotTrace = trace ?? new LiveTrace(randomUUID(), 'unknown', line => computer?.service.logPhase(line))
        const primary = gate(chatId, pilotTrace)
        if (!primary) return
        const backup = chats.backupPilot(chatId)
        // No picture reader here. It would be a paid model. A window that needs
        // one goes to the model picked in the chat.
        return backup ? resilientPilot(primary, backup, health, pilotTrace) : primary
      }
      const loginBox = vault && createLoginBox({
        vault, hidden: offscreen,
        preload: join(__dirname, '../preload/login.js'),
        page: process.env.ELECTRON_RENDERER_URL && !offscreen ? { url: process.env.ELECTRON_RENDERER_URL } : { file: join(__dirname, '../renderer/login.html') },
        look: async () => {
          const plain: BoxLook = { theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light', look: {}, vars: {} }
          if (!mainWindow || mainWindow.isDestroyed()) return plain
          // The app window's own look, whatever the user picked in Appearance.
          const read = mainWindow.webContents.executeJavaScript(`(() => {
            const { dataset, style } = document.documentElement
            return { theme: dataset.theme === 'light' ? 'light' : 'dark', look: { ...dataset },
              vars: Object.fromEntries([...style].filter(n => n.startsWith('--')).map(n => [n, style.getPropertyValue(n)])) }
          })()`).catch(() => plain) as Promise<BoxLook>
          return Promise.race([read, new Promise<BoxLook>(r => setTimeout(r, 400, plain))])
        }
      })
      computer = await startComputer({
        timing: writeTiming,
        vault,
        loginBox,
        classify: classifier(computerRoute, (url, init) => reflexNet.fetch(String(url), init)),
        // Windows takes a picture of the screen as it is: the user's details in Settings would be on it. (The Mac leaves the window out by its number.)
        hideForShot: process.platform === 'win32' && vault ? async () => {
          const win = mainWindow
          if (!win || win.isDestroyed() || !win.isVisible()) return
          win.setContentProtection(true)
          await new Promise(r => setTimeout(r, 80))
          return () => { if (!win.isDestroyed()) win.setContentProtection(false) }
        } : undefined,
        privateWindow: () => vault && mainWindow && !mainWindow.isDestroyed()
          ? Number(mainWindow.getMediaSourceId().split(':')[1]) : undefined,
        ipcMain,
        emit: (e) => {
          automations?.record(e)
          chatEvents.push(e)
        },
        enabled: () => settings.computer.enabled,
        eyesPc: process.env.HELM_EYES_PC,
        quietVoice: () => liveVoice?.stopJob(),
        targets: async () => new SpeechTargets(await installedApps(offscreen)),
        reflex: computerPilot,
        accessOf: (chatId) => (chats.requestOf(chatId)?.access === 'ask' ? 'ask' : 'full'),
        // Plan mode on any brain: the computer may look, never act, until the plan is approved.
        planning: (chatId) => chats.isPlanning(chatId),
        reduceMotion: () => settings.appearance.reduceMotion,
        showCursor: () => settings.computer.showCursor,
        fast: () => settings.computer.fast,
        edgeGlow: () => settings.computer.edgeGlow,
        appPath: unpackedAppPath(),
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        nodePath: NODE_RUNNER,
        shotsDir: join(app.getPath('userData'), 'computer-shots'),
        hidden: offscreen,
        cursorTheme: () => cursorTheme(
          settings.appearance.colorway,
          nativeTheme.shouldUseDarkColors
        ),
        openExternal: async (url) => {
          if (hidden) testSink.external.push(url)
          else await shell.openExternal(url)
        },
        self: { pid: process.pid, bundleIds: [EDITION.appId, 'com.github.Electron', 'helm', 'electron'] },
        broadcast,
        dataDir: app.getPath('userData'),
        tools: helmTools,
        // Hidden tests on a Mac: computer use waits for the helm-tools check like on Windows (FakeComputer stands in).
        testWindows: hidden && process.env.HELM_TEST_WINDOWS_COMPUTER === '1'
      })
      if (process.platform === 'darwin' && !offscreen) mainWindow.on('focus', () => {
        if (settings.computer.enabled) void computer?.setup.refresh()
      })
      if (voiceKeys && process.platform === 'darwin') {
        liveVoice = startVoice({
          keys: voiceKeys, service: computer.service, hidden: offscreen,
          working: id => chats.isWorking(id),
          connected: ({ brain, model }) => !brainSetup || !brain || brainReady(brainSetup, brain, model),
          thinker: (_id, { brain, model }) => {
            if (!settings.computer.liveTwoHeads || !model) return
            if (brain === 'cli' || brain === 'claude' && settings.brains.claudeAuth === 'login')
              return chats.thinker(brain, model)
          },
          endLive: id => chats.endLive(id),
          warmPilot: () => {
            void health.warm(!offscreen)
            const route = computerRoute()
            if (!offscreen && route) {
              // Warm DNS, TLS and the HTTP connection in the same pool as
              // spoken requests, without submitting a model turn.
              try { reflexNet.preconnect({ url: new URL(route.baseUrl).origin, numSockets: 1 }) }
              catch { /* The actual request handles an invalid endpoint. */ }
            }
          },
          models: (_id, apps) => gateModels(computerRoute(), (url, init) => reflexNet.fetch(String(url), init), apps),
          cancel: id => { void chats.cancel(id).catch(() => undefined) },
          watchEscape: on => computer?.watchVoiceEscape(on),
          available: () => computerRoute()?.model === GATE_MODEL_ID && settings.computer.enabled && !computer?.unavailable(),
          idleSeconds: () => settings.computer.liveIdleSeconds ?? 180,
          voiceId: () => settings.computer.liveVoiceId,
          releaseDictation: async () => { await dictation?.releaseMicrophone() },
          data: app.getPath('userData'), page: join(__dirname, '../renderer/voice.html'),
          preload: join(__dirname, '../preload/voice.js'),
          emit: e => chatEvents.push(e),
          push: (channel, value) => {
            if (channel === VOICE.changed) island?.voice(value as VoiceStatus | null)
            if (channel === VOICE.level) island?.level(value as VoiceLevels)
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, value)
          }
        })
      }
    } catch (err) {
      process.stderr.write(`helm: computer use failed to start: ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }

  // The Dynamic Island (Settings > Appearance): only while it is turned on.
  island = startIsland({
    ipcMain,
    settings: () => settings,
    offscreen,
    offscreenScale,
    preload: join(__dirname, '../preload/island.js'),
    page: process.env.ELECTRON_RENDERER_URL && !offscreen ? { url: process.env.ELECTRON_RENDERER_URL } : { file: join(__dirname, '../renderer/island.html') },
    mainWindow: () => mainWindow,
    showApp: () => {
      if (offscreen) {
        testSink.shown++
        return
      }
      showWindow()
      // Clicking the island never activates Helm by itself (it takes no focus).
      app.focus({ steal: true })
    },
    respond: (chatId, requestId, allow) => respondAny(chatId, requestId, allow),
    // Stop on a task the island shows: computer use lets go at once (like Esc), then the turn stops (like the chat's Stop).
    stop: async (chatId) => {
      computer?.service.stopAll()
      await chats.cancel(chatId)
    },
    ...(hidden && process.env.HELM_ISLAND_NOTCH ? { notchOverride: process.env.HELM_ISLAND_NOTCH } : {}),
    ...(hidden && Number(process.env.HELM_ISLAND_FPS) > 0 ? { offscreenFps: Number(process.env.HELM_ISLAND_FPS) } : {})
  })

  // Settings > Phone: only while it is on, only on the Tailscale address (never in a headless automation run).
  if (!headless) startPhone()

  if (hidden) {
    // Test hooks for the hidden e2e run (Playwright's electronApp.evaluate reaches them).
    ;(globalThis as Record<string, unknown>).__helmTest = { chats, browser, sites, terminal, knowledge, wiki, computer, liveVoice, dictation, dictationLog, captureWithBrowser, envKeys: envLoad.keys, notifier, testSink, updater, automations, together, togetherFake, island, chatShare, phoneLink: () => phoneLink }
  }

  // Automations: the run the OS started Helm for goes first (so it counts as a headless run, not a
  // catch-up), then the OS entries match the list, missed runs run once and Helm's own timer runs.
  const launched = launchRun ? (automations?.triggerFromOs(launchRun, true) ?? null) : null
  automations?.start()
  if (launchRun) {
    const run = launched
    // Nothing to do (already ran, turned off, unknown): quit again.
    if (!run && (automations?.activeRuns ?? 0) === 0) quitIfHeadlessIdle()
    // A hard stop for a headless Helm, whatever happens.
    const hardMs = Number(process.env.HELM_AUTOMATION_TIMEOUT_MS) > 0 ? Number(process.env.HELM_AUTOMATION_TIMEOUT_MS) + 120_000 : 75 * 60_000
    setTimeout(() => {
      if (headless) {
        quitting = true
        app.quit()
      }
    }, hardMs).unref?.()
  }

  const readyAt = Date.now()
  // Back from a terminal where a model was pulled: the menu knows it.
  app.on('browser-window-focus', refreshOwnServer)
  app.on('activate', () => {
    // A headless launch can get an activate right at start: that is not the user opening Helm.
    if (headless && Date.now() - readyAt < 5_000) return
    if (mainWindow && !mainWindow.isDestroyed()) showWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || !keepOnClose) app.quit()
})

/** A chat or automation is doing work right now. */
function isHelmBusy(): boolean {
  return chats.runningTurns > 0 || (automations?.activeRuns ?? 0) > 0
}

/** The OS is logging out or shutting down. */
let osEnding = false

/** Stops at once: a chat's events to disk, shells. */
function stopImmediately(): void {
  chatEvents.flush()
  stopNativeProcs()
  terminal?.manager.killAll()
}

/** Everything else that must stop on quit; settled when each part has finished. */
function stopTheRest(): Promise<unknown> {
  quitting = true
  pilotHealth?.close()
  automations?.stop()
  // Hidden tests of a headless run: the notifications it recorded, for the test to read after it quits.
  if (hidden && process.env.HELM_TEST_NOTIFY_LOG) {
    try {
      writeFileSync(process.env.HELM_TEST_NOTIFY_LOG, JSON.stringify(notifier.log))
    } catch {
      // the test reports it missing
    }
  }
  updater?.stop()
  // Leave every room now: the friends see this Helm go at once (not after a timeout).
  const leaving = together?.stop()
  together = null
  chatShare?.stop()
  chatShare = null
  island?.stop()
  connectors.sweep()
  connectorHeaders?.stop()
  memory.stop()
  return Promise.allSettled([liveVoice?.off(), leaving, chats.disposeAll().then(() => getEngine.dispose()), browser?.stop(), knowledge?.stop(), wiki?.stop(), computer?.stop(), dictation?.shutdown()])
}

/** Anything Helm started that is still alive after stopping it: stopped by force, named for the log. */
async function forceStopLeftovers(): Promise<string[]> {
  const exe = app.getPath('exe')
  const installDir = isWin ? dirname(exe) : appBundleOf(exe)
  const left = leftoverProcesses(await processTableFromOs(), process.pid, installDir)
  await Promise.all(
    left.map(async (r) => {
      if (isWin) {
        await runQuiet('taskkill', ['/PID', String(r.pid), '/T', '/F'])
        return
      }
      try {
        process.kill(r.pid, 'SIGKILL')
      } catch {
        // gone already
      }
    })
  )
  return left.map((r) => r.command.slice(0, 120))
}

/** true once the install sequence is over: the next before-quit is the real quit. */
let installFinished = false
let installRunning = false
/** The last check refused the update: this quit goes the ordinary way. */
let installRefused = false

/**
 * Quit with an update waiting. Nothing about it shows: the windows go first.
 * The installer starts last, because it force-stops anything still running from
 * Helm's folder, Helm included.
 */
async function quitAndInstall(plan: QuitPlan): Promise<void> {
  let refused = false
  try {
    quitting = true
    for (const w of BrowserWindow.getAllWindows()) w.hide()
    chatEvents.flush()
    // A refused update (the file changed) is an ordinary quit, nothing has been stopped yet.
    if (!(await updater!.prepareInstall(plan))) {
      refused = true
      return
    }
    stopImmediately()
    const sitesGone = sites ? Promise.race([sites.manager.stopAll(), new Promise((r) => setTimeout(r, 5000))]).finally(() => sites?.manager.killAllNow()) : undefined
    await Promise.race([Promise.allSettled([sitesGone, stopTheRest()]), new Promise((r) => setTimeout(r, INSTALL_STOP_WAIT_MS))])
    updater!.launchInstall(plan, await forceStopLeftovers())
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    process.stderr.write(`install on quit failed: ${why}\n`)
    // Never silent: tonight's lost update left no line at all.
    updater?.note(`install on quit failed before the installer started: ${why}`)
  } finally {
    if (refused) installRefused = true
    else installFinished = true
    installRunning = false
    app.quit()
  }
}
const INSTALL_STOP_WAIT_MS = 10_000

/** Quit waits (at most ~5 s) until every dev server Helm started is really gone. */
let sitesStopped = false
/** Windows: and a moment for its shells (`whenEnded`). */
let shellsStopped = false
app.on('before-quit', (e) => {
  if (liveVoice?.chatId) {
    e.preventDefault()
    void liveVoice.off().finally(() => app.quit())
    return
  }
  if (installFinished) return
  if (installRunning) return void e.preventDefault()
  const plan = installRefused ? null : (updater?.planQuit({ busy: isHelmBusy(), osEnding, headless }) ?? null)
  if (plan) {
    e.preventDefault()
    installRunning = true
    void quitAndInstall(plan)
    return
  }
  stopImmediately()
  const sitesRunning = !!sites && !sitesStopped && sites.manager.pids().length > 0
  const shellsEnding = !shellsStopped && !!terminal?.manager.ending
  if (sitesRunning || shellsEnding) {
    e.preventDefault()
    sitesStopped = true
    shellsStopped = true
    const sitesGone = sitesRunning ? Promise.race([sites!.manager.stopAll(), new Promise((r) => setTimeout(r, 5000))]) : undefined
    void Promise.allSettled([sitesGone, shellsEnding ? terminal!.manager.whenEnded(1500) : undefined]).finally(() => {
      sites?.manager.killAllNow()
      app.quit()
    })
    return
  }
  sitesStopped = true
  void stopTheRest()
})

// Last resort (a crash or app.exit): no dev server or shell outlives Helm.
process.on('exit', () => {
  sites?.manager.killAllNow()
  terminal?.manager.killAll()
})
