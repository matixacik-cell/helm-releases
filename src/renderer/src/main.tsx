import { StrictMode, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { preloadFeaturePages } from './features/registry'
import { App } from './App'
import { ipcBackend } from './lib/backend'
import { lastPick, loadState } from './state/store'
import { ControllerProvider, useController, type HostBridge } from './state/controller'
import { buildScenario, type Scenario } from './scenarios'
import { Globe } from 'lucide-react'
import { BrowserPanel } from '../features/browser'
import { PanelEmpty } from './components/panels/PanelEmpty'
import { addAnnotation } from './state/composer-extras'
import './styles.css'
import { isWin, setPlatform } from './lib/platform'
import { loadBuddyPacks } from './components/buddy/Buddy'
import { drawBadge, syncTitleBar } from './lib/window-chrome'
import { AutomationsBridge } from './features/automations/bridge'
import { DOTS_ENABLED } from '@shared/edition'
import { DotsBridge } from './features/dots/bridge'
import { TogetherBridge, TogetherSheets } from './components/together/TogetherBridge'
import { FriendChatsBridge } from './features/friend-chat/Bridge'
import { PhoneBridge } from './features/phone/Bridge'
import { IslandBridge } from './features/island/bridge'
import { setDotsPreview } from './features/dots/store'

/** Native things the main process does for the UI: dialogs, folders, save points, the browser. */
function hostBridge(withBrowser: boolean): HostBridge {
  const helm = window.helm
  return {
    openProjectFolder: () => helm.dialog.openFolder(),
    pickFiles: () => helm.dialog.pickFiles(),
    newChatFolder: (title) => helm.workspace.newChatFolder(title),
    workspaceInfo: (dir) => helm.workspace.info(dir),
    openIn: (dir, app) => helm.workspace.openIn({ dir, app }),
    turnDiff: (dir, chatId, turnId) => helm.changes.diff({ dir, chatId, turnId }),
    undoPlan: (dir, chatId, turnId) => helm.changes.undoPlan({ dir, chatId, turnId }),
    undo: (dir, chatId, turnId) => helm.changes.undo({ dir, chatId, turnId }),
    dropSavePoints: (dir, chatId) => helm.changes.drop({ dir, chatId }),
    listCommands: () => helm.commands.list(),
    newCommand: (name) => helm.skills.newCommand(name),
    openSkillFile: (path) => helm.skills.open(path),
    avatarFromFile: (path) => helm.profile.photo(path),
    tokenActivity: helm.tokenActivity,
    subscriptionAccounts: helm.subscriptionAccounts,
    chrome: helm.chrome,
    getInstructions: () => helm.instructions.get(),
    saveInstructions: (text) => helm.instructions.save(text),
    resetInstructions: () => helm.instructions.reset(),
    saveSettings: (s) => helm.settings.save(s),
    systemInfo: (opts) => helm.settings.systemInfo(opts),
    setGateUrl: (url) => helm.settings.setGateUrl(url),
    setGateToken: (token) => helm.settings.setGateToken(token),
    testGate: () => helm.settings.testGate(),
    clearBrowserData: () => helm.settings.clearBrowserData(),
    reveal: (path) => helm.settings.reveal(path),
    projectIcon: (dir) => helm.workspace.projectIcon(dir),
    pathKind: (path) => helm.workspace.pathKind(path),
    saveAttachment: (name, data) => helm.attach.save({ name, data }),
    thumbnail: (path) => helm.attach.thumbnail(path),
    pathForFile: (file) => helm.attach.pathForFile(file),
    notify: (req) => helm.notify.show(req),
    // Windows has no Dock: the taskbar button gets a small drawn badge (overlay icon).
    setBadge: (count) => helm.notify.setBadge(count, isWin() && count > 0 ? drawBadge(count) : undefined),
    onNotificationClick: (listener) => helm.notify.onClicked(listener),
    setPaneCount: (count) => helm.app.setPaneCount(count),
    onClosePane: (listener) => helm.app.onClosePane(listener),
    revealFile: (path) => helm.files.reveal(path),
    artifacts: helm.files,
    copyText: (text) => helm.clipboard.writeText(text),
    loadPicture: (path) => helm.pictures.load(path),
    copyPicture: (ref) => helm.pictures.copy(ref),
    savePicture: (ref) => helm.pictures.save(ref),
    savePlan: (dir, title, text) => helm.plans.save({ dir, title, text }),
    brainSetup: (force) => helm.brains.setup(force),
    connectApiKey: (provider, key) => helm.brains.connectApiKey(provider, key),
    foundApiKeys: () => helm.brains.foundApiKeys(),
    connectFoundApiKey: (provider) => helm.brains.connectFoundApiKey(provider),
    removeApiKey: (provider) => helm.brains.removeApiKey(provider),
    setBrainKey: (provider, key) => helm.brains.setKey(provider, key),
    testBrain: (provider, key, server) => helm.brains.test(provider, key, server),
    onBrainsChanged: (listener) => helm.brains.onChanged(listener),
    connectSubscription: (id, again) => helm.brains.connect(id, again),
    scanAi: (what) => helm.brains.scan(what),
    useAi: (id, on) => helm.brains.use(id, on),
    disconnectSubscription: (id) => helm.brains.disconnect(id),
    cancelSubscription: (id) => helm.brains.cancelConnect(id),
    sendLoginCode: (code) => helm.brains.loginCode(code),
    onSubscriptionProgress: (listener) => helm.brains.onProgress(listener),
    onboardingDefaults: () => helm.onboarding.defaults(),
    finishOnboarding: (name, about) => helm.onboarding.finish({ name, about }),
    openExternal: (url) => helm.onboarding.openExternal(url),
    chatFolder: (dir) => helm.workspace.chatFolder(dir),
    removeChatFolder: (dir, withFiles) => helm.workspace.removeChatFolder(dir, withFiles),
    folderMoves: () => helm.workspace.folderMoves(),
    dismissRun: (runId) => helm.automations.dismiss(runId),
    monitor: helm.monitor,
    generateChatTitle: helm.chat.title,
    ...(withBrowser
      ? {
          openInBrowser: async (chatId: string, url: string) => {
            await helm.browser.navigate(chatId, url)
          }
        }
      : {})
  }
}

/** The Browser panel's content: the selected chat's own browser. */
function ConnectedBrowser() {
  const { selectedChat, state, ui } = useController()
  const home = state.settings.browser.homePage
  const chatId = ui.panel === 'browser' ? selectedChat?.id : undefined
  // Settings > Browser > Home page: a task's browser with no page yet opens there.
  useEffect(() => {
    if (!chatId || !home) return
    let live = true
    void window.helm.browser.state(chatId).then((s) => {
      if (live && (s.url === '' || s.url === 'about:blank')) void window.helm.browser.navigate(chatId, home).catch(() => undefined)
    })
    return () => {
      live = false
    }
  }, [chatId, home])
  if (!selectedChat) {
    return (
      <PanelEmpty
        icon={Globe}
        heading="Start a task to use the browser"
        body="Each task has its own browser page. Ask Tinihero to open your site, or type an address here once the task has started."
      />
    )
  }
  return <BrowserPanel chatId={selectedChat.id} />
}

/** When the AI starts driving the browser of the chat on screen, slide the panel open so the user can watch. */
function BrowserAutoOpen() {
  const { state, ui, setUi } = useController()
  const live = useRef({ selected: state.selectedChatId, panel: ui.panel })
  live.current = { selected: state.selectedChatId, panel: ui.panel }
  useEffect(() => {
    const wasActive = new Set<string>()
    return window.helm.browser.onState((s) => {
      const started = s.aiActive && !wasActive.has(s.chatId)
      if (s.aiActive) wasActive.add(s.chatId)
      else wasActive.delete(s.chatId)
      if (started && s.chatId === live.current.selected && live.current.panel !== 'browser') setUi({ panel: 'browser' })
    })
  }, [setUi])
  return null
}

/** Elements the user marks in the browser (Annotate) become chips in that chat's composer. */
function BrowserAnnotations() {
  useEffect(() => window.helm.browser.onAnnotation?.((a) => addAnnotation(a)), [])
  return null
}

/** Windows: keep the caption buttons (min / max / close) in Helm's colors when the theme changes. */
function TitleBarSync() {
  const { state } = useController()
  const a = state.settings.appearance
  useEffect(() => {
    // After the theme's CSS has applied (and again after its 0.24 s glide).
    const t1 = setTimeout(syncTitleBar, 30)
    const t2 = setTimeout(syncTitleBar, 320)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', syncTitleBar)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
      mq.removeEventListener('change', syncTitleBar)
    }
  }, [a.theme, a.colorway])
  return null
}

/** Drives a screenshot scenario, then tells `npm run shots` to capture. */
function ScenarioRunner({ scenario }: { scenario: Scenario }) {
  const ctl = useController()
  const latest = useRef(ctl)
  latest.current = ctl
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    void (async () => {
      try {
        await scenario.run?.(ctl, () => latest.current)
      } finally {
        // Let entrance animations finish before the capture.
        await new Promise((r) => setTimeout(r, 450))
        requestAnimationFrame(() => requestAnimationFrame(() => window.helm.app.shotReady()))
      }
    })()
  }, [ctl, scenario])
  return null
}

async function boot() {
  const info = await window.helm.app.info()
  setPlatform(info.platform)
  const scenarioName = info.scenario ?? new URLSearchParams(location.search).get('scenario')
  // Screenshot runs draw the design's fake dots; everything else has the real ones (main's). Set
  // before the scenario is built, so what it does to dots (pins, sections) lands on the fake ones.
  setDotsPreview(DOTS_ENABLED && !!scenarioName)
  // Shots: the same home headline at every hour and on every machine (Mac and Windows boards compare like for like).
  if (scenarioName) (globalThis as { __helmHeadline?: string }).__helmHeadline = 'Good morning'
  const scenario = scenarioName ? await buildScenario(scenarioName) : null
  if (!scenario) setDotsPreview(false)
  const buddy = scenario ? null : loadBuddyPacks()
  // Settings come from main (settings.json); new tasks start on what he picked last in the message box + his default access.
  const stored = scenario ? null : await window.helm.settings.get().catch(() => null)
  // Screenshot scenarios show the app itself (only the welcome ones show the first-run setup).
  const saved = scenario
    ? {
        ...scenario.initialState,
        settings: {
          ...scenario.initialState.settings,
          profile: { ...scenario.initialState.settings.profile, name: scenario.initialState.settings.profile.name || 'Alex', onboarded: !scenario.flags?.newInstall }
        }
      }
    : loadState()
  const settings = stored && lastPick(stored, saved.draft)
  if (settings && settings !== stored) void window.helm.settings.save(settings).catch(() => undefined)
  const initialState = settings
    ? { ...saved, settings, draft: { brain: settings.general.defaultBrain, access: settings.general.defaultAccess } }
    : saved
  if (initialState.settings.appearance.layout === 'codex') await preloadFeaturePages()
  await buddy
  const root = createRoot(document.getElementById('root')!)
  root.render(
    <StrictMode>
      <ControllerProvider
        backend={scenario?.backend ?? ipcBackend()}
        host={scenario ? { ...hostBridge(false), ...scenario.host } : hostBridge(!info.fakeEngine)}
        initialState={initialState}
        {...(scenario?.initialUi ? { initialUi: scenario.initialUi } : {})}
        {...(scenario?.flags ? { flags: scenario.flags } : {})}
        persist={!scenario}
      >
        <App
          appVersion={info.version}
          fakeEngine={info.fakeEngine}
          {...(info.fakeEngine ? {} : { browserPanel: <ConnectedBrowser /> })}
        />
        {isWin() && <TitleBarSync />}
        {!info.fakeEngine && <BrowserAutoOpen />}
        {!info.fakeEngine && <BrowserAnnotations />}
        {!scenario && <AutomationsBridge />}
        {!scenario && DOTS_ENABLED && <DotsBridge />}
        {!scenario && <TogetherBridge />}
        {!scenario && <FriendChatsBridge />}
        {!scenario && <PhoneBridge />}
        <TogetherSheets />
        {!scenario && <IslandBridge />}
        {scenario && <ScenarioRunner scenario={scenario} />}
      </ControllerProvider>
    </StrictMode>
  )
}

void boot()
