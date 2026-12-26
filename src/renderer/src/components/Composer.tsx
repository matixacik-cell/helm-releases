import { servedTitle } from '@shared/served-model'
import { composerMirror, useComposerHeight } from './composer/input-height'
import { ResizeHandle, textRoom, useBoxHeight } from './composer/ResizeHandle'
/**
 * The message box: autosizing text, attach buttons, access dropdown, brain
 * picker (with offline dot), and the send/stop button. Plus the strip under
 * it: "Local" on the left, the context meter on the right.
 */
import { skillSettingName, withoutShadowed } from '@shared/starter-skills'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppWindow, ArrowUp, BookOpen, Lightbulb, ChevronDown, GitBranch, Hand, Paperclip, Plug, Plus, Slash, ShieldAlert, SquarePen, Square, Target, TriangleAlert, X } from 'lucide-react'
import { explainBilling } from '../lib/key-billing'
import { billsKey, planOf } from '@shared/providers'
import { EDITION } from '@shared/edition'
import { ConnectorsMenu } from '../features/connectors/ComposerMenu'
import { goalActive, GOAL_DEFAULT_LIMIT } from '@shared/goal'
import { GoalBar, GoalPill } from '../features/goal/GoalParts'
import { ACCESS_TEXT, BRAINS, type AccessMode, type BrainId, type WorkspaceInfo } from '@shared/engine'
import { BRAIN_READY, effortOption, normalizeChoice, retiredModelNote, modelOption, effortsFor, levelsUnknown, parseEffort } from '@shared/models'
import { openSubscriptionSetting } from './settings/ProviderSettings'
import { PASTE_API_KEY } from './settings/PasteApiKey'
import { nothingConnected } from '@shared/start-model'
import { ModelPicker, ModelPickerMenu } from './ModelPicker'
import { WorkspaceModelPicker } from './WorkspaceModelPicker'
import { startSiteDraft } from '../features/sites/draft'
import { LiveBar } from './LiveBar'
import { LivePermission, LiveSwitch, useLiveVoice } from './LiveSwitch'
import { FastSwitch } from './FastSwitch'
import { CLI_BRAIN, fastTierOf } from '@shared/subscriptions'
import { BrandIcon, modelMark } from './ui/BrandIcon'
import { browserUrl, buildItems, BUILTINS, menuKey, menuRows, parseSlash, type BuiltinName, type SlashItem } from '../lib/slash'
import { choiceOf } from '../state/store'
import type { SkillRef } from '../state/controller'
import { SlashMenu } from './SlashMenu'
import { MemoryMenu } from '../features/memory/ChatParts'
import { KnowledgeChips, KnowledgeMenuItems, useChatBases } from '../features/knowledge/ChatParts'
import { WorkspaceGlyph } from './WorkspaceIcon'
import { ChatFolderMenu, FolderPicker } from './FolderPicker'
import { ContextMeter } from './ContextPopover'
import { useController } from '../state/controller'
import { useIsSetupChat } from './onboarding/draft'
import { keptKeyOut } from './onboarding/setup-chat'
import type { Chat } from '../types'
import { filesOf, firstFolder, useAttachments } from './composer/attachments'
import { AttachmentTiles } from './composer/AttachmentTiles'
import { QueueList } from './composer/QueueList'
import { IconButton } from './ui/IconButton'
import { EffortRow } from './EffortRow'
import { Menu, MenuItem, MenuLabel, MenuSeparator } from './ui/Menu'
import { Tooltip } from './ui/Tooltip'
import { cx } from './ui/cx'
import { AnnotationChips, PlanPill, useFocusRequests } from './ComposerExtras'
import { clearAnnotations, DRAFT_KEY, setPlanMode, useAnnotations, usePlanMode } from '../state/composer-extras'
import { shortcut } from '../lib/keys'
import { onComposerPrefill, takeComposerPrefill, type ComposerPrefill } from '../state/composer-prefill'
import { openJoinSheet } from './together/store'
import { useOpenExtensions } from '../features/connectors/route'
import { availableIntent, sentenceProblem, sentenceText, type AutomationSentence, type ComposerIntent } from '../lib/intent'
import { IntentChip } from './composer/IntentChip'
import { SentenceEditor } from './composer/SentenceEditor'
import { CopyChip } from '../features/copies/Chip'
import { SiteGallery } from '../features/sites/Gallery'
import { Accent } from './ui/Accent'
import { QuoteChips } from './composer/QuoteChips'
import { clearQuotes, useQuotes } from '../state/quotes'
import { QUOTE_ONLY_MESSAGE } from '../lib/quote'
import { useDictation } from '../features/dictation/useDictation'
import { DictationCard, DictationWords, MicButton } from '../features/dictation/DictationControls'
import { usePane } from '../state/pane-context'
import { registerComposerDrop } from '../state/composer-drop'
import { looksEmpty, useBoxText } from './composer/box-text'
import { ComposerHint, chatExample, homeHint } from './composer/ComposerHint'
import { RiArrowDownSLine, RiArrowUpLine, RiAttachment2, RiFolderOpenLine, RiTodoLine, RiWindowLine } from '@remixicon/react'
import { GoalGlyph, LookIcon } from './ui/LookIcon'
import { WorkspaceSkillMenu } from './composer/WorkspaceSkillMenu'
import { isTurnStart } from '../lib/rewind'
import { claimNewTaskDraft, clearDraft, draftOf, newTaskDraftKey, saveCaret, saveDraft } from '../state/composer-drafts'
import { workspaceLook } from '../lib/workspace-look'

const ACCESS = ACCESS_TEXT

/**
 * Sending from the new-chat home: where its composer was, so the new chat's composer glides down
 * from there to the bottom.
 */
let homeLaunch: { top: number; at: number } | null = null

/** The workspace home's model button asks the home composer for its model menu. */
export const HOME_MODEL_MENU_EVENT = 'helm:home-model-menu'

export function Composer(props: {
  chatId: string | null
  brain: BrainId
  access: AccessMode
  running: boolean
  placeholder: string
  /** The home box only: example asks the empty box cycles through after the placeholder (ComposerHint). */
  examples?: readonly string[]
  autoFocus?: boolean
  /** The workspace home's subtitle: its model button opens this composer's model menu under itself. */
  modelAnchor?: React.RefObject<HTMLElement | null>
}) {
  const ctl = useController()
  const openExtensions = useOpenExtensions()
  const { flags, state } = ctl
  const setupChat = useIsSetupChat(props.chatId)
  // Split view: a narrow pane folds the toolbar's chips into the "+" menu; only the focused pane takes outside requests.
  const pane = usePane()
  const compact = !!pane?.compact
  /** Settings > Appearance > Layout = Codex: its round composer, plain labels, the blue voice/send circle. */
  const codex = state.settings.appearance.layout === 'codex'
  const workspace = workspaceLook(state.settings.appearance)
  // The example the empty box shows now (the workspace look's Tab puts it in the box).
  const exampleRef = useRef<string | null>(null)
  const onExample = useCallback((example: string | null) => { exampleRef.current = example }, [])
  const focusedRef = useRef(true)
  focusedRef.current = !pane || pane.focused
  // A new task opened with a prefill (New site, Create with Helm, the Repo Wiki's Ask) has it in its
  // very FIRST render: chip, gallery and sentence paint in the same frame as the box (no empty frame, no jump).
  const [first] = useState(() => (props.chatId ? null : takeComposerPrefill()))
  // The user's half-typed message for this chat (or New Task), back in the very first render. A prefill wins.
  const paneKey = pane?.id ?? 'solo'
  const [draftKey] = useState(() => props.chatId ?? newTaskDraftKey(paneKey))
  const [saved] = useState(() => (first ? null : draftOf(draftKey)))
  useLayoutEffect(() => (props.chatId ? undefined : claimNewTaskDraft(paneKey)), [props.chatId, paneKey])
  const [text, setText] = useBoxText(first?.text ?? flags.composerText ?? saved?.text ?? '')
  const attach = useAttachments(ctl.host, ctl.showToast, saved?.files)
  const files = attach.items
  const [skills, setSkills] = useState<SkillRef[]>(saved?.skills ?? [])
  const [dragging, setDragging] = useState(0)
  const [menu, setMenu] = useState<'plus' | 'access' | 'brain' | null>(
    flags.openMenu === 'brain' || flags.openMenu === 'access' || flags.openMenu === 'plus' ? flags.openMenu : null
  )
  const ta = useRef<HTMLTextAreaElement | null>(null)
  const plusRef = useRef<HTMLButtonElement | null>(null)
  const accessRef = useRef<HTMLButtonElement | null>(null)
  const brainRef = useRef<HTMLButtonElement | null>(null)
  const [menuFromHome, setMenuFromHome] = useState(false)
  // A new chat with nothing connected names no model: its button goes where one is connected. That is the menu itself,
  // which lists every maker with "Connect"; the logo picker of the other looks has no such rows, so there it is Settings.
  const noModel = !props.chatId && nothingConnected(ctl.brains, state.settings.general.startModel, props.brain)
  const connectModel = () => {
    if (workspace) {
      ctl.refreshHealth()
      return setMenu((m) => (m === 'brain' ? null : 'brain'))
    }
    setMenu(null)
    openSubscriptionSetting(ctl, PASTE_API_KEY)
  }
  const modelAnchor = props.modelAnchor
  useEffect(() => {
    if (!modelAnchor) return
    const on = () => {
      if (noModel && !workspace) return connectModel()
      setMenuFromHome(true)
      setMenu((m) => (m === 'brain' ? null : 'brain'))
    }
    window.addEventListener(HOME_MODEL_MENU_EVENT, on)
    return () => window.removeEventListener(HOME_MODEL_MENU_EVENT, on)
  }, [modelAnchor, noModel, workspace])
  useEffect(() => { if (menu !== 'brain') setMenuFromHome(false) }, [menu])
  /** Codex: the "+" menu opens as wide as the box, right above it. */
  const cardRef = useRef<HTMLDivElement | null>(null)
  // The chat this composer belongs to was just sent from the home's middle box: glide down from there.
  useLayoutEffect(() => {
    const el = cardRef.current
    const launch = homeLaunch
    if (!el || !props.chatId || !launch || performance.now() - launch.at > 1500) return
    homeLaunch = null
    const dy = launch.top - el.getBoundingClientRect().top
    const reduced = document.documentElement.dataset.motion === 'reduce' || matchMedia('(prefers-reduced-motion: reduce)').matches
    if (Math.abs(dy) > 8 && !reduced) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 340, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' })
  }, [])
  const extrasKey = props.chatId ?? DRAFT_KEY
  const planOn = usePlanMode(extrasKey)
  const annotations = useAnnotations(extrasKey)
  const quotes = useQuotes(extrasKey)
  // "Revise" on a Plan card, "Ask" on selected chat text: focus with the caret at the end, ready to type.
  useFocusRequests(() => {
    const el = ta.current
    if (!el || !focusedRef.current) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, !!props.chatId)
  /** The intent chip (Sites / Automation), the automation sentence and the Sites gallery: new tasks only. */
  const [intent, setIntent] = useState<ComposerIntent | null>(availableIntent(first?.intent ?? saved?.intent))
  const [sentence, setSentence] = useState<AutomationSentence | null>(first?.intent === 'automation' ? (first.sentence ?? null) : (saved?.sentence ?? null))
  const [gallery, setGallery] = useState(first?.intent === 'sites' ? !!first.gallery : !!saved?.gallery)
  const chipRef = useRef<HTMLSpanElement | null>(null)
  /** Not null = the next message is a goal, with this turn limit. */
  const [goalLimit, setGoalLimit] = useState<number | null>(saved?.goalLimit ?? null)
  const [chipWidth, setChipWidth] = useState(0)
  // A new task opened with something to ask (Repo Wiki: "Ask about this page", New site, Create with Helm): take it once.
  useEffect(() => {
    if (props.chatId) return
    const focusFor = (p: ComposerPrefill) =>
      requestAnimationFrame(() => {
        if (p.sentence) return document.querySelector<HTMLElement>('[data-automation-sentence] [data-blank]')?.focus()
        const el = ta.current
        if (el) {
          el.focus()
          el.setSelectionRange(el.value.length, el.value.length)
        }
      })
    const apply = (p: ComposerPrefill) => {
      if (!focusedRef.current) return
      setText(p.text)
      if (p.attachments.length) attach.addPaths(p.attachments)
      setIntent(availableIntent(p.intent))
      setSentence(p.intent === 'automation' && p.sentence ? p.sentence : null)
      setGallery(p.intent === 'sites' && !!p.gallery)
      focusFor(p)
    }
    // Text, chip, sentence and gallery came in with the first render; only files and focus are left.
    if (first) {
      if (first.attachments.length) attach.addPaths(first.attachments)
      focusFor(first)
    }
    return onComposerPrefill(apply)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.chatId])
  // The text starts after the chip (the cursor sits right after "Sites").
  useLayoutEffect(() => {
    setChipWidth(intent && !sentence ? (chipRef.current?.offsetWidth ?? 0) : 0)
  }, [intent, sentence])
  const removeIntent = () => {
    // The sentence so far becomes plain text the user can keep editing.
    if (sentence && (sentence.interval || sentence.work)) setText(sentenceText(sentence))
    setIntent(null)
    setSentence(null)
    setGallery(false)
    requestAnimationFrame(() => ta.current?.focus())
  }

  // Keep the draft up to date (kept per chat, saved a moment later).
  const caret = useRef(saved?.caret)
  useEffect(() => {
    saveDraft(draftKey, {
      text,
      ...(caret.current !== undefined ? { caret: caret.current } : {}),
      ...(files.length ? { files } : {}),
      ...(skills.length ? { skills } : {}),
      ...(quotes.length ? { quotes } : {}),
      ...(goalLimit !== null ? { goalLimit } : {}),
      ...(intent ? { intent } : {}),
      ...(sentence ? { sentence } : {}),
      ...(gallery ? { gallery } : {})
    })
  }, [draftKey, text, files, skills, quotes, intent, sentence, gallery, goalLimit])
  // Coming back to a draft: the cursor is where the user left it, ready to carry on.
  useLayoutEffect(() => {
    const el = ta.current
    if (!el || !saved || !(saved.text || saved.files?.length)) return
    const at = Math.min(saved.caret ?? saved.text.length, el.value.length)
    el.setSelectionRange(at, at)
    if (focusedRef.current) el.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const chat = props.chatId ? state.chats[props.chatId] : undefined
  const queue = chat?.queue ?? []
  const liveGoal = goalActive(chat?.goal) ? chat?.goal : undefined
  // A goal is its own way of working: plan mode goes off, and it needs words to aim at.
  const armGoal = () => {
    if (liveGoal) return ctl.showToast('This task already has a goal. Stop it first.')
    setGoalLimit((l) => l ?? GOAL_DEFAULT_LIMIT)
    setPlanMode(extrasKey, false)
    ta.current?.focus()
  }
  const choice = chat ? choiceOf(state, chat) : state.settings.models[props.brain]
  const billed = props.brain === 'deepseek' && billsKey(ctl.brains, choice.model)
  const plan = props.brain === 'deepseek' && !!planOf(choice.model)
  const runsOn = billed ? 'API key' : plan ? 'Subscription' : ''
  const pick = (brain: BrainId, model: string) => {
    const billKey = brain === 'deepseek' && explainBilling(ctl, model)
    ctl.dispatch({ type: 'chat/set-model', id: props.chatId, brain, model, billKey })
  }
  // ChatGPT's Fast switch: only when this model really offers a Fast speed.
  const fastTier = props.brain === CLI_BRAIN ? fastTierOf(ctl.brains?.subscriptions, choice.model) : undefined
  const voice = useLiveVoice()
  const fastOn = chat ? !!chat.fast : !!state.draft.fast
  // A task saved on a Claude model Helm no longer lists (4.x, older 5.x): it moves to the newest
  // model of the same family, said once in one plain line.
  const retired = chat ? retiredModelNote(chat.brain, chat.model) : undefined
  useEffect(() => {
    if (!retired || !chat) return
    ctl.showToast(retired)
    ctl.dispatch({ type: 'chat/set-model', id: chat.id, brain: chat.brain, model: normalizeChoice(chat.brain, { model: chat.model }).model })
  }, [retired, chat?.id])
  // Knowledge bases this chat can search (chips + the "+" menu's Knowledge base).
  const kbDir = chat ? ctl.dirOf(chat) : (ctl.activeProject?.path ?? undefined)
  const kbCount = useChatBases(props.chatId, kbDir).attached.length

  // ---- the "/" menu
  const [slashActive, setSlashActive] = useState(0)
  /** The text at which the user pressed Escape: the menu stays shut until the text changes. */
  const [slashShutFor, setSlashShutFor] = useState<string | null>(null)
  const { commands, refreshCommands } = ctl
  const disabled = state.settings.commands
  const items = useMemo(() => {
    const visible = commands && withoutShadowed(commands, disabled.disabledSkills)
    const cat = visible && {
      ...visible,
      skills: visible.skills.filter((k) => !disabled.disabledSkills.includes(skillSettingName(k))),
      commands: visible.commands.filter((c) => !disabled.disabledCommands.includes(c.name))
    }
    return buildItems(cat)
  }, [commands, disabled])
  const rows = useMemo(
    () => menuRows(text, items, { brain: props.brain, model: choice.model, effort: choice.effort, access: props.access }),
    [text, items, props.brain, choice.model, choice.effort, props.access]
  )
  const slashOpen = rows.length > 0 && slashShutFor !== text
  const typingSlash = text.startsWith('/')
  // Fresh skills and command files every time the user starts a "/".
  useEffect(() => {
    if (typingSlash) refreshCommands()
  }, [typingSlash, refreshCommands])
  // A new list starts on its first row ("/effort " starts on the current level).
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  useEffect(() => {
    const current = rowsRef.current.findIndex((r) => r.kind === 'arg' && r.selected)
    setSlashActive(current >= 0 ? current : 0)
  }, [text])

  const composerText = codex ? 'px-[12px] pt-[12px]' : 'px-[12px] pt-[12px] pb-[4px]'
  const boxHeight = useBoxHeight()
  const [resizing, setResizing] = useState(false)
  const least = workspace ? textRoom(boxHeight) : codex ? 54 : 76
  const measure = useComposerHeight(ta, least, Math.max(least, 22 * 12 + (codex ? 12 : 16)))

  const sentenceHint = sentence ? sentenceProblem(sentence) : null
  const hasContent = goalLimit !== null ? text.trim().length > 0 : sentence ? !sentenceHint : text.trim().length > 0 || files.length > 0 || skills.length > 0 || annotations.length > 0 || quotes.length > 0
  const canSend = hasContent
  // Dictation: its text lands in `text`; stopping sends only when asked to (autoSend / "send it").
  const submitRef = useRef<() => void>(() => undefined)
  const dict = useDictation({
    text,
    setText,
    ta,
    prefs: state.settings.dictation,
    send: () => submitRef.current(),
    toast: ctl.showToast
  })
  // A Send button that comes with the first word would push the mic aside while the user talks: it waits until the user is done.
  const sendBefore = useRef(canSend)
  useEffect(() => {
    if (!dict.active) sendBefore.current = canSend
  }, [dict.active, canSend])
  const sendShown = canSend && (!dict.active || sendBefore.current)
  const onSend = () => (dict.active ? dict.sendNow() : submitRef.current())
  /** send = a new turn; queue = wait for this turn to end (Enter while running); steer = into the running turn (⌘Enter). */
  const submit = (mode: 'send' | 'queue' | 'steer' = 'send') => {
    if (!props.chatId && mode === 'send' && cardRef.current) homeLaunch = { top: cardRef.current.getBoundingClientRect().top, at: performance.now() }
    // A typed command ("/compact", "/effort high", "/stop", "/plan ...") runs instead of being sent, even while it works.
    const typed = parseSlash(text)
    if (typed) {
      const name = typed.stage === 'name' ? typed.query : typed.command
      const builtin = BUILTINS.find((b) => b.name === name)
      if (builtin && (typed.stage === 'arg' || !builtin.wantsArg || builtin.argOptional)) {
        run(builtin.name, typed.stage === 'arg' ? typed.query : '')
        return
      }
    }
    if (!hasContent) return
    if (keptKeyOut(ctl, props.chatId, text)) {
      clearDraft(draftKey)
      setText('')
      return
    }
    if (mode === 'send' && props.running) return
    // Plan mode never steers into a running turn: it waits in the queue for its own turn.
    if ((planOn || goalLimit !== null) && mode === 'steer') mode = 'queue'
    const msg =
      (sentence ? sentenceText(sentence) : '') ||
      text.trim() ||
      (quotes.length
        ? QUOTE_ONLY_MESSAGE
        : skills.length
        ? 'Use this skill.'
        : annotations.length
          ? 'Have a look at the elements I marked.'
          : files.every((f) => f.image)
            ? 'Have a look at the attached image.'
            : 'Have a look at the attached files.')
    const paths = files.length ? files.map((f) => f.path) : undefined
    const opts = {
      ...(props.chatId ? { chatId: props.chatId } : {}),
      ...(skills.length ? { skills } : {}),
      ...(planOn && goalLimit === null ? { plan: true } : {}),
      ...(annotations.length ? { annotations: [...annotations] } : {}),
      ...(quotes.length ? { quotes: quotes.map((q) => q.text) } : {}),
      ...(intent ? { intent } : {}),
      ...(goalLimit !== null ? { goal: { limit: goalLimit } } : {})
    }
    if (mode === 'queue') ctl.queueMessage(msg, paths, opts)
    else if (mode === 'steer') void ctl.steer(msg, paths, opts)
    else void ctl.send(msg, paths, opts)
    if (!props.chatId) setPlanMode(DRAFT_KEY, false)
    clearAnnotations(extrasKey)
    clearQuotes(extrasKey)
    // Now, not in the effect: a New Task's composer is gone by then.
    clearDraft(draftKey)
    setText('')
    attach.clear()
    setSkills([])
    setIntent(null)
    setSentence(null)
    setGallery(false)
    setGoalLimit(null)
  }
  submitRef.current = () => submit(props.running ? (state.settings.general.enterWhileRunning === 'steer' ? 'steer' : 'queue') : 'send')
  const pickFiles = async () => {
    setMenu(null)
    const picked = await ctl.attachFiles()
    if (picked.length) attach.addPaths(picked)
    ta.current?.focus()
  }
  // A drop that misses the box must not make the window open the file.
  useEffect(() => {
    const stop = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => {
      window.removeEventListener('dragover', stop)
      window.removeEventListener('drop', stop)
    }
  }, [])
  const isFileDrag = (e: React.DragEvent) => e.dataTransfer.types.includes('Files')
  // Dropped on a new chat, a folder is where the chat works, not a file to attach. A chat that has started keeps its folder.
  const takeDrop = async (dropped: File[]) => {
    const place = props.chatId ? undefined : await firstFolder(dropped, ctl.host)
    await attach.addFiles(dropped.filter((f) => f !== place?.file))
    // The box is a new one per folder: a moment later, so the files are in the draft it opens with.
    if (place) window.setTimeout(() => ctl.openFolder(place.path))
  }
  // Files dropped anywhere on this pane land here (FileDropArea).
  const takeDropRef = useRef(takeDrop)
  takeDropRef.current = takeDrop
  const paneId = pane?.id
  useEffect(() => {
    if (!paneId) return
    return registerComposerDrop(paneId, (dropped) => {
      void takeDropRef.current(dropped)
      ta.current?.focus()
    })
  }, [paneId])
  const steerFirst = state.settings.general.enterWhileRunning === 'steer'
  const placeholder = goalLimit !== null
    ? 'Describe the goal. Tinihero keeps going until it is done...'
    : intent === 'sites' && !props.running
    ? gallery
      ? 'Pick a template above, or describe the site you want...'
      : 'Describe the site you want...'
    : intent === 'knowledge' && !props.running
    ? 'Say what you have: paste a link or a note, or name a file...'
    : planOn
    ? props.running
      ? shortcut('Describe what to plan next (it waits for this reply) · ⇧Tab turns plan mode off')
      : 'Describe what to plan...'
    : props.running && chat?.waiting && chat.waiting.on !== 'tool'
    ? steerFirst
      ? shortcut('The reply is quiet: Enter stops it and sends this · ⌘Enter queues')
      : shortcut('Queue a follow-up · ⌘Enter stops the quiet reply and sends this')
    : props.running
    ? steerFirst
      ? shortcut('Steer it: Enter slips this in now · ⌘Enter queues')
      : shortcut('Queue a follow-up · ⌘Enter steers it in now')
    : props.placeholder
  // The workspace look's chat box shows an example ask with the Tab key, never over a line that says what Enter does now.
  const exampleLine = workspace && chat && !props.examples && placeholder === props.placeholder && !intent
    ? setupChat ? homeHint(EDITION.name) : chatExample(chat.timeline.filter((i) => i.kind === 'user' && isTurnStart(i)).length)
    : null
  const close = () => setMenu(null)
  const toggle = (m: 'plus' | 'access' | 'brain') => {
    if (m === 'brain' && noModel) return connectModel()
    if (m === 'brain' && menu !== 'brain') ctl.refreshHealth()
    setMenu((cur) => (cur === m ? null : m))
  }

  /** Run a built-in command. */
  const run = (name: BuiltinName, arg: string) => {
    setText('')
    const needsChat = () => {
      if (props.chatId) return true
      ctl.showToast('Start a task first.')
      return false
    }
    switch (name) {
      case 'new':
        ctl.setUi({ sidebarMode: 'all', query: '' })
        ctl.dispatch({ type: 'task/new' })
        return
      case 'model':
        if (noModel) return connectModel()
        ctl.refreshHealth()
        setMenu('brain')
        return
      case 'effort': {
        if (noModel) return connectModel()
        const levels = effortsFor(props.brain, choice.model)
        if (!levels.length) {
          ctl.showToast(levelsUnknown(props.brain, choice.model) ? "This model is new, and Tinihero does not know its effort levels yet. It runs at its maker's own level." : 'This model has no effort levels, so there is nothing to set.')
          return
        }
        if (!arg.trim()) {
          setMenu('brain')
          return
        }
        const e = parseEffort(props.brain, arg, choice.model)
        if (!e) {
          ctl.showToast(`Effort did not change. This model has ${levels.map((x) => x.label).join(', ')}.`)
          return
        }
        ctl.dispatch({ type: 'chat/set-effort', id: props.chatId, effort: e })
        if (props.chatId) ctl.showToast(`Effort: ${effortOption(props.brain, e, choice.model).label}. Applies to your next message.`)
        return
      }
      case 'access': {
        const a = /^a/i.test(arg.trim()) ? 'ask' : /^[bf]/i.test(arg.trim()) ? 'full' : null
        if (!a) {
          ctl.showToast('Type /access ask or /access bypass.')
          return
        }
        ctl.dispatch({ type: 'chat/set-access', id: props.chatId, access: a })
        return
      }
      case 'clear':
        if (needsChat()) ctl.clearChat(props.chatId ?? undefined)
        return
      case 'compact':
        if (needsChat()) void ctl.compact(props.chatId ?? undefined)
        return
      case 'undo':
        if (needsChat()) void ctl.undoLast()
        return
      case 'review':
        ctl.setUi({ panel: 'changes', changesTurn: null })
        return
      case 'browser': {
        ctl.setUi({ panel: 'browser' })
        const url = browserUrl(arg)
        if (!url) return
        if (props.chatId && ctl.host.openInBrowser) void ctl.host.openInBrowser(props.chatId, url).catch(() => ctl.showToast('The browser could not open that address.'))
        else ctl.showToast('Start a task first: each task has its own browser.')
        return
      }
      case 'stop':
        ctl.stop()
        return
      case 'join':
        openJoinSheet(arg.trim())
        return
      // Skills page: /mcp and /connectors on the MCP tab (Yours), /skills on the Skills tab.
      case 'mcp':
      case 'connectors':
        openExtensions('mcp', 'yours')
        return
      case 'skills':
        openExtensions('skills')
        return
      case 'goal': {
        // "/goal" alone arms the pill; "/goal <words>" starts it now.
        if (liveGoal) {
          ctl.showToast('This task already has a goal. Stop it first.')
          return
        }
        const task = arg.trim()
        if (!task) return armGoal()
        const opts = { goal: { limit: goalLimit ?? GOAL_DEFAULT_LIMIT }, ...(skills.length ? { skills } : {}) }
        const paths = files.length ? files.map((f) => f.path) : undefined
        if (props.running) ctl.queueMessage(task, paths, opts)
        else void ctl.send(task, paths, opts)
        attach.clear()
        setSkills([])
        setGoalLimit(null)
        clearDraft(draftKey)
        return
      }
      case 'plan': {
        // "/plan" alone turns plan mode on; "/plan <task>" sends that task as a plan.
        const task = arg.trim()
        if (!task && files.length === 0 && annotations.length === 0 && quotes.length === 0) {
          setPlanMode(extrasKey, true)
          return
        }
        const paths = files.length ? files.map((f) => f.path) : undefined
        const opts = {
          plan: true,
          ...(skills.length ? { skills } : {}),
          ...(annotations.length ? { annotations: [...annotations] } : {}),
          ...(quotes.length ? { quotes: quotes.map((q) => q.text) } : {})
        }
        const msg = task || (quotes.length ? QUOTE_ONLY_MESSAGE : annotations.length ? 'Have a look at the elements I marked.' : 'Have a look at the attached files.')
        if (props.running) ctl.queueMessage(msg, paths, opts)
        else void ctl.send(msg, paths, opts)
        clearDraft(draftKey)
        attach.clear()
        setSkills([])
        if (!props.chatId) setPlanMode(DRAFT_KEY, false)
        clearAnnotations(extrasKey)
        clearQuotes(extrasKey)
        return
      }
      case 'help':
        if (props.chatId) ctl.showHelp()
        else setText('/')
        return
    }
  }

  /** Enter / click on a row. `complete` = Tab: fill in the name instead of running it. */
  const pickRow = (row: SlashItem, complete = false) => {
    ta.current?.focus()
    if (row.kind === 'arg') {
      run(row.command, row.value)
    } else if (row.kind === 'skill') {
      setSkills((all) => (all.some((k) => k.name === row.name) ? all : [...all, { name: row.name, path: row.path }]))
      setText('')
    } else if (row.kind === 'custom') {
      setText(row.body)
    } else if (complete || (row.wantsArg && (row.name === 'effort' || row.name === 'access'))) {
      setText(`/${row.name}${row.wantsArg ? ' ' : ''}`)
    } else {
      run(row.name, '')
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (dict.handleKey(e)) return
    if (slashOpen) {
      const r = menuKey(e.key, slashActive, rows.length, { shift: e.shiftKey, composing: e.nativeEvent.isComposing })
      if (r.action !== 'none') {
        e.preventDefault()
        if (r.action === 'move') setSlashActive(r.index)
        else if (r.action === 'close') setSlashShutFor(text)
        else if (rows[r.index]) pickRow(rows[r.index]!, r.action === 'complete')
        return
      }
    }
    if (e.key === 'Tab' && !e.shiftKey && workspace && looksEmpty(text) && exampleRef.current) {
      // The workspace look's "Tab" hint: the example on show goes into the box, ready to edit.
      e.preventDefault()
      setText(exampleRef.current.replace(/…$/, ''))
      return
    }
    if (e.key === 'Tab' && e.shiftKey) {
      // ⇧Tab: plan mode on / off (as in Claude Code). Inside the / menu ⇧Tab moves up instead (handled above).
      e.preventDefault()
      if (goalLimit === null) setPlanMode(extrasKey, !planOn)
      return
    }
    // Backspace at the very start takes the intent chip away (like a skill chip).
    if (e.key === 'Backspace' && intent && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
      e.preventDefault()
      removeIntent()
      return
    }
    if (e.key === 'Backspace' && text === '' && skills.length > 0) {
      setSkills((all) => all.slice(0, -1))
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (!props.running) return submit('send')
      // While it works: Enter queues (or steers, per Settings); ⌘Enter does the other.
      const mod = e.metaKey || e.ctrlKey
      submit(steerFirst !== mod ? 'steer' : 'queue')
    }
  }

  const brainHealth = ctl.health[props.brain]
  // A brain with several providers (the Pi brain) reports each model on its own.
  const modelHealth = brainHealth?.models?.[choice.model] ?? brainHealth
  const offline = modelHealth && !modelHealth.ok
  const access = ACCESS[props.access]
  const model = modelOption(props.brain, choice.model)
  // The model its server says really answers (shared/served-model.ts): this chat's last reply, else what Helm learned before.
  const served = (chat?.servedBy && (!chat.servedBy.for || chat.servedBy.for === choice.model) ? chat.servedBy.model : undefined) ??
    (choice.model ? ctl.brains?.served?.[choice.model] : undefined)
  const effort = effortOption(props.brain, choice.effort, choice.model)
  // Next to how it is paid, or as "Off", the bare level reads as "API key off": then it carries its own name.
  const effortNamed = !!effort.label && (!!runsOn || effort.id === 'off')
  const effortText = effortNamed ? `${runsOn && '· '}Effort ${effort.label}` : effort.label

  return (
    <div className="@container relative">
      {chat && (
        <QueueList
          items={queue}
          paused={!!chat.queuePaused}
          running={props.running}
          quietSince={props.running && chat.waiting && chat.waiting.on !== 'tool' ? chat.waiting.since : undefined}
          onSendNow={(id) => ctl.sendQueuedNow(chat.id, id)}
          onEdit={(q) => {
            if (q.liveId) void window.helm.liveVoice?.failed(chat.id, q.liveId, true)
            ctl.dispatch({ type: 'queue/remove', id: chat.id, itemId: q.id })
            setText((t) => (t.trim() ? `${q.text}\n${t}` : q.text))
            if (q.attachments?.length) attach.addPaths(q.attachments)
            if (q.skills?.length) setSkills((all) => [...all, ...q.skills!.filter((k) => !all.some((x) => x.name === k.name))])
            ta.current?.focus()
          }}
          onRemove={(id) => {
            const item = queue.find(q => q.id === id)
            if (item?.liveId) void window.helm.liveVoice?.failed(chat.id, item.liveId, true)
            ctl.dispatch({ type: 'queue/remove', id: chat.id, itemId: id })
          }}
        />
      )}
      {!props.chatId && intent === 'sites' && gallery && (
        <SiteGallery
          onClose={() => setGallery(false)}
          onPick={(t) => {
            setText(t.brief)
            setGallery(false)
            requestAnimationFrame(() => {
              const el = ta.current
              if (!el) return
              el.focus()
              el.setSelectionRange(el.value.length, el.value.length)
              el.scrollTop = 0
            })
          }}
        />
      )}
      <DictationCard dict={dict} />
      {voice?.denied && <LivePermission />}
      {chat && liveGoal && <GoalBar chat={chat} goal={liveGoal} />}
      {slashOpen && (
        <SlashMenu
          rows={rows}
          all={items}
          active={Math.min(slashActive, rows.length - 1)}
          stage={parseSlash(text)?.stage ?? 'name'}
          onHover={setSlashActive}
          onPick={(row) => pickRow(row)}
        />
      )}
      <div
        className={cx(
          'relative border bg-field transition-[border-color] duration-100',
          codex ? 'rounded-[24px]' : 'rounded-[12px]',
          dragging > 0 ? 'border-fg3' : codex ? 'border-line3' : 'border-line3 focus-within:border-focus'
        )}
        data-composer
        data-resizing={resizing || undefined}
        ref={cardRef}
        onDragEnter={(e) => {
          if (!isFileDrag(e)) return
          e.preventDefault()
          setDragging((n) => n + 1)
        }}
        onDragOver={(e) => {
          if (!isFileDrag(e)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }}
        onDragLeave={(e) => {
          if (!isFileDrag(e)) return
          setDragging((n) => Math.max(0, n - 1))
        }}
        onDrop={(e) => {
          const dropped = filesOf(e.dataTransfer)
          setDragging(0)
          if (dropped.length === 0) return
          e.preventDefault()
          void takeDrop(dropped)
          ta.current?.focus()
        }}
        onMouseDown={(e) => {
          // Clicking empty card space focuses the text, like a native field.
          if (e.target === e.currentTarget) {
            e.preventDefault()
            ta.current?.focus()
          }
        }}
      >
        {workspace && <ResizeHandle onDragging={setResizing} />}
        {quotes.length > 0 && <QuoteChips chatKey={extrasKey} quotes={quotes} />}
        {(skills.length > 0 || annotations.length > 0 || kbCount > 0) && (
          <div className={cx('flex flex-wrap gap-[6px] px-[14px]', quotes.length ? 'pt-[8px]' : 'pt-[12px]')}>
            <KnowledgeChips chatId={props.chatId} dir={kbDir} />
            <AnnotationChips chatKey={extrasKey} annotations={annotations} />
            {skills.map((k) => (
              <span
                key={k.name}
                data-skill-chip={k.name}
                title={`Skill: the AI reads ${k.path} first`}
                className="inline-flex max-w-[260px] items-center gap-[6px] rounded-[6px] border border-line2 bg-raised py-[3px] pr-[3px] pl-[8px] text-[12.5px] text-fg"
              >
                <BookOpen size={13} strokeWidth={1.5} className="shrink-0 text-fg2" />
                <span className="truncate">{k.name}</span>
                <button
                  type="button"
                  aria-label={`Remove skill ${k.name}`}
                  onClick={() => setSkills((all) => all.filter((x) => x.name !== k.name))}
                  className="rounded-[5px] p-[2px] text-fg3 hover:text-fg"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        {/* In a pane the whole pane shows "Drop to attach" (FileDropArea). */}
        {dragging > 0 && !pane && (
          <div className="pointer-events-none absolute inset-0 z-[1] flex items-center justify-center rounded-[12px] bg-field/90 text-[13px] text-fg2" data-drop-hint>
            Drop to attach
          </div>
        )}
        {voice?.chatId && (voice.chatId === props.chatId || (!props.chatId && !state.chats[voice.chatId])) && <LiveBar status={voice} api={window.helm.liveVoice!} reduce={state.settings.appearance.reduceMotion} />}
        <AttachmentTiles items={files} onRemove={attach.remove} className={cx('px-[13px]', skills.length || annotations.length || kbCount || quotes.length ? 'pt-[8px]' : 'pt-[12px]')} />
        {sentence && intent === 'automation' ? (
          <SentenceEditor
            value={sentence}
            onChange={setSentence}
            onSubmit={() => submit('send')}
            chip={<IntentChip intent="automation" onRemove={removeIntent} />}
          />
        ) : (
        <div className="relative">
        {intent && (
          <IntentChip ref={chipRef} intent={intent} onRemove={removeIntent} className="absolute top-[12px] left-[13px] z-[1]" />
        )}
        <textarea
          ref={ta}
          rows={2}
          value={text}
          autoFocus={props.autoFocus}
          onChange={(e) => {
            dict.noteEdit(e.target.value, e.target.selectionStart)
            setText(e.target.value)
            if (slashShutFor !== null && e.target.value !== slashShutFor) setSlashShutFor(null)
          }}
          onPaste={(e) => {
            const pasted = filesOf(e.clipboardData)
            if (pasted.length === 0) return // plain text: the normal paste
            e.preventDefault()
            void attach.addFiles(pasted)
          }}
          onKeyDown={onKeyDown}
          onSelect={(e) => {
            caret.current = e.currentTarget.selectionStart
            saveCaret(draftKey, e.currentTarget.selectionStart)
          }}
          onBlur={() => slashOpen && setSlashShutFor(text)}
          onFocus={() => {
            dict.markActive()
            if (slashShutFor === text && typingSlash) setSlashShutFor(null)
          }}
          aria-placeholder={exampleLine ?? placeholder}
          aria-label="Message"
          aria-autocomplete="list"
          aria-expanded={slashOpen}
          aria-controls={slashOpen ? 'slash-menu' : undefined}
          aria-activedescendant={slashOpen ? `slash-row-${Math.min(slashActive, rows.length - 1)}` : undefined}
          style={chipWidth ? { textIndent: chipWidth + 7 } : undefined}
          className={cx(
            'composer-input-height block w-full resize-none bg-transparent text-[14px] leading-[22px] text-fg',
            composerText,
            dict.showWords && 'dictation-input',
            dict.ghost?.swap && 'dictation-fade-in'
          )}
        />
        <ComposerHint
          text={exampleLine ?? placeholder}
          lead={exampleLine !== null}
          {...(props.examples && !intent && goalLimit === null && !planOn ? { examples: props.examples } : {})}
          tabKey={workspace}
          onExample={onExample}
          show={looksEmpty(text) && !dict.ghost}
          className={cx(composerText, 'text-[14px] leading-[22px]', codex ? 'text-fg4' : 'text-fg3')}
          {...(chipWidth ? { style: { textIndent: chipWidth + 7 } } : {})}
        />
        <div ref={measure} aria-hidden className={cx(composerMirror, composerText, 'text-[14px] leading-[22px]')} style={chipWidth ? { textIndent: chipWidth + 7 } : undefined}>
          {text + '\u200b'}
        </div>
        <DictationWords dict={dict} text={text} input={ta} className={cx(composerText, 'text-[14px] leading-[22px]')} style={chipWidth ? { textIndent: chipWidth + 7 } : undefined} />
        </div>
        )}
        <div data-composer-row className={cx('flex items-center gap-[6px] px-[6px]', codex ? 'h-[41px] pb-[3px]' : 'h-[46px]')}>
          <Tooltip label="Add" side="top">
            <button
              ref={plusRef}
              type="button"
              aria-label="Add"
              aria-haspopup="menu"
              aria-expanded={menu === 'plus'}
              data-composer-plus
              onClick={() => toggle('plus')}
              className={cx(
                'flex h-[28px] w-[28px] items-center justify-center text-fg',
                workspace ? 'ws-plus' : codex ? 'rounded-full' : 'rounded-[8px] border border-plus-line bg-plus'
              )}
            >
              <Plus size={workspace ? 17 : codex ? 20 : 16} strokeWidth={workspace ? 1.75 : 1.5} />
            </button>
          </Tooltip>
          {!compact && (
          <IconButton label="Attach files" tooltipSide="top" onClick={() => void pickFiles()}>
            {workspace ? <RiAttachment2 size={16} /> : <Paperclip size={16} strokeWidth={1.5} />}
          </IconButton>
          )}
          {!compact && (
          <Tooltip label={access.hint} side="top">
            <button
              ref={accessRef}
              type="button"
              aria-label={`Access: ${access.label}`}
              aria-haspopup="menu"
              aria-expanded={menu === 'access'}
              onClick={() => toggle('access')}
              className={cx(
                'ml-[2px] flex items-center gap-[6px] px-[7px]',
                codex ? 'h-[30px] rounded-full text-[15px]' : 'h-[28px] rounded-[6px] text-[13.5px]',
                props.access === 'full' ? (codex ? 'text-access-full' : 'text-red') : 'text-fg2 hover:text-fg'
              )}
            >
              {workspace ? <ShieldAlert size={14} strokeWidth={2} /> : codex ? null : props.access === 'full' ? <TriangleAlert size={15} strokeWidth={1.6} /> : <Hand size={15} strokeWidth={1.5} />}
              <span className="whitespace-nowrap @max-[430px]:hidden">{access.label}</span>
              {workspace ? <RiArrowDownSLine size={12} className="shrink-0 text-fg3" /> : !codex && <ChevronDown size={13} strokeWidth={1.6} />}
            </button>
          </Tooltip>
          )}
          {/* Codex: how full the chat's memory is, right after the access mode. */}
          {codex && chat && !workspace && <ContextMeter chat={chat} onCompress={() => void ctl.compact(chat.id)} inline />}
          {planOn && <PlanPill onOff={() => setPlanMode(extrasKey, false)} />}
          {goalLimit !== null && <GoalPill onOff={() => setGoalLimit(null)} />}
          {sentenceHint && (
            <span data-sentence-hint className="ml-[4px] truncate text-[12.5px] text-fg3 @max-[560px]:hidden">
              {sentenceHint}
            </span>
          )}

          <div className="ml-auto flex min-w-0 items-center gap-[6px]">
            {(voice || !props.chatId) && <LiveSwitch status={voice} chatId={props.chatId} access={props.access} plan={planOn} blocked={!!(liveGoal || goalLimit !== null)} />}
            {fastTier && <FastSwitch tier={fastTier} on={fastOn} onToggle={() => ctl.dispatch({ type: 'chat/set-fast', id: props.chatId ?? undefined, fast: !fastOn })} />}
            {!compact && noModel && (
              <button
                ref={brainRef}
                type="button"
                data-composer-model
                data-connect-model
                aria-haspopup={workspace ? 'menu' : undefined}
                aria-expanded={workspace ? menu === 'brain' : undefined}
                onClick={connectModel}
                className={cx('flex h-[28px] min-w-0 items-center gap-[5px] rounded-[6px] px-[6px] hover:text-fg', codex ? 'text-[15px] text-fg' : 'text-[13.5px] text-fg2')}
              >
                <Plug size={14} strokeWidth={1.6} className="shrink-0" />
                <span className="truncate" data-model-label>Connect a model</span>
              </button>
            )}
            {!compact && !noModel && (
            <Tooltip label={offline ? `${model.label} is offline. ${modelHealth?.detail ?? ''}`.trim() : served ? servedTitle(model.label, served) : billed ? 'This bills your API key, not your subscription.' : plan ? 'This uses your subscription, not your API key.' : 'Model and effort (/model)'} side="top" nowrap={!offline && !!served}>
              <button
                ref={brainRef}
                type="button"
                data-composer-model
                aria-label={`Brain: ${model.label}${runsOn && ` · ${runsOn}`}${effort.label ? ` · Effort ${effort.label}` : ''}${offline ? ' (offline)' : ''}${served ? ` · answers as ${served}` : ''}`}
                data-served-by={served}
                aria-haspopup="menu"
                aria-expanded={menu === 'brain'}
                onClick={() => toggle('brain')}
                className={cx(
                  'flex h-[28px] min-w-0 items-center gap-[5px] rounded-[6px] px-[6px]',
                  codex ? 'text-[15px] text-fg' : 'text-[13.5px] text-fg2',
                  'hover:text-fg',
                  menu === 'brain' && 'text-fg'
                )}
              >
                <BrandIcon mark={modelMark(props.brain, choice.model, served)} size={14} />
                <span className="truncate @max-[360px]:hidden" data-model-label>{offline || codex ? model.label : <Accent where="brain">{model.label}</Accent>}</span>
                {runsOn && <span className="shrink-0 text-[12px] text-fg2" data-runs-on>{runsOn}</span>}
                {!workspace && <span className={cx('shrink-0', effortNamed ? '@max-[520px]:hidden' : '@max-[300px]:hidden', codex ? 'text-fg4' : 'text-fg3')} data-effort-named={effortNamed || undefined}>{effortText}</span>}
                {workspace && <span className="ws-model-effort shrink-0 text-fg4" data-effort-named={effortNamed || undefined} aria-hidden>{effortText}</span>}
                {offline && <span className="shrink-0 text-[12.5px] text-red">Offline</span>}
                {workspace ? <RiArrowDownSLine size={14} className="shrink-0 text-fg3" /> : !codex && <ChevronDown size={13} strokeWidth={1.6} className="shrink-0 text-fg3" />}
              </button>
            </Tooltip>
            )}
            {(!sentence || dict.active) && <MicButton dict={dict} prefs={state.settings.dictation} reduceMotion={state.settings.appearance.reduceMotion} />}
            {props.running && sendShown && (
              <SendButton running={false} canSend codex={codex} onSend={onSend} />
            )}
            <SendButton
              running={props.running}
              canSend={codex && !workspace ? sendShown : canSend}
              blocked={!!sentenceHint}
              onSend={onSend}
              onStop={() => ctl.stop(props.chatId ?? undefined)}
              codex={codex}
              always={workspace}
            />
          </div>
        </div>
      </div>

      <Menu
        open={menu === 'plus'}
        onClose={close}
        anchor={codex && !workspace ? cardRef : plusRef}
        trigger={plusRef}
        side="top"
        label="Add"
        {...(workspace ? { gap: 8.5 } : {})}
        width={workspace ? 142.5 : codex ? Math.max(300, cardRef.current?.offsetWidth ?? 560) : 230}
        {...(workspace ? { className: 'ws-plus-menu' } : {})}
      >
        {workspace && (
          <>
            <MenuItem
              icon={<GoalGlyph size={14} />}
              label="Goal"
              disabled={!!liveGoal}
              onSelect={() => {
                close()
                armGoal()
              }}
            />
            <MenuItem
              icon={<RiTodoLine size={14} />}
              label="Plan"
              hint={shortcut('⇧Tab')}
              hintInline
              selected={planOn}
              onSelect={() => {
                close()
                setPlanMode(extrasKey, !planOn)
                ta.current?.focus()
              }}
            />
            <MenuItem
              icon={<RiWindowLine size={14} />}
              label="Sites"
              onSelect={() => {
                close()
                startSiteDraft(ctl)
              }}
            />
            <KnowledgeMenuItems chatId={props.chatId} dir={kbDir} onDone={close} />
            <MemoryMenu chat={props.chatId} close={close} />
            <ConnectorsMenu chatId={props.chatId} dir={kbDir} brain={props.brain} onDone={close} />
            <WorkspaceSkillMenu
              skills={items.filter((i) => i.kind === 'skill')}
              onDone={close}
              onPick={(skill) => {
                close()
                pickRow(skill)
              }}
            />
          </>
        )}
        {codex && !workspace && (
          <>
            <MenuLabel>Add</MenuLabel>
            <MenuItem icon={<Paperclip size={15} strokeWidth={1.5} />} label="Files and folders" hint="Or paste or drop them on the box" hintInline onSelect={() => void pickFiles()} />
            <MenuItem
              icon={<Slash size={15} strokeWidth={1.5} />}
              label="Commands and skills"
              hint="Or type / in the box"
              hintInline
              onSelect={() => {
                close()
                setText('/')
                ta.current?.focus()
              }}
            />
            <MenuItem
              icon={<Target size={15} strokeWidth={1.5} />}
              label="Goal"
              hint={liveGoal ? 'This task already has a goal' : 'Set a goal to keep pursuing'}
              hintInline
              disabled={!!liveGoal}
              onSelect={() => {
                close()
                armGoal()
              }}
            />
            <MenuItem
              icon={<Lightbulb size={15} strokeWidth={1.5} />}
              label="Plan"
              hint={planOn ? 'Plan mode is on' : 'Plan first, build after your OK (⇧Tab)'}
              hintInline
              onSelect={() => {
                close()
                setPlanMode(extrasKey, !planOn)
                ta.current?.focus()
              }}
            />
            <MenuLabel>Knowledge and connectors</MenuLabel>
            <KnowledgeMenuItems chatId={props.chatId} dir={kbDir} onDone={close} />
            <MemoryMenu chat={props.chatId} close={close} />
            <ConnectorsMenu chatId={props.chatId} dir={kbDir} brain={props.brain} onDone={close} />
          </>
        )}
        {!codex && compact && (
          <>
            <MenuItem
              icon={props.access === 'full' ? <TriangleAlert size={15} strokeWidth={1.5} className="text-red" /> : <Hand size={15} strokeWidth={1.5} />}
              label={`Access: ${access.label}`}
              onSelect={() => setMenu('access')}
            />
            <MenuItem
              icon={noModel ? <Plug size={15} strokeWidth={1.5} /> : <BrandIcon mark={modelMark(props.brain, choice.model, served)} size={15} />}
              label={noModel ? 'Connect a model' : `Model: ${model.label}`}
              hint={noModel ? undefined : [runsOn, effort.label && `Effort: ${effort.label}`].filter(Boolean).join(', ') || undefined}
              onSelect={() => {
                if (noModel) return connectModel()
                ctl.refreshHealth()
                setMenu('brain')
              }}
            />
            <MenuSeparator />
          </>
        )}
        {!codex && (
        <>
        <MenuItem icon={<Paperclip size={15} strokeWidth={1.5} />} label="Attach files…" hint={shortcut('Or paste a screenshot (⌘V) or drop files on the box')} onSelect={() => void pickFiles()} />
        <MenuItem
          icon={<Slash size={15} strokeWidth={1.5} />}
          label="Commands and skills"
          hint="Or type / in the message box"
          onSelect={() => {
            close()
            setText('/')
            ta.current?.focus()
          }}
        />
        <KnowledgeMenuItems chatId={props.chatId} dir={kbDir} onDone={close} />
        <MemoryMenu chat={props.chatId} close={close} />
        <ConnectorsMenu chatId={props.chatId} dir={kbDir} brain={props.brain} onDone={close} />
        <MenuItem
          icon={<Target size={15} strokeWidth={1.5} />}
          label="Goal"
          hint={liveGoal ? 'This task already has a goal' : 'Keep going by itself until it is done (/goal)'}
          disabled={!!liveGoal}
          onSelect={() => {
            close()
            armGoal()
          }}
        />
        <MenuItem
          icon={<SquarePen size={15} strokeWidth={1.5} />}
          label="New task"
          onSelect={() => {
            close()
            ctl.dispatch({ type: 'task/new' })
          }}
        />
        </>
        )}
      </Menu>

      <Menu open={menu === 'access'} onClose={close} anchor={compact ? plusRef : accessRef} side="top" label="Access" width={codex ? 330 : 316}>
        {codex && <MenuLabel>How should Tinihero’s actions be approved?</MenuLabel>}
        {(Object.keys(ACCESS) as AccessMode[]).map((m) => (
          <MenuItem
            key={m}
            icon={m === 'full' ? <TriangleAlert size={15} strokeWidth={1.5} className={codex ? 'text-access-full' : 'text-red'} /> : <Hand size={15} strokeWidth={1.5} />}
            label={<span className={m === 'full' ? (codex ? 'text-access-full' : 'text-red') : ''}>{ACCESS[m].label}</span>}
            hint={m === 'full' ? <span className={codex ? 'text-access-full/85' : 'text-red/80'}>{ACCESS[m].hint}</span> : ACCESS[m].hint}
            selected={props.access === m}
            onSelect={() => {
              ctl.dispatch({ type: 'chat/set-access', id: props.chatId, access: m })
              close()
            }}
          />
        ))}
      </Menu>

      <ModelPickerMenu
        workspace={workspace}
        open={menu === 'brain'}
        onClose={close}
        {...(menuFromHome && modelAnchor ? { anchor: modelAnchor, side: 'bottom' as const, align: 'start' as const } : { anchor: compact ? plusRef : brainRef, side: 'top' as const, align: compact ? 'start' as const : 'end' as const })}
      >
        {workspace ? (
          <WorkspaceModelPicker
            open={menu === 'brain'}
            brain={props.brain}
            choice={choice}
            brains={BRAINS.filter((b) => BRAIN_READY[b.id] || b.id === props.brain).map((b) => b.id)}
            onPick={(b, m) => {
              pick(b, m)
              close()
              ta.current?.focus()
            }}
            onEffort={(b, m, e) => {
              if (b !== props.brain || m !== choice.model) pick(b, m)
              ctl.dispatch({ type: 'chat/set-effort', id: props.chatId, effort: e })
            }}
            onSettings={(target) => {
              close()
              openSubscriptionSetting(ctl, target)
            }}
            onManage={() => {
              close()
              ctl.dispatch({ type: 'settings/open', page: 'subscriptions' })
            }}
          />
        ) : (<>
        {/* Provider logos on top, that provider's models below (scrolls); the effort row stays in view. */}
        <ModelPicker
          brain={props.brain}
          choice={choice}
          brains={BRAINS.filter((b) => BRAIN_READY[b.id] || b.id === props.brain).map((b) => b.id)}
          onPick={(b, m) => {
            pick(b, m)
            close()
          }}
          onSettings={(target) => {
            close()
            openSubscriptionSetting(ctl, target)
          }}
        />
        {effort.label && <div className="shrink-0">
          <MenuSeparator />
          <MenuLabel>Effort{props.chatId && props.running ? ' (applies to your next message)' : ''}</MenuLabel>
          <EffortRow
            brain={props.brain}
            model={choice.model}
            value={choice.effort}
            onPick={(e) => ctl.dispatch({ type: 'chat/set-effort', id: props.chatId, effort: e })}
          />
        </div>}
        </>)}
      </ModelPickerMenu>
    </div>
  )
}

/** `blocked` = the automation sentence still has an empty blank: the button looks off, not just inert. */
function SendButton({ running, canSend, blocked, onSend, onStop, codex, always }: { running: boolean; canSend: boolean; blocked?: boolean; onSend: () => void; onStop?: () => void; codex: boolean; /** The workspace look: shown while the box is empty too (the green send). */ always?: boolean }) {
  const label = running ? 'Stop' : 'Send'
  // The morph plays when the button changes, not when a chat (and its composer) is opened.
  const openedWith = useRef(running)
  const changed = useRef(false)
  if (running !== openedWith.current) changed.current = true
  if (codex) {
    if (!running && !canSend && !blocked && !always) return null
    return (
      <Tooltip label={running ? 'Stop (the AI stops where it is)' : 'Send (Enter)'} side="top">
        <button
          type="button"
          aria-label={label}
          data-send-button
          onClick={running ? onStop : onSend}
          disabled={!running && !canSend}
          className={cx(
            'ml-[2px] grid h-[28px] w-[28px] shrink-0 place-items-center rounded-full bg-voice text-voice-ink hover:bg-voice-hi',
            'disabled:opacity-45 disabled:hover:bg-voice',
            blocked && !running && 'opacity-40'
          )}
        >
          <span key={running ? 'stop' : 'send'} className={cx(changed.current && 'icon-swap', 'grid place-items-center')} data-send-icon={running ? 'stop' : 'send'}>
            {running ? <Square size={10} strokeWidth={0} fill="currentColor" /> : <ArrowUp size={17} strokeWidth={2} />}
          </span>
        </button>
      </Tooltip>
    )
  }
  return (
    <Tooltip label={running ? 'Stop (the AI stops where it is)' : 'Send (Enter)'} side="top">
      <button
        type="button"
        aria-label={label}
        onClick={running ? onStop : onSend}
        disabled={!running && !canSend}
        className={cx(
          'ml-[2px] flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px]',
          'bg-action text-action-ink hover:bg-action-hi active:bg-press disabled:hover:bg-action',
          blocked && !running && 'opacity-40'
        )}
      >
        {/* The morph: the icon swaps with a quick scale + fade. */}
        <span key={running ? 'stop' : 'send'} className={cx(changed.current && 'icon-swap', 'grid place-items-center')} data-send-icon={running ? 'stop' : 'send'}>
          {running ? <Square size={10} strokeWidth={0} fill="currentColor" /> : <LookIcon workspace={<RiArrowUpLine size={15} />} other={<ArrowUp size={17} strokeWidth={2} />} />}
        </span>
      </button>
    </Tooltip>
  )
}

/**
 * The bar under the composer: the task's folder (a menu to pick
 * one for a new task), "Local", the git branch, and the context meter.
 */
export function ComposerFooter({ chat }: { chat: Chat | null }) {
  const ctl = useController()
  const { state } = ctl
  const [menu, setMenu] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const project = chat
    ? (state.projects.find((p) => p.id === chat.projectId) ?? null)
    : (state.projects.find((p) => p.id === state.activeProjectId) ?? null)
  const dir = chat ? ctl.dirOf(chat) : project?.path
  const name = project?.name ?? (chat?.dir ? chat.dir.split(/[\\/]/).pop() : 'No folder')
  const info = useWorkspaceInfo(dir)
  const compact = !!usePane()?.compact
  const workspace = workspaceLook(state.settings.appearance)

  return (
    <div className="mt-[6px] flex h-[26px] items-center gap-[2px] px-[2px] text-[13px] text-fg2" data-composer-footer>
      {/* The workspace look's bar: a task outside every workspace shows no folder here; the task menu still opens it. */}
      {!(workspace && chat && !project) && (
      <Tooltip label={chat ? (dir ?? 'Tinihero makes a folder for this task when you send') : 'Choose where this task works'} side="top">
        <button
          ref={anchor}
          type="button"
          aria-label={`Folder: ${name}`}
          aria-haspopup={chat ? 'menu' : 'dialog'}
          aria-expanded={menu}
          onClick={() => setMenu((o) => !o)}
          className="folder-button"
          data-folder-button
        >
          {project?.icon ? <WorkspaceGlyph project={project} size={14} /> : <RiFolderOpenLine size={14} />}
          <span className={cx('truncate', compact && 'max-w-[120px]')}>{name}</span>
        </button>
      </Tooltip>
      )}
      {!compact && <CopyChip chat={chat} projectId={project?.id ?? null} isRepo={!!info?.isRepo} />}
      {!compact && info?.isRepo && info.branch && (
        <span className="flex h-[26px] min-w-0 items-center gap-[6px] px-[6px]" title={`Git branch: ${info.branch}`}>
          <GitBranch size={15} strokeWidth={1.5} className="shrink-0" />
          <span className="max-w-[160px] truncate">{info.branch}</span>
        </span>
      )}
      <ContextMeter chat={chat} onCompress={() => void ctl.compact(chat?.id)} />

      {chat
        ? <ChatFolderMenu open={menu} onClose={() => setMenu(false)} anchor={anchor} dir={dir} />
        : <FolderPicker open={menu} onClose={() => setMenu(false)} anchor={anchor} current={project} />}
    </div>
  )
}

/** The last answer per folder: a chat opened again shows its branch at once, then refreshes quietly. */
const infoCache = new Map<string, WorkspaceInfo | null>()

/** Git branch etc. of a folder; refreshed when the folder changes or a turn ends. */
export function useWorkspaceInfo(dir: string | undefined): WorkspaceInfo | null {
  const { host, selectedChat } = useController()
  const [got, setGot] = useState<{ dir: string; info: WorkspaceInfo | null } | null>(null)
  const running = selectedChat?.running
  const setInfo = (i: WorkspaceInfo | null) => {
    if (dir) infoCache.set(dir, i)
    setGot(dir ? { dir, info: i } : null)
  }
  useEffect(() => {
    let live = true
    if (!dir || !host.workspaceInfo) {
      setGot(null)
      return
    }
    host.workspaceInfo(dir).then((i) => live && setInfo(i)).catch(() => live && setInfo(null))
    return () => {
      live = false
    }
  }, [dir, host, running])
  if (!dir) return null
  return got?.dir === dir ? got.info : (infoCache.get(dir) ?? null)
}

