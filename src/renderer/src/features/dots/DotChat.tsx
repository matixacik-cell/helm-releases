import { DOTS_COMPUTER_ENABLED, DOT_NAME } from '@shared/edition'
/**
 * A dot's chat: Helm's own chat view (steps, the computer screenshot card, answers) in the
 * dot's colors, its status at the top, what it waits on docked above the message box, and
 * a side panel with its Activity (what starts it, its computer, its apps) and Memory (the
 * notes it keeps, readable and editable).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, CalendarClock, ChevronRight, Clock3, Copy, FilePlus2, Laptop, MonitorPlay, PanelRight, Paperclip, Pencil, Pin, Settings, Square, X } from 'lucide-react'
import { FORGET_MEMORY, MEMORY_SECTIONS, memorySection } from '@shared/dot-memory'
import { BLOB_EYE, blobColor } from '@shared/blob'
import { ChatView } from '../../components/ChatView'
import { InlineWords, StreamStyle } from '../../components/Markdown'
import { useMentionWords } from './mentions'
import { BubbleHover } from './BubbleHover'
import { primeShotImage } from '../../components/ScreenCard'
import { ActivityLine } from '../../components/ui/ChatActivity'
import { Menu, MenuItem } from '../../components/ui/Menu'
import { waitingApproval } from '../../lib/timeline'
import { withStepPictures } from '../../lib/step-pictures'
import { visibleItems } from '../../lib/chat-window'
import { dotBubbleTimeline, dotChatWords } from '../../lib/dot-messages'
import { dotWorking, holdDotLine, type DotWorkingLine, type HeldDotLine } from '../../lib/dot-working'
import { DesktopDotComposer } from './DesktopComposer'
import { IconButton } from '../../components/ui/IconButton'
import { Button, Segmented, Switch } from '../../components/settings/ui'
import { chromeRightEdge } from '../../components/WindowChrome'
import { cx } from '../../components/ui/cx'
import { looksEmpty, useBoxText } from '../../components/composer/box-text'
import { ComposerHint } from '../../components/composer/ComposerHint'
import { QueueList } from '../../components/composer/QueueList'
import { useController } from '../../state/controller'
import { remoteCall } from './remote'
import oakAndEmber from '../sites/thumbs/oak-and-ember.webp'
import { DOT_APPS, IRIS_SHOT, dotChat, type Dot } from './data'
import { DotAppTile, DotAskCard, DotAvatar, DotStatusLine, EveryPicker, ModelChip, TRIGGER_ICON } from './parts'
import { DotModelFix, DotModelSetting, NEEDS_BUTTON, useNeedsModel } from './DotModelPicker'
import { SetupCards } from './SetupCards'
import { inSetup } from './setup'
import { addNote, answerJob, loadNotes, openDotsView, openEditLook, realDot, saveNote, sendToDot, setPinned, setTrigger, useDots, type DotsView } from './store'
import { appName } from './real'
import { InitiativeCards } from './InitiativeCards'
import { EditLookSheet } from './EditLookSheet'
import { openDotScreen } from './TakeControl'
import { hasOpenCard } from './setup-summary'
import { visiblyRunning } from '../../lib/auto-compact'
import type { Chat, TimelineItem } from '../../types'

primeShotImage(IRIS_SHOT.id, oakAndEmber)

export function DotChatView({ view, desktop = false }: { view: Extract<DotsView, { kind: 'chat' }>; desktop?: boolean }) {
  const s = useDots()
  const lastPanel = useRef(view.panel)
  if (view.panel) lastPanel.current = view.panel
  const { ui, state: app, dispatch, stop, sendQueuedNow, showToast } = useController()
  const dot = s.dots.find((d) => d.id === view.id)
  const [extra, setExtra] = useState<TimelineItem[]>([])
  useEffect(() => setExtra([]), [view.id])
  // A real dot's memory is read from its folder when the panel shows it.
  useEffect(() => {
    if (dot?.real && view.panel === 'memory') void loadNotes(dot.id)
  }, [dot?.id, view.panel])
  const realChat = dot?.real ? app.chats[dot.real.chatId] : undefined
  // A card waits for the user: what the user types is the user's answer (or anything else the user wants to say).
  const asking = !!realChat && hasOpenCard(realChat.timeline)
  // The user is looking at it: a finished turn no longer waits on the user in Needs you.
  useEffect(() => {
    if (realChat?.needsYou && !realChat.running) dispatch({ type: 'chat/mark-done', id: realChat.id })
  }, [realChat?.needsYou, realChat?.running])
  // A real dot draws its own chat (empty until its first turn); the preview's are built from fake data (setup.ts).
  const base = useMemo(() => (!dot ? null : dot.real ? (realChat ?? emptyChat(dot)) : dotChat(dot)), [dot?.id, dot?.setup, dot?.modelLabel, realChat])
  const asks = s.asks.filter((a) => a.dotId === view.id)
  const answered = asks.filter((a) => a.state !== 'waiting')
  // Its words without Helm's tool markup (a model may quote the setup tool's answer; the card is drawn from the tool call).
  const rawTimeline = base?.timeline
  const timeline = useMemo(() => dotBubbleTimeline(extra.length ? [...(rawTimeline ?? []), ...extra] : rawTimeline ?? []), [rawTimeline, extra])
  const chat = useMemo(() => (base ? { ...base, timeline } : null), [base, timeline])
  const visible = useMemo(() => chat && withStepPictures(chat), [chat])
  const column = useRef<HTMLDivElement>(null)
  const mentions = useMentionWords(s.dots, view.id)
  if (!dot || !chat || !visible) return null
  const waiting = asks.find((a) => a.state === 'waiting')
  const panel = view.panel
  const setPanel = (p: typeof panel) => openDotsView({ ...view, panel: p })
  const conversation = desktop || app.settings.appearance.layout === 'codex'
  const dotColor = blobColor(dot.look.color)
  const whiteDot = dotColor === '#ffffff'
  // Each message the user sends makes the bot in the header hop.
  const sent = visible.timeline.reduce((n, it) => (it.kind === 'user' ? n + 1 : n), 0)

  const send = (text: string, attachments?: string[]) => {
    if (dot.real) {
      // Typing below a question is the same as writing in its custom row.
      // Confirmation cards and approvals still require their explicit picks.
      const last = timeline.findLast((item) => item.kind === 'dot-setup' || (item.kind === 'user' && !item.steer))
      if (text.trim() && realChat && last?.kind === 'dot-setup' && last.proposal.cards[0]?.kind === 'question' && last.answers?.[0] === undefined) {
        dispatch({ type: 'chat/dot-setup-answer', id: realChat.id, itemId: last.id, index: 0, answer: text.trim(), sent: true })
      }
      return sendToDot(dot.id, text, undefined, attachments)
    }
    // Its first question is still open: what the user types is the user's answer.
    if (dot.setup?.step === 0 && dot.setup.job === undefined) return answerJob(dot.id, text)
    const at = Date.now()
    setExtra((x) => [...x, { kind: 'user', id: `u${at}`, at, text }])
    window.setTimeout(() => setExtra((x) => [...x, { kind: 'text', id: `a${at}`, done: true, text: `Got it. I’ll start on that now and tell you here when it’s done.` }]), 700)
  }
  const onStop = visiblyRunning(realChat) && realChat ? () => stop(realChat.id) : undefined
  const queueItem = (itemId: string, action: 'send' | 'remove') => {
    if (!realChat) return
    if (realChat.remote) void remoteCall('queueItem', [dot.id, itemId, action], showToast)
    else if (action === 'send') sendQueuedNow(realChat.id, itemId)
    else dispatch({ type: 'queue/remove', id: realChat.id, itemId })
  }

  return (
    <div className="flex h-full min-w-0 flex-1 @container" data-dot-chat={dot.id} data-dots-chat-mode={conversation || undefined}
      style={{ '--dot-color': dotColor, '--dot-bubble-text': whiteDot ? BLOB_EYE : '#fff' } as React.CSSProperties}
      data-dot-white={whiteDot || undefined}>
      {s.editing === dot.id && <EditLookSheet dot={dot} />}
      {/* The dot's own messages are soft grey bubbles (its chat only; ChatView marks them). */}
      <div ref={column} className="relative flex min-w-0 flex-1 flex-col [&_[data-answer-text]]:w-fit [&_[data-answer-text]]:max-w-[86%] [&_[data-answer-text]]:rounded-[18px] [&_[data-answer-text]]:bg-ink/[0.07] [&_[data-answer-text]]:px-[14px] [&_[data-answer-text]]:py-[9px]">
        {conversation ? <DesktopDotHeader dot={dot} chat={chat} onDetails={() => setPanel(panel ? null : 'activity')} detailsOpen={!!panel}
          onComputer={s.computers && dot.real ? () => openDotScreen({ dot: dot.id, control: false }) : undefined} /> : (
        <header className="drag caption-pad flex h-[40px] shrink-0 items-center gap-[8px] pr-[10px]" style={{ paddingLeft: ui.sidebarOpen ? 14 : chromeRightEdge() }}>
          <DotAvatar dot={dot} size={20} hop={sent} />
          <h1 className="shrink-0 text-[13.5px] font-medium text-fg">{dot.name}</h1>
          <DotStatusLine dot={dot} className="min-w-0" />
          <span className="ml-auto flex shrink-0 items-center gap-[2px]">
            {s.computers && dot.real && (
              <IconButton label={`Watch ${dot.name}’s computer`} onClick={() => openDotScreen({ dot: dot.id, control: false })}>
                <MonitorPlay size={15} strokeWidth={1.5} />
              </IconButton>
            )}
            <IconButton label="Schedules and events" onClick={() => openDotsView({ kind: 'schedule', id: dot.id })}>
              <CalendarClock size={15} strokeWidth={1.5} />
            </IconButton>
            <IconButton label={panel ? 'Hide details' : 'Show details'} active={!!panel} onClick={() => setPanel(panel ? null : 'activity')}>
              <PanelRight size={15} strokeWidth={1.5} />
            </IconButton>
          </span>
        </header>
        )}
        <InlineWords.Provider value={mentions}>
        <StreamStyle.Provider value="sentences">
        <ChatView
          chat={visible}
          before={conversation && visible.timeline.length > 0 ? undefined : <DotIntro dot={dot} />}
          dotConversation
          status={<DotWorking chat={visible} dot={dot} />}
          after={dot.setup && inSetup(dot) ? <SetupCards dot={dot} /> : dot.initiative?.some((card) => !card.dismissed) ? <InitiativeCards dot={dot} /> : undefined}
          footer={
            <>
              {answered.map((a) => (
                <DotAskCard key={a.id} ask={a} dot={dot} className="mb-[10px]" />
              ))}
              {waiting && <DotAskCard ask={waiting} dot={dot} className="mb-[10px]" />}
              {realChat?.queue?.length ? (
                <QueueList
                  items={realChat.queue}
                  running={realChat.running}
                  paused={!!realChat.queuePaused}
                  quietSince={!realChat.remote && realChat.running && realChat.waiting && realChat.waiting.on !== 'tool' ? realChat.waiting.since : undefined}
                  onSendNow={(id) => queueItem(id, 'send')}
                  onRemove={(id) => queueItem(id, 'remove')}
                />
              ) : null}
              {conversation
                ? <DesktopDotComposer dot={dot} onSend={send} onStop={onStop} busy={visiblyRunning(realChat)} remote={!!realChat?.remote}
                    asking={asking || (!!dot.setup && dot.setup.step === 0 && dot.setup.job === undefined)} />
                : <DotComposer dot={dot} onSend={send} onStop={onStop} asking={asking} />}
            </>
          }
        />
        </StreamStyle.Provider>
        </InlineWords.Provider>
        {conversation && <BubbleHover root={column} chatId={chat.id} />}
      </div>
      <div className="dot-details shrink-0 overflow-hidden" data-open={!!panel} inert={!panel}>
        {lastPanel.current && (conversation ? (
          <aside className="dots-bot-panel flex h-full w-[280px] flex-col" aria-label={`${dot.name}’s details`} data-dot-panel={panel ?? undefined}>
            {/* the right panel: settings and close on top, the bot big with its name, two tabs. */}
            <div className="drag flex h-[54px] shrink-0 items-center justify-between px-[12px]">
              <button type="button" onClick={() => openEditLook(dot.id)} aria-label={`Change ${dot.name}’s look`} title="Change its look" className="dots-round-button no-drag grid size-[36px] place-items-center rounded-full transition-[background-color] duration-150" data-dot-panel-settings>
                <Settings size={17} strokeWidth={1.7} />
              </button>
              <button type="button" onClick={() => setPanel(null)} aria-label="Close details" title="Close" className="dots-round-button no-drag grid size-[36px] place-items-center rounded-full transition-[background-color] duration-150" data-dot-panel-close>
                <X size={17} strokeWidth={1.7} />
              </button>
            </div>
            <div data-nav-scroll={lastPanel.current} className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[16px] pb-[20px]">
              <div className="flex flex-col items-center">
                <DotAvatar dot={dot} size={74} />
                <div className="mt-[12px] max-w-full truncate text-[18px] leading-[24px] font-medium text-[var(--soft-text)]" data-dot-panel-name>{dot.name}</div>
                <div role="tablist" aria-label="Details" className="mt-[14px] flex gap-[4px]">
                  {([['activity', 'Activity'], ['memory', 'Library']] as const).map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={lastPanel.current === id} onClick={() => setPanel(id)} className={cx('dots-panel-tab h-[30px] rounded-full px-[12px] text-[14px] leading-[20px]', lastPanel.current === id && 'is-on')} data-dot-panel-tab={id}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {lastPanel.current === 'activity' ? <Activity dot={dot} soft /> : <Memory dot={dot} noteId={view.note} />}
            </div>
          </aside>
          ) : (
          <aside className="flex h-full w-[min(320px,42cqw)] flex-col border-l border-line2 bg-app" aria-label={`${dot.name}’s details`} data-dot-panel={panel ?? undefined}>
            <div className="drag flex h-[40px] shrink-0 items-center px-[14px]">
              <div className="no-drag">
                <Segmented
                  label="Details"
                  value={lastPanel.current}
                  options={[
                    { id: 'activity', label: 'Activity' },
                    { id: 'memory', label: 'Memory' }
                  ]}
                  onChange={(p) => setPanel(p)}
                />
              </div>
            </div>
            <div data-nav-scroll={lastPanel.current} className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[14px] pb-[20px]">{lastPanel.current === 'activity' ? <Activity dot={dot} /> : <Memory dot={dot} noteId={view.note} />}</div>
          </aside>
        ))}
      </div>
    </div>
  )
}

function DesktopDotHeader({ dot, chat, onDetails, detailsOpen, onComputer }: {
  dot: Dot
  chat: Chat
  onDetails: () => void
  detailsOpen: boolean
  onComputer: (() => void) | undefined
}) {
  const { host, showToast } = useController()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const items = visibleItems(chat)
  const canCopy = items.some((item) => item.kind === 'text' || (item.kind === 'user' && !item.trigger && !item.goalTurn))
  const copy = async () => {
    const words = dotChatWords(items, dot.name)
    try {
      if (!host.copyText) throw new Error('Clipboard unavailable')
      await host.copyText(words)
      showToast('Conversation copied. Paste it anywhere to share it.')
    } catch {
      showToast('Tinihero could not copy the conversation.')
    }
  }
  return (
    // The header floats over the conversation (its pill and Share sit on the messages as they scroll under).
    <header className="drag absolute inset-x-0 top-0 z-10 grid h-[54px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-[12px] px-[12px]" data-dots-desktop-header>
      <span aria-hidden />
      {/* the centred pill: the bot and its name (its menu: pin, character, activity, schedules). */}
      <h1 className="min-w-0">
        <button
          type="button" ref={anchor} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
          className="dots-title-pill no-drag mx-auto flex h-[38px] max-w-[260px] items-center gap-[9px] rounded-full pr-[15px] pl-[8px] text-[14.25px]"
          data-dots-title-pill
        >
          {/* Working, its bot in the pill works too (rocks, looks around); idle it stands still. */}
          <span aria-hidden className="flex"><DotAvatar dot={dot} size={23} live={dot.status === 'working'} /></span>
          <span className="min-w-0 truncate">{dot.name}</span>
        </button>
      </h1>
      <div className="no-drag ml-auto flex items-center gap-[8px]">
        <button
          type="button"
          onClick={() => void copy()}
          disabled={!canCopy}
          className="dots-share-pill h-[35px] rounded-full px-[17px] text-[14.25px] disabled:opacity-45"
          title="Copy this conversation to share it"
          data-dots-share
        >
          Share
        </button>
      </div>
      <Menu open={open} onClose={() => setOpen(false)} anchor={anchor} label={dot.name} look="soft">
        <MenuItem icon={<Pin size={15} />} label={dot.pinned ? 'Unpin' : 'Pin'} onSelect={() => { setOpen(false); void setPinned(dot.id, !dot.pinned) }} />
        <MenuItem icon={<Pencil size={15} />} label="Change character" onSelect={() => { setOpen(false); openEditLook(dot.id) }} />
        <MenuItem icon={<PanelRight size={15} />} label={detailsOpen ? 'Hide details' : 'Activity and memory'} onSelect={() => { setOpen(false); onDetails() }} />
        <MenuItem icon={<CalendarClock size={15} />} label="Schedules and events" onSelect={() => { setOpen(false); openDotsView({ kind: 'schedule', id: dot.id }) }} />
        {onComputer && <MenuItem icon={<MonitorPlay size={15} />} label="Watch computer" onSelect={() => { setOpen(false); onComputer() }} />}
        <MenuItem icon={<Copy size={15} />} label="Copy chat" disabled={!canCopy} onSelect={() => { setOpen(false); void copy() }} />
      </Menu>
    </header>
  )
}

/** The working line, held at least DOT_LINE_MIN_MS once shown (holdDotLine): a quick step never flashes. */
function useHeldDotLine(chat: Chat): DotWorkingLine | null {
  const now = dotWorking(chat)
  const [held, setHeld] = useState<HeldDotLine | null>(null)
  const [tick, setTick] = useState(0)
  // Switch to the quiet writing caption immediately once the answer starts.
  const r = holdDotLine(held, now, now !== null, Date.now())
  useLayoutEffect(() => {
    if (r.held !== held) setHeld(r.held)
    if (r.wakeAt === undefined) return
    const timer = window.setTimeout(() => setTick((n) => n + 1), Math.max(0, r.wakeAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [r.held, r.wakeAt, tick])
  return r.held?.line ?? null
}

/** The first row in this turn, also occupied by the finished work summary. */
function DotWorking({ chat, dot }: { chat: Chat; dot: Dot }) {
  const line = useHeldDotLine(chat)
  if (!line) {
    const waiting = waitingApproval(chat)
    return (
      <div data-dot-writing>
        <ActivityLine line={{ key: 'writing', text: waiting ? 'Needs your approval' : 'Writing the answer', active: !waiting }} steady />
      </div>
    )
  }
  return (
    <div className="flex items-center gap-[10px] font-medium" data-dot-working>
      <span className="flex shrink-0" aria-hidden><DotAvatar dot={dot} size={28} state={line.quiet ? 'idle' : line.typing ? 'typing' : 'thinking'} calm /></span>
      {/* Code's one-slot line crossfades the words in place. */}
      <div className="chat-thinking min-w-0" data-dot-thinking>
        <ActivityLine line={{ key: `dot:${line.label}`, text: line.label, active: !line.quiet }} />
      </div>
    </div>
  )
}

/** A real dot before its first turn: its chat, not made yet (the first send makes it). */
function emptyChat(dot: Dot) {
  const at = Date.now()
  return { id: dot.real!.chatId, projectId: null, dir: dot.real!.dir, title: dot.name, brain: dot.brain, access: 'full' as const, model: dot.model, timeline: [], running: false, needsYou: false, createdAt: at, updatedAt: at }
}

/** Above the first message: the dot itself. */
function DotIntro({ dot }: { dot: Dot }) {
  const needs = useNeedsModel(dot.id)
  // ChatGPT's dot chat: the character centred on top (click it to change its look), its name in a pill.
  return (
    <div className="flex flex-col items-center pt-[18px] pb-[26px] text-center" data-dot-intro>
      <button type="button" onClick={() => openEditLook(dot.id)} aria-label={`Change ${dot.name}’s look`} className="group relative rounded-[50%]" data-dot-edit-look-open>
        <DotAvatar dot={dot} size={72} />
        <span className="absolute -right-[2px] -bottom-[2px] grid h-[22px] w-[22px] place-items-center rounded-[50%] border border-line2 bg-pop text-fg3 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
          <Pencil size={11} strokeWidth={1.8} />
        </span>
      </button>
      <div className="mt-[10px] rounded-full bg-ink/[0.07] px-[14px] py-[5px] text-[14px] font-medium text-fg" data-dot-name-pill>
        {dot.name}
      </div>
      <p className="mt-[8px] max-w-[360px] text-[13px] leading-[19px] text-fg3" data-dot-needs-model={needs || undefined}>
        {needs ? 'I’m ready to work for you. To think by myself I need ChatGPT, Claude, an API key or a local model.' : dot.role}
      </p>
      <div className="mt-[10px] flex items-center gap-[8px]">
        {needs ? <DotModelFix dotId={dot.id} label="Connect a model" className={NEEDS_BUTTON} /> : !inSetup(dot) && <ModelChip dot={dot} />}
        {!dot.real && (
          <span className="inline-flex h-[24px] items-center gap-[6px] rounded-[7px] border border-line2 px-[8px] text-[12px] text-fg2">
            <Laptop size={13} strokeWidth={1.5} />
            {dot.computer.where}
          </span>
        )}
      </div>
    </div>
  )
}

/** The message box: Helm's composer shape, the send button in the dot's own color. */
function DotComposer({ dot, onSend, onStop, asking = false }: { dot: Dot; onSend: (text: string) => void; onStop?: (() => void) | undefined; asking?: boolean }) {
  const [text, setText] = useBoxText('')
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const go = () => {
    const t = text.trim()
    if (!t) return
    onSend(t)
    setText('')
  }
  const hint = asking ? 'Pick an answer above or type your own' : (dot.setup?.step === 0 && dot.setup.job === undefined) || (dot.real && !dot.real.setupDone) ? `Tell ${dot.name} what to do` : `Message ${dot.name}`
  return (
    <div className="rounded-[14px] border border-line3 bg-raised transition-colors duration-150 focus-within:border-fg4" data-dot-composer>
      <div className="relative">
      <textarea
        ref={ref}
        value={text}
        rows={2}
        aria-label={`Message ${dot.name}`}
        aria-placeholder={hint}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            go()
          }
        }}
        className="block w-full resize-none bg-transparent px-[14px] pt-[12px] text-[14px] leading-[21px] text-fg"
      />
      <ComposerHint text={hint} show={looksEmpty(text)} className="px-[14px] pt-[12px] text-[14px] leading-[21px] text-fg4" />
      </div>
      <div className="flex items-center gap-[6px] px-[8px] pt-[4px] pb-[8px]">
        <IconButton label="Add a file" tooltipSide="top">
          <Paperclip size={15} strokeWidth={1.5} />
        </IconButton>
        {!inSetup(dot) && <ModelChip dot={dot} className="h-[26px] border-transparent" />}
        {onStop && (
          <IconButton label="Stop" onClick={onStop} className="ml-auto">
            <Square size={10} strokeWidth={0} fill="currentColor" />
          </IconButton>
        )}
        <button
          type="button"
          aria-label="Send"
          onClick={go}
          disabled={!text.trim()}
          className={cx(!onStop && 'ml-auto', 'grid h-[30px] w-[30px] place-items-center rounded-[10px] bg-voice text-voice-ink hover:bg-voice-hi disabled:opacity-40')}
          data-dot-send
        >
          <ArrowUp size={16} strokeWidth={2} />
        </button>
      </div>
    </div>
  )
}

function PanelSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-[18px]">
      <div className="mb-[8px] flex h-[22px] items-center justify-between px-[2px]">
        <h3 className="text-[12.5px] text-fg3">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

/** the "Suggested" card: what Helm can do for this dot in one click. Hide keeps it folded away (this computer). */
function Suggested({ dot }: { dot: Dot }) {
  const [hidden, setHidden] = useState(() => readHidden())
  if (hidden) return null
  const hide = () => {
    setHidden(true)
    try { localStorage.setItem(SUGGESTED_KEY, '1') } catch { /* this session only */ }
  }
  const rows: { icon: ReactNode; label: string; run: () => void; id: string }[] = [
    { id: 'routine', icon: <Clock3 size={16} strokeWidth={1.6} />, label: 'Create a routine', run: () => openDotsView({ kind: 'schedule', id: dot.id }) },
    { id: 'look', icon: <Pencil size={16} strokeWidth={1.6} />, label: 'Change its look', run: () => openEditLook(dot.id) }
  ]
  return (
    <SoftSection title="Suggested" action={<button type="button" onClick={hide} className="dots-panel-link text-[14px]" data-dot-suggested-hide>Hide</button>}>
      <div className="dots-panel-card overflow-hidden rounded-[12px] py-[4px]" data-dot-suggested>
        {rows.map((r) => (
          <button key={r.id} type="button" onClick={r.run} className="dots-panel-row flex h-[40px] w-full items-center gap-[10px] px-[12px] text-left" data-dot-suggested-row={r.id}>
            <span className="shrink-0 text-[var(--soft-dim)]">{r.icon}</span>
            <span className="min-w-0 flex-1 truncate text-[14.5px] text-[var(--soft-text)]">{r.label}</span>
            <ChevronRight size={15} strokeWidth={1.6} className="shrink-0 text-[var(--soft-dim)]" />
          </button>
        ))}
      </div>
    </SoftSection>
  )
}
const SUGGESTED_KEY = 'helm.dots.suggested-hidden'
function readHidden(): boolean {
  try { return localStorage.getItem(SUGGESTED_KEY) === '1' } catch { return false }
}

function SoftSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-[22px]">
      <div className="mb-[8px] flex h-[22px] items-center justify-between px-[2px]">
        <h3 className="text-[14px] font-normal text-[var(--soft-dim)]">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

function Activity({ dot, soft = false }: { dot: Dot; soft?: boolean }) {
  if (soft) return <SoftActivity dot={dot} />
  return (
    <div data-dot-activity>
      <div className="mt-[8px] flex items-center gap-[12px] rounded-[14px] border border-line2 bg-raised p-[12px]">
        <DotAvatar dot={dot} size={44} />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium text-fg">{dot.name}</div>
          <DotStatusLine dot={dot} short className="mt-[1px]" />
        </div>
      </div>
      <p className="mt-[8px] px-[2px] text-[12.5px] leading-[18px] text-fg3">{dot.doing}</p>

      <PanelSection
        title="Starts on its own"
        action={
          dot.triggers.length > 0 && <button type="button" onClick={() => openDotsView({ kind: 'schedule', id: dot.id })} className="h-[22px] rounded-[6px] px-[6px] text-[12px] text-fg3 hover:text-fg">
            Edit
          </button>
        }
      >
        {dot.triggers.length === 0 && <NothingYet dot={dot} what="when it runs" />}
        <div className={cx('overflow-hidden rounded-[12px] border border-line2 bg-raised', dot.triggers.length === 0 && 'hidden')}>
          {dot.triggers.map((t, i) => {
            const I = TRIGGER_ICON[t.kind]
            return (
              <div key={t.id} className={cx('flex items-center gap-[10px] px-[11px] py-[9px]', i > 0 && 'border-t border-line')}>
                <I size={14} strokeWidth={1.5} className={cx('shrink-0', t.on ? 'text-fg2' : 'text-fg4')} />
                <div className="min-w-0 flex-1">
                  <div className={cx('truncate text-[13px]', t.on ? 'text-fg' : 'text-fg3')}>{t.when}</div>
                  <div className="flex min-w-0 items-center gap-[5px] truncate text-[12px] text-fg4">
                    {t.on ? (t.next === 'Watching' ? 'Watching' : `Next ${t.next}`) : 'Paused'}
                    {dot.real && t.every !== undefined && (
                      <>
                        <span>·</span>
                        <EveryPicker dotId={dot.id} watchId={t.id} every={t.every} />
                      </>
                    )}
                  </div>
                </div>
                <Switch checked={t.on} label={t.when} onChange={(v) => setTrigger(dot.id, t.id, v)} />
              </div>
            )
          })}
        </div>
      </PanelSection>

      {DOTS_COMPUTER_ENABLED && !inSetup(dot) && !dot.real && (
        <PanelSection title="Its computer">
          <ComputerCard dot={dot} />
        </PanelSection>
      )}

      <PanelSection title="Apps">
        {dot.apps.length === 0 && <NothingYet dot={dot} what="which apps it needs" />}
        <div className={cx('overflow-hidden rounded-[12px] border border-line2 bg-raised', dot.apps.length === 0 && 'hidden')}>
          {dot.apps.map((id, i) => {
            const a = DOT_APPS.find((x) => x.id === id)
            return (
              <div key={id} className={cx('flex items-center gap-[10px] px-[11px] py-[8px]', i > 0 && 'border-t border-line')}>
                {a ? <DotAppTile app={id} size={24} /> : <span className="grid h-[24px] w-[24px] shrink-0 place-items-center rounded-[7px] border border-line2 bg-app text-[11px] text-fg3">{id.slice(0, 1).toUpperCase()}</span>}
                <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{appName(id)}</span>
                <span className="truncate text-[11.5px] text-fg4">{dot.real ? 'Its own' : (a?.account ?? 'Connected')}</span>
              </div>
            )
          })}
        </div>
      </PanelSection>

      <PanelSection title="Its AI">{realDot(dot.id) ? <DotModelSetting dotId={dot.id} /> : inSetup(dot) ? <NothingYet dot={dot} what="which AI to use" /> : <ModelChip dot={dot} />}</PanelSection>
    </div>
  )
}

/** The panel's Activity in the layout: Suggested, then what starts it, its computer, its apps and its AI as cards. */
function SoftActivity({ dot }: { dot: Dot }) {
  const s = useDots()
  const awake = dot.computer.state === 'awake'
  const watch = s.computers && dot.real ? () => openDotScreen({ dot: dot.id, control: false }) : undefined
  return (
    <div data-dot-activity>
      <Suggested dot={dot} />
      {dot.triggers.length > 0 && (
        <SoftSection title="Starts on its own" action={<button type="button" onClick={() => openDotsView({ kind: 'schedule', id: dot.id })} className="dots-panel-link text-[14px]">Edit</button>}>
          <div className="dots-panel-card overflow-hidden rounded-[12px]">
            {dot.triggers.map((t, i) => {
              const I = TRIGGER_ICON[t.kind]
              return (
                <div key={t.id} className={cx('flex items-center gap-[10px] px-[12px] py-[9px]', i > 0 && 'border-t border-line')}>
                  <I size={16} strokeWidth={1.6} className={cx('shrink-0', t.on ? 'text-[var(--soft-dim)]' : 'text-fg4')} />
                  <div className="min-w-0 flex-1">
                    <div className={cx('truncate text-[14px]', t.on ? 'text-[var(--soft-text)]' : 'text-[var(--soft-dim)]')}>{t.when}</div>
                    <div className="truncate text-[12.5px] text-[var(--soft-dim)]">{t.on ? (t.next === 'Watching' ? 'Watching' : `Next ${t.next}`) : 'Paused'}</div>
                  </div>
                  <Switch checked={t.on} label={t.when} onChange={(v) => setTrigger(dot.id, t.id, v)} />
                </div>
              )
            })}
          </div>
        </SoftSection>
      )}
      {DOTS_COMPUTER_ENABLED && <SoftSection title="Computer">
        <button type="button" disabled={!watch} onClick={watch} className="dots-panel-card dots-panel-row flex w-full items-center gap-[12px] rounded-[12px] px-[12px] py-[10px] text-left disabled:cursor-default" data-dot-panel-computer>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14.5px] text-[var(--soft-text)]">Its computer</span>
            <span className="block truncate text-[13px] text-[var(--soft-dim)]">{awake ? `Awake · ${dot.computer.showing}` : 'Asleep'}</span>
          </span>
          <span className="dots-panel-thumb grid h-[40px] w-[64px] shrink-0 place-items-center rounded-[8px]" aria-hidden>
            <span className="opacity-60"><DotAvatar dot={{ ...dot, status: 'idle' }} size={22} live={false} /></span>
          </span>
        </button>
      </SoftSection>}
      {dot.apps.length > 0 && (
        <SoftSection title="Apps">
          <div className="dots-panel-card overflow-hidden rounded-[12px]">
            {dot.apps.map((id, i) => (
              <div key={id} className={cx('flex h-[40px] items-center gap-[10px] px-[12px]', i > 0 && 'border-t border-line')}>
                {DOT_APPS.some((x) => x.id === id) ? <DotAppTile app={id} size={22} /> : <span className="grid size-[22px] shrink-0 place-items-center rounded-[6px] text-[11px] text-[var(--soft-dim)]">{id.slice(0, 1).toUpperCase()}</span>}
                <span className="min-w-0 flex-1 truncate text-[14px] text-[var(--soft-text)]">{appName(id)}</span>
              </div>
            ))}
          </div>
        </SoftSection>
      )}
      <SoftSection title="Its AI">{realDot(dot.id) ? <DotModelSetting dotId={dot.id} /> : inSetup(dot) ? <NothingYet dot={dot} what="which AI to use" /> : <ModelChip dot={dot} />}</SoftSection>
    </div>
  )
}

/** A section a new dot has not asked about yet: it fills in as the user answers in the chat. */
function NothingYet({ dot, what }: { dot: Dot; what: string }) {
  return (
    <div className="rounded-[12px] border border-dashed border-line3 px-[12px] py-[11px] text-[12.5px] leading-[18px] text-fg4" data-dot-nothing-yet>
      {dot.setup ? `${dot.name} asks you ${what} in the chat.` : 'Nothing yet.'}
    </div>
  )
}

/** A small picture of what the dot's computer shows now: the site it checked, its terminal, or asleep. */
function ComputerCard({ dot }: { dot: Dot }) {
  const { showToast } = useController()
  const awake = dot.computer.state === 'awake'
  return (
    <div className="overflow-hidden rounded-[12px] border border-line2 bg-raised" data-dot-computer={dot.computer.state}>
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-tile">
        {dot.id === 'iris' ? (
          <div className="absolute inset-[8px] overflow-hidden rounded-[7px] border border-line2 bg-app">
            <div className="flex h-[16px] items-center gap-[4px] border-b border-line2 px-[6px]">
              <span className="h-[5px] w-[5px] rounded-[50%] bg-ink/[0.2]" />
              <span className="h-[5px] w-[5px] rounded-[50%] bg-ink/[0.2]" />
              <span className="ml-[6px] h-[8px] flex-1 rounded-[4px] bg-ink/[0.06] px-[5px] text-[6.5px] leading-[8px] text-fg3">oakandember.example/visit</span>
            </div>
            <img src={oakAndEmber} alt="" draggable={false} className="h-[calc(100%-16px)] w-full object-cover object-top" />
          </div>
        ) : awake ? (
          <div className="absolute inset-[8px] overflow-hidden rounded-[7px] border border-line2 bg-app px-[8px] py-[6px] font-mono text-[8px] leading-[12px] text-fg3">
            <div className="text-fg2">~/brightside-site $ vercel logs --since 15m</div>
            <div>10:38 deploy 4f2c1e ready</div>
            <div className="text-red">10:39 POST /api/contact 500</div>
            <div className="text-red">Error: RESEND_KEY is not set</div>
            <div className="text-fg2">~/brightside-site $ git diff HEAD~1 -- src/app/api</div>
          </div>
        ) : (
          <div className="absolute inset-0 grid place-items-center">
            <span className="opacity-60">
              <DotAvatar dot={{ ...dot, status: 'idle' }} size={34} live={false} />
            </span>
          </div>
        )}
      </div>
      <div className="flex items-center gap-[8px] border-t border-line2 px-[11px] py-[8px]">
        <Laptop size={14} strokeWidth={1.5} className="shrink-0 text-fg3" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] text-fg">{dot.computer.where}</div>
          <div className="truncate text-[12px] text-fg4">{awake ? `Awake · ${dot.computer.showing}` : 'Asleep until its next job'}</div>
        </div>
        <Button className="h-[26px] px-[10px] text-[12px]" disabled={!awake} onClick={() => showToast(`Design preview: watching ${dot.name}’s screen comes with the real ${DOT_NAME.dots}.`)}>
          Watch
        </Button>
      </div>
    </div>
  )
}

function Memory({ dot, noteId }: { dot: Dot; noteId: string | undefined }) {
  const note = dot.notes.find((n) => n.id === noteId) ?? dot.notes[0]
  const [text, setText] = useState(note?.text ?? '')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [forget, setForget] = useState(false)
  useEffect(() => {
    setText(note?.text ?? '')
    setSaved(false)
    setProblem('')
    setForget(false)
  }, [note?.id])
  const changed = !!note && text !== note.text
  const structured = dot.notes.some((n) => !!memorySection(n.file))
  const edit = async (id: string, value: string) => {
    setBusy(true)
    setProblem('')
    try {
      await saveNote(dot.id, id, value)
      setSaved(true)
      setForget(false)
    } catch (e) {
      setProblem(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Memory could not be saved.')
    } finally {
      setBusy(false)
    }
  }
  const row = (n: typeof dot.notes[number]) => (
    <button
      key={n.id}
      type="button"
      onClick={() => openDotsView({ kind: 'chat', id: dot.id, panel: 'memory', note: n.id })}
      aria-current={n.id === note?.id ? 'true' : undefined}
      className={cx('flex w-full flex-col gap-[2px] border-t border-line px-[11px] py-[8px] text-left', n.id === note?.id ? 'bg-ink/[0.05]' : '')}
    >
      <span className="max-w-full truncate text-[13px] text-fg">{n.title}</span>
      <span className="max-w-full truncate text-[11.5px] text-fg4">{memorySection(n.file) ? `${n.text}${n.changes ? ` · as of ${n.updated.toLowerCase()}` : ''}` : n.updated}</span>
    </button>
  )
  return (
    <div data-dot-memory>
      <p className="mt-[8px] px-[2px] text-[12.5px] leading-[18px] text-fg3">{dot.name} uses this memory in future chats and jobs.</p>
      {dot.real && MEMORY_SECTIONS.map(([key, label]) => {
        const entries = dot.notes.filter((n) => memorySection(n.file) === key)
        return <section key={key} className="mt-[12px] overflow-hidden rounded-[12px] border border-line2 bg-raised">
          <h3 className="px-[11px] py-[7px] text-[12px] font-medium text-fg2">
            {label}
            {key === 'about' && <span className="font-normal text-fg4"> · shared by all your {DOT_NAME.Dots}</span>}
          </h3>
          {entries.length ? entries.map(row) : <p className="border-t border-line px-[11px] py-[7px] text-[12px] text-fg4">Nothing saved yet</p>}
        </section>
      })}
      <section className="mt-[12px] overflow-hidden rounded-[12px] border border-line2 bg-raised">
        <h3 className="px-[11px] py-[7px] text-[12px] font-medium text-fg2">Job and notes</h3>
        {dot.notes.filter((n) => !memorySection(n.file)).map(row)}
        <button
          type="button"
          onClick={() => openDotsView({ kind: 'chat', id: dot.id, panel: 'memory', note: addNote(dot.id) })}
          className="flex w-full items-center gap-[8px] border-t border-line px-[11px] py-[8px] text-left text-[12.5px] text-fg3 hover:text-fg"
        >
          <FilePlus2 size={14} strokeWidth={1.5} />
          New note
        </button>
      </section>
      {note && (
        <div className="mt-[12px]">
          <div className="mb-[6px] flex justify-between px-[2px] text-[12px] text-fg4">
            <span className="truncate">{note.title}</span>
            <span>{saved && !changed ? 'Saved' : changed ? 'Not saved yet' : ''}</span>
          </div>
          <textarea
            value={text}
            onChange={(e) => { setText(e.target.value); setSaved(false) }}
            aria-label={`Edit ${note.title}`}
            rows={5}
            className="selectable block w-full resize-none rounded-[10px] border border-line2 bg-raised px-[11px] py-[9px] text-[12.5px] leading-[19px] text-fg focus:border-focus"
            data-dot-note-editor
          />
          {(note.previously || note.savedBy || note.changes) && (
            <div className="mt-[6px] flex flex-col gap-[2px] px-[2px] text-[12px] leading-[17px] text-fg4" data-dot-memory-details>
              {note.previously && <span>Previously: {note.previously}</span>}
              {note.changes && <span>This changes over time, so {dot.name} looks it up again before relying on it.</span>}
              {note.savedBy && <span>Saved by {note.savedBy} · every one of your {DOT_NAME.Dots} knows it</span>}
            </div>
          )}
          <div className="mt-[8px] flex justify-end gap-[6px]">
            {memorySection(note.file) && <Button tone="ghost" disabled={busy} onClick={() => void edit(note.id, '')}>Delete entry</Button>}
            <Button tone="ghost" disabled={!changed || busy} onClick={() => setText(note.text)}>Undo changes</Button>
            <Button tone="primary" disabled={!changed || busy} onClick={() => void edit(note.id, text)}>Save</Button>
          </div>
        </div>
      )}
      {problem && <p role="alert" className="mt-[8px] text-[12px] text-danger">{problem}</p>}
      {structured && <div className="mt-[14px]">
        {forget ? <>
          <p className="text-[12px] text-fg3">Clear learned memory and the work log for {dot.name}?</p>
          <div className="mt-[6px] flex gap-[6px]">
            <Button tone="ghost" disabled={busy} onClick={() => setForget(false)}>Cancel</Button>
            <Button tone="primary" disabled={busy} onClick={() => void edit(FORGET_MEMORY, '')}>Forget memory</Button>
          </div>
        </> : <Button tone="ghost" onClick={() => setForget(true)}>Forget memory</Button>}
      </div>}
    </div>
  )
}
/** A dot's chat as the user reads it: no `[helm-dot-*]` lines in its words, and no reply left empty by that. */
/** "I sent you a question card: pick as many topics as fit": the card says it itself. */
