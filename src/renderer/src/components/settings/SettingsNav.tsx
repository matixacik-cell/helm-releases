/**
 * The Settings area's left list (replaces the sidebar while Settings is open),
 * in this order: "Back to app", "Search settings...", then grouped pages
 * (Personal / Integrations / Helm). The search finds single settings on every
 * page; picking one opens its page and flashes that row.
 */
import { COLORWAY_IDS, COLORWAYS } from '@shared/colorways'
import { DOTS_COMPUTER_ENABLED, DOTS_ENABLED, DOT_NAME, EDITION } from '@shared/edition'
import { isMac, isWin } from '../../lib/platform'
import { useState, type ComponentType } from 'react'
import { AppMark } from '../ui/EditionBrand'
import { DotFace } from '../ui/DotFace'
import { HelmLogo } from '../ui/HelmLogo'
import { Avatar } from '../Avatar'
import { RiAccountCircleLine, RiApps2Line, RiBankCardLine, RiComputerLine, RiContactsBook2Line, RiEqualizerLine, RiFileTextLine, RiGitBranchLine, RiGlobalLine, RiKey2Line, RiKeyboardLine, RiLayoutTopLine, RiListCheck3, RiNotificationLine, RiPaintLine, RiPlugLine, RiSmartphoneLine, RiUserSmileLine, RiVoiceprintLine } from '@remixicon/react'
import { useSidebarLook } from '../sidebar/look'
import {
  ArrowLeft,
  ArrowUpRight,
  Bell,
  CircleUserRound,
  CreditCard,
  GitFork,
  Globe,
  Keyboard, Mic, KeyRound, ContactRound,
  LayoutGrid,
  ListChecks,
  MousePointerClick,
  PaintBucket,
  PanelTop,
  Plug,
  ScrollText,
  Search,
  Settings2,
  Smartphone,
  Users,
  X,
  type LucideProps
} from 'lucide-react'
import { useController } from '../../state/controller'
import type { SettingsPage } from '../../state/store'
import { MONITOR_SECTION_ROWS } from '../../features/monitor/sections'
import { cx } from '../ui/cx'
import { workspaceLook } from '../../lib/workspace-look'
import { useOpenExtensions } from '../../features/connectors/route'

export interface PageInfo {
  id: SettingsPage
  label: string
  group: 'Personal' | 'Integrations' | 'Tinihero'
  icon: ComponentType<LucideProps>
  /** Extra words the search box matches. */
  keywords: string
}

/** Hidden pages: Tinihero keeps their few useful rows on other pages. */
const HIDDEN_PAGES: readonly SettingsPage[] = ['task-monitor', 'island', 'commands', 'connectors']

export const SETTINGS_PAGES = ([
  { id: 'profile', label: 'Profile', group: 'Personal', icon: CircleUserRound, keywords: 'avatar name stats chats active days streak usage' },
  { id: 'logins', label: 'Logins', group: 'Personal', icon: KeyRound, keywords: 'saved passwords sign in accounts import chrome apple' },
  { id: 'my-details', label: 'My details', group: 'Personal', icon: ContactRound, keywords: 'forms personal information address email phone birthday company autofill' },
  { id: 'general', label: 'General', group: 'Personal', icon: Settings2, keywords: 'effort thinking access full ask chats folder no-folder launch login startup enter queue steer' },
  { id: 'needs-you', label: 'Needs you', group: 'Personal', icon: Bell, keywords: 'notifications notify finished done approvals dock badge attention inbox' },
  { id: 'task-monitor', label: 'Task monitor', group: 'Personal', icon: ListChecks, keywords: 'monitor panel plan checklist todo recap progress activity steps background processes results files artifacts sources pages fixed floating' },
  { id: 'shortcuts', label: 'Keyboard shortcuts', group: 'Personal', icon: Keyboard, keywords: 'keys keyboard shortcuts hotkeys' },
  { id: 'appearance', label: 'Appearance', group: 'Personal', icon: PaintBucket, keywords: 'theme dark light system color font serif sans width text size motion dynamic island notch pill idle' },
  { id: 'island', label: 'Dynamic Island', group: 'Personal', icon: PanelTop, keywords: 'dynamic island notch menu bar top of screen pill progress approvals greeting idle displays monitors size' },
  { id: 'subscriptions', label: 'Subscriptions', group: 'Personal', icon: CreditCard, keywords: 'accounts models Claude Anthropic ChatGPT Codex OpenAI Google Gemini Copilot DeepSeek Kimi MiniMax GLM Qwen OpenRouter Grok API key plan usage limits reset add sign in' },
  { id: 'instructions', label: 'Instructions', group: 'Personal', icon: ScrollText, keywords: 'system prompt rules starter note instructions.md' },
  { id: 'commands', label: 'Skills', group: 'Integrations', icon: LayoutGrid, keywords: 'skills slash custom commands plugins enable disable folder' },
  { id: 'connectors', label: 'Connectors', group: 'Integrations', icon: Plug, keywords: `connectors mcp servers tools plugins figma github blender 21st ${'claude code '}integrations` },
  { id: 'copies', label: 'Copies', group: 'Integrations', icon: GitFork, keywords: 'worktree worktrees own copy private copies branch bring back auto clean delete disk' },
  { id: 'browser', label: 'Browser', group: 'Integrations', icon: Globe, keywords: `${''}clear data cookies cache storage` },
  { id: 'dictation', label: 'Dictation', group: 'Personal', icon: Mic, keywords: 'dictation talk voice speech microphone mic speak language slovak english apple intelligence smart formatting' },
  { id: 'together', label: 'Together', group: 'Integrations', icon: Users, keywords: 'together friends shared chats work together type watch remove trust three words share project' },
  { id: 'dots', label: DOT_NAME.Dots, group: 'Integrations', icon: DotFace, keywords: 'heroes hero dots always on computer vm server linux run 24/7 tailscale pair move remote runner' },
  { id: 'phone', label: 'Phone', group: 'Integrations', icon: Smartphone, keywords: 'phone iphone ios mobile tailscale remote pair qr code reach this mac away' },
  { id: 'computer', label: 'Computer use', group: 'Integrations', icon: MousePointerClick, keywords: 'computer use mac apps click type control accessibility screen recording permissions screenshot esc stop safety' },
  { id: 'about', label: 'About', group: 'Tinihero', icon: HelmLogo, keywords: 'version claude code folders' }
] satisfies PageInfo[]).filter(({ id }) => (DOTS_ENABLED || id !== 'dots') && (!HIDDEN_PAGES.includes(id)))

/** Every single setting the search box can find: [page, row id (data-setting), label, extra words]. */
type SettingInfo = { page: SettingsPage; id: string; label: string; keywords?: string; /** It is not in Settings: it opens this tab of Skills in the app. */ opens?: 'skills' | 'mcp' }
/** Hidden rows. */
const HIDDEN_ROWS = ['auto-compact', 'monitor-mode', 'monitor-default', 'file-icons', 'sidebar-width', 'compact', 'island-displays', 'island-size', 'commands', 'computer-rule-full', 'computer-fast', 'home-page']
export const SETTINGS_INDEX: readonly SettingInfo[] = ([
  { page: 'profile', id: 'profile-stats', label: 'Your Tinihero stats', keywords: 'chats active days streak' },
  { page: 'general', id: 'default-effort', label: 'Effort', keywords: 'thinking low medium high max' },
  { page: 'general', id: 'default-access', label: 'Default access', keywords: 'full access ask me first permissions' },
  { page: 'general', id: 'enter-while-running', label: 'Input while running', keywords: 'enter queue steer while it works' },
  { page: 'general', id: 'chat-search', label: 'Let the AI search my past chats', keywords: 'privacy conversation history recall memory' },
  { page: 'general', id: 'auto-compact', label: 'Compact long chats', keywords: 'auto compact compress context tokens summary 50k' },
  { page: 'general', id: 'chats-dir', label: 'Folder for tasks without a project', keywords: 'chats folder no-folder' },
  { page: 'general', id: 'launch-at-login', label: 'Open Tinihero when you log in', keywords: 'startup launch login' },
  { page: 'needs-you', id: 'notifications', label: 'Notifications', keywords: 'notify mac banner silent' },
  { page: 'needs-you', id: 'notify-finished', label: 'When a task finishes', keywords: 'done notification' },
  { page: 'needs-you', id: 'notify-approvals', label: 'When a task needs your OK', keywords: 'approval ask me first notification' },
  { page: 'needs-you', id: 'dock-badge', label: 'Dock badge', keywords: 'count icon number taskbar' },
  { page: 'task-monitor', id: 'monitor-mode', label: 'Task monitor mode', keywords: 'fixed floating panel right' },
  { page: 'task-monitor', id: 'monitor-default', label: 'Show the task monitor by default', keywords: 'visibility hidden shown open' },
  { page: 'general', id: 'monitor-long-jobs', label: 'Open the task monitor on longer jobs', keywords: 'steps timeline plan progress by itself automatic' },

  { page: 'appearance', id: 'theme', label: 'Theme mode', keywords: 'dark light system color' },
  { page: 'appearance', id: 'colorway', label: 'Theme', keywords: `palette colorway ${COLORWAY_IDS.map((id) => COLORWAYS[id].label).join(' ')}` },
  { page: 'appearance', id: 'layout', label: 'Layout', keywords: 'look tinihero helm outline classic sidebar interface style' },
  { page: 'appearance', id: 'chat-font', label: 'Font style', keywords: 'serif sans conversation' },
  { page: 'appearance', id: 'content-width', label: 'Content width', keywords: 'standard wide full column' },
  { page: 'appearance', id: 'text-size', label: 'Chat text size', keywords: 'small large zoom' },
  { page: 'appearance', id: 'buddy-picture', label: 'Buddy picture', keywords: 'photo image hero drawings home needs you attention' },
  { page: 'appearance', id: 'file-icons', label: 'File icons', keywords: 'colored plain' },
  { page: 'appearance', id: 'sidebar-width', label: 'Sidebar width', keywords: 'wide narrow' },
  { page: 'appearance', id: 'compact', label: 'Compact mode', keywords: 'density tight rows' },
  { page: 'appearance', id: 'reduce-motion', label: 'Reduce motion', keywords: 'animations off accessibility' },
  { page: 'appearance', id: 'island-on', label: 'Show Dynamic Island', keywords: 'island notch menu bar top of screen progress approvals pill' },
  { page: 'appearance', id: 'island-idle', label: 'Show Dynamic Island when idle', keywords: 'island greeting hi notch' },
  { page: 'island', id: 'island-displays', label: 'Show Dynamic Island on other displays', keywords: 'island monitor screens external notch' },
  { page: 'island', id: 'island-size', label: 'Dynamic Island size', keywords: 'island small medium large notch' },
  { page: 'profile', id: 'profile-name', label: 'Your name', keywords: 'profile avatar' },
  { page: 'subscriptions', id: 'subscription-auto-switch', label: 'Move to the next plan', keywords: 'account usage limit automatic switch' },
  { page: 'subscriptions', id: 'claude-status', label: 'Claude login', keywords: 'check ready status sign in log in api key pro max subscription' },
  { page: 'subscriptions', id: 'key-anthropic', label: 'Anthropic API key', keywords: 'claude key' },
  { page: 'subscriptions', id: 'paste-api-key', label: 'Paste an API key', keywords: 'models add provider deepseek openai grok' },
  { page: 'subscriptions', id: 'key-openai', label: 'OpenAI API key', keywords: 'gpt chatgpt key' },
  { page: 'subscriptions', id: 'key-google', label: 'Google Gemini API key', keywords: 'gemini key' },
  { page: 'subscriptions', id: 'key-deepseek', label: 'DeepSeek API key', keywords: 'key' },
  { page: 'subscriptions', id: 'grok-openrouter', label: 'Grok through OpenRouter', keywords: 'xai x-ai grok' },
  { page: 'subscriptions', id: 'key-openrouter', label: 'OpenRouter API key', keywords: 'key' },
  { page: 'subscriptions', id: 'key-custom', label: 'Your own server', keywords: 'openai compatible lm studio ollama vllm local' },
  { page: 'subscriptions', id: 'sub-copilot', label: 'GitHub Copilot sign-in' },
  { page: 'subscriptions', id: 'sub-kimi', label: 'Log in with Kimi', keywords: 'moonshot membership plan subscription sign in' },
  { page: 'subscriptions', id: 'key-minimax-plan', label: 'MiniMax subscription', keywords: 'plan key' },
  { page: 'subscriptions', id: 'key-qwen-plan', label: 'Qwen subscription', keywords: 'alibaba token plan key' },
  { page: 'instructions', id: 'memory', label: 'Memory', keywords: 'personal notes folder obsidian' },
  { page: 'instructions', id: 'instructions', label: 'Instructions for every task', keywords: 'system prompt' },
  { page: 'commands', id: 'skills', label: 'Skills & commands', keywords: 'slash menu hide plugins', ...({ opens: 'skills' as const }) },
  { page: 'commands', id: 'commands', label: 'Built-in commands', keywords: 'slash compact clear plan undo' },
  { page: 'commands', id: 'connectors', label: 'Connectors (MCP servers)', keywords: 'tools plugins integrations add sign in', opens: 'mcp' },
  { page: 'dictation', id: 'dictation-on', label: 'Dictation', keywords: 'talk voice speak mic' },
  { page: 'dictation', id: 'dictation-language', label: 'Dictation language', keywords: 'slovak english auto' },
  { page: 'dictation', id: 'dictation-auto-send', label: 'Send automatically when I stop dictating', keywords: 'dictation voice' },
  { page: 'dictation', id: 'dictation-smart', label: 'Smart formatting', keywords: 'dictation apple on-device model lists' },
  { page: 'dictation', id: 'dictation-words', label: 'Common word corrections', keywords: 'dictation word list names mic wrong replace' },
  { page: 'dictation', id: 'dictation-mic', label: 'Microphone permission', keywords: 'dictation privacy system settings' },
  { page: 'shortcuts', id: 'dictation-hold-key', label: 'Hold to dictate', keywords: 'shortcut voice mic talk' },
  { page: 'computer', id: 'computer-on', label: 'Allow computer use', keywords: `mac apps control click type${' safety asks first approval'}` },
  { page: 'computer', id: 'computer-accessibility', label: 'Accessibility permission', keywords: 'computer use privacy system settings tinihero helm computer' },
  { page: 'computer', id: 'computer-screen', label: 'Screen Recording permission', keywords: 'computer use screenshot privacy system settings' },
  { page: 'computer', id: 'computer-test', label: 'Test computer use', keywords: 'dock speed check' },
  { page: 'computer', id: 'computer-live-voice', label: 'Live reply voice', keywords: 'elevenlabs voice id' },
  { page: 'computer', id: 'computer-rule-full', label: 'When computer use asks first', keywords: 'safety full access ask me first ask for approval bypass permissions send post buy pay delete trash remove erase permission apps' },
  { page: 'computer', id: 'computer-cursor', label: "Show Tinihero's cursor", keywords: 'computer use cursor pointer animation' },
  { page: 'computer', id: 'computer-fast', label: 'Faster computer use (no cursor animation)', keywords: 'speed quick cursor' },
  { page: 'computer', id: 'computer-edge-glow', label: 'Glow around the screen while Tinihero works', keywords: 'computer use edge glow border screen accent' },
  { page: 'together', id: 'friends-type', label: 'Let friends type into my chats', keywords: 'together shared chats friend prompt run watch only' },
  { page: 'together', id: 'friends-list', label: 'Friends who see my chats', keywords: 'together shared chats remove trust three words' },
  { page: 'dots', id: 'dots-memory', label: 'Import memory', keywords: 'primary bot heroes dots notes' },
  { page: 'dots', id: 'dots-home', label: `${DOT_NAME.Dots} run on`, keywords: 'this mac heroes dots computer always on vm server' },
  { page: 'dots', id: 'dots-pair', label: `Pair your ${DOT_NAME.dots} computer`, keywords: 'address code heroes helm-dots pair tailscale' },
  { page: 'dots', id: 'dots-move', label: `Move this Mac’s ${DOT_NAME.dots}`, keywords: 'move heroes dots computer forget' },
  { page: 'phone', id: 'phone-on', label: 'Reach this Mac from my phone', keywords: 'iphone tailscale remote mobile listen' },
  { page: 'phone', id: 'phone-devices', label: 'Paired phones', keywords: 'iphone pair qr code remove' },
  { page: 'copies', id: 'copies-list', label: 'Private copies of projects', keywords: 'worktree own copy bring back remove auto clean' },
  { page: 'browser', id: 'home-page', label: 'Browser home page', keywords: 'start url' },
  { page: 'browser', id: 'clear-browser', label: 'Clear browser data', keywords: 'cookies cache sign out' },
  { page: 'about', id: 'about-version', label: `${EDITION.name} version`, keywords: 'about claude code' },
  { page: 'about', id: 'about-folders', label: `${EDITION.name} folders`, keywords: 'finder data' }
] satisfies SettingInfo[]).filter(({ page, id }) => {

  if (HIDDEN_ROWS.includes(id)) return false
  return page !== 'dots' || (DOTS_ENABLED && (DOTS_COMPUTER_ENABLED || id === 'dots-memory'))
})

/** Where a search result is: its Settings page, or Skills in the app. */
const placeOf = (s: SettingInfo): Pick<PageInfo, 'label' | 'icon'> => SETTINGS_PAGES.find((p) => p.id === s.page) ?? { label: 'Skills', icon: LayoutGrid }

const words = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean)

/** Pages matching the search box (label, group or keywords). */
export function searchPages(query: string): PageInfo[] {
  const w = words(query)
  if (w.length === 0) return [...SETTINGS_PAGES]
  return SETTINGS_PAGES.filter((p) => {
    const hay = `${p.label} ${p.group} ${p.keywords}`.toLowerCase()
    return w.every((x) => hay.includes(x))
  })
}

/** Single settings matching the search box (their label, page name or extra words). */
export function searchSettings(query: string): (typeof SETTINGS_INDEX)[number][] {
  const w = words(query)
  if (w.length === 0) return []
  return SETTINGS_INDEX.filter((s) => {
    if (s.id === 'computer-live-voice' && (!isMac())) return false
    const hay = `${s.label} ${placeOf(s).label} ${s.keywords ?? ''}`.toLowerCase()
    return w.every((x) => hay.includes(x))
  })
}

/** Open a page and flash one of its rows (SettingsView listens). */
export const FOCUS_EVENT = 'helm:settings-focus'

const workspaceGroups = {
  'Account preferences': ['profile', 'general', 'needs-you', 'shortcuts', 'appearance', 'dictation', 'island', 'my-details'],
  Management: ['task-monitor', 'subscriptions', 'instructions', 'logins', 'computer', 'browser'],
  'Extension management': ['commands', 'connectors', 'dots'],
  'Devices and connections': ['phone', 'together'],
  Coding: ['copies'],
  Other: ['about']
} satisfies Record<string, SettingsPage[]>

/** The workspace look's icons for the pages (one line set, no two alike). */
const workspaceIcons: Partial<Record<SettingsPage, ComponentType<{ size?: number | string; className?: string }>>> = {
  profile: RiAccountCircleLine, general: RiEqualizerLine, 'needs-you': RiNotificationLine, shortcuts: RiKeyboardLine, appearance: RiPaintLine, dictation: RiVoiceprintLine, island: RiLayoutTopLine, 'my-details': RiContactsBook2Line,
  'task-monitor': RiListCheck3, subscriptions: RiBankCardLine, instructions: RiFileTextLine, logins: RiKey2Line, computer: RiComputerLine, browser: RiGlobalLine,
  commands: RiApps2Line, connectors: RiPlugLine, dots: DotFace, phone: RiSmartphoneLine, together: RiUserSmileLine, copies: RiGitBranchLine
}

const workspacePages = Object.entries(workspaceGroups).map(([label, ids]) => ({
  label,
  pages: ids.flatMap((id) => SETTINGS_PAGES.filter((page) => page.id === id))
})).filter(({ pages }) => pages.length > 0)

export function SettingsNav() {
  const { state, dispatch } = useController()
  const codex = useSidebarLook() === 'codex'
  const workspace = workspaceLook(state.settings.appearance)
  const openExtensions = useOpenExtensions()
  const [query, setQuery] = useState('')
  const hits = searchSettings(query)
  // Codex: the user's profile is a row of its own on top (avatar + name), not a page in the list.
  const pages = query.trim() ? [] : SETTINGS_PAGES.filter((p) => !(codex && p.id === 'profile'))
  const groups = [...new Set(pages.map((p) => p.group))]
  const grouped = workspace && !query.trim()
    ? workspacePages
    : groups.map((label) => ({ label, pages: pages.filter((page) => page.group === label) }))
  const go = (page: SettingsPage, setting?: string) => {
    const opens = SETTINGS_INDEX.find((s) => s.page === page && s.id === setting)?.opens
    if (opens) return openExtensions(opens, 'yours')
    dispatch({ type: 'settings/open', page })
    if (setting) setTimeout(() => window.dispatchEvent(new CustomEvent(FOCUS_EVENT, { detail: setting })), 60)
  }
  if (codex) {
    const name = state.settings.profile.name.trim() || 'Your profile'
    const row = (on: boolean) =>
      cx(
        'settings-row sidebar-hover-row flex h-[31px] w-full items-center gap-[10px] rounded-[10px] px-[8px] text-left text-[15px]',
        on ? 'bg-(--dock-selected) text-fg' : 'text-fg2 hover:text-fg'
      )
    return (
      <div className="settings-nav flex min-h-0 flex-1 flex-col px-[8px]" data-settings-nav data-codex-settings-nav>
        {workspace && (
          <button type="button" className="workspace-settings-back sidebar-hover-row" onClick={() => dispatch({ type: 'settings/open', page: null })}>
            <ArrowLeft size={15.5} aria-hidden /> Back to app
          </button>
        )}
        {!workspace && <h1 className="flex h-[31px] items-center px-[8px] text-[21px] font-bold tracking-[-0.01em] text-fg">Settings</h1>}
        <label className="sidebar-hover-row mt-[9px] flex h-[32px] items-center gap-[9px] rounded-full border border-line2 px-[13px] focus-within:border-focus">
          <Search size={16} strokeWidth={1.5} className="shrink-0 text-fg4" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && hits[0]) go(hits[0].page, hits[0].id)
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                setQuery('')
              }
            }}
            placeholder={workspace ? 'Search settings...' : 'Search'}
            aria-label="Search settings"
            className="min-w-0 flex-1 bg-transparent text-[15px] text-fg placeholder:text-fg4"
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="rounded-full p-[2px] text-fg3 hover:text-fg">
              <X size={14} strokeWidth={1.6} />
            </button>
          )}
        </label>
        <nav className="scroll-quiet mt-[6px] min-h-0 flex-1 overflow-y-auto pb-[12px]" aria-label="Settings pages">
          {query.trim() !== '' && (
            <div className="mt-[8px]" data-settings-results>
              <div className="flex h-[31px] items-center px-[8px] text-[15px] text-fg4">{hits.length === 0 ? `No setting matches “${query.trim()}”` : 'Settings'}</div>
              {hits.map((h) => {
                const page = placeOf(h)
                const Icon = page.icon
                return (
                  <button key={`${h.page}:${h.id}`} type="button" onClick={() => go(h.page, h.id)} className="sidebar-hover-row flex min-h-[44px] w-full items-center gap-[10px] rounded-[10px] px-[8px] py-[4px] text-left">
                    <Icon size={18} strokeWidth={1.5} className="shrink-0 text-fg2" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] leading-[20px] text-fg">{h.label}</span>
                      <span className="block truncate text-[13px] leading-[17px] text-fg4">{page.label}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          )}
          {!query.trim() && !workspace && (
            <div className="mt-[11px]" data-settings-profile>
              {!workspace && <div className="flex h-[31px] items-center px-[8px] text-[15px] text-fg4">Profile</div>}
              <button type="button" aria-current={state.settingsPage === 'profile' ? 'page' : undefined} onClick={() => go('profile')} className={cx(row(state.settingsPage === 'profile'), 'h-[38px]')} data-settings-profile-row>
                <Avatar size={20} radius={10} fontSize={9} />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <ArrowUpRight size={16} strokeWidth={1.5} className="shrink-0 text-fg4" />
              </button>
            </div>
          )}
          {grouped.map(({ label, pages }) => (
            <div key={label} className="mt-[22px]" data-settings-nav-group>
              <div className="flex h-[31px] items-center px-[8px] text-[15px] text-fg4" data-settings-nav-label>{label}</div>
              {pages.map((p) => {
                  const on = state.settingsPage === p.id
                  const Look = workspace ? workspaceIcons[p.id] : undefined
                  const Icon = p.icon
                  return (
                    <button key={p.id} type="button" aria-current={on ? 'page' : undefined} onClick={() => go(p.id)} className={row(on)}>
                      {Look ? <Look size={14} aria-hidden /> : <Icon size={18} strokeWidth={1.5} className={on ? 'text-fg' : 'text-fg2'} />}
                      {p.label}
                    </button>
                  )
                })}
            </div>
          ))}
        </nav>
      </div>
    )
  }
  return (
    <div className="settings-nav flex min-h-0 flex-1 flex-col px-[9px]" data-settings-nav>
      <button
        type="button"
        onClick={() => dispatch({ type: 'settings/open', page: null })}
        className="sidebar-hover-row flex h-[32px] items-center gap-[9px] rounded-[7px] pl-[8px] text-left text-[14px] text-fg2 hover:text-fg"
      >
        <ArrowLeft size={16} strokeWidth={1.5} />
        Back to app
        <span className="ml-auto pr-[9px] text-[11.5px] text-fg4">Esc</span>
      </button>
      <div className="sidebar-hover-row mt-[10px] flex h-[34px] items-center gap-[8px] rounded-[9px] border border-line2 bg-app pr-[6px] pl-[10px] focus-within:border-focus">
        <Search size={15} strokeWidth={1.5} className="shrink-0 text-fg3" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) go(hits[0].page, hits[0].id)
            if (e.key === 'Escape' && query) {
              e.stopPropagation()
              setQuery('')
            }
          }}
          placeholder="Search settings..."
          aria-label="Search settings"
          className="min-w-0 flex-1 bg-transparent text-[13.5px] text-fg placeholder:text-fg4"
        />
        {query && (
          <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="rounded-[4px] p-[2px] text-fg3 hover:text-fg">
            <X size={13} strokeWidth={1.6} />
          </button>
        )}
      </div>
      <nav className="scroll-quiet mt-[8px] min-h-0 flex-1 overflow-y-auto pb-[12px]" aria-label="Settings pages">
        {query.trim() !== '' && (
          <div className="mt-[6px]" data-settings-results>
            <div className="flex h-[26px] items-center pl-[9px] text-[12.5px] text-fg4">{hits.length === 0 ? `No setting matches “${query.trim()}”` : 'Settings'}</div>
            {hits.map((h) => {
              const page = placeOf(h)
              const Icon = page.icon
              return (
                <button
                  key={`${h.page}:${h.id}`}
                  type="button"
                  onClick={() => go(h.page, h.id)}
                  className="sidebar-hover-row fade-up flex min-h-[40px] w-full items-center gap-[10px] rounded-[7px] py-[4px] pl-[9px] text-left"
                >
                  <Icon size={16} strokeWidth={1.5} className="shrink-0 text-fg3" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] leading-[18px] text-fg">{h.label}</span>
                    <span className="block truncate text-[12px] leading-[16px] text-fg4">{page.label}</span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
        {groups.map((g) => (
          <div key={g} className="mt-[12px] first:mt-[8px]">
            <div className="flex h-[26px] items-center pl-[9px] text-[13px] text-fg4">{g}</div>
            {pages
              .filter((p) => p.group === g)
              .map((p) => {
                const on = state.settingsPage === p.id
                const Icon = p.icon
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-current={on ? 'page' : undefined}
                    onClick={() => go(p.id)}
                    className={cx(
                      'sidebar-hover-row flex h-[var(--row-h)] w-full items-center gap-[10px] rounded-[7px] pl-[9px] text-left text-[14px]',
                      on ? 'bg-(--dock-selected) text-fg' : 'text-fg2 hover:text-fg'
                    )}
                  >
                    <Icon size={16} strokeWidth={1.5} className={on ? 'text-fg' : 'text-fg3'} />
                    {p.label}
                  </button>
                )
              })}
          </div>
        ))}
      </nav>
    </div>
  )
}
