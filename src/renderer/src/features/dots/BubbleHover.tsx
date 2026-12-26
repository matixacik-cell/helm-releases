/**
 * The hover on a bot message: three quiet icons beside the bubble, react, reply and more.
 * A reaction stays with the message (a small emoji on the bubble's corner); Reply puts
 * the message, quoted, into the message box; More copies it or replies. One layer per chat finds
 * the hovered bubble, so ChatView stays as it is.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { DOT_REACTIONS, type DotReaction } from '@shared/dot-menu'
import { Copy, Ellipsis, Reply, Smile } from 'lucide-react'
import { Menu, MenuItem } from '../../components/ui/Menu'
import { copyText } from '../../lib/clipboard'
import { useController } from '../../state/controller'

const NO_REACTIONS: Record<string, DotReaction> = {}

/** Quote a dot's message into its message box (DesktopComposer listens). */
export const QUOTE_EVENT = 'helm:dot-quote'

export function BubbleHover({ root, chatId }: { root: RefObject<HTMLElement | null>; chatId: string }) {
  const { showToast, state, dispatch } = useController()
  const chat = state.chats[chatId]
  const [at, setAt] = useState<{ id: string; x: number; y: number; text: string } | null>(null)
  const [menu, setMenu] = useState<'react' | 'more' | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const reactBtn = useRef<HTMLButtonElement>(null)
  const moreBtn = useRef<HTMLButtonElement>(null)
  const leave = useRef<number | undefined>(undefined)
  const [previewReactions, setPreviewReactions] = useState<Record<string, DotReaction>>(NO_REACTIONS)
  const reactions = chat ? chat.dotReactions ?? NO_REACTIONS : previewReactions

  // Find the bubble under the pointer; keep the bar while the pointer is on it or a menu is open.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const move = (e: MouseEvent) => {
      const t = e.target as Element
      if (bar.current?.contains(t)) {
        window.clearTimeout(leave.current)
        return
      }
      const bubble = t.closest?.('[data-answer-text][data-item-id]') as HTMLElement | null
      if (bubble && el.contains(bubble)) {
        window.clearTimeout(leave.current)
        const box = el.getBoundingClientRect()
        const r = bubble.getBoundingClientRect()
        setAt({ id: bubble.dataset.itemId!, x: r.right - box.left + 6, y: r.top - box.top + Math.min(r.height / 2, 40) - 13, text: bubble.innerText.trim() })
      } else if (!menu) {
        window.clearTimeout(leave.current)
        leave.current = window.setTimeout(() => setAt(null), 120)
      }
    }
    const out = () => {
      if (menu) return
      leave.current = window.setTimeout(() => setAt(null), 120)
    }
    const scrolled = () => {
      if (!menu) setAt(null)
    }
    el.addEventListener('mousemove', move)
    el.addEventListener('mouseleave', out)
    el.addEventListener('scroll', scrolled, true)
    return () => {
      el.removeEventListener('mousemove', move)
      el.removeEventListener('mouseleave', out)
      el.removeEventListener('scroll', scrolled, true)
    }
  }, [root, menu])

  // Each reacted bubble wears its emoji (bubbles come and go as the chat scrolls).
  useEffect(() => {
    const el = root.current
    if (!el) return
    const paint = () => {
      for (const b of el.querySelectorAll<HTMLElement>('[data-answer-text][data-item-id]')) {
        const r = reactions[b.dataset.itemId!]
        if (r) {
          if (b.dataset.reaction !== r) b.dataset.reaction = r
        } else if (b.dataset.reaction) delete b.dataset.reaction
      }
    }
    paint()
    const mo = new MutationObserver(paint)
    mo.observe(el, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [root, reactions])

  if (!at) return null
  const key = at.id
  const react = (emoji: DotReaction) => {
    const next = reactions[key] === emoji ? null : emoji
    if (chat) dispatch({ type: 'chat/dot-react', id: chatId, item: key, emoji: next })
    else setPreviewReactions((old) => {
      const updated = { ...old }
      if (next) updated[key] = next
      else delete updated[key]
      return updated
    })
  }
  const close = () => setMenu(null)
  return (
    <div ref={bar} className="dot-bubble-tools absolute z-[5] flex items-center gap-[2px]" style={{ left: at.x, top: at.y }} data-bubble-tools={at.id}>
      <button ref={reactBtn} type="button" aria-label="React" title="React" onClick={() => setMenu('react')} className="dot-bubble-tool grid size-[26px] place-items-center rounded-full"><Smile size={14} strokeWidth={1.7} /></button>
      <button
        type="button"
        aria-label="Reply"
        title="Reply"
        onClick={() => window.dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: at.text }))}
        className="dot-bubble-tool grid size-[26px] place-items-center rounded-full"
      >
        <Reply size={14} strokeWidth={1.7} />
      </button>
      <button ref={moreBtn} type="button" aria-label="More" title="More" onClick={() => setMenu('more')} className="dot-bubble-tool grid size-[26px] place-items-center rounded-full"><Ellipsis size={14} strokeWidth={1.7} /></button>
      <Menu open={menu === 'react'} onClose={close} anchor={reactBtn} side="top" label="React" width={214} interactive look="soft">
        <div className="flex gap-[2px] p-[2px]" role="group" aria-label="Reactions">
          {DOT_REACTIONS.map((e) => (
            <button
              key={e}
              type="button"
              aria-label={`React ${e}`}
              aria-pressed={reactions[key] === e}
              onClick={() => {
                react(e)
                close()
              }}
              className="dot-reaction grid size-[32px] place-items-center rounded-[8px] text-[17px]"
            >
              {e}
            </button>
          ))}
        </div>
      </Menu>
      <Menu open={menu === 'more'} onClose={close} anchor={moreBtn} side="top" label="More" width={176} look="soft">
        <MenuItem icon={<Copy size={14} />} label="Copy text" onSelect={() => { close(); void copyText(at.text).then((ok) => showToast(ok ? 'Copied' : 'Could not copy that message')) }} />
        <MenuItem icon={<Reply size={14} />} label="Reply" onSelect={() => { close(); window.dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: at.text })) }} />
      </Menu>
    </div>
  )
}
