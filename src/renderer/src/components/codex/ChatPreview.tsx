/**
 * Codex's sidebar hover card: rest the pointer on a chat row for a moment and a small
 * card opens beside the sidebar with the chat's name, where it works, when it last
 * changed and the start of its latest answer. Leaving the row closes it.
 */
import { useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useController } from '../../state/controller'
import type { Chat } from '../../types'

const OPEN_MS = 650
/** The workspace look's one-line tip (the design: 0.8 s after the pointer comes to rest on a row). */
export const TIP_MS = 800
/** ...and again 1.3 s after its menu opened, for as long as the menu stays. */
const MENU_TIP_MS = 1300

export function useHoverPreview(enabled: boolean, openMs = OPEN_MS) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const cancel = () => {
    clearTimeout(timer.current)
    setAnchor(null)
  }
  return {
    open: enabled && anchor !== null,
    anchor,
    cancel,
    handlers: enabled
      ? {
          onMouseEnter: (e: MouseEvent<HTMLElement>) => {
            const el = e.currentTarget
            clearTimeout(timer.current)
            timer.current = setTimeout(() => setAnchor(el.getBoundingClientRect()), openMs)
          },
          onMouseLeave: cancel
        }
      : {}
  }
}

/** The tip beside a row whose menu stays open: where to draw it, or null while it waits. */
export function useMenuTip(open: boolean, row: RefObject<HTMLElement | null>): DOMRect | null {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => setAnchor(row.current?.getBoundingClientRect() ?? null), MENU_TIP_MS)
    return () => {
      clearTimeout(timer)
      setAnchor(null)
    }
  }, [open, row])
  return open ? anchor : null
}

/** The tip's age in the workspace look's words: "19 hr. ago". */
export function agoWords(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min. ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hr. ago`
  const d = Math.round(h / 24)
  if (d < 7) return d === 1 ? '1 day ago' : `${d} days ago`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Plain words of the latest answer: markdown marks and links dropped. */
function lastAnswer(chat: Chat): string {
  for (let i = chat.timeline.length - 1; i >= 0; i--) {
    const it = chat.timeline[i]
    if (it?.kind === 'text' && it.text.trim()) {
      return it.text
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_`#>]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    }
  }
  return ''
}

export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.round(h / 24)
  if (d < 7) return `${d}d ago`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function ChatPreview({ chat, anchor, compact }: { chat: Chat; anchor: DOMRect | null; compact?: boolean }) {
  const { state, dirOf } = useController()
  if (!anchor) return null
  // The workspace look's tip: one line with the whole name and when it last changed, its top level with the row's,
  // 4 pt beside the sidebar. It is there whole in one frame (no fade).
  if (compact) {
    return createPortal(
      <div
        role="tooltip"
        data-chat-preview={chat.id}
        data-chat-tip
        className="workspace-chat-tip pointer-events-none fixed z-[90]"
        style={{ left: anchor.right + 16, top: anchor.top }}
      >
        <span className="workspace-chat-tip-title">{chat.title}</span>
        <span className="workspace-chat-tip-age">{chat.running ? 'Working now' : agoWords(chat.updatedAt)}</span>
      </div>,
      document.body
    )
  }
  const project = state.projects.find((p) => p.id === chat.projectId)
  const where = project?.name ?? (chat.dir ? 'Its own folder' : 'No folder yet')
  const answer = lastAnswer(chat)
  const top = Math.min(Math.max(8, anchor.top - 6), window.innerHeight - 170)
  return createPortal(
    <div
      role="tooltip"
      data-chat-preview={chat.id}
      title={dirOf(chat) ?? undefined}
      className="fade-in pointer-events-none fixed z-[90] w-[300px] rounded-[14px] border border-line2 bg-pop px-[14px] py-[12px]"
      style={{ left: anchor.right + 10, top }}
    >
      <div className="line-clamp-2 text-[14px] leading-[19px] font-medium text-fg">{chat.title}</div>
      <div className="mt-[3px] truncate text-[12.5px] text-fg4">
        {where} · {chat.running ? 'Working now' : ago(chat.updatedAt)}
      </div>
      {answer && <p className="mt-[8px] line-clamp-4 text-[13px] leading-[19px] text-fg3">{answer}</p>}
    </div>,
    document.body
  )
}
