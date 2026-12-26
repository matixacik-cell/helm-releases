/**
 * The centered chat column: messages, folded tool rows, auto-scroll with a
 * "Jump to latest" pill, and the composer at the bottom.
 */
import { isDotSetup } from '@shared/dot-words'
import { DATA_NAME } from '@shared/edition'
import { ChatMemory } from '../features/memory/ChatParts'
import { InstructionsCard } from '../features/instructions/Card'
import { DotApproval, DotSetupItem } from '../features/dots/SetupProposal'
import { dotIdOfChat } from '@shared/dots'
import { DotMadeCard } from '../features/dots/DotMadeCard'
import { DotModelFix } from '../features/dots/DotModelPicker'
import { DotMemoryLine } from '../features/dots/DotMemoryLine'
import { TakeoverCard } from '../features/dots/TakeControl'
import { onApiKey } from '@shared/model-picker'
import { explainBilling } from '../lib/key-billing'
import { choiceOf, isArchived, isDotChat } from '../state/store'
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useFriendView } from '../state/friend-view'
import { flushSync } from 'react-dom'
import { ArrowDown, FileText, KeyRound, LogIn, RotateCcw } from 'lucide-react'
import type { LoginId } from '@shared/subscriptions'
import { useLogin } from '../lib/use-login'
import { dotTalkLine } from '../lib/dot-messages'
import { sameItemRow, type ItemRowProps } from '../lib/item-row'
import { bandOf, buildOffsets, chatRows, mergeSpans, type ChatRow as RowOfChat, type Span } from '../lib/virtual-rows'
import { RowKeyContext, RowViewContext, rowMemoryFor, useFresh, useRowState, type RowView } from '../lib/row-memory'
import { ANSWER_FOLD_MS } from './ui/AnswerFold'
import { Collapse } from './ui/Collapse'
import { ActivityLine, labelLine, useHeldActivityLine, type ActivityLineState } from './ui/ChatActivity'
import { TEXT_ZOOM } from '@shared/settings'
import { BUILTINS } from '../lib/slash'
import {
  INITIAL_AUTOSCROLL,
  isAtBottom,
  jumpToLatest,
  onContentGrow,
  onScroll,
  onUserScrollUp,
  showJumpPill,
  type AutoScrollState
} from '../lib/autoscroll'
import { useController } from '../state/controller'
import { isSubagent, isTurnStart, lastTurnStart, waitingApproval } from '../lib/timeline'
import { hiddenCount } from '../lib/chat-window'
import { dotTimeGroups, dotTimeLabel } from '../lib/dot-time'
import { rangesIn } from '../lib/find-highlight'
import { foldCase } from '../lib/find-in-chat'
import { FindBar } from '../features/find/FindBar'
import { useFindInChat } from '../features/find/use-find'
import { formatDuration, formatElapsed, slowWords } from '../lib/time'
import { turnEndIds } from '../lib/rewind'
import { UserMessage } from './UserMessage'
import { PlanCard } from './PlanCard'
import { ProposalCard } from '../features/automations/ProposalCard'
import { ReplyActionRow } from './ReplyActions'
import { ChatSourceChip } from './ChatSourceChip'
import { SourcesRow } from './SourceChip'
import { extractSources } from '../lib/sources'
import { turnText } from '../lib/rewind'
import type { Chat, TimelineItem } from '../types'
import { useLiveVoice } from './LiveSwitch'
import { Composer, ComposerFooter } from './Composer'
import { InlineWordsSeen, Markdown } from './Markdown'
import { liveStepLine, ToolGroup } from './ToolGroup'
import { ApprovalCard } from './ApprovalCard'
import { GeneratedImage } from './GeneratedImage'
import { ComputerSetupCard } from './ComputerSetupCard'
import { Counts } from './ChangesCard'
import { MorePictures, TurnFiles } from './TurnFiles'
import { artifactContext, artifactResults } from '../lib/chat-artifacts'
import { cx } from './ui/cx'
import { InlineThinking, LiveLine } from './Thinking'
import { COMPACTING_LABEL, lastTurnItems, liveDoing, quietWho, turnSeed, turnStartedAt, writingLabel } from '../lib/live-status'
import { AUTO_COMPACTING_LABEL } from '../lib/auto-compact'
import { dotRows } from '../lib/dot-working'
import { codeTurnActivity, compactLiveTurn, foldFinishedTurns, joinAdjacentTools, visibleActivityItem, type ActivityRow } from '../lib/chat-activity'
import { CODE_ACTIVITY_MIN_MS } from '../lib/working-line'
import { CitationChips } from '../features/knowledge/ChatParts'
import { SelectionBar } from './SelectionBar'
import { GoalDivider, GoalReachedCard } from '../features/goal/GoalParts'
import { BringBackCard } from '../features/copies/BringBackCard'
import { LockWaitHint } from './together/ChatPill'
import { PictureViewerProvider } from '../features/pictures/context'
import { pictureKey } from '../features/pictures/chat-pictures'
import { withStepPictures } from '../lib/step-pictures'
import { workspaceLook } from '../lib/workspace-look'

/** The chat column: the composer is 762px wide; messages sit in the same column. Settings > Appearance > Content width sets --column-max. */
export const COLUMN = 'mx-auto w-full max-w-[var(--column-max)] px-[16px]'
/** Following the latest: rows this far above the bottom may stay in the page while the view catches up. A jump further than this is not animated. */
const FOLLOW_REACH_PX = 2000

/** The "Working" pill sits this far into the bottom of the chat; the live line stays this much clear of it. */
const PILL_REACH_PX = 40
const PILL_CLEAR_PX = 24

const assistantGap = (prev: TimelineItem | undefined) => !prev ? '' : prev.kind === 'user' ? 'mt-[var(--reply-gap,20px)]' : 'mt-[var(--step-gap,12px)]'

/** Hidden e2e: counts renders per chat (split view: a pane must not re-render for another pane). */
declare global {
  var __helmChatRenders: Record<string, number> | undefined
}

/**
 * `footer` replaces the message box and what sits around it, `before` goes above the first message,
 * `after` below the last one (a new dot's setup cards, features/dots/SetupCards.tsx):
 * a friend's chat (features/friend-chat) brings its own footer and before.
 */
export const ChatView = memo(function ChatView({ chat: saved, footer, before, after, status, dotConversation = false }: { chat: Chat; footer?: ReactNode; before?: ReactNode; after?: ReactNode; /** A dot chat's own status line (its bot): drawn instead of Thinking and the live line. */ status?: ReactNode; dotConversation?: boolean }) {
  const chat = useMemo(() => withStepPictures(saved), [saved])
  if (globalThis.__helmChatRenders) globalThis.__helmChatRenders[chat.id] = (globalThis.__helmChatRenders[chat.id] ?? 0) + 1
  const { flags, state, dispatch, ui, setUi } = useController()
  const passage = ui.passage?.chatId === chat.id ? ui.passage : undefined
  const zoom = TEXT_ZOOM[state.settings.appearance.textSize]
  const codexLayout = state.settings.appearance.layout === 'codex'
  const workspace = workspaceLook(state.settings.appearance)
  const column = codexLayout ? 'desktop-chat-column' : COLUMN
  const activityRows = codexLayout && !footer && !isDotChat(chat)
  const scroller = useRef<HTMLDivElement | null>(null)
  const content = useRef<HTMLDivElement | null>(null)
  const auto = useRef<AutoScrollState>(INITIAL_AUTOSCROLL)
  const [pill, setPill] = useState(false)
  const lastTop = useRef(0)

  // Items a /clear put away are never drawn until Show.
  const floor = hiddenCount(chat)
  const voice = useLiveVoice()
  const inCall = voice?.chatId === chat.id && !dotConversation && !footer
  const waiting = chat.running && waitingApproval(chat)
  const activityPaused = activityRows && (waiting || !!chat.waiting)
  const activityTailIndex = activityRows ? chat.timeline.findLastIndex(visibleActivityItem) : -1
  const activityTail = activityTailIndex >= floor ? chat.timeline[activityTailIndex] : undefined
  const showActivity = !inCall && activityRows && chat.running && !chat.compacting && !activityPaused
  const work = showActivity ? codeTurnActivity(chat, floor) : undefined
  const answering = work?.kind === 'answer'
  // The subagent already has a visible step, including while its parent is working.
  const candidate: ActivityLineState | null = !work || (work.kind === 'step' && isSubagent(work.step)) ? null
    : work.kind === 'step' ? liveStepLine(work.step)
    : work.kind === 'writing' ? {
      ...labelLine(writingLabel(work.writing)),
      icon: work.writing.file ? 'edit' : undefined
    }
    : labelLine(answering ? 'Writing the answer' : 'Thinking')
  const liveActivity = useHeldActivityLine(candidate, {
    min: CODE_ACTIVITY_MIN_MS,
    notBefore: work?.kind === 'thinking' && work.lastToolEnd ? work.lastToolEnd + CODE_ACTIVITY_MIN_MS : undefined
  }, showActivity ? `${chat.id}:${lastTurnStart(chat)?.id ?? ''}` : undefined)
  const inlineThinking = chat.compacting ? (chat.autoCompact ? AUTO_COMPACTING_LABEL : COMPACTING_LABEL) : undefined
  // Hidden tool rows never change the spacing between the caption and the rows above it.
  const activityAnchor = liveActivity
    ? chat.timeline.findLast((item, i) => i >= floor && item.kind !== 'tools' && visibleActivityItem(item))
    : undefined
  const rows = useRef<RowsHandle | null>(null)
  const isStuck = useCallback(() => auto.current.stuck, [])

  // The live line keeps 24 pt clear of the "Working" pill; if the user scrolls it under the pill, the pill steps aside.
  const [clash, setClash] = useState(false)
  const clashShown = useRef(false)
  const checkClash = useRef(() => {})
  checkClash.current = () => {
    const box = scroller.current
    const line = activityRows && chat.running ? box?.querySelector<HTMLElement>('[data-tool-group="live"] .activity-line, [data-chat-thinking]') : null
    let next = false
    if (box && line) {
      const r = line.getBoundingClientRect()
      const b = box.getBoundingClientRect()
      // 2 px of slack: half-pixel line boxes must not flip it while the view follows the latest.
      next = r.bottom > b.bottom - PILL_REACH_PX - PILL_CLEAR_PX + 2 && r.top < b.bottom
    }
    if (next === clashShown.current) return
    clashShown.current = next
    setClash(next)
  }
  useLayoutEffect(() => checkClash.current())

  const metrics = () => {
    const el = scroller.current!
    return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
  }
  // React only hears about a scroll when the pill really changes.
  const pillShown = useRef(false)
  const update = useCallback((next: AutoScrollState) => {
    auto.current = next
    const el = scroller.current
    if (!el) return
    // Reading back: the browser keeps what the user is looking at still while rows above come and go.
    // Following the latest: Helm scrolls by itself, and the browser must not fight it.
    el.style.overflowAnchor = next.stuck ? 'none' : 'auto'
    const show = showJumpPill(next, metrics())
    if (show === pillShown.current) return
    pillShown.current = show
    setPill(show)
  }, [])
  // He answered a card a little above the latest: the view catches up along with the closing card, never in one step.
  const catchUp = useRef<{ from: number; since: number } | null>(null)
  const toBottom = (smooth = false) => {
    const el = scroller.current
    if (!el) return
    const c = catchUp.current
    const at = c ? Math.min(1, (performance.now() - c.since) / ANSWER_FOLD_MS) : 1
    if (at === 1) catchUp.current = null
    const top = c ? c.from + (el.scrollHeight - el.clientHeight - c.from) * at * at * (3 - 2 * at) : el.scrollHeight
    el.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' })
    if (dotConversation) {
      // A folding card can move the bottom up. That movement is still following.
      lastTop.current = el.scrollTop
      rowMemoryFor(chat.id).scroll = undefined
    }
    rows.current?.sync()
  }
  const revealedFileRow = useRef<string | undefined>(undefined)
  const revealTurnFiles = (item: TimelineItem | undefined) => {
    const box = scroller.current
    if (!box || item?.kind !== 'changes') return false
    const row = box.querySelector(`[data-turn-files="${CSS.escape(item.id)}"]`)
    if (!row) return false
    if (revealedFileRow.current === item.id) return true
    revealedFileRow.current = item.id
    // Let the card use the space beneath the reply before moving the reading position.
    const below = row.getBoundingClientRect().bottom + 8 - box.getBoundingClientRect().bottom
    if (below > 0) {
      const reduce = document.documentElement.dataset.motion === 'reduce' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
      box.scrollBy({ top: below, behavior: reduce ? 'auto' : 'smooth' })
    }
    return true
  }

  // Find in chat: this pane's own bar. It searches the timeline; a match off screen is scrolled to and drawn.
  const pane = useRef<HTMLDivElement | null>(null)
  const showItem = useCallback(
    (index: number) => {
      update(onUserScrollUp(auto.current))
      rows.current?.scrollToItem(index)
    },
    [update]
  )
  const isDrawn = useCallback((index: number) => rows.current?.isDrawn(index) ?? false, [])
  const find = useFindInChat({ chat, pane, scroller, content, isDrawn, showItem })

  // Keep the reading position on Back. A new message or /clear returns to the latest.
  const userMessages = chat.timeline.filter((item) => item.kind === 'user' && !item.goalTurn && !item.trigger)
  const userCount = userMessages.length
  const latestUser = userMessages.at(-1)?.id
  useLayoutEffect(() => {
    const saved = rowMemoryFor(chat.id).scroll
    const box = scroller.current
    if (box && saved?.users === userCount && saved.cleared === chat.hiddenThrough) {
      box.scrollTop = saved.top
      lastTop.current = box.scrollTop
      update(dotConversation && !isAtBottom(metrics(), 1)
        ? onUserScrollUp(INITIAL_AUTOSCROLL)
        : onScroll(INITIAL_AUTOSCROLL, metrics()))
      rows.current?.sync()
    } else {
      const away = box ? box.scrollHeight - box.clientHeight - box.scrollTop : 0
      if (box && away > 1 && away < box.clientHeight && box.querySelector('[data-answer-fold="closing"]')) {
        catchUp.current = { from: box.scrollTop, since: performance.now() }
        const follow = () => {
          if (!catchUp.current || !auto.current.stuck) return void (catchUp.current = null)
          toBottom()
          requestAnimationFrame(follow)
        }
        requestAnimationFrame(follow)
      }
      update(jumpToLatest())
      toBottom()
    }
  }, [chat.id, chat.hiddenThrough, dotConversation, latestUser, userCount, update])
  // Source chips use Find's virtual row navigation. A folded step may need a second paint.
  useLayoutEffect(() => {
    if (!passage) return
    const index = chat.timeline.findIndex(item => item.id === passage.itemId)
    if (index < floor) return setUi({ passage: undefined })
    showItem(index)
    let frame = 0
    let tries = 0
    const locate = () => {
      const row = content.current?.querySelector<HTMLElement>('[data-item="' + index + '"]') ??
        content.current?.querySelector<HTMLElement>('[data-item-id="' + CSS.escape(passage.itemId) + '"]')
      if (!row && ++tries < 30) {
        frame = requestAnimationFrame(locate)
        return
      }
      const message = chat.timeline[index]
      const box = scroller.current
      const needle = passage.match && (message?.kind === 'user' || message?.kind === 'text')
        ? foldCase(message.text.slice(...passage.match)) : ''
      const targets = content.current?.querySelectorAll('[data-item="' + index + '"]')
      const range = needle && targets && Array.from(targets).flatMap(el => rangesIn(el, needle))[0]
      if (range && box) {
        box.scrollTop += range.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * 0.4
      } else row?.scrollIntoView({ block: 'center' })
      if (document.documentElement.dataset.motion !== 'reduce') {
        row?.animate?.([{ backgroundColor: 'var(--color-chip)' }, { backgroundColor: 'transparent' }], 1400)
      }
      setUi({ passage: undefined })
    }
    frame = requestAnimationFrame(locate)
    return () => cancelAnimationFrame(frame)
  }, [passage, floor, showItem, setUi, chat.timeline])

  const showCleared = () => dispatch({ type: 'chat/show-cleared', id: chat.id })

  // Keep the latest Dot message, working line or card at the natural end before paint.
  // This includes folds and the handoff from the working line to the reply.
  useLayoutEffect(() => {
    if (dotConversation && auto.current.stuck) toBottom()
  })

  // The turn ends: the reply row, the "Worked for" row and the rows' new sizes land in this commit. Following the
  // latest, the view is put back at the bottom before this frame paints, so the answer never steps (a 79.5 px jump at
  // the end of a Code turn).
  const wasRunning = useRef(chat.running)
  useLayoutEffect(() => {
    const ended = wasRunning.current && !chat.running
    wasRunning.current = chat.running
    if (dotConversation || !ended || !auto.current.stuck || revealTurnFiles(chat.timeline.at(-1))) return
    toBottom()
    // The list may draw its new rows on the next frame: pin again then, still before that frame paints.
    const raf = requestAnimationFrame(() => auto.current.stuck && toBottom())
    return () => cancelAnimationFrame(raf)
  }, [chat.running])

  // Content grows (streaming text, new tool rows): follow it if stuck.
  // While the user reads back, the list also grows when a row is measured for the first time: that is not news.
  const tail = useRef(chat.timeline.at(-1))
  tail.current = chat.timeline.at(-1)
  const lastNews = useRef(tail.current)
  useEffect(() => {
    const el = content.current
    if (!el) return
    let last = el.offsetHeight
    const ro = new ResizeObserver(() => {
      checkClash.current()
      const h = el.offsetHeight
      if (dotConversation && auto.current.stuck) {
        last = h
        toBottom()
        return
      }
      if (h <= last) {
        last = h
        // Shorter (a code card folded): there may be nothing left to jump to, and no scroll event says so.
        update(auto.current)
        return
      }
      last = h
      if (!auto.current.stuck && tail.current === lastNews.current) return
      lastNews.current = tail.current
      const r = onContentGrow(auto.current)
      if (r.scroll && !revealTurnFiles(tail.current)) toBottom()
      update(r.state)
    })
    ro.observe(el)
    // A shorter view (a smaller window, a taller message box) keeps the latest message in sight too.
    const box = scroller.current
    let boxHeight = box?.clientHeight ?? 0
    const view = new ResizeObserver(() => {
      const h = box?.clientHeight ?? 0
      const shorter = h < boxHeight
      boxHeight = h
      if (auto.current.stuck && (dotConversation || shorter)) toBottom()
    })
    if (box) view.observe(box)
    // Rows measured and the message box sized between the jump to the latest (a layout effect) and
    // these watchers starting: that growth was never seen, so catch up once if it follows the latest.
    if (auto.current.stuck) toBottom()
    return () => {
      ro.disconnect()
      view.disconnect()
    }
    // chat.id: the chat body is keyed by it, so a switch makes a new element to watch.
  }, [update, chat.id, dotConversation])

  // Scrolling: at most one read per frame, from a passive listener.
  const onScrollFrame = useRef(() => {})
  onScrollFrame.current = () => {
    if (!scroller.current) return
    // Only a real move up can unstick: a scroll event that lands after a burst of new content
    // (a card, the reply row, a fold) must not, or the view stops following mid-turn.
    const m = metrics()
    const up = m.scrollTop < lastTop.current - 1
    lastTop.current = m.scrollTop
    if (dotConversation) {
      if (isAtBottom(m, 1)) update(INITIAL_AUTOSCROLL)
      else if (up) update(onUserScrollUp(auto.current))
    } else if (up || isAtBottom(m)) update(onScroll(auto.current, m))
    rowMemoryFor(chat.id).scroll = dotConversation && auto.current.stuck
      ? undefined
      : { top: m.scrollTop, users: userCount, cleared: chat.hiddenThrough }
    rows.current?.sync(true)
    checkClash.current()
  }
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let frame = 0
    const onEvent = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0
        onScrollFrame.current()
      })
    }
    el.addEventListener('scroll', onEvent, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', onEvent)
    }
  }, [chat.id])

  const empty = chat.timeline.length === 0
  const readBack = () => {
    if (dotConversation && scroller.current?.scrollTop === 0) return
    update(onUserScrollUp(auto.current))
  }

  const statusLine = status !== undefined ? status : inCall && !waiting ? null : (
    <>
      {liveActivity ? (
        <div data-tool-group="live" data-chat-thinking={activityTail?.kind !== 'tools' ? '' : undefined} data-live-line={activityTail?.kind !== 'tools' ? '' : undefined} data-doing={liveActivity.text} className={assistantGap(activityAnchor)}>
          <ActivityLine line={liveActivity} steady />
        </div>
      ) : inlineThinking && <InlineThinking label={inlineThinking} className={assistantGap(activityTail)} />}
      {chat.running && !chat.compacting && !dotConversation && (!activityRows || activityPaused) && (
        <LiveLine chatId={chat.id} seed={turnSeed(chat)} startedAt={turnStartedAt(chat)} doing={liveDoing(chat, true)} tokens={chat.turnTokens} waiting={waiting} quiet={chat.waiting} who={quietWho(chat.brain)}
          // Classic: exactly as tall as the "Worked for" row that takes its place, so the end of a turn does not step.
          className={activityRows ? 'mt-[10px]' : 'mt-[4px]'} />
      )}
    </>
  )

  return (
    <PictureViewerProvider chat={chat}>
    <div key={chat.id} ref={pane} className="flex min-h-0 flex-1 flex-col" data-chat-id={chat.id}>
      <div className="relative min-h-0 flex-1">
      <FindBar find={find} />
      <div
        ref={scroller}
        data-chat-scroller
        className="absolute inset-0 overflow-y-auto [scrollbar-gutter:stable_both-edges]"
        onWheel={(e) => e.deltaY < 0 && auto.current.stuck && readBack()}
        onKeyDown={(e) => ['ArrowUp', 'PageUp', 'Home'].includes(e.key) && auto.current.stuck && readBack()}
      >
        {/* Size the desktop column outside the text zoom so its edges stay aligned to the composer. */}
        <div className={codexLayout ? column : 'contents'}>
        <div ref={content} data-chat-content className={cx(!codexLayout && column, 'pt-[16px]', activityRows ? 'pb-[64px]' : 'pb-[40px]')} style={zoom !== 1 ? { zoom } : undefined}>
          {empty && <div className="h-[40vh]" />}
          {before}
          {floor > 0 && (
            <div className="flex items-center justify-center gap-[2px] pb-[8px] text-[12.5px] text-fg3" data-cleared-line>
              Earlier messages hidden
              <button
                type="button"
                onClick={showCleared}
                data-show-cleared
                className="h-[24px] rounded-full px-[8px] text-fg"
              >
                Show
              </button>
            </div>
          )}
          <ChatRows chat={chat} floor={floor} toolsOpen={!!flags.toolsOpen} revealItem={passage?.itemId ?? find.revealItem} pinItem={passage?.itemId ?? (find.open ? find.revealItem : null)} zoom={zoom} scroller={scroller} stuck={isStuck} onDrawn={find.onDrawn} handle={rows} activityRows={activityRows} activityPaused={activityPaused} activityFooter={activityRows ? statusLine : undefined} dotStatus={dotConversation ? statusLine : undefined} dotConversation={dotConversation} />
          {!activityRows && !dotConversation && statusLine}
          {after}
          {!footer && <ComputerSetupCard chatId={chat.id} />}
        </div>
        </div>
      </div>

      {!footer && <SelectionBar chatId={chat.id} scroller={scroller} />}
      <div className={cx('pointer-events-none absolute inset-x-0 bottom-[16px] flex justify-center transition-opacity duration-200', pill ? 'opacity-100' : 'opacity-0')}>
        <button
          type="button"
          tabIndex={pill ? 0 : -1}
          onClick={() => {
            const el = scroller.current
            const near = !!el && el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_REACH_PX
            update(jumpToLatest())
            toBottom(!dotConversation && near)
          }}
          className={cx(
            'flex h-[28px] items-center gap-[6px] rounded-full border border-line3 bg-pop px-[12px] text-[12.5px] text-fg',
            pill && 'pointer-events-auto'
          )}
        >
          <ArrowDown size={13} strokeWidth={1.5} />
          Jump to latest
        </button>
      </div>
      </div>

      {footer ? (
        <div className={cx(column, 'relative shrink-0 pb-[10px]')}>
          {!dotConversation && <RunningPillSlot chat={chat} />}
          {footer}
        </div>
      ) : (
        <div className={cx(column, 'relative shrink-0', codexLayout ? 'pb-[16.5px]' : 'pb-[10px]')} data-composer-dock>
          {(!inCall || waiting) && <RunningPillSlot chat={chat} hidden={clash} />}
          {chat.copy && <BringBackCard chat={chat} />}
          <LockWaitHint chat={chat} />
          {!isDotChat(chat) && <ChatMemory key={`memory-${chat.id}`} chat={chat.id} />}
          <Composer
            key={chat.id}
            chatId={chat.id}
            brain={chat.brain}
            access={chat.access}
            running={chat.running}
            placeholder="Continue this task..."
          />
          {/* Codex: no bar under the box (the context meter sits in it; the folder and branch are in the header). The workspace look has a line under it. */}
          {(!codexLayout || workspace) && <ComposerFooter chat={chat} />}
        </div>
      )}
    </div>
    </PictureViewerProvider>
  )
})

/** What ChatView asks of the list. Stable for the life of the list. */
interface RowsHandle {
  /** Bring the rows in the page in line with the scroll position. `flush`: before this frame paints. */
  sync: (flush?: boolean) => void
  /** Scroll a timeline item that is not in the page into the view. */
  scrollToItem: (index: number) => void
  isDrawn: (index: number) => boolean
}

/**
 * The chat's rows, as a real virtual list: only those near the view are in the page; one spacer
 * above and one below hold the height of the rest, so the scrollbar stays true. Heights are
 * measured by one ResizeObserver and remembered; in coordinates inside the zoomed column.
 */
const ChatRows = memo(function ChatRows(props: {
  chat: Chat
  floor: number
  toolsOpen: boolean
  /** The item find in chat landed on. */
  revealItem: string | null
  /** Stays in the page, all of it, while find is on it. */
  pinItem: string | null
  zoom: number
  scroller: RefObject<HTMLDivElement | null>
  stuck: () => boolean
  onDrawn: () => void
  handle: RefObject<RowsHandle | null>
  activityRows: boolean
  activityPaused: boolean
  dotConversation: boolean
  activityFooter?: ReactNode
  dotStatus?: ReactNode
}) {
  const { chat, floor, toolsOpen, revealItem, pinItem, zoom, scroller, stuck, onDrawn, handle, activityRows, activityPaused, activityFooter, dotConversation } = props
  const ends = useMemo(() => turnEndIds(chat), [chat.timeline, chat.running])
  // Turns and answers written while this view was open: their text stays exactly where it was drawn (steady text).
  const [written] = useState(() => ({ turns: new Set<string>(), answers: new Set<string>() }))
  if (chat.running) {
    const turn = findLast(chat.timeline, isTurnStart)
    if (turn >= 0) written.turns.add(chat.timeline[turn]!.id)
    for (let i = chat.timeline.length - 1; i > turn; i--) {
      const item = chat.timeline[i]!
      if (item.kind === 'text' && !item.done) written.answers.add(item.id)
    }
  }
  const rows = useMemo((): ActivityRow<RowOfChat>[] => {
    if (dotConversation) return dotRows(chat.timeline, floor, chat.running && !chat.quietCompact)
    const all = chatRows(chat.timeline, floor, written.answers)
    if (!activityRows) return all
    const visible = foldFinishedTurns(all.filter((row) => visibleActivityItem(row.item)), ends, written.turns)
    return chat.running ? compactLiveTurn(visible, revealItem) : visible
  }, [chat.timeline, chat.running, chat.quietCompact, floor, activityRows, ends, dotConversation, revealItem])
  const turnTimes = useMemo(() => dotConversation ? dotTimeGroups(chat.timeline, floor) : undefined, [dotConversation, chat.timeline, floor])
  const list = useRef<HTMLDivElement | null>(null)
  const [memory] = useState(() => rowMemoryFor(chat.id))
  const latest = useRef({ rows, zoom })
  latest.current = { rows, zoom }
  const [, repin] = useReducer((n: number) => n + 1, 0)

  // Rows that stay in the page however far off screen: being edited, focused, part of a selection.
  const kept = useRef(new Map<string, number>())
  const focused = useRef<string | null>(null)
  const selected = useRef<{ a: string; b: string } | null>(null)
  const [view] = useState<RowView>(() => ({
    shownAt: performance.now(),
    openRows: new Set(chatRows(chat.timeline, 0).map((r) => r.key)),
    played: new Set(),
    ui: memory.ui,
    keep(key, on) {
      const n = (kept.current.get(key) ?? 0) + (on ? 1 : -1)
      if (n > 0) kept.current.set(key, n)
      else kept.current.delete(key)
      if ((on && n === 1) || (!on && n === 0)) repin()
    }
  }))

  // Row positions, rebuilt only when a row or a height changed.
  const cached = useRef<{ rows: readonly RowOfChat[] | null; dirty: boolean; offsets: Float64Array }>({ rows: null, dirty: true, offsets: new Float64Array(1) })
  const offsetsNow = () => {
    const c = cached.current
    const now = latest.current.rows
    if (c.rows !== now || c.dirty) {
      c.offsets = buildOffsets(
        now.map((r) => {
          const h = memory.px.get(r.key)
          if (h === undefined) return r.guess
          return memory.of.get(r.key) === r.item ? h : Math.max(h, r.guess)
        })
      )
      c.rows = now
      c.dirty = false
    }
    return c.offsets
  }

  // Until the chat has been put at its latest message, the view counts as following it.
  const opened = useRef(false)
  const following = () => !opened.current || stuck()
  const computeBand = (): Span => {
    const offsets = offsetsNow()
    const n = offsets.length - 1
    const total = offsets[n] as number
    const z = latest.current.zoom
    const s = scroller.current
    const l = list.current
    let top = total
    let height = window.innerHeight / z
    if (s && l && s.clientHeight > 0) {
      top = (s.getBoundingClientRect().top - l.getBoundingClientRect().top) / z
      height = s.clientHeight / z
    } else top = total - height
    const follow = following()
    if (follow) top = Math.max(top, total - height - FOLLOW_REACH_PX)
    const band = bandOf(offsets, top, height)
    return follow ? { start: band.start, end: n } : band
  }
  const [band, setBand] = useState<Span>(computeBand)
  const bandNow = useRef(band)
  const sync = (flush = false) => {
    const next = computeBand()
    if (next.start === bandNow.current.start && next.end === bandNow.current.end) return
    bandNow.current = next
    if (flush) flushSync(() => setBand(next))
    else setBand(next)
  }
  const syncRef = useRef(sync)

  const [ro] = useState(
    () =>
      new ResizeObserver((entries) => {
        let moved = false
        for (const e of entries) {
          if (e.target === scroller.current) {
            moved = true
            continue
          }
          const key = (e.target as HTMLElement).dataset.row as string
          const h = e.borderBoxSize[0]?.blockSize ?? e.contentRect.height
          if (Math.abs((memory.px.get(key) ?? -1) - h) < 0.1) continue
          memory.px.set(key, h)
          moved = true
        }
        if (!moved) return
        cached.current.dirty = true
        syncRef.current()
      })
  )
  useLayoutEffect(() => {
    const el = scroller.current
    if (el) ro.observe(el)
    return () => ro.disconnect()
  }, [ro, scroller])
  useEffect(() => {
    opened.current = true
  }, [])

  // A selection only survives while both of its ends are in the page.
  useEffect(() => {
    const rowOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('[data-row]')?.dataset.row ?? null
    const read = () => {
      const sel = window.getSelection()
      const box = list.current
      let next: { a: string; b: string } | null = null
      if (sel && !sel.isCollapsed && sel.rangeCount && box) {
        const r = sel.getRangeAt(0)
        const a = rowOf(r.startContainer)
        const b = rowOf(r.endContainer)
        if (a !== null && b !== null && box.contains(r.startContainer)) next = { a, b }
      }
      const was = selected.current
      if (was?.a === next?.a && was?.b === next?.b) return
      selected.current = next
      repin()
    }
    document.addEventListener('selectionchange', read)
    return () => document.removeEventListener('selectionchange', read)
  }, [])

  const drawn = useRef<ReadonlySet<number>>(new Set())
  const lastCount = useRef(-1)
  useImperativeHandle(handle, () => ({
    sync: (flush) => syncRef.current(flush),
    isDrawn: (index) => drawn.current.has(index),
    scrollToItem: (index) => {
      if (drawn.current.has(index)) return
      const i = latest.current.rows.findIndex((r) => r.index === index || !!r.foldedAt?.includes(index))
      const s = scroller.current
      const l = list.current
      if (i < 0 || !s || !l) return
      const listTop = l.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop
      s.scrollTop = listTop + (offsetsNow()[i] as number) * latest.current.zoom - s.clientHeight * 0.4
      syncRef.current()
    }
  }), [])

  // New rows are measured before they paint, so the first view of a chat is already right.
  useLayoutEffect(() => {
    syncRef.current = sync
    const box = list.current
    if (!box) return
    let measured = false
    const now = new Set<number>()
    for (const child of box.children) {
      const el = child as HTMLElement
      const key = el.dataset.row
      if (key === undefined) continue
      now.add(Number(el.dataset.item))
      const row = latest.current.rows[Number(el.dataset.pos)]
      for (const at of row?.foldedAt ?? []) now.add(at)
      if (row) memory.of.set(key, row.item)
      if (memory.px.has(key)) continue
      memory.px.set(key, el.getBoundingClientRect().height / latest.current.zoom)
      measured = true
    }
    drawn.current = now
    if (measured) cached.current.dirty = true
    if (measured || lastCount.current !== rows.length) sync()
    lastCount.current = rows.length
    onDrawn()
  })

  const n = rows.length
  const start = Math.min(band.start, n)
  const end = following() ? n : Math.min(band.end, n)
  const pins: Span[] = [{ start, end }]
  const at = (key: string) => rows.findIndex((r) => r.key === key)
  for (const key of kept.current.keys()) {
    const i = at(key)
    if (i >= 0) pins.push({ start: i, end: i + 1 })
  }
  if (focused.current !== null) {
    const i = at(focused.current)
    if (i >= 0) pins.push({ start: i, end: i + 1 })
  }
  if (selected.current) {
    const a = at(selected.current.a)
    const b = at(selected.current.b)
    if (a >= 0 && b >= 0) pins.push({ start: Math.min(a, b), end: Math.max(a, b) + 1 })
  }
  if (pinItem !== null) {
    rows.forEach((r, i) => {
      if (r.item.id === pinItem) pins.push({ start: i, end: i + 1 })
    })
  }
  const spans = mergeSpans(pins)

  const lastIndex = chat.timeline.length - 1
  const turnStart = findLast(chat.timeline, isTurnStart)
  const liveAnswer = chat.running && turnStart >= 0 ? rows.findLast((row) => row.index > turnStart && row.item.kind === 'text')?.item.id : undefined
  // The finished action row follows the file cards. Once a card arrives, keep the live
  // placeholder there too, so ending the turn cannot move a card mid-entrance.
  const liveReplyAnchor = liveAnswer && (rows.findLast((row) => row.index > turnStart && row.item.kind === 'changes')?.item.id ?? liveAnswer)
  // The running turn's newest code card is the open one.
  const newestCode = chat.running ? newestCodeStep(chat.timeline, turnStart) : null
  const { lastEnd, lastPlan } = useMemo(
    () => ({ lastEnd: [...ends].at(-1), lastPlan: [...chat.timeline].reverse().find((i) => i.kind === 'plan')?.id }),
    [ends, chat.timeline]
  )

  const offsets = offsetsNow()
  const out: React.ReactNode[] = []
  let cursor = 0
  const spacer = (from: number, to: number) => <div key={`gap:${from === 0 ? 0 : out.length}`} data-row-spacer aria-hidden style={{ height: (offsets[to] as number) - (offsets[from] as number) }} />
  for (const span of spans) {
    if (span.start > cursor) out.push(spacer(cursor, span.start))
    for (let i = span.start; i < span.end; i++) {
      const r = rows[i] as ActivityRow<RowOfChat>
      out.push(
        <ChatRow
          key={r.key}
          rowKey={r.key}
          pos={i}
          index={r.index}
          ro={ro}
          item={r.item}
          part={r.part}
          partIndex={r.partIndex}
          prev={dotConversation || (activityRows && i > 0) ? rows[i - 1]?.item : chat.timeline[r.index - 1]}
          isLast={r.index === lastIndex}
          live={chat.running && !chat.compacting && r.index > turnStart}
          chat={chat}
          toolsOpen={toolsOpen}
          latestPlan={r.item.id === lastPlan}
          newestCode={newestCode !== null && r.item.kind === 'tools' && r.item.steps.some((s) => s.id === newestCode) ? newestCode : null}
          reveal={r.item.id === revealItem || (!!revealItem && !!r.folded?.some((f) => f.id === revealItem))}
          reply={!dotConversation && r.lastPart && ((ends.has(r.item.id) && !r.folded) || !!r.replyFor)}
          replySlot={!activityRows && !dotConversation && r.lastPart && r.item.id === liveReplyAnchor}
          replyFor={r.replyFor ?? r.item.id}
          latestReply={(r.replyFor ?? r.item.id) === lastEnd}
          activityRows={r.item.kind === 'changes' ? activityRows : (r.item.kind === 'tools' || r.item.kind === 'worked') && (activityRows || dotConversation)}
          activityPaused={r.item.kind === 'tools' && activityPaused}
          dotConversation={dotConversation}
          folded={r.folded}
          turnTime={turnTimes?.get(r.item.id)}
          dotStatus={r.index === -1 ? props.dotStatus : undefined}
        />
      )
    }
    cursor = span.end
  }
  if (cursor < n) out.push(spacer(cursor, n))

  const setFocus = (key: string | null) => {
    if (focused.current === key) return
    focused.current = key
    repin()
  }
  return (
    <RowViewContext.Provider value={view}>
      <div
        ref={list}
        data-chat-list
        onFocus={(e) => setFocus((e.target as Element).closest<HTMLElement>('[data-row]')?.dataset.row ?? null)}
        onBlur={() => setFocus(null)}
      >
        {out}
      </div>
      {activityFooter}
      {/* Keep room for the finished reply actions below the caption. */}
      {activityRows && liveReplyAnchor && <ReplyRowSlot chat={chat} endItemId={liveReplyAnchor} />}
    </RowViewContext.Provider>
  )
})

function TurnTime({ at, title }: { at: number; title?: string }) {
  return (
    <time className="block pt-[18px] pb-[4px] text-center text-[12px] leading-[18px] text-fg3" dateTime={new Date(at).toISOString()} title={title} data-dot-turn-time>
      {dotTimeLabel(at)}
    </time>
  )
}

type ChatRowProps = ItemRowProps & { dotStatus?: ReactNode; rowKey: string; pos: number; index: number; ro: ResizeObserver; reply: boolean; replySlot: boolean; replyFor: string; latestReply: boolean; turnTime: number | undefined }

const ChatRow = memo(
  function ChatRow({ dotStatus, rowKey, pos, index, ro, reply, replySlot, replyFor, latestReply, turnTime, ...item }: ChatRowProps) {
    const el = useRef<HTMLDivElement | null>(null)
    useLayoutEffect(() => {
      const node = el.current as HTMLDivElement
      ro.observe(node)
      return () => ro.unobserve(node)
    }, [ro])
    return (
      <RowKeyContext.Provider value={rowKey}>
        {/* flow-root: a row's margins stay inside it, so its measured height is the whole of the space it takes. */}
        <div ref={el} data-row={rowKey} data-pos={pos} data-item={index} className="flow-root">
          {turnTime !== undefined && <TurnTime at={turnTime} {...(item.item.kind === 'user' && item.item.trigger ? { title: item.item.trigger } : {})} />}
          {/* A turn the user did not type shows only its time (what started it is the time's tooltip). */}
          {item.dotConversation && item.item.kind === 'worked'
            ? <div data-dot-work-row className={assistantGap(item.prev)}>{dotStatus ?? <Item {...item} prev={undefined} />}</div>
            : !(turnTime !== undefined && item.item.kind === 'user' && item.item.trigger) && <Item {...item} />}
          {reply && <FreshReplyRow chat={item.chat} endItemId={replyFor} latest={latestReply} />}
          {/* While the answer is written, its reply row's exact space is already held (invisible, inert): at the end the
              real row takes that space, so nothing moves and the view does not step. */}
          {!reply && replySlot && <ReplyRowSlot chat={item.chat} endItemId={replyFor} />}
        </div>
      </RowKeyContext.Provider>
    )
  },
  (a, b) => a.dotStatus === b.dotStatus && sameItemRow(a, b) && a.pos === b.pos && a.index === b.index && a.reply === b.reply && a.replySlot === b.replySlot && a.replyFor === b.replyFor && a.latestReply === b.latestReply && a.turnTime === b.turnTime && (!a.reply || a.chat === b.chat)
)

/** The reply row: under a reply that just finished it fades in (once the answer settles). */
function FreshReplyRow(props: { chat: Chat; endItemId: string; latest: boolean }) {
  const fresh = useFresh('reply')
  // The fade sits on a wrapper: an animation's end state would pin the row's own opacity (older rows show on hover only).
  return (
    <div className={fresh ? 'fade-in' : undefined}>
      <ReplyRowBody {...props} />
    </div>
  )
}

function ReplyRowSlot(props: { chat: Chat; endItemId: string }) {
  return (
    <div className="invisible" aria-hidden inert data-reply-slot>
      <ReplyRowBody {...props} latest={false} />
    </div>
  )
}

/** The reply row's contents (also drawn invisible, as the space it will take, while the answer is written). */
function ReplyRowBody(props: { chat: Chat; endItemId: string; latest: boolean }) {
  const text = turnText(props.chat, props.endItemId)
  const chatSources = useMemo(() => {
    const timeline = props.chat.timeline
    for (let i = timeline.findIndex(item => item.id === props.endItemId); i >= 0; i--) {
      const item = timeline[i]!
      if (isTurnStart(item)) break
      if (item.kind === 'text' && item.chatSources) return item.chatSources
    }
    return []
  }, [props.chat.timeline, props.endItemId])
  // The pages an answer used, once each, as chips under it.
  const sources = useMemo(() => extractSources(text), [text])
  return (
    <>
      {chatSources.map(source => <ChatSourceChip key={source.chatId} source={source} />)}
      {sources.length > 0 && <SourcesRow sources={sources} className="mt-[12px] px-[8px]" />}
      <ReplyActionRow {...props} className="mt-[6px]" />
    </>
  )
}

/** Keeps the capsule on screen for its exit fade after the turn ends. */
function RunningPillSlot({ chat, hidden = false }: { chat: Chat; hidden?: boolean }) {
  // A compress has its own status in the chat, and no steps to count.
  const running = chat.running && !chat.compacting
  const [last, setLast] = useState<Chat | null>(running ? chat : null)
  useEffect(() => {
    if (running) {
      setLast(chat)
      return
    }
    const t = setTimeout(() => setLast(null), 180)
    return () => clearTimeout(t)
  }, [chat, running])
  if (running) return <RunningPill chat={chat} hidden={hidden} />
  return last ? <RunningPill chat={last} leaving /> : null
}

export { formatDuration } from '../lib/time'

/**
 * The status capsule above the composer while a task runs: elapsed time,
 * then the live "2 files changed +109 -1" (blue / red), else the step count.
 */
function RunningPill({ chat, leaving, hidden }: { chat: Chat; leaving?: boolean; hidden?: boolean }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const start = lastTurnStart(chat)
  const startedAt = start?.at || now
  const secs = Math.max(0, Math.round((now - startedAt) / 1000))
  const steps = chat.timeline.slice(start ? chat.timeline.indexOf(start) : 0).reduce((n, i) => n + (i.kind === 'tools' ? i.steps.length : 0), 0)
  const elapsed = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`
  const live = chat.live && chat.live.files > 0 ? chat.live : null
  return (
    <div className={cx('pointer-events-none absolute inset-x-0 -top-[40px] flex justify-center transition-opacity duration-200', hidden && 'opacity-0')} data-running-pill data-pill-hidden={hidden ? '' : undefined}>
      <div className={cx(leaving ? 'fade-down-out' : 'fade-up', 'flex h-[28px] items-center gap-[6px] rounded-[8px] border border-line2 bg-app px-[12px] text-[13px] leading-[20px] text-fg3')}>
        {waitingApproval(chat) ? (
          <span className="text-amber">Waiting for your OK</span>
        ) : chat.waiting && chat.waiting.on !== 'tool' ? (
          <span className="text-amber" data-quiet-pill>
            No word for {formatElapsed(Math.max(0, now - chat.waiting.since))}
          </span>
        ) : (
          <span>Working</span>
        )}
        <span className="text-fg4">·</span>
        <span className="tabular-nums">{elapsed}</span>
        {live ? (
          <>
            <span className="text-fg4">·</span>
            <span data-live-files>
              {live.files} {live.files === 1 ? 'file' : 'files'} changed
            </span>
            <Counts adds={live.adds} dels={live.dels} className="text-[12.5px]" />
          </>
        ) : (
          steps > 0 && (
            <>
              <span className="text-fg4">·</span>
              <span>
                {steps} {steps === 1 ? 'step' : 'steps'}
              </span>
            </>
          )
        )}
      </div>
    </div>
  )
}

/** The id of the newest step with code since the turn began. */
function newestCodeStep(timeline: readonly TimelineItem[], from: number): string | null {
  for (let i = timeline.length - 1; i > from; i--) {
    const item = timeline[i] as TimelineItem
    if (item.kind !== 'tools') continue
    for (let j = item.steps.length - 1; j >= 0; j--) {
      const step = item.steps[j]
      if (step?.code) return step.id
    }
  }
  return null
}

function findLast<T>(arr: readonly T[], pred: (v: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i] as T)) return i
  return -1
}

/** Reads the controller here, not in Item: every context reader redraws per event, memo or not. */
function ApprovalRow({ chat, item }: { chat: Chat; item: Extract<TimelineItem, { kind: 'approval' }> }) {
  const { respond } = useController()
  // A dot's own computer needs the user (a login, a code): Take control / Cancel, then "Thanks, carrying on."
  if (item.takeover) return <TakeoverCard chat={chat} item={item} />
  // A dot asks the way its setup does: one question, Send it / Make changes / Don't send.
  // It stays this one card when answered, so it folds into its line instead of being swapped out.
  if (isDotChat(chat)) return <DotApproval chat={chat} item={item} />
  return <ApprovalCard item={item} brain={chat.brain} onAnswer={(allow) => respond(chat.id, item.id, allow)} />
}

const Item = memo(function Item(props: ItemRowProps) {
  const { item, prev, isLast, chat } = props
  const fresh = useFresh()
  let gap = ''
  if (prev && !props.partIndex) {
    if (item.kind === 'user') {
      gap = props.dotConversation && prev.kind === 'user' && !prev.trigger && !prev.goalTurn
        ? 'mt-[var(--dot-same-side-gap)]'
        : 'mt-[var(--turn-gap)]'
    } else if (props.dotConversation && item.kind === 'text' && prev.kind === 'worked') {
      gap = 'mt-[var(--dot-worked-gap)]'
    } else if (props.dotConversation && item.kind === 'text' && prev.kind === 'text') {
      gap = 'mt-[var(--dot-same-side-gap)]'
    } else {
      gap = assistantGap(prev)
    }
  }
  switch (item.kind) {
    case 'user': {
      if (item.goalTurn) return <GoalDivider turn={item.goalTurn.turn} className={cx('mt-[10px]', fresh && 'fade-in')} />
      if (item.trigger)
        return (
          <div className={cx(prev ? 'mt-[18px]' : '', 'flex items-center gap-[10px] px-[8px] text-[13px] text-fg3', props.dotConversation && 'justify-center', fresh && 'fade-in')} data-dot-trigger>
            {!props.dotConversation && <span className="h-px flex-1 bg-line" />}
            <span className="max-w-[80%] shrink-0 truncate" data-find-text>
              {item.trigger}
            </span>
            {!props.dotConversation && <span className="h-px flex-1 bg-line" />}
          </div>
        )
      const firstDotMessage = fresh && props.dotConversation &&
        chat.timeline.find((entry) => entry.kind === 'user' && !entry.trigger && !entry.goalTurn)?.id === item.id
      return <UserMessage chat={chat} item={item} fresh={fresh && !firstDotMessage} className={item.steer && !props.dotConversation ? 'mt-[12px]' : gap} />
    }
    case 'automation':
      return (
        <div className={cx(prev ? 'mt-[16px]' : '', 'px-[8px]', fresh && 'card-enter')}>
          <ProposalCard chat={chat} item={item} />
        </div>
      )
    case 'instructions':
      return (
        <div className={cx(prev ? 'mt-[16px]' : '', 'px-[8px]', fresh && 'card-enter')}>
          <InstructionsCard chat={chat} item={item} />
        </div>
      )
    case 'dot-made':
      return (
        <div className={cx(prev ? 'mt-[14px]' : '', 'px-[8px]', fresh && 'card-enter')}>
          <DotMadeCard chat={chat} item={item} />
        </div>
      )
    case 'dot-memory':
      return (
        <div className={cx(prev ? 'mt-[6px]' : '', 'px-[8px]', fresh && 'card-enter')}>
          <DotMemoryLine chat={chat} item={item} />
        </div>
      )
    case 'dot-setup':
      return (
        <div className={cx(prev ? 'mt-[14px]' : '', 'px-[8px]', fresh && 'fade-in')}>
          <DotSetupItem chat={chat} item={item} />
        </div>
      )
    case 'plan':
      return (
        <div className={cx(prev ? 'mt-[16px]' : '', 'px-[8px]', fresh && 'card-enter')}>
          <PlanCard chat={chat} item={item} latest={props.latestPlan} />
        </div>
      )
    case 'text':
      return <AnswerText item={item} part={props.part} partIndex={props.partIndex} reveal={props.reveal} gap={gap} fresh={fresh} />
    case 'tools':
      return (
        <div className={cx(gap, !props.activityRows && 'px-[8px]')}>
          <ToolGroup
            steps={item.steps}
            chatId={chat.id}
            isLast={isLast}
            chatRunning={chat.running}
            defaultOpen={props.toolsOpen}
            live={props.live}
            reveal={props.reveal}
            newestCode={props.newestCode ?? null}
            activityRows={props.activityRows}
            activityPaused={props.activityPaused}
            {...(item.startedAt !== undefined ? { startedAt: item.startedAt } : {})}
            {...(item.endedAt !== undefined ? { endedAt: item.endedAt } : {})}
          />
        </div>
      )
    case 'computer-note':
    case 'subscription-switch':
      return <div className={cx(gap, 'selectable px-[8px] text-[13px] leading-[22px] text-fg3')} data-subscription-switch={item.kind === 'subscription-switch' || undefined} role="status">
        {item.message}
        {item.kind === 'computer-note' && item.restartChrome && <> <RestartChrome token={item.restartChrome} /></>}
      </div>
    case 'error':
      return <TurnError chat={chat} item={item} className={gap} dotConversation={props.dotConversation} />
    case 'approval':
      return (
        <div className={cx(item.state === 'waiting' ? cx(gap, 'mt-[14px] mb-[4px]') : gap, 'px-[8px]')}>
          <ApprovalRow chat={chat} item={item} />
        </div>
      )
    case 'changes':
      if (item.files.length === 0) {
        return (
          <div className={cx(gap, 'px-[8px] text-[13px] text-fg4')} data-savepoint="none">
            {item.note}
          </div>
        )
      }
      // No "Edited N files" card in a chat: the files, their diff and Undo are in the
      // Changes panel (side panel). A turn that made a page or a picture still shows it.
      if (item.undone) return null
      return <Artifacts chat={chat} item={item} className={cx(prev && 'mt-[16px]', !props.activityRows && 'px-[8px]', fresh && 'artifact-enter')} />
    case 'stopped':
      return (
        <div className={cx(gap === 'mt-[12px]' ? 'mt-[16px]' : gap, 'px-[8px] text-[13px] text-fg3', fresh && 'fade-in')} data-stopped>
          <StoppedWords />
        </div>
      )
    case 'marker':
      return (
        <div className={cx(prev ? 'mt-[18px]' : '', 'flex items-center gap-[10px] px-[8px] text-[13px] text-fg3', props.dotConversation && 'justify-center')} data-marker>
          {!props.dotConversation && <span className="h-px flex-1 bg-line" />}
          <span className="shrink-0" data-find-text>{item.label}</span>
          {!props.dotConversation && <span className="h-px flex-1 bg-line" />}
        </div>
      )
    case 'goal-reached':
      return (
        <div className={cx(prev ? 'mt-[16px]' : '', 'px-[8px]', fresh && 'card-enter')}>
          <GoalReachedCard item={item} />
        </div>
      )
    case 'help':
      return (
        <div className={cx(prev ? 'mt-[16px]' : '', 'px-[8px]')}>
          <HelpCard />
        </div>
      )
    case 'sources':
      return <CitationChips sources={item.sources} className={cx('mt-[10px]', fresh && 'fade-in')} />
    case 'computer-setup':
      // Older chats saved a copy per turn. Permission state belongs to this Mac now.
      return null
    case 'screen':
    case 'roblox-shot':
    case 'roblox-console':
      // Drawn as steps (lib/step-pictures.ts).
      return null
    case 'generated-image':
      return (
        <div className={cx(gap, 'px-[8px]', fresh && 'fade-in')}>
          <GeneratedImage path={item.path} pictureKey={pictureKey.generated(item.id)} />
          {item.more && <div className="mt-[8px] -ml-[10px]"><MorePictures pictures={item.more} /></div>}
        </div>
      )
    case 'together-note':
      return (
        <div className={cx(gap, 'flex items-center gap-[10px] px-[8px] text-[12.5px] text-fg4', fresh && 'fade-in')} data-together-note>
          <span className="min-w-0 truncate">{item.text}</span>
          <span className="h-px flex-1 bg-line" />
        </div>
      )
    case 'worked':
      if (props.activityRows) return <WorkedFold item={item} folded={props.folded ?? []} chat={chat} className={gap} reveal={props.reveal} />
      return (
        <div className={cx(gap, 'flex items-center gap-[10px] px-[8px] text-[13px] text-fg3', fresh && 'fade-in')} data-worked>
          <span className="shrink-0">Worked for {formatDuration(item.ms)}{slowWords(item.slow)}</span>
          <span className="h-px flex-1 bg-line" />
        </div>
      )
  }
}, sameItemRow)

/** A retry sends a new turn through the same chat and leaves its history and files intact. */
function TurnError({ chat: drawn, item, className, dotConversation }: {
  chat: Chat
  item: Extract<TimelineItem, { kind: 'error' }>
  className: string | undefined
  dotConversation: boolean | undefined
}) {
  const ctl = useController()
  const { send, state } = ctl
  // An error row is not drawn again when its chat changes (lib/item-row.ts): its buttons ask for the chat as it is now.
  const chat = state.chats[drawn.id] ?? drawn
  const message = lastTurnStart(chat)
  const dot = isDotChat(chat)
  const dotId = dot ? dotIdOfChat(chat.id) : null
  // Pi reports exhausted requests as nonfatal. A setup kickoff retries as
  // the same quiet trigger, never as a user bubble containing instructions.
  const retry = !!state.chats[chat.id] && !chat.running && !isArchived(chat) && (dot || item.fatal || item.planLimit) &&
    (dot ? chat.timeline.at(-1)?.id : lastTurnItems(chat).findLast((row) => row.kind === 'error' && (row.fatal || row.planLimit))?.id) === item.id &&
    message && (!message.trigger || (dot && isDotSetup(message.text))) &&
    !message.dotSource && !message.goalStart && !message.goalTurn && !message.from && !message.skills?.length
  const again = () => message && void send(message.text, message.attachments, {
    chatId: chat.id,
    ...(message.trigger && { trigger: message.trigger }),
    ...(message.plan && { plan: true }),
    ...(message.quotes && { quotes: message.quotes }),
    ...(message.annotations && { annotations: message.annotations }),
    ...(message.intent && { intent: message.intent })
  })
  // The user's plan is used up: the same maker's API key is the user's to choose, one click, never taken by itself.
  const onKey = item.planLimit && !dot && !chat.running && !isArchived(chat) && state.chats[chat.id] && chat.timeline.at(-1)?.id === item.id
    ? onApiKey(ctl.brains, choiceOf(state, chat).model)?.entry : undefined
  const [switched, setSwitched] = useState<string>()
  const useKey = (model: string) => {
    ctl.dispatch({ type: 'chat/set-model', id: chat.id, brain: 'deepseek', model, billKey: explainBilling(ctl, model) })
    setSwitched(model)
  }
  const runsOn = choiceOf(state, chat).model
  useEffect(() => {
    if (!switched || runsOn !== switched) return
    setSwitched(undefined)
    if (retry) again()
  }, [switched, runsOn])
  return (
    <div className={cx(className, 'px-[8px] text-[13px] leading-[20px]', dotConversation ? 'text-center text-fg3' : 'text-err')} data-error>
      <span className="selectable" data-find-text>{item.message}</span>
      {item.loginAgain && !chat.running && chat.timeline.at(-1)?.id === item.id && <LoginAgain id={item.loginAgain} onDone={() => { if (message) again() }} />}
      {onKey && <button type="button" className="mt-[4px] flex min-h-[28px] items-center gap-[8px] rounded-[6px] px-[8px] text-fg" data-use-api-key onClick={() => useKey(onKey.id)}>
        <KeyRound size={16} aria-hidden /> Use your API key
      </button>}
      {retry && <button type="button" className={cx('min-h-[28px] items-center gap-[8px] rounded-[6px] px-[8px] text-fg', dot ? 'ml-[6px] inline-flex align-middle' : 'mt-[4px] flex')} data-retry-turn
        onClick={again}>
        <RotateCcw size={16} aria-hidden /> {dot ? 'Retry' : 'Retry last message'}
      </button>}
      {dotId && !chat.running && chat.timeline.at(-1)?.id === item.id && <DotModelFix dotId={dotId} className="ml-[2px] inline-flex min-h-[28px] items-center gap-[8px] rounded-[6px] px-[8px] align-middle text-fg" />}
    </div>
  )
}

/** The maker refused the login: log in right here, then the message goes out again. */
function LoginAgain({ id, onDone }: { id: LoginId; onDone: () => void }) {
  const { busy, progress, error, login, cancel } = useLogin(id)
  const button = 'mt-[4px] flex min-h-[28px] items-center gap-[8px] rounded-[6px] px-[8px] text-fg'
  return <>
    {busy ? <div className="text-fg3" role="status">{progress?.text ?? 'Starting…'}</div> : error && <div>{error}</div>}
    <button type="button" className={button} data-login-again onClick={() => busy ? cancel() : void login(true).then((ok) => { if (ok) onDone() })}>
      <LogIn size={16} aria-hidden /> {busy ? 'Cancel' : 'Log in again'}
    </button>
  </>
}

function AnswerText({ item, part, partIndex, reveal, gap, fresh }: {
  item: Extract<TimelineItem, { kind: 'text' }>
  part: string | undefined
  partIndex: number | undefined
  reveal: boolean | undefined
  gap: string
  fresh: boolean
}) {
  return (
    <div className={cx(gap, 'px-[8px]')} data-answer-text data-item-id={item.id} data-fresh={fresh || undefined}>
      <InlineWordsSeen.Provider value={new Set()}>
        <Markdown text={part ?? item.text} cache={item.done} continues={!!partIndex} reveal={reveal} />
      </InlineWordsSeen.Provider>
    </div>
  )
}

/** Completed activity starts collapsed, preserving the live header's footprint. */
function WorkedFold(props: { item: Extract<TimelineItem, { kind: 'worked' }>; folded: readonly TimelineItem[]; chat: Chat; className: string; reveal: boolean }) {
  const { item, folded, chat } = props
  const stepCount = folded.reduce((count, part) => count + (part.kind === 'tools' ? part.steps.length : 0), 0)
  const detail = useMemo(() => joinAdjacentTools(folded), [folded])
  const fresh = useFresh('worked')
  const any = folded.length > 0
  const [open, setOpen] = useRowState('worked:open', false)
  const [shown, setShown] = useState(open)
  const [mounted, setMounted] = useState(open)
  useEffect(() => {
    if (open) {
      setMounted(true)
      const raf = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)))
      return () => cancelAnimationFrame(raf)
    }
    setShown(false)
    const t = setTimeout(() => setMounted(false), 340)
    return () => clearTimeout(t)
  }, [open])
  useEffect(() => {
    if (props.reveal) setOpen(true)
  }, [props.reveal])
  const talk = isDotChat(chat) ? dotTalkLine(folded.flatMap((part) => (part.kind === 'tools' ? part.steps : []))) : null
  const line: ActivityLineState = {
    key: 'worked',
    text: talk ?? `Worked for ${formatDuration(item.ms)}${stepCount ? ` · ${stepCount} ${stepCount === 1 ? 'step' : 'steps'}` : ''}${slowWords(item.slow)}`,
    active: false,
    fold: any ? { open, onToggle: () => setOpen(!open), data: { 'data-worked-toggle': '' } } : undefined
  }
  const header = <ActivityLine line={line} enter={fresh} className={props.className} />
  return (
    <div data-worked data-folded={folded.length}>
      {header}
      {mounted && (
        <div className="disclosure activity-disclosure" data-open={shown} aria-hidden={!open}>
          <div>
            {detail.map((f, i) => (
              <RowKeyContext.Provider key={f.id} value={f.id}>
                <Item item={f} prev={detail[i - 1] ?? item} isLast={false} live={false} chat={chat} toolsOpen latestPlan={false} reveal={false} activityRows={f.kind === 'tools'} activityPaused={false} />
              </RowKeyContext.Provider>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** "You stopped this response." In a friend's chat it was the friend. */
function StoppedWords() {
  const friend = useFriendView()
  return <>{friend ? `${friend.owner.name} stopped this response.` : 'You stopped this response.'}</>
}

/** /help: every built-in command, plus where the user's skills and own commands come from. Only Helm shows it; the AI never sees
* it. */
function HelpCard() {
  const { commands } = useController()
  return (
    <div className="rounded-[10px] border border-line2 bg-raised px-[14px] py-[12px] text-[13px]" data-help>
      <div className="mb-[8px] text-[13px] font-medium text-fg">Type / in the message box for these</div>
      <div className="grid grid-cols-[auto_1fr] gap-x-[16px] gap-y-[5px]">
        {BUILTINS.map((b) => (
          <div key={b.name} className="contents">
            <span className="text-fg">
              /{b.name}
              {b.argHint && <span className="ml-[5px] text-fg4">{b.argHint}</span>}
            </span>
            <span className="text-fg3">{b.description}</span>
          </div>
        ))}
      </div>
      <div className="mt-[10px] border-t border-line pt-[9px] text-[12.5px] leading-[19px] text-fg3">
        Your skills ({commands?.skills.length ?? 0}) show up too: pick one and the AI reads it before it answers.
        {' '}One .md file in {commands?.commandsDir ?? `~/${DATA_NAME}/commands`} = one command of your own.
      </div>
    </div>
  )
}

/** Artifact cards for pages, documents and pictures the turn created (above its changes card). */
function Artifacts({ chat, item, className }: { chat: Chat; item: Extract<TimelineItem, { kind: 'changes' }>; className: string }) {
  const { dirOf } = useController()
  // A friend's chat: the files it made are on the friend's Mac.
  const friendView = useFriendView()
  const dir = dirOf(chat)
  if (!dir || friendView || chat.remote) return null
  const results = artifactResults(item.files, artifactContext(chat.timeline, chat.timeline.indexOf(item), dir))
  if (!results.shown.length) return null
  return <TurnFiles chatId={chat.id} dir={dir} results={results} partial={!!item.omitted?.files} id={item.id} className={className} />
}

function RestartChrome({ token }: { token: string }) {
  const [status, setStatus] = useState('')
  if (status) return <span>{status}</span>
  return <button type="button" className="font-medium text-fg underline underline-offset-2 hover:opacity-70"
    onClick={async event => {
      if (!event.isTrusted) return
      setStatus('Restarting Chrome…')
      const ok = await window.helm.computer?.restartChrome?.(token).catch(() => false)
      setStatus(ok ? 'Chrome reopened.' : 'Couldn’t confirm the restart.')
    }}>Restart Chrome</button>
}
