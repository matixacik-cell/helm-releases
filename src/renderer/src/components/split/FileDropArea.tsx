/**
 * Dropping a photo or file anywhere on a chat (messages, header, empty space) attaches it
 * to the message box of the pane under the pointer, like dropping it on the box. Only real
 * files: a chat dragged from the sidebar carries no files and gets ChatArea's split zones.
 */
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { filesOf } from '../composer/attachments'
import { useController } from '../../state/controller'
import { dropIntoComposer } from '../../state/composer-drop'
import { CHAT_DRAG_TYPE, paneCount } from '../../lib/split-layout'

/** While something is held over a pane Chromium keeps sending dragover; this long without one means it is gone. */
const GONE_MS = 1500

const isFileDrag = (e: DragEvent) => e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes(CHAT_DRAG_TYPE)

interface Over {
  paneId: string
  left: number
  top: number
  width: number
  height: number
}

export function FileDropArea({ children }: { children: ReactNode }) {
  const { state, ui, dispatch } = useController()
  const area = useRef<HTMLDivElement | null>(null)
  const [over, setOver] = useState<Over | null>(null)
  const gone = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(gone.current), [])

  const single = paneCount(state.panes) === 1
  const paneAt = (target: EventTarget | null): HTMLElement | null =>
    (target as Element | null)?.closest?.<HTMLElement>('[data-pane]') ??
    // The single view's top bar sits outside the pane but belongs to it.
    (single ? (area.current?.querySelector<HTMLElement>('[data-pane]') ?? null) : null)

  const measure = (pane: HTMLElement): Over => {
    const id = pane.dataset.pane!
    const outer = area.current!.getBoundingClientRect()
    // One pane: the whole area, the header too.
    if (single) return { paneId: id, left: 0, top: 0, width: outer.width, height: outer.height }
    const b = pane.getBoundingClientRect()
    return { paneId: id, left: b.left - outer.left, top: b.top - outer.top, width: b.width, height: b.height }
  }

  const clear = () => {
    clearTimeout(gone.current)
    setOver(null)
  }

  return (
    <div
      ref={area}
      className="relative flex min-h-0 flex-1 flex-col"
      data-file-drop-area
      onDragOver={(e) => {
        // The inbox has no message box to attach to.
        if (ui.inbox || !isFileDrag(e)) return
        const pane = paneAt(e.target)
        // Over a divider: the pane it was on stays lit.
        if (!pane && !over) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        clearTimeout(gone.current)
        gone.current = setTimeout(() => setOver(null), GONE_MS)
        if (!pane) return
        // Measured on every dragover: the window or a divider can move while the file is held.
        const next = measure(pane)
        if (!over || next.paneId !== over.paneId || next.left !== over.left || next.top !== over.top || next.width !== over.width || next.height !== over.height) setOver(next)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) clear()
      }}
      onDrop={(e) => {
        if (ui.inbox || !isFileDrag(e)) return
        const paneId = paneAt(e.target)?.dataset.pane ?? over?.paneId
        clear()
        // Dropped right on the message box: it already took them.
        if (e.defaultPrevented || !paneId) return
        const files = filesOf(e.dataTransfer)
        if (files.length === 0) return
        e.preventDefault()
        dispatch({ type: 'split/focus', paneId })
        dropIntoComposer(paneId, files)
      }}
    >
      {children}
      {over && (
        <div className="pointer-events-none absolute z-40 p-[5px]" style={{ left: over.left, top: over.top, width: over.width, height: over.height }} data-file-drop-overlay={over.paneId}>
          <div className="flex h-full w-full items-center justify-center rounded-[9px] border border-action/60 bg-app/70">
            <span className="rounded-[8px] border border-line3 bg-pop px-[11px] py-[5px] text-[12.5px] text-fg">Drop to attach</span>
          </div>
        </div>
      )}
    </div>
  )
}
