/**
 * Drag a chat to a new place in "Recent tasks". The design's way: a real
 * drag (the same one that moves a chat into a project or a split), the dragged row at half
 * strength, and a thin accent line on the upper or lower edge of the row it would land beside.
 * The drop saves the whole list as ids (`AppState.recentOrder`, lib/recent-order.ts); no chat changes.
 */
import { createContext, useContext, useMemo, useState, type DragEvent, type ReactNode } from 'react'
import { useController } from '../../state/controller'
import { draggedChat } from '../../state/chat-drag'
import { CHAT_DRAG_TYPE } from '../../lib/split-layout'
import { edgeAt, moveInOrder, type DropEdge } from '../../lib/recent-order'

interface Reorder {
  ids: readonly string[]
  dragging: string | null
  target: { id: string; edge: DropEdge } | null
  setDragging: (id: string | null) => void
  setTarget: (target: { id: string; edge: DropEdge } | null) => void
  commit: (order: string[]) => void
}

const ReorderContext = createContext<Reorder | null>(null)

/** Around the Recent tasks rows: `ids` is the whole list in the order it is shown. */
export function RecentReorder({ ids, children }: { ids: readonly string[]; children: ReactNode }) {
  const { dispatch } = useController()
  const [dragging, setDragging] = useState<string | null>(null)
  const [target, setTarget] = useState<Reorder['target']>(null)
  const key = ids.join(' ')
  const value = useMemo<Reorder>(
    () => ({ ids, dragging, target, setDragging, setTarget, commit: (order) => dispatch({ type: 'recent/order', order }) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, dragging, target, dispatch]
  )
  return <ReorderContext.Provider value={value}>{children}</ReorderContext.Provider>
}

/** The picture that follows the pointer: the row's name on a small bordered card. */
function setDragCard(e: DragEvent<HTMLElement>): void {
  const row = e.currentTarget
  if (typeof e.dataTransfer.setDragImage !== 'function') return
  const card = row.cloneNode(true) as HTMLElement
  card.removeAttribute('data-chat-row')
  card.setAttribute('aria-hidden', 'true')
  card.inert = true
  card.classList.remove('is-selected', 'is-menu', 'row-in')
  card.querySelectorAll('[data-row-more], [data-drop-line], [role="menu"]').forEach((n) => n.remove())
  Object.assign(card.style, {
    position: 'fixed',
    top: '0',
    left: '-10000px',
    width: `${Math.min(320, Math.max(160, Math.round(row.offsetWidth / 2) * 2))}px`,
    height: '32px',
    padding: '0 12px',
    margin: '0',
    translate: 'none',
    backgroundColor: 'var(--color-app)',
    border: '1px solid var(--color-line3)',
    color: 'var(--color-fg)',
    opacity: '1',
    pointerEvents: 'none',
    transition: 'none'
  })
  row.parentElement?.appendChild(card)
  e.dataTransfer.setDragImage(card, 12, 16)
  requestAnimationFrame(() => card.remove())
}

/**
 * One row's part in the reorder, or null outside Recent tasks. `start` and
 * `end` go into the row's own drag handlers; `props` and `attrs` are spread on the row.
 */
export function useRowReorder(id: string, enabled: boolean) {
  const ctx = useContext(ReorderContext)
  if (!ctx || !enabled || !ctx.ids.includes(id)) return null
  const { ids, dragging, target, setDragging, setTarget, commit } = ctx
  /** The chat being dragged, when it is one of this list and not this row. */
  const from = (e: DragEvent): string | null => {
    const chat = draggedChat()
    return chat && chat !== id && ids.includes(chat) && e.dataTransfer.types.includes(CHAT_DRAG_TYPE) ? chat : null
  }
  const edge = target?.id === id ? target.edge : null
  return {
    edge,
    start: (e: DragEvent<HTMLElement>) => {
      setDragging(id)
      setTarget(null)
      setDragCard(e)
    },
    end: () => {
      setDragging(null)
      setTarget(null)
    },
    attrs: { 'data-reorder': true, 'data-dragging': dragging === id || undefined, 'data-drop-edge': edge ?? undefined },
    props: {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        const chat = from(e)
        if (!chat) {
          if (target?.id === id) setTarget(null)
          return
        }
        const at = edgeAt(e.clientY, e.currentTarget.getBoundingClientRect())
        // A place that changes nothing (just above the row under it) shows no line and takes no drop.
        if (!moveInOrder(ids, chat, id, at)) {
          if (target) setTarget(null)
          return
        }
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        if (target?.id !== id || target.edge !== at) setTarget({ id, edge: at })
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (target?.id === id && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setTarget(null)
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        const chat = from(e)
        const order = chat ? moveInOrder(ids, chat, id, edgeAt(e.clientY, e.currentTarget.getBoundingClientRect())) : null
        setTarget(null)
        setDragging(null)
        if (!order) return
        e.preventDefault()
        commit(order)
      }
    }
  }
}
