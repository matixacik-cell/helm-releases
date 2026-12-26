/**
 * Screenshot scenarios for `npm run shots -- <name>`. Each one sets up a UI
 * state, optionally drives it (types, clicks), then says when to capture.
 * Outside shots mode none of this runs. Screenshot runs never touch the user's disk:
 * `host` replaces folder creation, git info, diffs and Undo with fakes.
 */
import { buildChrome, CHROME_SCENARIOS } from './chrome'
import { mountBrandMarks } from './brand-marks'
import { PROVIDERS, type BrainSetup, type ProviderId } from '@shared/providers'
import { COLORWAY_IDS, type Colorway } from '@shared/colorways'
import type { EngineEvent } from '@shared/engine'
import { ipcBackend, localFakeBackend, withHealth, type ChatBackend } from '../lib/backend'
import { slugifyTitle } from '../lib/slug'
import { INITIAL_STATE, type AppState, type SettingsPage } from '../state/store'
import { FRESH, setWelcome } from '../components/onboarding/draft'
import { STARTER_NOTE } from '@shared/starter-note'
import type { CommandCatalog } from '@shared/ipc'
import type { Project } from '../types'
import type { Controller, HostBridge, ScenarioFlags, UiState } from '../state/controller'
import type { Chat } from '../types'
import { setUpdateDemo } from '../components/UpdateToast'
import { buildFeatA, FEAT_A_SCENARIOS } from './feat-a'
import { buildFeatB, FEAT_B_SCENARIOS } from './feat-b'
import { buildMotion, MOTION_SCENARIOS } from './motion'
import { buildUx, UX_SCENARIOS } from './ux'
import { buildWiki, WIKI_SCENARIOS } from './wiki'
import { buildCopies, COPIES_SCENARIOS } from './copies'
import { buildGallery, GALLERY_SCENARIOS } from './sites-gallery'
import { buildGoal, GOAL_SCENARIOS } from './goal'
import { buildTogether, TOGETHER_SCENARIOS } from './together'
import { buildCodex, CODEX_LIVE_MODELS, CODEX_SCENARIOS } from './codex'
import { buildPictures, PICTURE_SCENARIOS } from './pictures'
import { buildFriendChats, FRIEND_CHAT_SCENARIOS } from './friend-chats'
import { buildCalm, CALM_SCENARIOS } from './calm'
import { buildLook, LOOK_SCENARIOS } from './look'
import { buildUsage, USAGE_SCENARIOS } from './usage'
import { buildLogins, LOGIN_SCENARIOS } from './logins'
import { buildComputer, COMPUTER_SCENARIOS } from './computer'
import { buildMonitor as buildMonitorScenario, MONITOR_SCENARIOS } from './monitor'
import { buildSplit, SPLIT_SCENARIOS } from './split'
import { buildDots, DOTS_SCENARIOS } from './dots'
import { driveWelcomeComputer, previewHeroComputer, WELCOME_COMPUTER_SCENARIOS } from './hero-computer'
import { buildCodexLayout, CODEX_LAYOUT_SCENARIOS } from './codex-layout'
import { EARLIER_ANSWER, runLiveSteps } from './live-steps'
import { busyChats, DARK_MODE_ASK, DARK_MODE_CHANGES, DARK_MODE_DIFF, folderlessChats, PROJECTS, RICH_SCRIPT } from './fixtures'

export interface Scenario {
  backend: ChatBackend
  initialState: AppState
  initialUi?: Partial<UiState>
  flags?: ScenarioFlags
  host?: HostBridge
  /** Drive the UI. Capture happens when this resolves (plus a short settle). */
  run?: (ctl: Controller, latest: () => Controller) => Promise<void>
}

export const SCENARIOS = [
  ...LOGIN_SCENARIOS,
  'empty',
  'home',
  'sidebar-plus',
  'new-task',
  'folder-menu',
  'brand-marks',
  ...CHROME_SCENARIOS,
  'thinking',
  'thinking-activity',
  'live-steps',
  'live-steps-full',
  'chat-streaming',
  'chat-done',
  'chat-changes',
  'chat-follow-up',
  'review',
  'undo-confirm',
  'undone',
  'stopped',
  'approval',
  'tools-expanded',
  'brain-picker',
  'access-menu',
  'panel-browser',
  'panel-changes',
  'needs-you',
  'jump-latest',
  'slash-menu',
  'slash-filter',
  'slash-effort',
  'skill-chip',
  'model-menu',
  'model-menu-friend',
  'model-picker-anthropic',
  'model-picker-chatgpt',
  'model-picker-gemini',
  'model-picker-openrouter',
  'model-picker-own',
  'model-picker-copilot',
  'model-picker-connect',
  'model-picker-key',
  'model-picker-makers',
  'model-picker-maker-key',
  'maker-connect-kimi',
  'maker-connect-kimi-login',
  'maker-connect-minimax',
  'maker-connect-qwen',
  'maker-connect-deepseek',
  'welcome-start',
  'welcome-looking',
  'welcome-found',
  'welcome-none',
  'welcome-more',
  'welcome-hero',
  ...WELCOME_COMPUTER_SCENARIOS,
  'welcome-preview',
  'setup-chat-nothing',
  'setup-chat-connected',
  'first-model-none',
  'first-model-kimi',
  'first-model-server',
  'settings-models-friend',
  'settings-models-makers',
  'settings-maker-plans',
  'settings-maker-plans-on',
  'settings-models-own-server',
  'settings-models-own-server-on',
  'help',
  'compacted',
  'workspace-icons',
  'workspace-menu',
  'icon-picker',
  'settings-general',
  'settings-models',
  'settings-instructions',
  'settings-browser',
  'settings-appearance',
  'settings-shortcuts',
  'settings-about',
  'settings-profile',
  'settings-needs-you',
  'gear-menu',
  'gear-appearance',
  'update-ready',
  'update-downloading',
  'update-failed',
  'context-popover',
  'context-popover-empty',
  ...MOTION_SCENARIOS,
  ...UX_SCENARIOS,
  ...CALM_SCENARIOS,
  ...LOOK_SCENARIOS,
  ...USAGE_SCENARIOS,
  ...COMPUTER_SCENARIOS,
  ...MONITOR_SCENARIOS,
  ...SPLIT_SCENARIOS,
  ...FEAT_A_SCENARIOS,
  ...FEAT_B_SCENARIOS,
  ...WIKI_SCENARIOS,
  ...COPIES_SCENARIOS,
  ...GALLERY_SCENARIOS,
  ...GOAL_SCENARIOS,
  ...TOGETHER_SCENARIOS,
  ...CODEX_SCENARIOS,
  ...PICTURE_SCENARIOS,
  ...FRIEND_CHAT_SCENARIOS,
  ...DOTS_SCENARIOS,
  ...CODEX_LAYOUT_SCENARIOS
] as const

/** A realistic / menu: some of the user's real skill names, two commands of the user's own. */
const SHOT_CATALOG: CommandCatalog = {
  skills: [
    { name: 'diagnosing-bugs', description: 'Diagnosis loop for hard bugs and performance regressions.', path: '/Users/you/.claude/skills/diagnosing-bugs/SKILL.md' },
    { name: 'env-doctor', description: "Check or fix a project's secret keys and .env safely.", path: '/Users/you/.claude/skills/env-doctor/SKILL.md' },
    { name: 'grilling', description: 'Interview the user relentlessly about a plan or design.', path: '/Users/you/.claude/skills/grilling/SKILL.md' },
    { name: 'ship-site', description: 'Go-live flow for websites, with a wait-for-his-yes gate.', path: '/Users/you/.claude/skills/ship-site/SKILL.md' },
    { name: 'website-design', description: 'MANDATORY router before ANY website or UI work.', path: '/Users/you/.claude/skills/website-design/SKILL.md' },
    { name: 'write-human', description: 'Write text another person will read so it sounds like you.', path: '/Users/you/.claude/skills/write-human/SKILL.md' }
  ],
  commands: [
    { name: 'fix-typos', description: 'Fix spelling mistakes on every page', path: '/Users/you/Helm/commands/fix-typos.md', body: 'Check every page of this site for spelling mistakes and fix them. Show me a list of what you changed.' },
    { name: 'phone-check', description: 'Check the site at phone width', path: '/Users/you/Helm/commands/phone-check.md', body: 'Open the site in the browser at phone width (390 wide) and tell me anything that looks broken.' }
  ],
  commandsDir: '/Users/you/Helm/commands'
}

/** Workspaces with their own icons (red folder, a blue game pad). */
const ICON_PROJECTS: Project[] = [
  { id: 'p_site', name: 'acme-site', path: '/Users/you/Projects/acme-site', color: '#5ba4f7', icon: { kind: 'emoji', emoji: '🛒' } },
  { id: 'p_tower', name: 'asmr-tower', path: '/Users/you/Projects/asmr-tower', color: '#ec5b56', icon: { kind: 'folder', color: '#ec5b56' } },
  { id: 'p_game', name: 'obby-game', path: '/Users/you/Projects/obby-game', color: '#5ba4f7', icon: { kind: 'lucide', name: 'gamepad-2', color: '#5ba4f7' }, collapsed: true },
  { id: 'p_leads', name: 'lead-engine', path: '/Users/you/Projects/lead-engine', color: '#e7a74e', icon: { kind: 'lucide', name: 'database', color: '#e7a74e' }, collapsed: true },
  { id: 'p_habit', name: 'habit-tracker-ios', path: '/Users/you/Projects/habit-tracker-ios', color: '#a98bf2', icon: { kind: 'lucide', name: 'smartphone', color: '#a98bf2' }, collapsed: true }
]

/** Type into the real composer like a person (React sees an input event). */
async function typeInComposer(text: string): Promise<HTMLTextAreaElement> {
  const ta = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')
  if (!ta) throw new Error('composer not found')
  ta.focus()
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, text)
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  await wait(120)
  return ta
}
const press = async (el: HTMLElement, key: string) => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  await wait(120)
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * The model-picker shots' subscriptions: ChatGPT = Codex 0.173's live list, Google AI = Antigravity
 * CLI 1.5.23's Gemini 4 models, GitHub Copilot = an example plan list (its ids come from GitHub at run time).
 */
const PICKER_SUBSCRIPTIONS: BrainSetup['subscriptions'] = {
  chatgpt: { installed: true, connected: true, account: 'amy@example.com', plan: 'plus', models: CODEX_LIVE_MODELS },
  gemini: {
    installed: true,
    connected: true,
    account: 'amy@example.com',
    plan: 'Google AI Pro',
    models: [
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', hint: 'Smartest' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', hint: 'Strong everyday model' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', hint: 'Fast' }
    ]
  },
  copilot: {
    installed: true,
    connected: true,
    account: 'amy-codes',
    models: [
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', hint: 'OpenAI, smartest' },
      { id: 'claude-opus-5.5', label: 'Claude Opus 5.5', hint: 'Anthropic, smartest' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', hint: 'Google, newest' },
      { id: 'grok-4.7', label: 'Grok 4.7', hint: 'xAI' }
    ]
  }
}

/** A friend's computer: Claude Code signed in, plus their own API keys (no private server). */
function friendHost(over: Partial<BrainSetup> = {}): HostBridge {
  const setup: BrainSetup = {
    claude: { path: 'C:\\Users\\amy\\.local\\bin\\claude.exe', version: '2.1.312 (Claude Code)', loggedIn: true, authMethod: 'claude.ai', auth: 'login' },
    keys: ['openai', 'google', 'deepseek', 'openrouter'],
    gate: false,
    custom: null,
    pi: true,
    gitBash: true,
    // OpenRouter's live list (free first, then newest paid): the menu's search row needs it.
    openrouter: {
      models: [
        { id: 'meta-llama/llama-5-scout:free', name: 'Meta: Llama 5 Scout', free: true, context: 131072 },
        { id: 'qwen/qwen4-coder:free', name: 'Qwen: Qwen4 Coder', free: true, context: 262144 },
        // Newest paid ones on OpenRouter's live list (openrouter.ai/api/v1/models).
        { id: 'z-ai/glm-5.4', name: 'Z.ai: GLM 5.4', free: false, context: 200000 },
        { id: 'google/gemini-4-neon', name: 'Google: Gemini 4 Neon', free: false, context: 1048576 },
        { id: 'openai/gpt-6.2-astra', name: 'OpenAI: GPT-6.2 Astra', free: false, context: 272000 },
        { id: 'openai/gpt-6.2-sol', name: 'OpenAI: GPT-6.2 Sol', free: false, context: 272000 },
        { id: 'qwen/qwen4-max', name: 'Qwen: Qwen4 Max', free: false, context: 262144 },
        { id: 'anthropic/claude-fable-5.2', name: 'Anthropic: Claude Fable 5.2', free: false, context: 1000000 }
      ]
    },
    ...over
  }
  return {
    brainSetup: async () => setup,
    onBrainsChanged: () => () => undefined,
    testBrain: async () => ({ ok: true, detail: 'Connected to OpenAI in 212 ms' }),
    setBrainKey: async () => setup,
    onboardingDefaults: async () => ({ name: 'Amy', platform: 'win32' }),
    systemInfo: async () => ({ ...SHOT_INFO, tokenSet: false, envFile: 'C:\\Users\\amy\\AppData\\Roaming\\Helm\\.env' })
  }
}

/** A new install with nothing connected, and one whose computer had three AIs on it. */
const NO_AI: Partial<BrainSetup> = { claude: { path: null, version: null, loggedIn: false, authMethod: null, auth: 'login' }, keys: [], openrouter: null, subscriptions: {} }
const FOUND_AIS: Partial<BrainSetup> = {
  keys: [], openrouter: null,
  subscriptions: { chatgpt: { installed: true, connected: true, models: [{ id: 'gpt-6.2', label: 'GPT-6.2', hint: 'OpenAI' }] } },
  local: { ollama: { address: 'http://127.0.0.1:11434', models: [{ id: 'llama4' }] } }
}

/** Two of the makers Helm leads with, connected with a made-up key. */
const MAKER_KEYS: Partial<BrainSetup> = {
  keys: ['deepseek', 'zai'],
  keyTails: { deepseek: 'TEST', zai: 'TEST' },
  openrouter: null,
  apiKeys: (['deepseek', 'zai'] as const).map((provider) => ({
    provider, tail: 'TEST', models: (PROVIDERS.find((p) => p.id === provider)?.models ?? []).map(({ id, label, hint }) => ({ id, label, hint }))
  }))
}

/** Type into an input or textarea like a person (React sees an input event). */
async function typeInto(selector: string, text: string): Promise<void> {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  if (!el) return
  el.focus()
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await wait(80)
}

/** Fakes for everything that would touch the disk. */
export const shotHost: HostBridge = {
  openProjectFolder: async () => null,
  pickFiles: async () => [],
  newChatFolder: async (title) => `/Users/you/Helm/Chats/2026-11-06-${slugifyTitle(title)}`,
  workspaceInfo: async () => ({ exists: true, isRepo: true, branch: 'main', helmManaged: false }),
  openIn: async () => undefined,
  turnDiff: async () => DARK_MODE_DIFF,
  undoPlan: async () => ({ restore: DARK_MODE_CHANGES.filter((f) => f.name !== 'src/styles/globals.css'), skip: DARK_MODE_CHANGES.filter((f) => f.name === 'src/styles/globals.css') }),
  undo: async () => ({ restored: DARK_MODE_CHANGES.filter((f) => f.name !== 'src/styles/globals.css').map((f) => f.name), skipped: ['src/styles/globals.css'] }),
  dropSavePoints: async () => undefined,
  listCommands: async () => SHOT_CATALOG,
  getInstructions: async () => ({ text: STARTER_NOTE, path: '/Users/you/Helm/instructions.md', defaultText: STARTER_NOTE }),
  saveInstructions: async (text) => ({ text, path: '/Users/you/Helm/instructions.md', defaultText: STARTER_NOTE }),
  resetInstructions: async () => ({ text: STARTER_NOTE, path: '/Users/you/Helm/instructions.md', defaultText: STARTER_NOTE }),
  systemInfo: async () => SHOT_INFO,
  setGateUrl: async () => SHOT_INFO,
  setGateToken: async () => SHOT_INFO,
  testGate: async () => ({ ok: true, detail: 'Connected in 312 ms' }),
  clearBrowserData: async () => undefined,
  reveal: async () => undefined,
  projectIcon: async () => ({ kind: 'lucide', name: 'gamepad-2', color: '#5ba4f7' })
}

const SHOT_INFO = {
  appVersion: '0.1.0',
  electron: '44.9.3',
  node: '24.11.1',
  claudeVersion: '2.1.319 (Claude Code)',
  piVersion: '0.85.1',
  gateUrl: 'http://192.0.2.20:9000/v1',
  tokenSet: true,
  envFile: '/Users/you/Library/Application Support/Helm/.env',
  helmHome: '/Users/you/Helm',
  chatsDir: '/Users/you/Helm/Chats',
  commandsDir: '/Users/you/Helm/commands',
  skillsDir: '/Users/you/.claude/skills',
  instructionsFile: '/Users/you/Helm/instructions.md',
  userData: '/Users/you/Library/Application Support/Helm',
  docsDir: '/Users/you/Projects/helm/docs'
}

const projectState = (): AppState => ({ ...INITIAL_STATE, projects: PROJECTS.map((p) => ({ ...p })), activeProjectId: 'p_site' })

/** Projects, their chats and the folder-less "Recent tasks", nothing selected. */
async function fullSidebar(selected: string | null = null, without: string[] = selected ? [] : ['c_dark']): Promise<AppState> {
  const chats: Chat[] = [...(await busyChats()), ...(await folderlessChats())].filter((c) => !without.includes(c.id))
  return {
    ...projectState(),
    activeProjectId: null,
    chats: Object.fromEntries(chats.map((c) => [c.id, c])),
    selectedChatId: selected,
    // Two projects folded: one open with its tasks.
    projects: PROJECTS.map((p) => ({ ...p, collapsed: p.id === 'p_habit' }))
  }
}

/** A finished dark-mode chat (with its file changes), sent through the given backend. */
const finishedChat =
  (ui: Partial<UiState> = {}, flags: ScenarioFlags = {}, backend?: ChatBackend, after?: () => Promise<void>): (() => Promise<Scenario>) =>
  async () => {
    const base = await fullSidebar(null, ['c_dark'])
    return {
      backend: backend ?? localFakeBackend({ script: RICH_SCRIPT, changes: DARK_MODE_CHANGES }),
      initialState: { ...base, activeProjectId: 'p_site' },
      initialUi: ui,
      flags,
      run: async (ctl) => {
        await ctl.send(DARK_MODE_ASK)
        await wait(100)
        await after?.()
      }
    }
  }

const click = async (selector: string, text?: string) => {
  const els = [...document.querySelectorAll<HTMLElement>(selector)]
  const el = text ? els.find((e) => e.textContent?.trim() === text) : els[0]
  if (!el) throw new Error(`not found: ${selector} ${text ?? ''}`)
  el.click()
  await wait(250)
}

/**
 * `<scenario>--light`, `<scenario>--mono`, `<scenario>--light--ember`...: the same
 * scenario in another theme mode / colorway (Settings > Appearance).
 */
export async function buildScenario(full: string): Promise<Scenario> {
  const [name, ...looks] = full.split('--')
  setWelcome(null)
  const motion = await buildMotion(name!, { fullSidebar, finishedChat })
  const scenario =
    motion ??
    (await buildUx(name!, { fullSidebar, iconProjects: ICON_PROJECTS })) ??
    (await buildCalm(name!, { fullSidebar })) ??
    (await buildLook(name!, { fullSidebar })) ??
    (await buildUsage(name!, { fullSidebar, friendHost })) ??
    (await buildLogins(name!, fullSidebar)) ??
    (await buildComputer(name!, { fullSidebar })) ??
    (await buildMonitorScenario(name!, { fullSidebar })) ??
    (await buildSplit(name!, { fullSidebar })) ??
    (await buildGallery(name!, { fullSidebar })) ??
    (await buildGoal(name!, { fullSidebar })) ??
    (await buildTogether(name!, { fullSidebar })) ??
    (await buildCodex(name!, { fullSidebar, friendHost })) ??
    (await buildCodexLayout(name!, { fullSidebar: () => fullSidebar() })) ??
    (await buildPictures(name!, { fullSidebar, friendHost })) ??
    (await buildFriendChats(name!, { fullSidebar })) ??
    (await buildChrome(name!, { fullSidebar: () => fullSidebar() })) ??
    (await buildDots(name!, { fullSidebar: () => fullSidebar(), pickerHost: () => friendHost({ keys: ['openai', 'google', 'deepseek', 'openrouter'], subscriptions: PICKER_SUBSCRIPTIONS }) })) ??
    (name === 'brand-marks' ? { backend: localFakeBackend(), initialState: await fullSidebar(), run: async () => mountBrandMarks() } : null) ??
    (await build(name!))
  const appearance = { ...scenario.initialState.settings.appearance }
  for (const l of looks) {
    if (l === 'light' || l === 'dark') appearance.theme = l

    else if (l === 'serif') appearance.chatFont = 'serif'
    else if (l === 'codex' || l === 'classic') appearance.layout = l
    else if (l === 'reduced-motion') appearance.reduceMotion = true
    else if (l === 'outline') appearance.look = 'helm-outline'
    else if (l === 'standard') appearance.look = 'standard'
    else if ((COLORWAY_IDS as readonly string[]).includes(l)) appearance.colorway = l as Colorway
  }
  return {
    ...scenario,
    initialState: { ...scenario.initialState, settings: { ...scenario.initialState.settings, appearance } },
    host: { ...shotHost, ...scenario.host }
  }
}

async function build(name: string): Promise<Scenario> {
  const featA = await buildFeatA(name)
  if (featA) return featA
  const featB = await buildFeatB(name, { fullSidebar, click })
  if (featB) return featB
  const wiki = await buildWiki(name, { fullSidebar: () => fullSidebar() })
  if (wiki) return wiki
  const copies = await buildCopies(name, { finishedChat: finishedChat as never, fullSidebar: () => fullSidebar() })
  if (copies) return copies
  switch (WELCOME_COMPUTER_SCENARIOS.includes(name) ? 'welcome-computer' : name) {
    case 'empty':
      return { backend: localFakeBackend(), initialState: INITIAL_STATE }
    case 'home':
      return { backend: localFakeBackend(), initialState: await fullSidebar() }
    case 'sidebar-plus':
      // The new-task + buttons shown as on hover: Recent tasks header + one workspace row.
      return {
        backend: localFakeBackend(),
        initialState: await fullSidebar(),
        run: async () => {
          for (const el of document.querySelectorAll<HTMLElement>('[aria-label="New task"], [aria-label^="New task in "]')) {
            if (el.closest('aside') && (el.getAttribute('aria-label') === 'New task' || el === document.querySelector('aside [aria-label^="New task in "]'))) el.style.opacity = '1'
          }
        }
      }
    case 'update-downloading':
      // A found update downloading in the background: real progress, no Restart button yet.
      return finishedChat({}, {}, undefined, async () => {
        setUpdateDemo({ state: 'downloading', version: '0.2.0', received: 71_400_000, total: 168_200_000 })
        await wait(400)
      })()
    case 'update-failed':
      // The relaunched Helm is not the version it meant to install: one plain line, Try again, GitHub.
      return finishedChat({}, {}, undefined, async () => {
        setUpdateDemo({ state: 'error', failure: 'install', version: '0.2.0', logPath: '~/Library/Application Support/Helm/update.log' })
        await wait(400)
      })()
    case 'update-ready':
      // The auto-update popup (a verified update downloaded in the background).
      return finishedChat({}, {}, undefined, async () => {
        setUpdateDemo({ state: 'ready', version: '0.2.0' })
        await wait(400)
      })()
    case 'context-popover':
      // Click the "3%" meter under the composer: the "Context window" card.
      return finishedChat({}, {}, undefined, async () => {
        await wait(300)
        await click('[data-context-meter]')
      })()
    case 'context-popover-empty':
      // A new task: nothing used yet, Compress off with its reason.
      return {
        backend: localFakeBackend(),
        initialState: { ...(await fullSidebar()), activeProjectId: 'p_site' },
        run: async () => {
          await wait(200)
          await click('[data-context-meter]')
        }
      }
    case 'new-task':
      return { backend: localFakeBackend(), initialState: { ...(await fullSidebar()), activeProjectId: 'p_site' } }
    case 'folder-menu':
      return {
        backend: localFakeBackend(),
        initialState: await fullSidebar(),
        run: async () => {
          await wait(200)
          await click('[aria-label^="Folder:"]')
        }
      }
    case 'chat-streaming': {
      const base = await fullSidebar()
      return {
        // Mid-turn: second batch of tools, "npm test" still running. Frozen there.
        backend: localFakeBackend({ freezeAfter: (e) => e.type === 'tool-start' && e.kind === 'bash' }),
        initialState: { ...base, activeProjectId: 'p_site' },
        run: async (ctl) => {
          void ctl.send(DARK_MODE_ASK)
          await wait(500)
        }
      }
    }
    case 'thinking-activity': {
      const base = await fullSidebar()
      return {
        backend: localFakeBackend({ freezeAfter: (event) => event.type === 'usage' }),
        initialState: { ...base, activeProjectId: 'p_site' },
        run: async (ctl, latest) => {
          void ctl.send('Check the contact form and run its tests')
          await wait(250)
          const chatId = latest().state.selectedChatId
          if (!chatId) throw new Error('Thinking preview did not open a chat')
          const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
          window.__helmOnFrames = () => {
            const note = "I’ll check how the form handles a failed send."
            window.setTimeout(() => emit({ type: 'message-done', chatId, messageId: 'note', text: note }), 950)
            window.setTimeout(() => emit({ type: 'tool-start', chatId, id: 'skill', kind: 'read', tool: 'Read', title: 'Read the testing skill', detail: '/fixture/skills/testing/SKILL.md' }), 1190)
            window.setTimeout(() => {
              emit({ type: 'tool-end', chatId, id: 'skill', ok: true })
              emit({ type: 'tool-start', chatId, id: 'read', kind: 'read', tool: 'Read', title: 'Read ContactForm.tsx', detail: 'src/ContactForm.tsx' })
            }, 1740)
            window.setTimeout(() => {
              emit({ type: 'tool-end', chatId, id: 'read', ok: true })
              emit({ type: 'tool-start', chatId, id: 'test', kind: 'bash', tool: 'Bash', title: 'Ran the tests', detail: 'npm test -- ContactForm' })
            }, 2360)
            window.setTimeout(() => emit({ type: 'tool-end', chatId, id: 'test', ok: true }), 2980)
            window.setTimeout(() => emit({ type: 'text-delta', chatId, messageId: 'answer', text: 'All 12 contact form tests passed.' }), 3230)
            window.setTimeout(() => emit({ type: 'text-delta', chatId, messageId: 'answer', text: ' A failed send keeps the message so you can try again.' }), 3510)
            window.setTimeout(() => {
              emit({ type: 'message-done', chatId, messageId: 'answer', text: '' })
              emit({ type: 'turn-done', chatId, reason: 'complete' })
            }, 3725)
          }
        }
      }
    }
    case 'live-steps':
    case 'live-steps-full': {
      // A long real-looking run (19 steps between 3 notes, then the answer): the motion proof for
      // the live step line, "Ran N steps" and "Worked for". npm run shots -- live-steps--codex --frames=540x33
      const base = await fullSidebar()
      return {
        backend: localFakeBackend({ freezeAfter: (event) => event.type === 'usage' }),
        initialState: { ...base, activeProjectId: 'p_site' },
        run: async (ctl, latest) => {
          const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
          if (name === 'live-steps-full') {
            // A long earlier turn first, so the live line sits at the bottom, by the "Working" pill.
            void ctl.send('What is on the gallery page today?')
            await wait(250)
            const first = latest().state.selectedChatId
            if (!first) throw new Error('live-steps-full did not open a chat')
            emit({ type: 'message-done', chatId: first, messageId: 'before', text: EARLIER_ANSWER })
            emit({ type: 'turn-done', chatId: first, reason: 'complete' })
            await wait(300)
          }
          void ctl.send('Find the British Museum’s cup pictures and put them on the gallery page')
          await wait(250)
          const chatId = latest().state.selectedChatId
          if (!chatId) throw new Error('live-steps did not open a chat')
          window.__helmOnFrames = () => runLiveSteps(chatId, emit)
        }
      }
    }
    case 'thinking': {
      // The brain is thinking: nothing streamed yet. Frozen there (motion proof: --frames).
      const base = await fullSidebar()
      return {
        backend: localFakeBackend({ freezeAfter: (e) => e.type === 'usage' }),
        initialState: { ...base, activeProjectId: 'p_site' },
        run: async (ctl) => {
          void ctl.send('Make the contact form send me an email when someone signs up')
          await wait(200)
        }
      }
    }
    case 'chat-done':
    case 'fake-chat': // foundation's old name
      // The real pipe: window.helm -> main -> FakeEngine -> events back.
      return finishedChat({}, {}, ipcBackend())()
    case 'chat-changes':
      return finishedChat()()
    case 'chat-follow-up': {
      // A finished turn and what came after: a changes card, the user's follow-up, and a stopped reply.
      const base = await fullSidebar(null, ['c_dark'])
      return {
        backend: localFakeBackend({ stepMs: 30, script: RICH_SCRIPT, changes: DARK_MODE_CHANGES }),
        initialState: { ...base, activeProjectId: 'p_site' },
        run: async (ctl) => {
          await ctl.send(DARK_MODE_ASK)
          await wait(150)
          const done = ctl.send('Make the toggle follow the Mac setting too, and keep the choice when I reload the page')
          await wait(60)
          ctl.stop()
          await done
          await wait(200)
        }
      }
    }
    case 'review':
      return finishedChat({ panel: 'changes', panelWidth: 560 }, {}, undefined, async () => {
        await wait(150)
        await click('button', 'Review')
        await wait(300)
      })()
    case 'undo-confirm':
      return finishedChat({}, {}, undefined, async () => {
        await wait(150)
        await click('button', 'Undo')
        await wait(300)
      })()
    case 'undone':
      return finishedChat({}, {}, undefined, async () => {
        await wait(150)
        await click('button', 'Undo')
        await click('button', 'Undo changes')
        await wait(200)
      })()
    case 'stopped': {
      const base = await fullSidebar()
      return {
        backend: localFakeBackend({ stepMs: 120, script: RICH_SCRIPT }),
        initialState: { ...base, activeProjectId: 'p_site' },
        run: async (ctl) => {
          const done = ctl.send(DARK_MODE_ASK)
          await wait(900)
          ctl.stop()
          await done
        }
      }
    }
    case 'approval': {
      const base = await fullSidebar()
      return {
        backend: localFakeBackend({
          script: [
            { do: 'usage', usedTokens: 5_400 },
            { do: 'text', text: 'I will save your new opening hours into the footer.' },
            { do: 'message-done' },
            { do: 'approval-tool', kind: 'bash', title: 'Run npm install date-fns', detail: 'npm install date-fns@4.1.0', summary: 'added 1 package' },
            { do: 'message-done' }
          ]
        }),
        initialState: { ...base, activeProjectId: 'p_site', draft: { brain: 'claude', access: 'ask' } },
        run: async (ctl) => {
          void ctl.send('Put the new opening hours in the footer')
          await wait(500)
        }
      }
    }
    case 'tools-expanded':
      return finishedChat({}, { toolsOpen: true })()
    case 'brain-picker':
      return finishedChat(
        {},
        { openMenu: 'brain' },
        withHealth(localFakeBackend({ script: RICH_SCRIPT, changes: DARK_MODE_CHANGES }), {
          deepseek: { ok: false, detail: 'Tailscale is off, so Tinihero cannot reach the configured server.', checkedAt: Date.now() }
        })
      )()
    case 'access-menu':
      return finishedChat({}, { openMenu: 'access' })()
    case 'panel-browser':
      return finishedChat({ panel: 'browser' })()
    case 'panel-changes':
      return finishedChat({ panel: 'changes' })()
    case 'needs-you':
      return {
        backend: localFakeBackend(),
        initialState: { ...(await fullSidebar('c_dark')), activeProjectId: 'p_site' }
      }
    case 'jump-latest': {
      // Drives the real composer like a person would: type, press Enter,
      // then scroll up while the reply streams in. The pill must appear.
      return {
        backend: localFakeBackend({ stepMs: 90, script: RICH_SCRIPT }),
        initialState: await fullSidebar('c_dark'),
        run: async () => {
          await wait(300)
          const ta = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')
          if (!ta) throw new Error('composer not found')
          ta.focus()
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'Make the toggle follow the Mac setting too')
          ta.dispatchEvent(new Event('input', { bubbles: true }))
          await wait(50)
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
          await wait(900)
          const scroller = document.querySelector<HTMLElement>('[data-chat-scroller]')
          if (!scroller) throw new Error('scroller not found')
          scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }))
          scroller.scrollTop = 0
          await wait(1500)
        }
      }
    }
    case 'slash-menu':
    case 'slash-filter':
    case 'slash-effort':
      return finishedChat({}, { composerText: name === 'slash-menu' ? '/' : name === 'slash-filter' ? '/co' : '/effort ' })()
    case 'skill-chip':
      return finishedChat({}, {}, undefined, async () => {
        await wait(150)
        const ta = await typeInComposer('/web')
        await press(ta, 'Enter') // picks /website-design: a chip
        await typeInComposer('Make the pricing section look less flat')
        await wait(150)
      })()
    case 'model-menu':
      return finishedChat({}, { openMenu: 'brain' })()
    case 'model-menu-friend': {
      // A friend's picker: Claude on their login + their OpenAI, Gemini, DeepSeek and OpenRouter keys.
      const sc = await finishedChat({}, { openMenu: 'brain' })()
      return { ...sc, host: friendHost() }
    }
    case 'model-picker-anthropic':
    case 'model-picker-chatgpt':
    case 'model-picker-gemini':
    case 'model-picker-openrouter':
    case 'model-picker-own':
    case 'model-picker-copilot':
    case 'model-picker-connect':
    case 'model-picker-key': {
      // The provider-logo picker. Connected: Claude login + OpenAI, Gemini,
      // OpenRouter keys + a local server; "connect"/"key": a friend with only Claude, on Gemini.
      const which = name.slice('model-picker-'.length)
      const bare = which === 'connect' || which === 'key'
      const tab = { anthropic: '', chatgpt: 'openai', gemini: 'google', openrouter: 'openrouter', own: 'custom', copilot: 'github', connect: 'google', key: 'google' }[which]
      const sc = await finishedChat({}, { openMenu: 'brain' }, undefined, async () => {
        await wait(400)
        if (tab) await click(`[data-provider="${tab}"]`)
        if (which === 'key') {
          await click('[data-connect="key"]')
          await typeInto('[data-key-field] input', 'AIzaSyFAKE-not-a-real-key-000')
        }
        await wait(250)
      })()
      return {
        ...sc,
        host: friendHost(
          bare
            ? { keys: [], openrouter: null }
            : {
                keys: ['openai', 'google', 'deepseek', 'openrouter', 'custom'],
                custom: { baseUrl: 'http://localhost:11434/v1', model: 'qwen3-coder', label: 'Qwen3 Coder (Ollama)' },
                // Every subscription signed in, each with its program's live list.
                subscriptions: PICKER_SUBSCRIPTIONS
              }
        )
      }
    }
    case 'maker-connect-kimi':
    case 'maker-connect-kimi-login':
    case 'maker-connect-minimax':
    case 'maker-connect-qwen':
    case 'maker-connect-deepseek': {
      // The menu's connect step with nothing connected: the subscription first, the API key second.
      const at = name.slice('maker-connect-'.length)
      const row = { kimi: 'cli:kimi/', 'kimi-login': 'cli:kimi/', minimax: 'deepseek:minimax/', qwen: 'deepseek:qwen/', deepseek: 'deepseek:deepseek/' }[at]
      const sc = await finishedChat({}, {}, undefined, async () => {
        await wait(400)
        await click('[data-composer-model]')
        await wait(400)
        await click(`[data-picker-row^="${row}"] [data-menu-item]`)
        await wait(300)
        if (at === 'kimi-login') await click('[data-connect-plan] .ws-connect-button')
        await wait(300)
      })()
      let tell: Parameters<NonNullable<HostBridge['onSubscriptionProgress']>>[0] = () => undefined
      return {
        ...sc,
        host: {
          ...friendHost({ keys: [], openrouter: null }),
          onSubscriptionProgress: (l) => { tell = l; return () => undefined },
          connectSubscription: async (id) => {
            tell({ id, step: 'signin', text: 'Enter the code ABCD-1234 on the sign-in page in your browser…', url: 'https://www.kimi.com/' })
            return new Promise(() => undefined)
          }
        }
      }
    }
    case 'model-picker-makers':
    case 'model-picker-maker-key': {
      // The makers Helm leads with: one with a key, one still asking for it.
      const sc = await finishedChat({}, {}, undefined, async () => {
        await wait(400)
        await click('[data-composer-model]')
        await wait(400)
        await click(`[data-provider="${name === 'model-picker-makers' ? 'zai' : 'minimax'}"]`)
        await wait(250)
      })()
      return { ...sc, host: friendHost({ ...MAKER_KEYS, subscriptions: PICKER_SUBSCRIPTIONS }) }
    }
    case 'settings-models-makers': {
      const base = await fullSidebar()
      return { backend: localFakeBackend(), initialState: { ...base, settingsPage: 'subscriptions' }, host: friendHost(MAKER_KEYS) }
    }
    case 'settings-maker-plans':
    case 'settings-maker-plans-on': {
      // DeepSeek, Kimi, MiniMax and Qwen: the subscription first, the API key under it. "-on" = Kimi logged in.
      const base = await fullSidebar()
      const kimi = { installed: true, connected: true, models: [{ id: 'kimi-code/k3.1-pro', label: 'K3.1 Pro', hint: 'Smartest' }, { id: 'kimi-code/k3.2-flash', label: 'K3.2 Flash', hint: 'Fast' }] }
      return {
        backend: localFakeBackend(),
        initialState: { ...base, settingsPage: 'subscriptions' },
        host: friendHost({ keys: [], openrouter: null, ...(name.endsWith('-on') ? { subscriptions: { kimi } } : {}) }),
        run: async () => {
          await wait(400)
          document.querySelector('[data-provider-card="deepseek"]')?.scrollIntoView({ block: 'start' })
          await wait(300)
        }
      }
    }
    case 'settings-models-friend': {
      const base = await fullSidebar()
      return { backend: localFakeBackend(), initialState: { ...base, settingsPage: 'subscriptions' }, host: friendHost() }
    }
    case 'settings-models-own-server':
    case 'settings-models-own-server-on': {
      // "Your server" set up (LM Studio, a vision model), with the "Can see images" switch off / on.
      const base = await fullSidebar()
      const custom = { baseUrl: 'http://localhost:1234/v1', model: 'qwen2.5-vl-7b', ...(name.endsWith('-on') ? { images: true } : {}) }
      return {
        backend: localFakeBackend(),
        initialState: { ...base, settingsPage: 'subscriptions', settings: { ...base.settings, brains: { ...base.settings.brains, custom } } },
        host: friendHost({ keys: ['openai', 'google', 'openrouter', 'custom'], custom }),
        run: async () => {
          await wait(300)
          const row = document.querySelector('[data-setting="key-custom"]')
          const details = row?.closest('details')
          if (details) details.open = true
          row?.scrollIntoView({ block: 'center' })
          await wait(250)
        }
      }
    }
    case 'first-model-none':
    case 'first-model-kimi':
    case 'first-model-server': {
      // A new person who set nothing up yet; "-kimi" / "-server" = the first thing they connect after that.
      const none: BrainSetup = { claude: { path: null, loggedIn: false, auth: 'login' }, keys: [], gate: false, custom: null, pi: true, gitBash: true }
      const over: Partial<BrainSetup> = name === 'first-model-kimi'
        ? { subscriptions: { kimi: { installed: true, connected: true, models: [{ id: 'kimi-code/k3.1-pro', label: 'K3.1 Pro', hint: 'Smartest' }, { id: 'kimi-code/k3.2-flash', label: 'K3.2 Flash', hint: 'Fast' }] } } }
        : { keys: ['custom'], custom: { baseUrl: 'http://localhost:11434/v1', model: 'qwen3-coder', label: 'Qwen3 Coder (Ollama)' } }
      let tell: (setup: BrainSetup) => void = () => undefined
      const backend = localFakeBackend()
      const S = INITIAL_STATE.settings
      return {
        backend: { ...backend, health: async (brain) => brain === 'claude' ? { ok: false, detail: 'Claude Code is not installed on this computer.', checkedAt: Date.now() } : backend.health(brain) },
        initialState: { ...INITIAL_STATE, settings: { ...S, profile: { ...S.profile, onboarded: true }, general: { ...S.general, startModel: 'none' } } },
        host: { ...friendHost(), brainSetup: async () => none, onBrainsChanged: (l) => { tell = l; return () => undefined } },
        run: async () => {
          await wait(400)
          if (name !== 'first-model-none') tell({ ...none, ...over })
          await wait(400)
        }
      }
    }
    // The first-run welcome, one step per shot (also how to look at it again without a new install).
    case 'welcome-start':
    case 'welcome-looking':
    case 'welcome-found':
    case 'welcome-none':
    case 'welcome-more':
    case 'welcome-hero': {
      const page = name.slice('welcome-'.length)
      setWelcome({ ...FRESH, you: 'Morgan', step: page === 'start' ? 'start' : page === 'hero' ? 'hero' : 'connect' })
      return {
        backend: localFakeBackend(),
        initialState: INITIAL_STATE,
        flags: { newInstall: true },
        host: { ...friendHost(page === 'found' || page === 'hero' ? FOUND_AIS : NO_AI), foundApiKeys: async () => page === 'found' ? [{ provider: 'deepseek', source: 'Environment' }] : [], scanAi: () => page === 'looking' ? new Promise(() => undefined) : Promise.resolve() },
        run: async () => {
          await wait(1200)
          if (page === 'more') document.querySelector<HTMLButtonElement>('[data-welcome-more]')?.click()
          await wait(600)
        }
      }
    }
    // Page 3's "Its own computer", one page of the setup per shot.
    case 'welcome-computer': {
      previewHeroComputer(name)
      setWelcome({ ...FRESH, you: 'Morgan', step: 'hero' })
      return {
        backend: localFakeBackend(), initialState: INITIAL_STATE, flags: { newInstall: true }, host: { ...friendHost(FOUND_AIS), scanAi: async () => undefined },
        run: async () => { await wait(1000); await driveWelcomeComputer(name); await wait(700) }
      }
    }
    // The app as the welcome's Dark and Light choices show it: neutral names, nothing running.
    case 'welcome-preview': {
      const chats = ['Plan the summer trip', 'Website for the bakery', 'Tidy up my photos', 'Letter to the landlord'].map((title, i): Chat => ({
        id: `c_p${i}`, projectId: null, dir: '/w', title, brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: i, updatedAt: i, timeline: [{ kind: 'user', id: 'u', at: 1, text: title }]
      }))
      return { backend: localFakeBackend(), initialState: { ...INITIAL_STATE, chats: Object.fromEntries(chats.map((c) => [c.id, c])) }, host: friendHost(), run: () => wait(1500) }
    }
    // "Set up with Tinihero": with nothing connected (ready-made lines) and with an AI that answers.
    case 'setup-chat-nothing':
    case 'setup-chat-connected': {
      const nothing = name === 'setup-chat-nothing'
      const say = (id: string, text: string) => ({ kind: 'text' as const, id, done: true, text })
      const chat: Chat = {
        id: 'c_setup', projectId: null, dir: '/Users/you/Helm/Chats/setup', title: 'Set up Tinihero', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: 1, updatedAt: 1,
        timeline: nothing ? [
          say('a1', 'Hi Morgan. No AI is connected yet, so these are ready-made questions.\n\nWhich one do you use?'),
          { kind: 'user', id: 'u1', at: 1, text: 'ChatGPT' },
          say('a2', 'Log in once. Your plan covers it.')
        ] : [
          say('a1', 'Hi Morgan. ChatGPT, Claude and Ollama are connected.\n\nWhat else do you use?'),
          { kind: 'user', id: 'u1', at: 1, text: 'Kimi. I want to build websites.' },
          say('a2', 'Good, Kimi is one login away.\n\nI also found a DeepSeek key. It costs money per use, so you decide.')
        ]
      }
      setWelcome({ ...FRESH, you: 'Morgan', step: 'chat', chat: nothing
        ? { id: 'c_setup', known: [], rows: ['chatgpt'], answers: ['else', 'free'] }
        : { id: 'c_setup', known: ['chatgpt', 'claude', 'ollama'], rows: [], answers: ['done'] } })
      return {
        backend: localFakeBackend(),
        initialState: { ...INITIAL_STATE, chats: { c_setup: chat }, selectedChatId: 'c_setup' },
        host: { ...friendHost(nothing ? NO_AI : FOUND_AIS), foundApiKeys: async () => nothing ? [] : [{ provider: 'deepseek', source: 'Environment' }], scanAi: async () => undefined },
        run: () => wait(1200)
      }
    }
    case 'gear-menu':
    case 'gear-appearance': {
      // The gear in the sidebar footer: its menu (and its Appearance submenu).
      const base = await fullSidebar()
      return {
        backend: localFakeBackend(),
        initialState: { ...base, projects: ICON_PROJECTS.map((p) => ({ ...p })) },
        run: async () => {
          await wait(150)
          await click('button[aria-label="Settings and more"]')
          if (name === 'gear-appearance') {
            const sub = [...document.querySelectorAll<HTMLElement>('[role="menuitem"][aria-haspopup="menu"]')].find((e) => e.textContent?.includes('Appearance'))
            sub?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
            sub?.click()
            await wait(300)
            document.querySelector<HTMLElement>('[data-submenu-of="Appearance"] [role="menuitemradio"]')?.focus()
          }
          await wait(250)
        }
      }
    }
    case 'help':
      return finishedChat({}, {}, undefined, async () => {
        await wait(150)
        const ta = await typeInComposer('/help')
        await press(ta, 'Enter')
        await wait(200)
      })()
    case 'compacted':
      return finishedChat({}, {}, undefined, async () => {
        await wait(150)
        const ta = await typeInComposer('/compact')
        await press(ta, 'Enter')
        await wait(400)
      })()
    case 'workspace-icons':
    case 'workspace-menu':
    case 'icon-picker': {
      const base = await fullSidebar()
      return {
        backend: localFakeBackend(),
        initialState: { ...base, projects: ICON_PROJECTS.map((p) => ({ ...p })), activeProjectId: 'p_site' },
        ...(name === 'workspace-icons' ? {} : { flags: { workspaceMenu: 'p_game', workspacePicker: name === 'icon-picker' } })
      }
    }
    default: {
      if (name.startsWith('settings-')) {
        const requested = name.slice('settings-'.length)
        const page = (requested === 'models' ? 'subscriptions' : requested) as SettingsPage
        const base = await fullSidebar()
        return {
          backend: localFakeBackend(),
          initialState: { ...base, projects: ICON_PROJECTS.map((p) => ({ ...p })), settingsPage: page },
          run: async () => {
            await wait(page === 'subscriptions' ? 300 : 150)
          }
        }
      }
      return { backend: localFakeBackend(), initialState: INITIAL_STATE }
    }
  }
}
