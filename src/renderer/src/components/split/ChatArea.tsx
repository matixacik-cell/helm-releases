/**
 * The chat area: one pane (the normal view) or a split of up to 4 (lib/split-layout.ts).
 * Every pane is positioned absolutely from the layout tree and stays mounted across
 * splits, closes and resizes, so nothing reloads and splitting is instant. A pane only
 * re-renders for its own chat (PaneControllerScope + memo).
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SetupActions, SetupByHand } from '../onboarding/SetupChat'
import { useWelcome } from '../onboarding/draft'
import { useController, PaneControllerScope } from '../../state/controller'
import { draggedChat } from '../../state/chat-drag'
import { ChatPresencePill } from '../together/ChatPill'
import { PaneContext, type PaneInfo } from '../../state/pane-context'
import {
  CHAT_DRAG_TYPE,
  COMPACT_PANE_W,
  dividers,
  dropZoneAt,
  leaves,
  MAX_PANES,
  paneCount,
  paneOfChat,
  paneRects,
  resizeSplit,
  splitFits,
  type AreaSize,
  type DividerInfo,
  type DropZone,
  type PaneLayout,
  type PaneRect
} from '../../lib/split-layout'
import type { Chat } from '../../types'
import { ChatView } from '../ChatView'
import { NewTask } from '../Welcome'
import { TaskMonitor } from '../../features/monitor/Panel'
import { cx } from '../ui/cx'
import { PaneHeader } from './PaneHeader'

const pct = (n: number) => `${n * 100}%`

export function ChatArea() {
  const ctl = useController()
  const { state, setSplitArea, dispatch } = ctl
  const layout = state.panes
  const area = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState<AreaSize>({ w: 0, h: 0 })
  /** The layout while a divider is being dragged (the reducer only hears about the end). */
  const [dragging, setDragging] = useState<PaneLayout | null>(null)
  const [drop, setDrop] = useState<{ paneId: string; zone: DropZone; chatId: string | null } | null>(null)

  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight }
      setSize(next)
      setSplitArea(next)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [setSplitArea])

  // A drag that ends anywhere (Esc, outside the window) takes the zones away.
  useEffect(() => {
    if (!drop) return
    const end = () => setDrop(null)
    window.addEventListener('dragend', end)
    return () => window.removeEventListener('dragend', end)
  }, [drop])

  const shown = dragging ?? layout
  const multi = paneCount(shown) > 1
  const rects = useMemo(() => paneRects(shown.root), [shown.root])
  // A stable order: re-ordering the DOM would lose each chat's scroll position.
  const panes = useMemo(() => [...leaves(shown.root)].sort((a, b) => (a.id < b.id ? -1 : 1)), [shown.root])
  const lines = useMemo(() => dividers(shown.root), [shown.root])
  // A plain string, so the memoised pill only re-renders when the open chats change (not on every token).
  const openChats = JSON.stringify(
    panes.flatMap((p) => {
      const chat = p.chatId ? state.chats[p.chatId] : undefined
      // Its workspace's folder (an own copy runs elsewhere but belongs to it): only a shared workspace shows friends.
      const ws = chat?.projectId ? state.projects.find((p) => p.id === chat.projectId)?.path : undefined
      return chat ? [{ id: chat.id, dir: ws ?? ctl.dirOf(chat) ?? null }] : []
    })
  )
  // The hovered pane can close mid-drag: no pane, no zone.
  const dropRect = drop ? rects.find((r) => r.id === drop.paneId) : undefined

  const pointAt = (x: number, y: number): { rect: PaneRect; zone: DropZone } | null => {
    const el = area.current
    if (!el) return null
    const b = el.getBoundingClientRect()
    const fx = (x - b.left) / b.width
    const fy = (y - b.top) / b.height
    const rect = rects.find((r) => fx >= r.x && fx <= r.x + r.w && fy >= r.y && fy <= r.y + r.h)
    return rect ? { rect, zone: dropZoneAt((fx - rect.x) / rect.w, (fy - rect.y) / rect.h) } : null
  }

  return (
    <div
      ref={area}
      className="relative min-h-0 flex-1"
      data-chat-area
      data-pane-count={panes.length}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(CHAT_DRAG_TYPE)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const hit = pointAt(e.clientX, e.clientY)
        const next = hit ? { paneId: hit.rect.id, zone: hit.zone, chatId: draggedChat() } : null
        setDrop((cur) => (cur?.paneId === next?.paneId && cur?.zone === next?.zone && cur?.chatId === next?.chatId ? cur : next))
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
      }}
      onDrop={(e) => {
        const chatId = e.dataTransfer.getData(CHAT_DRAG_TYPE)
        if (!chatId) return
        e.preventDefault()
        setDrop(null)
        const hit = pointAt(e.clientX, e.clientY)
        if (hit) ctl.dropChat(chatId, hit.rect.id, hit.zone)
      }}
    >
      {panes.map((p) => {
        const rect = rects.find((r) => r.id === p.id)!
        const chat = p.chatId ? (state.chats[p.chatId] ?? null) : null
        return <Pane key={p.id} paneId={p.id} chat={chat} rect={rect} focused={p.id === shown.focus} multi={multi} width={rect.w * size.w} sidebarOpen={ctl.ui.sidebarOpen} sidePanel={!!ctl.ui.panel} />
      })}
      <ChatPresencePill open={openChats} multi={multi} host={ctl.host} />
      {lines.map((d) => (
        <Divider
          key={d.splitId}
          d={d}
          area={area}
          onDrag={(ratio) => setDragging(resizeSplit(dragging ?? layout, d.splitId, ratio, size))}
          onEnd={(ratio) => {
            setDragging(null)
            if (ratio !== null) dispatch({ type: 'split/resize', splitId: d.splitId, ratio, area: size })
          }}
          onEqualise={() => dispatch({ type: 'split/equalise', splitId: d.splitId })}
        />
      ))}
      {drop && dropRect && <DropPreview rect={dropRect} zone={drop.zone} layout={shown} size={size} paneId={drop.paneId} chatId={drop.chatId} />}
    </div>
  )
}

/** One pane: its place + the "clicking anywhere focuses it" handlers. The content below is memoized. */
function Pane(props: { paneId: string; chat: Chat | null; rect: PaneRect; focused: boolean; multi: boolean; width: number; sidebarOpen: boolean; sidePanel: boolean }) {
  const base = useController()
  const { paneId, chat, rect, focused, multi, width } = props
  const compact = multi && width > 0 && width < COMPACT_PANE_W
  const focus = () => {
    if (!focused) base.dispatch({ type: 'split/focus', paneId })
  }
  return (
    <div
      className="group/pane absolute flex min-h-0 min-w-0 flex-col overflow-hidden"
      style={{ left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h) }}
      data-pane={paneId}
      data-pane-chat={chat?.id ?? ''}
      {...(focused ? { 'data-pane-focused': '' } : {})}
      onPointerDownCapture={focus}
      onFocusCapture={focus}
    >
      {multi && focused && <div className="pointer-events-none absolute inset-x-0 top-0 z-20 h-px bg-action/75" data-pane-accent />}
      <PaneControllerScope base={base} chat={chat}>
        <PaneBody paneId={paneId} chat={chat} focused={focused} multi={multi} compact={compact} width={width} topLeft={rect.x < 0.001 && rect.y < 0.001} topRight={rect.x + rect.w > 0.999 && rect.y < 0.001} />
      </PaneControllerScope>
    </div>
  )
}

const PaneBody = memo(function PaneBody(props: { paneId: string; chat: Chat | null; focused: boolean; multi: boolean; compact: boolean; width: number; topLeft: boolean; topRight: boolean }) {
  const { paneId, chat, focused, multi, compact, width, topLeft, topRight } = props
  const welcome = useWelcome()
  const setup = chat && welcome?.chat?.id === chat.id ? welcome.chat : undefined
  const info = useMemo<PaneInfo>(() => ({ id: paneId, focused, compact, multi }), [paneId, focused, compact, multi])
  return (
    <PaneContext.Provider value={info}>
      {multi && <PaneHeader paneId={paneId} chat={chat} focused={focused} width={width} topLeft={topLeft} topRight={topRight} />}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {chat ? <ChatView chat={chat} {...(setup ? { after: <SetupActions chat={chat} />, ...(setup.known.length ? {} : { footer: <SetupByHand /> }) } : {})} /> : <NewTask />}
        {multi && focused && <TaskMonitor floating />}
      </div>
    </PaneContext.Provider>
  )
})

/** The 1 px line with its 8 px grab area. Drag to resize, double-click to equalise. */
function Divider({ d, area, onDrag, onEnd, onEqualise }: { d: DividerInfo; area: React.RefObject<HTMLDivElement | null>; onDrag: (ratio: number) => void; onEnd: (ratio: number | null) => void; onEqualise: () => void }) {
  const [active, setActive] = useState(false)
  const last = useRef<number | null>(null)
  const row = d.dir === 'row'
  const style: React.CSSProperties = row
    ? { left: `calc(${pct(d.x + d.w * d.ratio)} - 4px)`, top: pct(d.y), height: pct(d.h), width: 8 }
    : { top: `calc(${pct(d.y + d.h * d.ratio)} - 4px)`, left: pct(d.x), width: pct(d.w), height: 8 }
  const ratioAt = (e: React.PointerEvent) => {
    const b = area.current!.getBoundingClientRect()
    return row ? ((e.clientX - b.left) / b.width - d.x) / d.w : ((e.clientY - b.top) / b.height - d.y) / d.h
  }
  return (
    <div
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label="Resize chats"
      data-divider={d.splitId}
      className={cx('no-drag group absolute z-20', row ? 'cursor-col-resize' : 'cursor-row-resize')}
      style={style}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        last.current = null
        setActive(true)
      }}
      onPointerMove={(e) => {
        if (!active) return
        last.current = ratioAt(e)
        onDrag(last.current)
      }}
      onPointerUp={() => {
        setActive(false)
        onEnd(last.current)
      }}
      onPointerCancel={() => {
        setActive(false)
        onEnd(null)
      }}
      onDoubleClick={onEqualise}
    >
      <div className={cx('absolute transition-colors duration-150', row ? 'inset-y-0 left-[3.5px] w-px' : 'inset-x-0 top-[3.5px] h-px', active ? 'bg-fg3' : 'bg-line2 group-hover:bg-fg4')} />
    </div>
  )
}

const ZONE_LABEL: Record<DropZone, string> = {
  center: 'Open here',
  left: 'Open on the left',
  right: 'Open on the right',
  top: 'Open above',
  bottom: 'Open below'
}

function zoneRect(r: PaneRect, zone: DropZone): PaneRect {
  switch (zone) {
    case 'left':
      return { ...r, w: r.w / 2 }
    case 'right':
      return { ...r, x: r.x + r.w / 2, w: r.w / 2 }
    case 'top':
      return { ...r, h: r.h / 2 }
    case 'bottom':
      return { ...r, y: r.y + r.h / 2, h: r.h / 2 }
    case 'center':
      return r
  }
}

/** While a chat is dragged over a pane: the part of it this drop would fill (or why it would not). */
function DropPreview({ rect, zone, layout, size, paneId, chatId }: { rect: PaneRect; zone: DropZone; layout: PaneLayout; size: AreaSize; paneId: string; chatId: string | null }) {
  // A chat is in one pane at most: dropping one that is already open only moves the focus to it.
  const already = !!chatId && !!paneOfChat(layout, chatId)
  const full = !already && zone !== 'center' && paneCount(layout) >= MAX_PANES
  const tight = !already && zone !== 'center' && !full && !splitFits(layout, paneId, zone, size)
  const blocked = already || full || tight
  const stacks = zone === 'left' || zone === 'right'
  const r = zoneRect(rect, zone)
  const note = already ? 'Already on screen' : full ? 'Up to 4 chats at once' : tight ? (paneCount(layout) === MAX_PANES - 1 ? 'Not enough room for 4 chats in this window' : stacks ? 'Not enough width here: drop at the top or bottom to stack' : 'Not enough height here') : ZONE_LABEL[zone]
  return (
    <div className="pointer-events-none absolute z-30 p-[5px]" style={{ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) }} data-drop-zone={zone} data-drop-blocked={blocked || undefined}>
      <div className={cx('flex h-full w-full items-center justify-center rounded-[9px] border', blocked ? 'border-line3 bg-ink/[0.04]' : 'border-action/60 bg-action/[0.14]')}>
        <span className="rounded-[8px] border border-line3 bg-pop px-[11px] py-[5px] text-[12.5px] text-fg">{note}</span>
      </div>
    </div>
  )
}

