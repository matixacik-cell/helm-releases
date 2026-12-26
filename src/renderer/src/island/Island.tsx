/**
 * The Dynamic Island (src/shared/island.ts): a black pill that wraps the notch and
 * grows into a card on hover. Collapsed it shows the Helm mark left of the notch
 * and the state right of it (hi / Working / Needs you / Done). The card lists the
 * active and just-finished tasks; approvals and plans answer right here.
 *
 * Smooth: the window never
 * changes size. The shape is always the card's size and the pill is a clip of it,
 * so the grow is one clip-path transition (no layout per frame), the shoulders
 * slide with transform and the rows fade in after it. Main makes the window take
 * the mouse only while the pointer is over what is visible (`layout.interactive`).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Check, CircleAlert, FileText, Hand, ListChecks, MessageSquare, MousePointer2, Pencil, Search, SquareTerminal, X } from 'lucide-react'
import { BRAINS, type ToolKind } from '@shared/engine'
import { workingWord } from '@shared/working-words'
import { COLORWAYS } from '@shared/colorways'
import { ISLAND_DIMS, ISLAND_MOTION, type IslandAction, type IslandApproval, type IslandLayout, type IslandLive, type IslandRow, type IslandView } from '@shared/island'
import { LiveBar, liveLabel } from '../components/LiveBar'
import { LiveBall } from '../components/live/LiveBall'
import { HelmLogo } from '../components/ui/HelmLogo'
import { IconGlyph } from '../components/ui/IconGlyph'
import { Shimmer } from '../components/ui/Shimmer'
import { StepRing } from '../components/ui/StepRing'
import { cx } from '../components/ui/cx'
import { formatElapsed } from '../lib/time'
import { useNow } from '../lib/use-now'

const SHOULDER = 7
/** The card's padding under the header row. */
const BODY_PAD = 10
/** New data waits until the grow / fold is over (then React draws it). */
const ANIM_MS = Math.max(ISLAND_MOTION.growMs, ISLAND_MOTION.foldMs) + 40
/** While open, the card keeps taking the mouse this much beyond its edge. */
const SLACK = ISLAND_MOTION.slackPx
/** A card that opened on its own (an approval arrived) folds back after this, unless the user is on it. */
const AUTO_MS = 6000
/** The "Allowed" / "Not allowed" line stays this long after the request is gone. */
const CONFIRM_MS = 1600

export interface IslandApi {
  voice?: import('@shared/live-voice').VoiceControls
  act(a: IslandAction): void
  layout(l: IslandLayout): void
  /** Main saw the pointer leave the open card (the preview has none). */
  onFold?(listener: () => void): () => void
}

const NOUN: Record<ToolKind, { icon: typeof FileText; verb: string }> = {
  read: { icon: FileText, verb: 'read a file' },
  search: { icon: Search, verb: 'search' },
  write: { icon: Pencil, verb: 'create a file' },
  edit: { icon: Pencil, verb: 'edit a file' },
  bash: { icon: SquareTerminal, verb: 'run a command' },
  computer: { icon: MousePointer2, verb: 'use your computer' },
  other: { icon: Hand, verb: 'do this' }
}

interface Answered {
  requestId: string
  rowId: string
  allow: boolean
  title: string
  at: number
}

/** The visible pill as a clip of the card-sized shape (CSS inset(), animatable without layout). */
export function pillClip(cardW: number, pillW: number, pillH: number): string {
  const side = Math.max(0, (cardW - pillW) / 2)
  const r = Math.min(14, Math.round(pillH * 0.44))
  return `inset(0px ${side}px calc(100% - ${pillH}px) ${side}px round 0px 0px ${r}px ${r}px)`
}
export const CARD_CLIP = 'inset(0px 0px 0px 0px round 0px 0px 22px 22px)'

/** The motion timings as CSS variables on the island's root (shape.css reads only these). */
export const MOTION_VARS = {
  '--island-grow-ms': `${ISLAND_MOTION.growMs}ms`,
  '--island-grow-curve': ISLAND_MOTION.growCurve,
  '--island-fold-ms': `${ISLAND_MOTION.foldMs}ms`,
  '--island-fold-curve': ISLAND_MOTION.foldCurve,
  '--island-content-ms': `${ISLAND_MOTION.contentDelayMs}ms`,
  '--island-fade-ms': `${ISLAND_MOTION.fadeOutMs}ms`
} as const

/**
 * `preview` = a still picture of the pill (Settings > Dynamic Island): no hover, no
 * window calls, no motion. The same component as the real island.
 */
export function Island({ view: live, api, preview = false }: { view: IslandView; api: IslandApi; preview?: boolean }) {
  // New data waits while the shape moves (a re-render mid-animation costs frames), then lands.
  const [view, setView] = useState(live)
  const animUntil = useRef(0)
  const flushTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const latest = useRef(live)
  latest.current = live
  useEffect(() => {
    const wait = animUntil.current - performance.now()
    if (wait <= 0) setView(live)
    else {
      clearTimeout(flushTimer.current)
      flushTimer.current = setTimeout(() => setView(latest.current), wait)
    }
  }, [live])

  const dims = ISLAND_DIMS[view.size]
  const g = view.geometry
  const pillH = g.pill.height
  const [answered, setAnswered] = useState<Answered[]>([])
  const root = useRef<HTMLDivElement | null>(null)
  const shape = useRef<HTMLDivElement | null>(null)
  const inside = useRef(false)
  const interactive = useRef(false)
  /** When the current fold started (mid-fold the pointer can catch what is still visible). */
  const foldedAt = useRef(-Infinity)
  const autoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const expandedRef = useRef(false)
  /** The card is open and has stopped moving: the word shimmers and the seconds tick. Always set after the motion, never during it. */
  const [liveOn, setLiveOn] = useState(false)
  const liveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const reduce = view.reduceMotion || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

  /** Tell main what it needs: is it open, does it take the mouse, and where the card is. */
  const sendLayout = useCallback(() => {
    if (preview) return
    const r = shape.current?.getBoundingClientRect()
    api.layout({ expanded: expandedRef.current, interactive: interactive.current, card: expandedRef.current && r ? { x: r.left, y: r.top, width: r.width, height: r.height } : undefined })
  }, [api, preview])

  /** Take the mouse only while the pointer is over what is visible; clicks elsewhere go through. */
  const setInteractive = useCallback(
    (on: boolean) => {
      if (preview || interactive.current === on) return
      interactive.current = on
      sendLayout()
    },
    [preview, sendLayout]
  )

  // Open / fold = one attribute on the root (CSS does the rest). No React render here, so
  // nothing but the compositor-friendly transition runs while it moves.
  const animate = (open: boolean) => {
    expandedRef.current = open
    if (!open) foldedAt.current = performance.now()
    animUntil.current = performance.now() + (reduce ? 0 : ANIM_MS)
    // Fresh numbers go straight into the page, with no React render while the shape moves.
    if (open) paintLive(root.current)
    clearTimeout(liveTimer.current)
    liveTimer.current = setTimeout(() => setLiveOn(open), reduce ? 0 : ANIM_MS)
    const el = root.current
    if (el) {
      el.dataset.expanded = String(open)
      el.querySelector('[data-island-body]')?.setAttribute('aria-hidden', String(!open))
    }
    sendLayout()
  }

  const expand = useCallback(() => {
    if (!expandedRef.current) animate(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const collapse = useCallback(() => {
    clearTimeout(autoTimer.current)
    if (expandedRef.current) animate(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Text is written straight into the live lines, so a tick never renders the card.
  useLayoutEffect(() => paintLive(root.current))
  useEffect(() => {
    if (!liveOn) return
    const t = setInterval(() => paintLive(root.current), 1000)
    return () => clearInterval(t)
  }, [liveOn])

  // Main knows the moment the pointer has left (mouse events stop at the window's edge).
  useEffect(() => {
    if (preview || !api.onFold) return
    return api.onFold(() => {
      inside.current = false
      interactive.current = false
      collapse()
    })
  }, [api, collapse, preview])

  // Main measures the pointer against the card, so it hears when new rows change its size.
  useEffect(() => {
    if (preview || !shape.current) return
    const seen = new ResizeObserver(() => {
      if (expandedRef.current) sendLayout()
    })
    seen.observe(shape.current)
    return () => seen.disconnect()
  }, [preview, sendLayout])

  // Hover. Main forwards mouse moves over the whole (transparent) window, so the page sees
  // the pointer reach the pill and opens at once. Folding is main's call (above). Coming
  // back to what is still visible mid-fold opens it again: CSS turns the same transition
  // around from where it is.
  useEffect(() => {
    if (preview) return
    const foldMs = reduce ? 0 : ISLAND_MOTION.foldMs
    const hit = (x: number, y: number): boolean => {
      const r = shape.current?.getBoundingClientRect()
      if (expandedRef.current) return !!r && x >= r.left - SLACK && x <= r.right + SLACK && y >= 0 && y <= r.bottom + SLACK
      const mid = window.innerWidth / 2
      if (Math.abs(x - mid) <= g.pill.width / 2 + SHOULDER && y >= 0 && y <= pillH) return true
      const left = foldMs - (performance.now() - foldedAt.current)
      if (!r || left <= 0) return false
      // Roughly what is still showing (the band the pointer just left has already gone).
      const k = left / foldMs
      return Math.abs(x - mid) <= g.pill.width / 2 + ((r.width - g.pill.width) / 2) * k && y >= 0 && y <= pillH + (r.bottom - pillH) * k
    }
    const over = (e: MouseEvent) => {
      const on = hit(e.clientX, e.clientY)
      inside.current = on
      setInteractive(on)
      if (!on) return
      clearTimeout(autoTimer.current)
      if (!expandedRef.current) expand()
    }
    const leave = () => {
      inside.current = false
      setInteractive(false)
    }
    document.addEventListener('mousemove', over)
    document.documentElement.addEventListener('mouseleave', leave)
    return () => {
      document.removeEventListener('mousemove', over)
      document.documentElement.removeEventListener('mouseleave', leave)
    }
  }, [expand, preview, reduce, setInteractive, g.pill.width, pillH])

  // Needs you: open once on its own when a new approval or plan arrives (no sound), then fold back.
  const seenSeq = useRef(live.expandSeq)
  useEffect(() => {
    if (live.expandSeq === seenSeq.current) return
    seenSeq.current = live.expandSeq
    if (live.mode !== 'needs-you' || preview) return
    // The request must be in the card it opens to.
    clearTimeout(flushTimer.current)
    setView(live)
    expand()
    clearTimeout(autoTimer.current)
    autoTimer.current = setTimeout(() => {
      if (!inside.current) collapse()
    }, AUTO_MS)
  }, [live, expand, collapse, preview])

  // Forget confirmations once they have been seen.
  useEffect(() => {
    if (answered.length === 0) return
    const t = setTimeout(() => setAnswered((a) => a.filter((x) => Date.now() - x.at < CONFIRM_MS)), CONFIRM_MS)
    return () => clearTimeout(t)
  }, [answered])

  useEffect(
    () => () => {
      clearTimeout(autoTimer.current)
      clearTimeout(flushTimer.current)
      clearTimeout(liveTimer.current)
    },
    []
  )

  const answer = (row: IslandRow, a: IslandApproval, allow: boolean) => {
    setAnswered((list) => [...list, { requestId: a.requestId, rowId: row.id, allow, title: a.title, at: Date.now() }])
    api.act({ type: 'respond', chatId: a.chatId, requestId: a.requestId, allow })
  }

  const cardW = g.card.width
  const mark = view.voice && api.voice
    ? <LiveBall size={Math.min(24, pillH - 4)} state={view.voice.state} api={api.voice} reduce={reduce} />
    : <HelmLogo size={dims.mark} className="text-fg" />
  // Both ends of every motion as variables; [data-expanded] in shape.css picks one.
  // Both the preview and the island use a black background, even in light mode.
  const { accent, accentText } = COLORWAYS[view.colorway].dark
  const vars = {
    ...MOTION_VARS,
    '--color-action': accent,
    '--color-action-ink': accentText,
    '--color-action-hi': 'color-mix(in srgb, var(--color-action) 92%, black)',
    '--color-press': 'color-mix(in srgb, var(--color-action) 86%, black)',
    '--clip-pill': pillClip(cardW, g.pill.width, pillH),
    '--clip-card': CARD_CLIP,
    '--shoulder-l-pill': `${-(g.pill.width / 2 + SHOULDER)}px`,
    '--shoulder-l-card': `${-(cardW / 2 + SHOULDER)}px`,
    '--shoulder-r-pill': `${g.pill.width / 2}px`,
    '--shoulder-r-card': `${cardW / 2}px`,
    fontSize: dims.font
  } as CSSProperties
  return (
    <div
      ref={root}
      className="island-scope relative h-full w-full"
      data-island={preview ? undefined : ''}
      data-island-preview={preview ? view.mode : undefined}
      data-preview={preview ? '' : undefined}
      data-mode={view.mode}
      data-expanded={expandedRef.current}
      data-notch={g.notch ? 'true' : 'false'}
      data-motion={reduce ? 'reduce' : undefined}
      style={vars}
    >
      <Shoulder side="left" />
      <Shoulder side="right" />
      <div ref={shape} className="island-shape" data-island-shape style={{ width: cardW, maxHeight: g.card.maxHeight }}>
        <button
          type="button"
          className="own-hover flex w-full items-center justify-center outline-none"
          style={{ height: pillH }}
          onClick={() => !preview && api.act({ type: 'open' })}
          tabIndex={preview ? -1 : undefined}
          aria-label={preview ? 'Dynamic Island preview' : 'Open Tinihero'}
          data-island-head
        >
          {g.notch ? (
            <>
              <span className="flex shrink-0 items-center justify-center" style={{ width: dims.wing }}>
                {mark}
              </span>
              <span className="shrink-0" style={{ width: g.notch.width }} />
              <span className="flex shrink-0 items-center justify-center" style={{ width: dims.wing }}>
                <PillStatus view={view} still={preview} />
              </span>
            </>
          ) : (
            <span className="flex items-center gap-[9px]">
              {mark}
              <PillStatus view={view} still={preview} />
            </span>
          )}
        </button>
        <div className="island-body" style={{ padding: `0 ${BODY_PAD}px ${BODY_PAD}px` }} data-island-body aria-hidden={!expandedRef.current}>
          {view.voice && api.voice && <LiveBar island status={view.voice} api={api.voice} reduce={reduce} />}
          {view.rows.length === 0 ? view.voice ? null : (
            <div className="island-row-in" style={{ '--d': `${ISLAND_MOTION.contentDelayMs}ms` } as CSSProperties}>
              <Empty onOpen={() => api.act({ type: 'open' })} />
            </div>
          ) : (
            <ul className="flex flex-col gap-[2px]">
              {view.rows.map((r, i) => (
                <Row key={r.id} index={i} row={r} liveOn={liveOn} answered={answered.filter((a) => a.rowId === r.id)} onAnswer={answer} api={api} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

function Shoulder({ side }: { side: 'left' | 'right' }) {
  return (
    <svg className="island-shoulder" data-side={side} width={SHOULDER} height={SHOULDER} viewBox={`0 0 ${SHOULDER} ${SHOULDER}`} aria-hidden>
      <path d={side === 'left' ? 'M0 0 A7 7 0 0 1 7 7 V0 Z' : 'M7 0 A7 7 0 0 0 0 7 V0 Z'} fill="currentColor" />
    </svg>
  )
}

/** The right side of the pill: what Helm is doing, in one or two words. */
function PillStatus({ view, still }: { view: IslandView; still: boolean }) {
  if (view.voice) return <span className="whitespace-nowrap text-fg">{liveLabel(view.voice)}</span>
  let content: ReactNode
  switch (view.mode) {
    case 'working':
      content = (
        <span className="flex items-center gap-[6px] whitespace-nowrap" data-island-status="working">
          <StepRing tone="text-action" />
          <Shimmer text={view.working > 1 ? `${view.working} working` : 'Working'} active={!still} className="font-medium" />
        </span>
      )
      break
    case 'needs-you':
      content = (
        <span className="flex items-center gap-[5px] font-medium whitespace-nowrap text-amber" data-island-status="needs-you">
          <CircleAlert size={13} strokeWidth={2} />
          Needs you
        </span>
      )
      break
    case 'done':
      content = (
        <span className="flex items-center gap-[5px] font-medium whitespace-nowrap text-fg" data-island-status="done">
          <Check size={14} strokeWidth={2.2} className="island-check-pop text-success" />
          Done
        </span>
      )
      break
    case 'idle':
      content = (
        <span className="whitespace-nowrap text-fg2" data-island-status="idle">
          hi
        </span>
      )
      break
    default:
      content = null
  }
  // A new state fades in (keyed by mode, so "2 working" -> "3 working" does not blink).
  return (
    <span key={view.mode} className="island-status-in flex items-center">
      {content}
    </span>
  )
}

function Empty({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full flex-col items-center gap-[2px] rounded-[14px] px-[12px] pt-[10px] pb-[8px] text-center outline-none" data-island-empty>
      <span className="font-medium text-fg">All quiet</span>
      <span className="text-[0.92em] text-fg3">Nothing is running. Click to open Tinihero.</span>
    </button>
  )
}

function StatusWord({ row }: { row: IslandRow }) {
  switch (row.status) {
    case 'working':
      return (
        <span className="flex shrink-0 items-center gap-[5px] text-[0.92em] text-fg2">
          <StepRing tone="text-action" size={12} />
          Working
        </span>
      )
    case 'waiting':
      return <span className="shrink-0 text-[0.92em] font-medium text-amber">Needs you</span>
    case 'done':
      return (
        <span className="flex shrink-0 items-center gap-[4px] text-[0.92em] text-fg2">
          <Check size={13} strokeWidth={2} className="text-success" />
          Done
        </span>
      )
    case 'stopped':
      return <span className="shrink-0 text-[0.92em] text-fg4">Stopped</span>
    case 'error':
      return <span className="shrink-0 text-[0.92em] text-red">Error</span>
  }
}

/** Puts the word and the seconds into every live line (plain DOM text: no render, no layout of anything else). */
function paintLive(root: HTMLElement | null): void {
  if (!root) return
  const now = Date.now()
  for (const el of root.querySelectorAll<HTMLElement>('[data-island-live]')) {
    const startedAt = Number(el.dataset.startedAt)
    const secs = el.querySelector<HTMLElement>('[data-island-live-secs]')
    if (secs) secs.textContent = `· ${formatElapsed(now - startedAt)}`
    const word = el.querySelector<HTMLElement>('[data-island-live-word]')
    if (word) word.textContent = `${workingWord(el.dataset.seed ?? '', now - startedAt)}…`
  }
}

/** The funny word once the card has settled: it shimmers and swaps softly, same word as the chat. */
function LiveWord({ live }: { live: IslandLive }) {
  const now = useNow(true, 1000)
  const word = workingWord(live.seed, now - live.startedAt)
  return (
    <span key={word} className="word-in shrink-0" data-island-word={word}>
      <Shimmer text={`${word}…`} className="font-medium" />
    </span>
  )
}

/** The big line of a working row. Before the card settles the word is plain text, painted by paintLive. */
function LiveHead({ live, on }: { live: IslandLive; on: boolean }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-[5px]" data-island-live data-seed={live.seed} data-started-at={live.startedAt} title={live.doing}>
      <span className={cx('shrink-0 font-medium text-fg2', on && 'hidden')} data-island-live-word />
      {on && <LiveWord live={live} />}
      <span className="min-w-0 truncate font-medium text-fg" data-island-doing>
        {live.doing}
      </span>
      <span className="shrink-0 text-fg3 tabular-nums" data-island-live-secs />
    </span>
  )
}

function Row({ row, index, liveOn, answered, onAnswer, api }: { row: IslandRow; index: number; liveOn: boolean; answered: Answered[]; onAnswer: (r: IslandRow, a: IslandApproval, allow: boolean) => void; api: IslandApi }) {
  const open = () => api.act({ type: 'open', chatId: row.id })
  const answeredIds = new Set(answered.map((a) => a.requestId))
  const waiting = row.approvals.filter((a) => !answeredIds.has(a.requestId))
  return (
    // Rows fade in one after another, starting just after the shape begins to grow.
    <li data-island-row={row.id} data-status={row.status} className="island-row-in" style={{ '--d': `${ISLAND_MOTION.contentDelayMs + index * ISLAND_MOTION.rowStaggerMs}ms` } as CSSProperties}>
      <div
        role="button"
        tabIndex={-1}
        onClick={open}
        className="sidebar-hover-row sidebar-hover-hold rounded-[14px] px-[10px] py-[8px]"
      >
        <div className="flex min-w-0 items-center gap-[8px]">
          {row.project ? <IconGlyph icon={row.project.icon} fallbackColor={row.project.color} size={14} /> : <MessageSquare size={14} strokeWidth={1.6} className="shrink-0 text-fg4" />}
          {row.live ? (
            <>
              <LiveHead live={row.live} on={liveOn} />
              <StepRing tone="text-action" size={12} />
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1 truncate font-medium text-fg" title={row.title}>
                {row.title}
              </span>
              <StatusWord row={row} />
            </>
          )}
        </div>
        {row.live?.said && (
          <div className="mt-[2px] truncate pl-[22px] text-[0.92em] text-fg2" title={row.live.said} data-island-said>
            {row.live.said}
          </div>
        )}
        <div className="mt-[2px] flex min-w-0 items-center gap-[5px] pl-[22px] text-[0.92em] text-fg3" data-island-step>
          {row.project && (
            <>
              <span className="max-w-[40%] shrink-0 truncate">{row.project.name}</span>
              <span className="text-fg4">·</span>
            </>
          )}
          <span className="min-w-0 truncate">{row.live ? (row.live.goal ? `${row.live.goal} · ${row.title}` : row.title) : row.step}</span>
          {row.computer && (
            // Helm is using the user's computer for this task: Stop takes control back (like Esc), then stops the task.
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                api.act({ type: 'stop', chatId: row.id })
              }}
              className="ml-auto h-[22px] shrink-0 rounded-[7px] border border-ink/[0.18] px-[9px] text-[0.92em] font-medium text-fg"
              aria-label="Stop using the computer"
              title="Stop (Esc)"
              data-island-stop
            >
              Stop
            </button>
          )}
        </div>
        {(waiting.length > 0 || answered.length > 0 || row.plan) && (
          <div className="mt-[8px] flex flex-col gap-[6px] pl-[22px]">
            {answered.map((a) => (
              <Confirmation key={a.requestId} a={a} />
            ))}
            {waiting.map((a) => (
              <ApprovalBox key={a.requestId} a={a} onAnswer={(allow) => onAnswer(row, a, allow)} />
            ))}
            {row.plan && waiting.length === 0 && <PlanBox row={row} api={api} />}
          </div>
        )}
      </div>
    </li>
  )
}

/** The Surprise: a quiet record that it went through, right where the buttons were. */
function Confirmation({ a }: { a: Answered }) {
  return (
    <div className="island-confirm-in flex min-w-0 items-center gap-[6px] rounded-[10px] bg-ink/[0.05] px-[10px] py-[7px] text-[0.92em]" data-island-confirm={a.allow ? 'allowed' : 'denied'}>
      {a.allow ? <Check size={13} strokeWidth={2.2} className="island-check-pop shrink-0 text-success" /> : <X size={13} strokeWidth={2.2} className="island-check-pop shrink-0 text-red" />}
      <span className={cx('shrink-0 font-medium', a.allow ? 'text-fg' : 'text-fg2')}>{a.allow ? 'Allowed' : 'Not allowed'}</span>
      <span className="min-w-0 truncate text-fg3">{a.title}</span>
    </div>
  )
}

function ApprovalBox({ a, onAnswer }: { a: IslandApproval; onAnswer: (allow: boolean) => void }) {
  const { icon: Icon, verb } = NOUN[a.kind]
  const who = BRAINS.find((b) => b.id === a.brain)?.label ?? 'The AI'
  return (
    <div className="rounded-[12px] bg-ink/[0.07] px-[10px] pt-[8px] pb-[8px]" data-island-approval={a.requestId} onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-[6px] text-[0.88em] text-fg3">
        <Icon size={12} strokeWidth={1.6} className="shrink-0" />
        <span className="truncate">
          {who} wants to {verb}
        </span>
      </div>
      <div className="mt-[3px] font-medium break-words text-fg">{a.title}</div>
      {a.detail && <div className="mt-[5px] line-clamp-2 font-mono text-[0.86em] break-all text-fg3">{a.detail}</div>}
      <div className="mt-[8px] flex justify-end gap-[6px]">
        <button
          type="button"
          onClick={() => onAnswer(false)}
          className="h-[26px] rounded-[8px] border border-ink/[0.18] px-[12px] text-[0.94em] font-medium text-fg"
          data-island-deny
        >
          Deny
        </button>
        <button
          type="button"
          onClick={() => onAnswer(true)}
          className="h-[26px] rounded-[8px] bg-action px-[13px] text-[0.94em] font-semibold text-action-ink hover:bg-action-hi active:bg-press"
          data-island-allow
        >
          Allow
        </button>
      </div>
    </div>
  )
}

function PlanBox({ row, api }: { row: IslandRow; api: IslandApi }) {
  const plan = row.plan!
  const [sent, setSent] = useState(false)
  return (
    <div className="rounded-[12px] bg-ink/[0.07] px-[10px] pt-[8px] pb-[8px]" data-island-plan={plan.planId} onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-[6px] text-[0.88em] text-fg3">
        <ListChecks size={12} strokeWidth={1.6} className="shrink-0" />
        The plan is ready
      </div>
      <div className="mt-[3px] line-clamp-2 font-medium text-fg">{plan.headline}</div>
      <div className="mt-[8px] flex justify-end gap-[6px]">
        <button
          type="button"
          onClick={() => api.act({ type: 'revise-plan', chatId: row.id, planId: plan.planId })}
          className="h-[26px] rounded-[8px] border border-ink/[0.18] px-[12px] text-[0.94em] font-medium text-fg"
          data-island-revise
        >
          Revise
        </button>
        <button
          type="button"
          disabled={sent}
          onClick={() => {
            setSent(true)
            api.act({ type: 'approve-plan', chatId: row.id, planId: plan.planId })
          }}
          className="h-[26px] rounded-[8px] bg-action px-[13px] text-[0.94em] font-semibold text-action-ink hover:bg-action-hi active:bg-press disabled:opacity-60"
          data-island-approve
        >
          {sent ? 'Building…' : 'Approve'}
        </button>
      </div>
    </div>
  )
}
