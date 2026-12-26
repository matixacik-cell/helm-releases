/**
 * The Settings area (main panel side). Every control changes `state.settings`
 * (saved to main's settings.json by the controller) or calls main directly
 * (DeepSeek key / gate address, clear browser data). Nothing here is a fake toggle.
 */
import { BuddyPictureRow } from '../BuddyPicture'
import { ChromeControlGroup } from './ChromeControl'
import { DATA_NAME, DOTS_ENABLED, EDITION, DOT_NAME } from '@shared/edition'
import { AppMark } from '../ui/EditionBrand'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  Bell,
  BellRing,
  CircleCheck,
  CornerDownLeft,
  Folder,
  FoldVertical,
  Gauge,
  ListChecks,
  Monitor,
  Moon,
  Power,
  MessageSquareText,
  ShieldAlert,
  ShieldQuestion,
  Sun
} from 'lucide-react'
import { ACCESS_TEXT, type AccessMode, type BrainId } from '@shared/engine'
import { AUTO_COMPACT_CHOICES } from '@shared/settings'
import { COLORWAY_IDS, COLORWAYS } from '@shared/colorways'
import { EFFORT_LEVELS, normalizeChoice, sharedEffort } from '@shared/models'
import {
  DEFAULT_SETTINGS,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  type ChatFont,
  type ContentWidth,
  type FileIcons,
  type HelmSettings,
  type SystemInfo,
  type TextSize,
  type ThemeMode,
  type WindowLayout,
  type Look
} from '@shared/settings'
import { defaultHoldKey, holdKeyCaps, holdKeyProblem, type HoldKey } from '@shared/dictation'
import { useController } from '../../state/controller'
import { browserUrl } from '../../lib/slash'
import { resolveTheme } from '../../lib/appearance'
import { workspaceLook } from '../../lib/workspace-look'
import { CommandsPage } from './CommandsPage'
import { ProfilePage } from './ProfilePage'
import { ProfileDots } from './WorkspaceProfile'
import { InstructionsPage } from './InstructionsPage'
import { SubscriptionsPage } from './SubscriptionsPage'
import { TaskMonitorPage } from './TaskMonitorPage'
import { VaultPage } from './VaultPage'
import { ComputerPage } from './ComputerPage'
import { ConnectorsPage } from '../../features/connectors/SettingsPage'
import { DictationPage } from './DictationPage'
import { CopiesPage } from './CopiesPage'
import { FOCUS_EVENT } from './SettingsNav'
import { Button, Group, Kbd, Page, PathText, Row, Select, StatusText, Switch, TextField } from './ui'
import { IslandIdleRow, IslandOnRow, IslandPage } from './IslandPage'
import { TogetherSettingsPage } from '../../features/friend-chat/SettingsPage'
import { PhonePage } from './PhonePage'
import { DotsPage } from './DotsPage'
import { keyCaps, shortcut } from '../../lib/keys'
import { fileManager, isWin } from '../../lib/platform'

/** Change settings with a function of the current ones. */
export function useSettings(): [HelmSettings, (fn: (s: HelmSettings) => HelmSettings) => void] {
  const { state, dispatch } = useController()
  const update = useCallback((fn: (s: HelmSettings) => HelmSettings) => dispatch({ type: 'settings/set', settings: fn(state.settings) }), [dispatch, state.settings])
  return [state.settings, update]
}

/** Folders from main (refreshed when a page asks); `versions` also checks Claude Code and Pi (About only: it starts them). */
export function useSystemInfo(versions = false): [SystemInfo | null, () => void, (i: SystemInfo) => void] {
  const { host } = useController()
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const refresh = useCallback(() => {
    void host.systemInfo?.(versions ? { versions: true } : undefined).then(setInfo).catch(() => undefined)
  }, [host, versions])
  useEffect(() => refresh(), [refresh])
  return [info, refresh, setInfo]
}

export function SettingsView() {
  const { state } = useController()
  const page = state.settingsPage ?? 'general'

  // A search result: scroll its row into view and flash it once.
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail
      requestAnimationFrame(() => {
        const row = document.querySelector<HTMLElement>(`[data-setting="${CSS.escape(id)}"]`)
        if (!row) return
        const details = row.closest('details.subscription-provider-settings')
        if (details instanceof HTMLDetailsElement) details.open = true
        const reduce = document.documentElement.dataset.motion === 'reduce' || matchMedia('(prefers-reduced-motion: reduce)').matches
        row.scrollIntoView({ block: 'center', behavior: reduce ? 'instant' : 'smooth' })
        row.classList.remove('setting-flash')
        void row.offsetWidth
        row.classList.add('setting-flash')
      })
    }
    window.addEventListener(FOCUS_EVENT, on)
    return () => window.removeEventListener(FOCUS_EVENT, on)
  }, [])

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col" aria-label="Settings" data-settings-surface>
      {page === 'profile' && workspaceLook(state.settings.appearance) && <ProfileDots />}
      <header className="drag h-[40px] shrink-0" />
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]" key={page} data-nav-scroll={`settings:${page}`}>
        {page === 'profile' && <ProfilePage />}
        {page === 'general' && <GeneralPage />}
        {page === 'needs-you' && <NeedsYouPage />}
        {page === 'subscriptions' && <SubscriptionsPage />}
        {page === 'instructions' && <InstructionsPage />}

        {page === 'browser' && <BrowserPage />}
        {page === 'copies' && <CopiesPage />}
        {(page === 'logins' || page === 'my-details') && <VaultPage key={page} logins={page === 'logins'} />}
        {page === 'computer' && <ComputerPage />}

        {page === 'dictation' && <DictationPage />}

        {page === 'appearance' && <AppearancePage />}

        {page === 'shortcuts' && <ShortcutsPage />}
        {page === 'together' && <TogetherSettingsPage />}
        {DOTS_ENABLED && page === 'dots' && <DotsPage />}
        {page === 'phone' && <PhonePage />}
        {page === 'about' && <AboutPage />}
      </div>
    </main>
  )
}

const ACCESS_OPTIONS: { id: AccessMode; label: string; hint: string }[] = [
  { id: 'full', ...ACCESS_TEXT.full },
  { id: 'ask', ...ACCESS_TEXT.ask }
]

const ENTER_OPTIONS: { id: HelmSettings['general']['enterWhileRunning']; label: string; hint: string }[] = [
  { id: 'queue', label: 'Queue', hint: 'Waits, then goes out by itself' },
  { id: 'steer', label: 'Steer', hint: 'The AI reads it after its current step' }
]

/** Auto-compact choices ("At 50k tokens"); a hand-edited value outside them is shown too. */
export function autoCompactOptions(current: number): { id: string; label: string; hint: string }[] {
  const values = AUTO_COMPACT_CHOICES.includes(current) ? AUTO_COMPACT_CHOICES : [...AUTO_COMPACT_CHOICES, current].sort((a, b) => a - b)
  return values.map((n) => (n === 0 ? { id: '0', label: 'Never', hint: 'Only when you press Compress' } : { id: String(n), label: `At ${n / 1000}k tokens`, hint: 'A summary + the newest turns' }))
}

/** The first-run setup's own pick (the only screen besides the message box that sets a model). */
export function setModel(s: HelmSettings, brain: BrainId, patch: { model?: string; effort?: string }, billKey = false): HelmSettings {
  return { ...s, models: { ...s.models, [brain]: normalizeChoice(brain, { ...s.models[brain], ...patch, ...(patch.model ? { keyModel: billKey ? patch.model : undefined } : {}) }) } }
}

/* ------------------------------------------------------------------ General */

const OTHER_ONE = shortcut('⌘Enter always does the other one.')

function GeneralPage() {
  const ctl = useController()
  const [s, update] = useSettings()
  const [info, refresh] = useSystemInfo()
  const effort = sharedEffort(s.models, s.general.effort)
  const changeFolder = async () => {
    const dir = await ctl.host.openProjectFolder?.()
    if (!dir) return
    update((x) => ({ ...x, general: { ...x.general, chatsDir: dir } }))
    setTimeout(refresh, 400)
  }
  return (
    <Page title="General">
      <Group title="New tasks">
        {(
          <Row id="default-effort" icon={Gauge} label="Effort" hint="How hard every model thinks in new chats; higher is slower and uses more.">
            <Select label="Default effort" value={effort.id ?? effort.label} options={EFFORT_LEVELS} onChange={(level) => ctl.dispatch({ type: 'settings/effort', effort: level })} />
          </Row>
        )}
        <Row id="default-access" icon={ShieldAlert} label="Access" hint="Ask for approval stops for your OK before file changes, commands and risky steps. Bypass permissions never asks.">
          <Select label="Default access" width={260} value={s.general.defaultAccess} options={ACCESS_OPTIONS} onChange={(v) => update((x) => ({ ...x, general: { ...x.general, defaultAccess: v } }))} />
        </Row>
      </Group>

      <Group title="Task & tools">
        <Row id="enter-while-running" icon={CornerDownLeft} label="Input while running" hint={`Queue: your message waits and goes out by itself when the reply ends. Steer: the AI reads it after its current step.${` ${OTHER_ONE}`}`}>
          <Select
            label="Enter while it works"
            width={260}
            value={s.general.enterWhileRunning}
            options={ENTER_OPTIONS}
            onChange={(v) => update((x) => ({ ...x, general: { ...x.general, enterWhileRunning: v } }))}
          />
        </Row>
        <Row id="chat-search" icon={MessageSquareText} label="Let the AI search my past chats" hint="Claude, Codex and models on your API key can read matching passages. Shared chats stay within their project. Turn it off for any chat in its menu.">
          <Switch label="Let the AI search my past chats" checked={s.general.chatSearch} onChange={(v) => update((x) => ({ ...x, general: { ...x.general, chatSearch: v } }))} />
        </Row>
        {(
          <Row id="monitor-long-jobs" icon={ListChecks} label="Open the task monitor on longer jobs" hint="It opens by itself and shows what is done, what runs now and what comes next. Close it and it stays closed on that task.">
            <Switch label="Open the task monitor on longer jobs" checked={s.taskMonitor.openOnLongJobs} onChange={(v) => update((x) => ({ ...x, taskMonitor: { ...x.taskMonitor, openOnLongJobs: v } }))} />
          </Row>
        )}

      </Group>

      <Group title="Folders">
        <Row
          id="chats-dir"
          icon={Folder}
          label="Tasks without a folder"
          hint={
            <>
              Each one gets its own git-saved folder in <PathText>{info?.chatsDir ?? s.general.chatsDir ?? `~/${DATA_NAME}/Chats`}</PathText>
            </>
          }
        >
          {s.general.chatsDir && (
            <Button
              tone="ghost"
              onClick={() => {
                update((x) => ({ ...x, general: { ...x.general, chatsDir: null } }))
                setTimeout(refresh, 400)
              }}
            >
              Use default
            </Button>
          )}
          <Button onClick={() => info && void ctl.host.reveal?.(info.chatsDir).catch(() => ctl.showToast('That folder does not exist yet. It is made with the first task.'))}>Show</Button>
          <Button onClick={() => void changeFolder()}>Change…</Button>
        </Row>
      </Group>

      <Group title="Startup">
        <Row id="launch-at-login" icon={Power} label="Open Tinihero when you log in" hint="Off by default. Works in the installed Tinihero.app.">
          <Switch label="Open Tinihero when you log in" checked={s.general.launchAtLogin} onChange={(v) => update((x) => ({ ...x, general: { ...x.general, launchAtLogin: v } }))} />
        </Row>
      </Group>
    </Page>
  )
}

/* ------------------------------------------------------------------ Needs you */

function NeedsYouPage() {
  const [s, update] = useSettings()
  const g = s.general
  const set = (patch: Partial<HelmSettings['general']>) => update((x) => ({ ...x, general: { ...x.general, ...patch } }))
  return (
    <Page title="Needs you" description="Tasks that wait on you: an approval in Ask for approval, or a reply that finished while you were elsewhere. They show under Needs you in the sidebar.">
      <Group title="Notifications" footer={`Silent ${isWin() ? 'Windows' : 'Mac'} notifications, only while Tinihero is in the background. Clicking one opens the task.`}>
        <Row id="notifications" icon={Bell} label="Notifications" hint="Let Tinihero tell you when a task needs you.">
          <Switch label="Notifications" checked={g.notifications} onChange={(v) => set({ notifications: v })} />
        </Row>
        <Row id="notify-finished" icon={CircleCheck} label="When a task finishes" hint="“Done · Worked for 2m · 3 files changed”.">
          <Switch label="When a task finishes" disabled={!g.notifications} checked={g.notifyFinished} onChange={(v) => set({ notifyFinished: v })} />
        </Row>
        <Row id="notify-approvals" icon={ShieldQuestion} label="When a task needs your OK" hint="Ask for approval: before an edit, a command or a risky step.">
          <Switch label="When a task needs your OK" disabled={!g.notifications} checked={g.notifyApprovals} onChange={(v) => set({ notifyApprovals: v })} />
        </Row>
      </Group>
      <Group title={isWin() ? 'Taskbar' : 'Dock'}>
        <Row
          id="dock-badge"
          icon={BellRing}
          label={isWin() ? 'Taskbar badge' : 'Dock badge'}
          hint={isWin() ? 'The Tinihero button in the taskbar shows how many tasks need you.' : 'The Tinihero icon in the Dock shows how many tasks need you.'}
        >
          <Switch label={isWin() ? 'Taskbar badge' : 'Dock badge'} checked={g.dockBadge} onChange={(v) => set({ dockBadge: v })} />
        </Row>
      </Group>
    </Page>
  )
}

/* ------------------------------------------------------------------ Browser */

function BrowserPage() {
  const ctl = useController()
  const [s, update] = useSettings()
  const [home, setHome] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const value = home ?? s.browser.homePage
  const save = () => {
    const url = browserUrl(value)
    update((x) => ({ ...x, browser: { ...x.browser, homePage: url } }))
    setHome(null)
    ctl.showToast(url ? `Home page: ${url}` : 'No home page.')
  }
  return (
    <Page title="Browser" description="The built-in browser beside each task. The AI can drive it too.">
      <Group>

        <Row id="clear-browser" label="Clear browser data" hint="Signs you out of sites in the built-in browser: cookies, cache and saved site data. Your normal browser is not touched.">
          {confirm ? (
            <>
              <Button tone="ghost" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
              <Button
                tone="danger"
                onClick={() => {
                  setConfirm(false)
                  void (ctl.host.clearBrowserData?.() ?? Promise.reject(new Error('no')))
                    .then(() => ctl.showToast('Cleared the browser data.'))
                    .catch(() => ctl.showToast('Could not clear the browser data.'))
                }}
              >
                Clear data
              </Button>
            </>
          ) : (
            <Button onClick={() => setConfirm(true)}>Clear…</Button>
          )}
        </Row>
      </Group>
      <ChromeControlGroup />
    </Page>
  )
}

/* ------------------------------------------------------------------ Appearance */

const TEXT_SIZES: { id: TextSize; label: string }[] = [
  { id: 'small', label: 'Small' },
  { id: 'default', label: 'Default' },
  { id: 'large', label: 'Large' }
]
const ICON14 = { size: 14, strokeWidth: 1.6 } as const
export const THEME_OPTIONS: { id: ThemeMode; label: string; icon: ReactNode }[] = [
  { id: 'dark', label: 'Dark', icon: <Moon {...ICON14} /> },
  { id: 'light', label: 'Light', icon: <Sun {...ICON14} /> },
  { id: 'system', label: 'System', icon: <Monitor {...ICON14} /> }
]
const fontOptions = (): { id: ChatFont; label: string; hint: string }[] => [
  { id: 'sans', label: 'Sans', hint: isWin() ? 'Segoe UI, like the rest of Windows' : 'SF Pro, like the rest of the Mac' },
  { id: 'serif', label: 'Serif', hint: 'New York, easier on long answers' }
]
const WIDTH_OPTIONS: { id: ContentWidth; label: string; hint: string }[] = [
  { id: 'standard', label: 'Standard', hint: 'About 800 px, best for reading' },
  { id: 'wide', label: 'Wide', hint: 'About 1040 px' },
  { id: 'full', label: 'Full', hint: 'The whole panel' }
]
const DESKTOP_WIDTH_OPTIONS: typeof WIDTH_OPTIONS = [
  { id: 'standard', label: 'Standard', hint: 'Fits the chat pane with space at the edges' },
  { id: 'wide', label: 'Wide', hint: 'More room on large windows' },
  { id: 'full', label: 'Full', hint: 'Fills the chat pane' }
]
const INTERFACE_OPTIONS = [
  { id: 'codex', label: 'Workspace', hint: 'Projects and recent chats' },
  { id: 'helm-outline', label: 'Outline', hint: 'Thin outlines around controls' },
  { id: 'standard', label: 'List', hint: 'An icon rail next to the chat list' },
  { id: 'classic', label: 'Classic', hint: 'Pages at the bottom of the sidebar' }
] satisfies { id: Look | WindowLayout; label: string; hint: string }[]
const ICON_OPTIONS: { id: FileIcons; label: string; hint: string }[] = [
  { id: 'colored', label: 'Colored', hint: 'A color per file type' },
  { id: 'plain', label: 'Plain', hint: 'Every file in gray' }
]

export function appearanceColorwayOptions(mode: ThemeMode) {
  const theme = resolveTheme(mode, !!window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  return COLORWAY_IDS.map((id) => {
    const { surface, accent } = COLORWAYS[id][theme]
    return {
      id,
      label: COLORWAYS[id].label,
      icon: (
        <span aria-hidden="true" className="flex size-[16px] overflow-hidden rounded-full border border-line3">
          <span className="w-1/2" style={{ backgroundColor: surface }} />
          <span className="w-1/2" style={{ backgroundColor: accent }} />
        </span>
      )
    }
  })
}

function AppearancePage() {
  const [s, update] = useSettings()
  const a = s.appearance
  const set = (patch: Partial<HelmSettings['appearance']>) => update((x) => ({ ...x, appearance: { ...x.appearance, ...patch } }))
  return (
    <Page title="Appearance">
      <Group title="Interface style">
        <Row id="colorway" label="Theme">
          <Select label="Theme" value={a.colorway} options={appearanceColorwayOptions(a.theme)} onChange={(v) => set({ colorway: v })} width={180} />
        </Row>
        <Row id="theme" label="Theme mode" hint="Light or dark mode for Tinihero.">
          <Select label="Theme mode" value={a.theme} options={THEME_OPTIONS} onChange={(v) => set({ theme: v })} width={180} />
        </Row>
        <Row id="layout" label="Layout" hint="Choose how Tinihero arranges the sidebar and chats.">
          <Select
            label="Layout"
            value={a.layout === 'classic' ? 'classic' : a.look}
            options={INTERFACE_OPTIONS}
            onChange={(v) => set(v === 'classic' ? { layout: 'classic' } : { layout: 'codex', look: v })}
            width={260}
          />
        </Row>
        <Row id="chat-font" label="Font style" hint="Sans or serif for the conversation.">
          <Select label="Font style" value={a.chatFont} options={fontOptions()} onChange={(v) => set({ chatFont: v })} width={260} />
        </Row>
        <Row id="content-width" label="Content width" hint="The most the chat column and the message box can stretch.">
          <Select label="Content width" value={a.contentWidth} options={a.layout === 'codex' ? DESKTOP_WIDTH_OPTIONS : WIDTH_OPTIONS} onChange={(v) => set({ contentWidth: v })} width={240} />
        </Row>
        <Row id="text-size" label="Chat text size" hint="The messages in a task.">
          <Select label="Chat text size" value={a.textSize} options={TEXT_SIZES} onChange={(v) => set({ textSize: v })} />
        </Row>
        <BuddyPictureRow />

      </Group>

      <Group title={'Motion'}>

        <Row id="reduce-motion" label="Reduce motion" hint="Turns off Tinihero's animations. Your Mac's own Reduce motion setting always does too.">
          <Switch label="Reduce motion" checked={a.reduceMotion} onChange={(v) => set({ reduceMotion: v })} />
        </Row>
      </Group>

      {(
        <Group title="Dynamic Island" footer="Hover over it to see your tasks; click one to jump to it in Tinihero.">
          <IslandOnRow />
          <IslandIdleRow />
        </Group>
      )}
    </Page>
  )
}

/* ------------------------------------------------------------------ Shortcuts */

export const SHORTCUTS: { group: string; rows: [string, string[]][] }[] = [
  {
    group: 'Anywhere',
    rows: [
      ['New task', ['⌘', 'N']],
      ['New task in the current project', ['⇧', '⌘', 'N']],
      ['Open a project folder', ['⌘', 'O']],
      ['Search tasks', ['⌘', 'K']],
      ['Find in this task', ['⌘', 'F']],
      ['Back / forward between tasks', ['⌘', '[  ]']],
      ['Show or hide the sidebar', ['⌘', 'B']],
      ['Task monitor on the open task', ['⌘', 'I']],
      ['Split the chat to the right', ['⌘', 'D']],
      ['Split the chat downward', ['⇧', '⌘', 'D']],
      ['Move between split chats', ['⌥', '⌘', 'Arrows']],
      ['Settings', ['⌘', ',']],
      ['Subscriptions', ['⇧', '⌘', ',']],
      ['Close the split chat, or the window with one chat (tasks keep running)', ['⌘', 'W']],
      ['Quit Tinihero', ['⌘', 'Q']]
    ]
  },
  {
    group: 'Message box',
    rows: [
      ['Send', ['Enter']],
      ['New line', ['⇧', 'Enter']],
      ['While it works: steer it in now', ['⌘', 'Enter']],
      ['Plan mode on or off', ['⇧', 'Tab']],
      ['Commands and skills', ['/']],
      ['Move in a menu', ['↑', '↓']],
      ['Fill in a command', ['Tab']],
      ['Close a menu, or leave Settings', ['Esc']],
      ['While dictating: stop', ['Enter']],
      ['While dictating: cancel', ['Esc']]
    ]
  }
]

function HoldKeyRow() {
  const [s, update] = useSettings()
  const win = isWin()
  const current = s.dictation.holdKey ?? defaultHoldKey(win)
  const [recording, setRecording] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (!recording) return
    const on = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setRecording(false)
        setProblem(null)
        return
      }
      if (['Control', 'Alt', 'Shift', 'Meta', 'Fn'].includes(e.key)) return
      const key: HoldKey = { code: e.code, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey }
      const why = holdKeyProblem(key, win)
      if (why) {
        setProblem(why)
        return
      }
      setProblem(null)
      setRecording(false)
      update((x) => ({ ...x, dictation: { ...x.dictation, holdKey: key } }))
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [recording, update, win])
  return (
    <Row id="dictation-hold-key" label="Hold to dictate" hint={problem ?? (recording ? 'Press the combination to hold. Esc cancels.' : undefined)}>
      <span className="flex items-center gap-[8px]">
        <span className="flex items-center gap-[4px]" data-dictation-key>
          {holdKeyCaps(current, win).map((k) => (
            <Kbd key={k}>{k}</Kbd>
          ))}
        </span>
        <Button tone={recording ? 'primary' : undefined} onClick={() => setRecording((r) => !r)} data-dictation-change-key>
          {recording ? 'Press keys' : 'Change'}
        </Button>
      </span>
    </Row>
  )
}

function ShortcutsPage() {
  const { state } = useController()
  const codex = state.settings.appearance.layout === 'codex'
  return (
    <Page title="Keyboard shortcuts">
      {DOTS_ENABLED && codex && (
        <Group title="Home modes">
          <Row label="Open Code"><Kbd>{shortcut('⌘1')}</Kbd></Row>
          <Row label={`Open ${DOT_NAME.Dots}`}><Kbd>{shortcut('⌘2')}</Kbd></Row>
        </Group>
      )}
      <Group title="Dictation" footer="Hold the keys to talk and let go to stop. It works while the message box is yours, and never starts on a bare modifier like Left Control (Sepot's key).">
        <HoldKeyRow />
      </Group>
      {SHORTCUTS.map((g) => (
        <Group key={g.group} title={g.group}>
          {g.rows.map(([macLabel, keys]) => {
            // Windows: the close button quits (it only minimises while a task runs).
            const label = isWin() && keys[1] === 'W' ? 'Close Tinihero (minimises while a task runs)' : macLabel
            return (
              <Row key={label} label={label}>
                <span className="flex items-center gap-[4px]">
                  {keyCaps(keys).map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </span>
              </Row>
            )
          })}
        </Group>
      ))}
    </Page>
  )
}

/* ------------------------------------------------------------------ About */

function AboutPage() {
  const ctl = useController()
  const [info] = useSystemInfo(true)
  const folder = (label: string, path: string | null | undefined, hint?: string): ReactNode =>
    path ? (
      <Row key={label} label={label} hint={<PathText>{path}</PathText>}>
        <Button onClick={() => void ctl.host.reveal?.(path).catch(() => ctl.showToast(hint ?? 'Not there yet.'))}>Show in {fileManager()}</Button>
      </Row>
    ) : null
  return (
    <Page title="About">
      <Group>

        <div className="flex items-center gap-[14px] py-[16px]" data-setting="about-version">
          <div className="flex h-[44px] w-[44px] items-center justify-center rounded-[11px] border border-line3 bg-app text-fg" data-about-logo>
            <AppMark size={32} />
          </div>
          <div>
            <div className="text-[15px] font-semibold text-fg">{EDITION.name} {info?.appVersion ?? ''}</div>
            <div className="text-[12.5px] text-fg3">{'Your own coding helper, on the AI you choose.'}</div>

          </div>
        </div>
        {<Row label="Claude Code" hint={!info || info.claudeVersion === undefined ? '…' : (info.claudeVersion ?? 'Not found')} />}

      </Group>
      <div data-setting="about-folders" className="-mb-[34px]" />
      <Group title="Folders">
        {folder(`${EDITION.name} folder`, info?.helmHome)}
        {folder('Instructions', info?.instructionsFile)}
        {folder('Your commands', info?.commandsDir)}
        {folder('Your skills', info?.skillsDir)}
        {folder('Tasks without a folder', info?.chatsDir, 'Made with the first task without a folder.')}
        {folder(`${EDITION.name}’s own data`, info?.userData)}

      </Group>
    </Page>
  )
}
