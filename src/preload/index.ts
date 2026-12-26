/**
 * Preload: the only bridge between the renderer and the main process.
 * Exposes `window.helm` (type HelmApi in src/shared/ipc.ts). Integration-owned.
 */
import { VOICE, type VoiceLevels, type VoiceStatus } from '@shared/live-voice'
import { CHROME_IPC } from '@shared/chrome'
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { EngineEvent } from '@shared/engine'
import { IPC, type HelmApi, type UpdateState } from '@shared/ipc'
import { AUTOMATIONS_IPC as AU } from '@shared/automations'
import { AUTO_UPDATES_ENABLED, DOTS_COMPUTER_ENABLED, DOTS_ENABLED } from '@shared/edition'
import { DOTS_IPC as DT } from '@shared/dots'
import { DOTS_REMOTE_IPC as DR } from '@shared/dots-link'
import { HERO_COMPUTER_IPC as HC } from '@shared/hero-computer'
import { TOGETHER_IPC as TG, TOGETHER_PUSH as TGP } from '@shared/together'
import { FRIEND_CHATS_IPC as FC } from '@shared/together-chats'
import { PHONE_IPC as PH } from '@shared/phone-link'
import { COMPUTER_IPC as CU, type ComputerSetupState } from '@shared/computer'
import { CONNECTORS_IPC as CN } from '@shared/connectors'
import { SKILL_MARKET_IPC as SM } from '@shared/skill-market'
import { DOCK_IPC, type DockAction, type DockHostApi } from '@shared/dock-float'
import { DICTATION_IPC as DICT, type DictationEvent, type ModelKind, type SpeechModelStatus } from '@shared/dictation'
import { createBrowserPreloadApi } from '../main/browser/preload-api'
import { createSitesPreloadApi } from '../main/sites/preload-api'
import { createCopiesPreloadApi } from '../main/copies/preload-api'
import { createTerminalPreloadApi } from '../main/terminal/preload-api'
import { createKnowledgePreloadApi } from '../main/knowledge/preload-api'
import { wikiPreloadApi } from './wiki'
import { ISLAND_IPC, type IslandAction } from '@shared/island'
import { PICTURES_IPC } from '@shared/pictures'

const api: HelmApi = {
  vault: req => ipcRenderer.invoke(IPC.vault, req),
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo),
    shotReady: () => ipcRenderer.send(IPC.shotReady),
    setPaneCount: (count) => ipcRenderer.send(IPC.splitPaneCount, count),
    onClosePane: (listener) => {
      const on = () => listener()
      ipcRenderer.on(IPC.splitClosePane, on)
      return () => ipcRenderer.removeListener(IPC.splitClosePane, on)
    },
    setTitleBar: (colors) => ipcRenderer.invoke(IPC.appTitleBar, colors)
  },
  engines: {
    health: (brain) => ipcRenderer.invoke(IPC.engineHealth, brain)
  },
  web: {
    favicon: (host) => ipcRenderer.invoke(IPC.webFavicon, host)
  },
  chat: {
    start: (req) => ipcRenderer.invoke(IPC.chatStart, req),
    warm: (req) => ipcRenderer.invoke(IPC.chatWarm, req),
    send: (req) => ipcRenderer.invoke(IPC.chatSend, req),
    title: (req) => ipcRenderer.invoke(IPC.chatTitle, req),
    steer: (req) => ipcRenderer.invoke(IPC.chatSteer, req),
    respond: (req) => ipcRenderer.invoke(IPC.chatRespond, req),
    compact: (chatId) => ipcRenderer.invoke(IPC.chatCompact, chatId),
    cancel: (chatId) => ipcRenderer.invoke(IPC.chatCancel, chatId),
    dispose: (chatId) => ipcRenderer.invoke(IPC.chatDispose, chatId),
    clear: (chatId) => ipcRenderer.invoke(IPC.chatClear, chatId),
    onEvent: (listener) => {
      const handler = (_e: IpcRendererEvent, events: EngineEvent[]) => {
        for (const event of events) listener(event)
      }
      ipcRenderer.on(IPC.chatEvents, handler)
      return () => {
        ipcRenderer.removeListener(IPC.chatEvents, handler)
      }
    },
    onEvents: (listener) => {
      const handler = (_e: IpcRendererEvent, events: EngineEvent[]) => listener(events)
      ipcRenderer.on(IPC.chatEvents, handler)
      return () => {
        ipcRenderer.removeListener(IPC.chatEvents, handler)
      }
    }
  },
  state: {
    // Once, at startup, before the first paint: a sync call is what keeps the app from flashing empty.
    loadSync: () => ipcRenderer.sendSync(IPC.stateLoad) as string | null,
    save: (patch) => ipcRenderer.invoke(IPC.stateSave, patch),
    // The window is going away: the last patch must land before it does.
    saveSync: (patch) => ipcRenderer.sendSync(IPC.stateSaveSync, patch) as boolean
  },
  monitor: {
    recap: (req) => ipcRenderer.invoke(IPC.monitorRecap, req),
    processes: (chatId) => ipcRenderer.invoke(IPC.monitorProcesses, chatId),
    stopProcess: (chatId, pid) => ipcRenderer.invoke(IPC.monitorStopProcess, { chatId, pid }),
    openFile: (path) => ipcRenderer.invoke(IPC.monitorOpenFile, path)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    buddyLoad: () => ipcRenderer.invoke(IPC.buddyLoad),
    buddyChoose: () => ipcRenderer.invoke(IPC.buddyChoose),
    buddyFinish: (id, accepted) => ipcRenderer.invoke(IPC.buddyFinish, id, accepted),
    buddyRemove: () => ipcRenderer.invoke(IPC.buddyRemove),
    buddyPack: () => ipcRenderer.invoke(IPC.buddyPack),
    buddyPackRemove: () => ipcRenderer.invoke(IPC.buddyPackRemove),
    save: (settings) => ipcRenderer.invoke(IPC.settingsSave, settings),
    systemInfo: (opts) => ipcRenderer.invoke(IPC.settingsSystemInfo, opts?.versions === true),
    setGateUrl: (url) => ipcRenderer.invoke(IPC.settingsSetGateUrl, url),
    setGateToken: (token) => ipcRenderer.invoke(IPC.settingsSetGateToken, token),
    testGate: () => ipcRenderer.invoke(IPC.settingsTestGate),
    clearBrowserData: () => ipcRenderer.invoke(IPC.settingsClearBrowserData),
    reveal: (path) => ipcRenderer.invoke(IPC.revealPath, path)
  },
  brains: {
    setup: (force) => ipcRenderer.invoke(IPC.brainsSetup, force === true),
    connectApiKey: (provider, key) => ipcRenderer.invoke(IPC.brainsConnectApiKey, { provider, key }),
    foundApiKeys: () => ipcRenderer.invoke(IPC.brainsFoundApiKeys),
    connectFoundApiKey: (provider) => ipcRenderer.invoke(IPC.brainsConnectFoundApiKey, { provider }),
    removeApiKey: (provider) => ipcRenderer.invoke(IPC.brainsRemoveApiKey, provider),
    setKey: (provider, key) => ipcRenderer.invoke(IPC.brainsSetKey, { provider, key }),
    test: (provider, key, server) => ipcRenderer.invoke(IPC.brainsTest, { provider, key, server }),
    onChanged: (listener) => {
      const handler = (_e: unknown, setup: Parameters<typeof listener>[0]) => listener(setup)
      ipcRenderer.on(IPC.brainsChanged, handler)
      return () => ipcRenderer.removeListener(IPC.brainsChanged, handler)
    },
    connect: (id, again) => ipcRenderer.invoke(IPC.subsConnect, id, again),
    scan: (what) => ipcRenderer.invoke(IPC.brainsScan, what),
    use: (id, on) => ipcRenderer.invoke(IPC.brainsUse, { id, on }),
    disconnect: (id) => ipcRenderer.invoke(IPC.subsDisconnect, id),
    cancelConnect: (id) => ipcRenderer.invoke(IPC.subsCancel, id),
    loginCode: (code) => ipcRenderer.invoke(IPC.subsCode, code),
    onProgress: (listener) => {
      const handler = (_e: unknown, p: Parameters<typeof listener>[0]) => listener(p)
      ipcRenderer.on(IPC.subsProgress, handler)
      return () => ipcRenderer.removeListener(IPC.subsProgress, handler)
    }
  },
  chrome: {
    status: () => ipcRenderer.invoke(CHROME_IPC.status),
    showExtension: () => ipcRenderer.invoke(CHROME_IPC.showExtension),
    stop: () => ipcRenderer.invoke(CHROME_IPC.stop),
    resume: () => ipcRenderer.invoke(CHROME_IPC.resume),
    onStatus: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(CHROME_IPC.changed, handler)
      return () => ipcRenderer.removeListener(CHROME_IPC.changed, handler)
    }
  },
  subscriptionAccounts: {
    get: (refresh) => ipcRenderer.invoke(IPC.subsAccounts, refresh === true),
    act: (action) => ipcRenderer.invoke(IPC.subsAccountAction, action),
    onProgress: (listener) => {
      const handler = (_e: unknown, p: Parameters<typeof listener>[0]) => listener(p)
      ipcRenderer.on(IPC.subsAccountProgress, handler)
      return () => ipcRenderer.removeListener(IPC.subsAccountProgress, handler)
    }
  },
  onboarding: {
    defaults: () => ipcRenderer.invoke(IPC.onboardingDefaults),
    finish: (req) => ipcRenderer.invoke(IPC.onboardingFinish, req),
    openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url)
  },
  dialog: {
    openFolder: () => ipcRenderer.invoke(IPC.dialogOpenFolder),
    pickFiles: () => ipcRenderer.invoke(IPC.dialogPickFiles)
  },
  workspace: {
    newChatFolder: (title) => ipcRenderer.invoke(IPC.workspaceNewChatFolder, title),
    chatFolder: (dir) => ipcRenderer.invoke(IPC.workspaceChatFolder, dir),
    removeChatFolder: (dir, withFiles) => ipcRenderer.invoke(IPC.workspaceRemoveChatFolder, { dir, withFiles }),
    folderMoves: () => ipcRenderer.invoke(IPC.workspaceFolderMoves),
    info: (dir) => ipcRenderer.invoke(IPC.workspaceInfo, dir),
    openIn: (req) => ipcRenderer.invoke(IPC.workspaceOpenIn, req),
    projectIcon: (dir) => ipcRenderer.invoke(IPC.workspaceProjectIcon, dir),
    pathKind: (path) => ipcRenderer.invoke(IPC.workspacePathKind, path)
  },
  changes: {
    diff: (req) => ipcRenderer.invoke(IPC.changesDiff, req),
    undoPlan: (req) => ipcRenderer.invoke(IPC.changesUndoPlan, req),
    undo: (req) => ipcRenderer.invoke(IPC.changesUndo, req),
    drop: (req) => ipcRenderer.invoke(IPC.changesDrop, req)
  },
  commands: {
    list: () => ipcRenderer.invoke(IPC.commandsList)
  },
  profile: {
    photo: (path) => ipcRenderer.invoke(IPC.profilePhoto, path)
  },
  tokenActivity: {
    get: () => ipcRenderer.invoke(IPC.tokenActivityGet),
    onChange: (listener) => {
      const handler = (_e: unknown, activity: Parameters<typeof listener>[0]) => listener(activity)
      ipcRenderer.on(IPC.tokenActivityChanged, handler)
      return () => ipcRenderer.removeListener(IPC.tokenActivityChanged, handler)
    }
  },
  skills: {
    newCommand: (name) => ipcRenderer.invoke(IPC.skillsNewCommand, name),
    open: (path) => ipcRenderer.invoke(IPC.skillsOpen, path)
  },
  memory: {
    list: () => ipcRenderer.invoke(IPC.memory, { kind: 'list' }),
    chat: (chat) => ipcRenderer.invoke(IPC.memory, { kind: 'chat', chat }),
    act: (action) => ipcRenderer.invoke(IPC.memory, action),
    onChange: (listener) => {
      const handler = (_e: unknown, chat?: string) => listener(chat)
      ipcRenderer.on(IPC.memoryChanged, handler)
      return () => ipcRenderer.removeListener(IPC.memoryChanged, handler)
    }
  },
  instructions: {
    get: () => ipcRenderer.invoke(IPC.instructionsGet),
    save: (text) => ipcRenderer.invoke(IPC.instructionsSave, text),
    reset: () => ipcRenderer.invoke(IPC.instructionsReset)
  },
  browser: createBrowserPreloadApi(ipcRenderer),
  sites: createSitesPreloadApi(ipcRenderer),
  copies: createCopiesPreloadApi(ipcRenderer),
  terminal: createTerminalPreloadApi(ipcRenderer),
  knowledge: createKnowledgePreloadApi(ipcRenderer),
  attach: {
    save: (req) => ipcRenderer.invoke(IPC.attachSave, req),
    thumbnail: (path, box) => ipcRenderer.invoke(IPC.attachThumb, path, box),
    pathForFile: (file) => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    }
  },
  notify: {
    show: (req) => ipcRenderer.invoke(IPC.notifyShow, req),
    setBadge: (count, image) => ipcRenderer.invoke(IPC.appBadge, count, image),
    onClicked: (listener) => {
      const handler = (_e: IpcRendererEvent, chatId: string) => listener(chatId)
      ipcRenderer.on(IPC.notifyClicked, handler)
      return () => {
        ipcRenderer.removeListener(IPC.notifyClicked, handler)
      }
    }
  },
  files: {
    reveal: (path) => ipcRenderer.invoke(IPC.fileReveal, path),
    openArtifact: (file) => ipcRenderer.invoke(IPC.artifactOpen, file),
    revealArtifact: (file) => ipcRenderer.invoke(IPC.artifactReveal, file),
    previewArtifact: (file) => ipcRenderer.invoke(IPC.artifactPreview, file)
  },
  clipboard: {
    writeText: (text) => ipcRenderer.invoke(IPC.clipboardWrite, text)
  },
  pictures: {
    load: (path) => ipcRenderer.invoke(PICTURES_IPC.load, path),
    copy: (ref) => ipcRenderer.invoke(PICTURES_IPC.copy, ref),
    save: (ref) => ipcRenderer.invoke(PICTURES_IPC.save, ref)
  },
  plans: {
    save: (req) => ipcRenderer.invoke(IPC.plansSave, req)
  },
  wiki: wikiPreloadApi(),
  friendChats: {
    links: () => ipcRenderer.invoke(FC.links),
    friends: () => ipcRenderer.invoke(FC.friends),
    send: (req) => ipcRenderer.invoke(FC.send, req),
    onEvent: (listener) => {
      const handler = (_e: IpcRendererEvent, ev: Parameters<typeof listener>[0]) => listener(ev)
      ipcRenderer.on(FC.event, handler)
      return () => ipcRenderer.removeListener(FC.event, handler)
    }
  },
  phone: {
    status: () => ipcRenderer.invoke(PH.status),
    pair: () => ipcRenderer.invoke(PH.pair),
    cancelPair: () => ipcRenderer.invoke(PH.cancelPair),
    remove: (device) => ipcRenderer.invoke(PH.remove, device),
    send: (req) => ipcRenderer.invoke(PH.send, req),
    folders: (path) => ipcRenderer.invoke(PH.folders, path),
    resolveFolder: (path) => ipcRenderer.invoke(PH.resolveFolder, path),
    newFolder: (name) => ipcRenderer.invoke(PH.newFolder, name),
    onStatus: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(PH.statusChanged, handler)
      return () => ipcRenderer.removeListener(PH.statusChanged, handler)
    },
    onMessage: (listener) => {
      const handler = (_e: IpcRendererEvent, ev: Parameters<typeof listener>[0]) => listener(ev)
      ipcRenderer.on(PH.message, handler)
      return () => ipcRenderer.removeListener(PH.message, handler)
    },
    onPaired: (listener) => {
      const handler = (_e: IpcRendererEvent, ev: Parameters<typeof listener>[0]) => listener(ev)
      ipcRenderer.on(PH.paired, handler)
      return () => ipcRenderer.removeListener(PH.paired, handler)
    },
    images: (refs) => ipcRenderer.invoke(PH.images, refs),
    previewUrl: (req) => ipcRenderer.invoke(PH.previewUrl, req)
  },
  together: {
    list: () => ipcRenderer.invoke(TG.list),
    share: (req) => ipcRenderer.invoke(TG.share, req),
    join: (req) => ipcRenderer.invoke(TG.join, req),
    leave: (req) => ipcRenderer.invoke(TG.leave, req),
    syncNow: (req) => ipcRenderer.invoke(TG.syncNow, req),
    resolve: (req) => ipcRenderer.invoke(TG.resolve, req),
    takePendingJoin: () => ipcRenderer.invoke(TGP.takePendingJoin),
    channelStatus: () => ipcRenderer.invoke(TGP.channelStatus),
    readiness: (req) => ipcRenderer.invoke(TGP.readiness, req),
    signInNeeded: (req) => ipcRenderer.invoke(TGP.signInNeeded, req),
    meId: () => ipcRenderer.invoke(TGP.meId),
    githubStatus: () => ipcRenderer.invoke(TGP.githubStatus),
    publishGithub: (req) => ipcRenderer.invoke(TGP.publishGithub, req),
    renewCode: (req) => ipcRenderer.invoke(TGP.renewCode, req),
    cancelJoin: () => ipcRenderer.invoke(TGP.cancelJoin),
    decideHeld: (req) => ipcRenderer.invoke(TGP.decideHeld, req),
    onJoinStep: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(TGP.joinStep, handler)
      return () => ipcRenderer.removeListener(TGP.joinStep, handler)
    },
    onPulled: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(TGP.pulled, handler)
      return () => ipcRenderer.removeListener(TGP.pulled, handler)
    },
    onLockWait: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(TGP.lockWait, handler)
      return () => ipcRenderer.removeListener(TGP.lockWait, handler)
    },
    onPublishStep: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(TGP.publishStep, handler)
      return () => ipcRenderer.removeListener(TGP.publishStep, handler)
    },
    onChannelChanged: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(TGP.channelChanged, handler)
      return () => ipcRenderer.removeListener(TGP.channelChanged, handler)
    },
    onChanged: (listener) => {
      const handler = (_e: IpcRendererEvent, p: Parameters<typeof listener>[0]) => listener(p)
      ipcRenderer.on(TG.changed, handler)
      return () => ipcRenderer.removeListener(TG.changed, handler)
    },
    onOpenJoin: (listener) => {
      const handler = (_e: IpcRendererEvent, p: Parameters<typeof listener>[0]) => listener(p)
      ipcRenderer.on(TGP.openJoin, handler)
      return () => ipcRenderer.removeListener(TGP.openJoin, handler)
    },
    onStartChat: (listener) => {
      const handler = (_e: IpcRendererEvent, p: Parameters<typeof listener>[0]) => listener(p)
      ipcRenderer.on(TGP.startChat, handler)
      return () => ipcRenderer.removeListener(TGP.startChat, handler)
    }
  },
  liveVoice: {
    bubble: (chatId, id) => ipcRenderer.send(VOICE.bubble, chatId, id),
    warm: () => ipcRenderer.send(VOICE.warm),
    stop: () => ipcRenderer.invoke(VOICE.stop),
    end: () => ipcRenderer.invoke(VOICE.end),
    mute: muted => ipcRenderer.invoke(VOICE.mute, muted),
    status: () => ipcRenderer.invoke(VOICE.status),
    toggle: (request, pressedAt) => ipcRenderer.invoke(VOICE.toggle, request, pressedAt),
    failed: (chatId, id, removed) => ipcRenderer.invoke(VOICE.failed, chatId, id, removed),
    context: owner => ipcRenderer.invoke(VOICE.context, owner),
    typed: (chatId, text) => ipcRenderer.invoke(VOICE.typed, chatId, text),
    onStatus: (fn) => {
      const handler = (_: IpcRendererEvent, s: VoiceStatus | null) => fn(s)
      ipcRenderer.on(VOICE.changed, handler)
      return () => ipcRenderer.removeListener(VOICE.changed, handler)
    },
    onLevel: (fn) => {
      const handler = (_: IpcRendererEvent, v: VoiceLevels) => fn(v)
      ipcRenderer.on(VOICE.level, handler)
      return () => ipcRenderer.removeListener(VOICE.level, handler)
    }
  },
  dictation: {
    status: (fresh) => ipcRenderer.invoke(DICT.status, fresh),
    request: (what) => ipcRenderer.invoke(DICT.request, what),
    openPrivacy: (what) => ipcRenderer.invoke(DICT.openPrivacy, what),
    warm: (language) => ipcRenderer.invoke(DICT.warm, language),
    start: (s) => ipcRenderer.invoke(DICT.start, s),
    stop: (id) => ipcRenderer.invoke(DICT.stop, id),
    cancel: (id) => ipcRenderer.invoke(DICT.cancel, id),
    smart: (text, hints) => ipcRenderer.invoke(DICT.smart, text, hints),
    downloadModel: (kind) => ipcRenderer.invoke(DICT.modelDownload, kind),
    cancelModel: (kind) => ipcRenderer.invoke(DICT.modelCancel, kind),
    removeModel: (kind) => ipcRenderer.invoke(DICT.modelRemove, kind),
    onModel: (listener) => {
      const handler = (_e: IpcRendererEvent, m: { kind: ModelKind; status: SpeechModelStatus }) => listener(m.kind, m.status)
      ipcRenderer.on(DICT.model, handler)
      return () => {
        ipcRenderer.removeListener(DICT.model, handler)
      }
    },
    onEvent: (listener) => {
      const handler = (_e: IpcRendererEvent, e: DictationEvent) => listener(e)
      ipcRenderer.on(DICT.event, handler)
      return () => {
        ipcRenderer.removeListener(DICT.event, handler)
      }
    }
  },
  computer: {
    status: () => ipcRenderer.invoke(CU.status),
    test: () => ipcRenderer.invoke(CU.test),
    request: (what) => ipcRenderer.invoke(CU.request, what),
    shotImage: (id) => ipcRenderer.invoke(CU.shotImage, id),
    stop: () => ipcRenderer.invoke(CU.stop),
    restartChrome: token => ipcRenderer.invoke(CU.restartChrome, token),
    setup: () => ipcRenderer.invoke(CU.setup),
    setupCancel: () => ipcRenderer.invoke(CU.setupCancel),
    retry: () => ipcRenderer.invoke(CU.retry),
    onChanged: (listener) => {
      const handler = () => listener()
      ipcRenderer.on(CU.changed, handler)
      return () => {
        ipcRenderer.removeListener(CU.changed, handler)
      }
    },
    onSetup: (listener) => {
      const handler = (_e: IpcRendererEvent, s: ComputerSetupState) => listener(s)
      ipcRenderer.on(CU.setupState, handler)
      return () => {
        ipcRenderer.removeListener(CU.setupState, handler)
      }
    }
  },
  skillMarket: {
    catalog: (opts) => ipcRenderer.invoke(SM.catalog, opts ?? {}),
    installed: () => ipcRenderer.invoke(SM.installed),
    install: (req) => ipcRenderer.invoke(SM.install, req),
    remove: (name) => ipcRenderer.invoke(SM.remove, name),
    setMode: (req) => ipcRenderer.invoke(SM.setMode, req),
    update: (name) => ipcRenderer.invoke(SM.update, name),
    check: () => ipcRenderer.invoke(SM.check),
    avatar: (owner) => ipcRenderer.invoke(SM.avatar, owner),
    lookup: (link) => ipcRenderer.invoke(SM.lookup, link),
    installFolder: (req) => ipcRenderer.invoke(SM.installFolder, req),
    onChanged: (listener) => {
      const handler = () => listener()
      ipcRenderer.on(SM.changed, handler)
      return () => {
        ipcRenderer.removeListener(SM.changed, handler)
      }
    }
  },
  connectors: {
    list: (dir) => ipcRenderer.invoke(CN.list, dir ?? null),
    check: (ref) => ipcRenderer.invoke(CN.check, ref),
    chatState: (chatId) => ipcRenderer.invoke(CN.chatState, chatId),
    restartChat: (chatId) => ipcRenderer.invoke(CN.restartChat, chatId),
    market: () => ipcRenderer.invoke(CN.market),
    refreshRegistry: () => ipcRenderer.invoke(CN.refreshRegistry),
    install: (req) => ipcRenderer.invoke(CN.install, req),
    signIn: (name) => ipcRenderer.invoke(CN.signIn, name),
    cancelSignIn: (name) => ipcRenderer.invoke(CN.cancelSignIn, name),
    setKeys: (name, values) => ipcRenderer.invoke(CN.setKeys, name, values),
    remove: (name) => ipcRenderer.invoke(CN.remove, name),
    addCustom: (servers) => ipcRenderer.invoke(CN.addCustom, servers),
    parseJson: (text) => ipcRenderer.invoke(CN.parseJson, text),
    icon: (id) => ipcRenderer.invoke(CN.icon, id)
  },
  automations: {
    list: () => ipcRenderer.invoke(AU.list),
    save: (input) => ipcRenderer.invoke(AU.save, input),
    remove: (id) => ipcRenderer.invoke(AU.remove, id),
    setEnabled: (id, enabled) => ipcRenderer.invoke(AU.setEnabled, { id, enabled }),
    runNow: (id) => ipcRenderer.invoke(AU.runNow, id),
    stopRun: (runId) => ipcRenderer.invoke(AU.stopRun, runId),
    repair: () => ipcRenderer.invoke(AU.repair),
    setWake: (enabled) => ipcRenderer.invoke(AU.setWake, enabled),
    hello: (known) => ipcRenderer.send(AU.hello, known),
    dismiss: (runId) => ipcRenderer.invoke(AU.dismiss, runId),
    onChanged: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(AU.changed, handler)
      return () => ipcRenderer.removeListener(AU.changed, handler)
    },
    onAdopt: (listener) => {
      const handler = (_e: IpcRendererEvent, a: Parameters<typeof listener>[0]) => listener(a)
      ipcRenderer.on(AU.adopt, handler)
      return () => ipcRenderer.removeListener(AU.adopt, handler)
    }
  },
  dots: DOTS_ENABLED ? {
    list: () => ipcRenderer.invoke(DT.list),
    create: (input) => ipcRenderer.invoke(DT.create, input),
    update: (input) => ipcRenderer.invoke(DT.update, input),
    remove: (id) => ipcRenderer.invoke(DT.remove, id),
    apply: (input) => ipcRenderer.invoke(DT.apply, input),
    setWatch: (dotId, watchId, change) => ipcRenderer.invoke(DT.setWatch, { dotId, watchId, change }),
    removeWatch: (dotId, watchId) => ipcRenderer.invoke(DT.removeWatch, { dotId, watchId }),
    notes: (dotId) => ipcRenderer.invoke(DT.notes, dotId),
    saveNote: (dotId, file, text) => ipcRenderer.invoke(DT.saveNote, { dotId, file, text }),
    groupSay: (groupId, text) => ipcRenderer.invoke(DT.groupSay, { groupId, text }),
    groupAction: (groupId, action) => ipcRenderer.invoke(DT.groupAction, { groupId, action }),
    groupEdit: (input) => ipcRenderer.invoke(DT.groupEdit, input),
    hello: () => ipcRenderer.send(DT.hello),
    onChanged: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(DT.changed, handler)
      return () => ipcRenderer.removeListener(DT.changed, handler)
    },
    onTurn: (listener) => {
      const handler = (_e: IpcRendererEvent, t: Parameters<typeof listener>[0]) => listener(t)
      ipcRenderer.on(DT.turn, handler)
      return () => ipcRenderer.removeListener(DT.turn, handler)
    }
  } : undefined,
  heroComputer: DOTS_COMPUTER_ENABLED ? {
    state: () => ipcRenderer.invoke(HC.state),
    act: (action) => ipcRenderer.invoke(HC.act, action),
    onChange: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(HC.changed, handler)
      return () => ipcRenderer.removeListener(HC.changed, handler)
    }
  } : undefined,
  dotsRemote: DOTS_COMPUTER_ENABLED ? {
    status: () => ipcRenderer.invoke(DR.status),
    pair: (req) => ipcRenderer.invoke(DR.pair, req),
    requestPair: () => ipcRenderer.invoke(DR.requestPair),
    pairTarget: () => ipcRenderer.invoke(DR.pairTarget),
    pendingPairs: () => ipcRenderer.invoke(DR.pendingPairs),
    approvePair: (id) => ipcRenderer.invoke(DR.approvePair, id),
    setHome: (home) => ipcRenderer.invoke(DR.setHome, home),
    move: (chats) => ipcRenderer.invoke(DR.move, chats),
    call: (method, args) => ipcRenderer.invoke(DR.call, { method, args }),
    localCount: () => ipcRenderer.invoke(DR.localCount),
    forget: () => ipcRenderer.invoke(DR.forget),
    onStatus: (listener) => {
      const handler = (_e: IpcRendererEvent, s: Parameters<typeof listener>[0]) => listener(s)
      ipcRenderer.on(DR.statusChanged, handler)
      return () => ipcRenderer.removeListener(DR.statusChanged, handler)
    },
    screenOpen: (req) => ipcRenderer.invoke(DR.screenOpen, req),
    screenInput: (m) => ipcRenderer.send(DR.screenInput, m),
    screenClose: () => ipcRenderer.send(DR.screenClose),
    onScreenInfo: (listener) => {
      const handler = (_e: IpcRendererEvent, m: Parameters<typeof listener>[0]) => listener(m)
      ipcRenderer.on(DR.screenInfo, handler)
      return () => ipcRenderer.removeListener(DR.screenInfo, handler)
    },
    onScreenFrame: (listener) => {
      const handler = (_e: IpcRendererEvent, f: Uint8Array) => listener(f)
      ipcRenderer.on(DR.screenFrame, handler)
      return () => ipcRenderer.removeListener(DR.screenFrame, handler)
    },
    computers: () => ipcRenderer.invoke(DR.computers),
    thumbsOpen: (dots) => ipcRenderer.invoke(DR.thumbsOpen, dots),
    thumbsClose: () => ipcRenderer.send(DR.thumbsClose),
    onThumb: (listener) => {
      const handler = (_e: IpcRendererEvent, t: Parameters<typeof listener>[0]) => listener(t)
      ipcRenderer.on(DR.thumb, handler)
      return () => ipcRenderer.removeListener(DR.thumb, handler)
    },
    onChat: (listener) => {
      const handler = (_e: IpcRendererEvent, c: Parameters<typeof listener>[0]) => listener(c)
      ipcRenderer.on(DR.chat, handler)
      return () => ipcRenderer.removeListener(DR.chat, handler)
    }
  } : undefined,
  island: {
    publish: (snapshot) => ipcRenderer.send(ISLAND_IPC.publish, snapshot),
    onResend: (listener) => {
      const handler = () => listener()
      ipcRenderer.on(ISLAND_IPC.resend, handler)
      return () => ipcRenderer.removeListener(ISLAND_IPC.resend, handler)
    },
    onAction: (listener) => {
      const handler = (_e: IpcRendererEvent, a: IslandAction) => listener(a)
      ipcRenderer.on(ISLAND_IPC.action, handler)
      return () => ipcRenderer.removeListener(ISLAND_IPC.action, handler)
    }
  },
  update: AUTO_UPDATES_ENABLED ? {
    get: () => ipcRenderer.invoke(IPC.updateGet),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    openDownload: () => ipcRenderer.invoke(IPC.updateOpenDownload),
    revealLog: () => ipcRenderer.invoke(IPC.updateRevealLog),
    onState: (listener) => {
      const handler = (_e: IpcRendererEvent, state: UpdateState) => listener(state)
      ipcRenderer.on(IPC.updateState, handler)
      return () => {
        ipcRenderer.removeListener(IPC.updateState, handler)
      }
    }
  } : undefined
}

contextBridge.exposeInMainWorld('helm', api)

// The floating dock (src/main/dock-window.ts): the app window publishes what it shows and runs its clicks.
const dockHost: DockHostApi = {
  publish: (view) => ipcRenderer.send(DOCK_IPC.publish, view),
  onMode: (listener) => {
    const h = (_e: IpcRendererEvent, floating: boolean) => listener(floating)
    ipcRenderer.on(DOCK_IPC.mode, h)
    return () => ipcRenderer.removeListener(DOCK_IPC.mode, h)
  },
  onRun: (listener) => {
    const h = (_e: IpcRendererEvent, a: DockAction & { windowY: number }) => listener(a)
    ipcRenderer.on(DOCK_IPC.run, h)
    return () => ipcRenderer.removeListener(DOCK_IPC.run, h)
  }
}
contextBridge.exposeInMainWorld('helmDock', dockHost)
