/** The sidebar's right edge in the workspace look: drag it, or press an arrow key; a double click gives the first width back. */
import { useRef, useState } from 'react'
import { cx } from '../ui/cx'
import { fitSidebar, foldsAway, setSidebarWidth, SHELL_GAP, SIDEBAR_LIMITS, type SidebarKind } from './sidebar-width'

export function SidebarEdge({ kind, width, open, windowWidth, onOpen }: { kind: SidebarKind; width: number; open: boolean; windowWidth: number; onOpen: (open: boolean) => void }) {
  const start = useRef<{ x: number; width: number; open: boolean } | null>(null)
  const [dragging, setDragging] = useState(false)
  const line = useRef<HTMLSpanElement>(null)
  if (!open && !dragging) return null
  const set = (w: number): void => setSidebarWidth(kind, fitSidebar(kind, w, windowWidth))
  const follow = (x: number): void => {
    if (!start.current) return
    const want = start.current.width + x - start.current.x
    const fold = foldsAway(kind, want)
    if (fold === start.current.open) {
      start.current.open = !fold
      onOpen(!fold)
    }
    if (!fold) set(want)
  }
  const end = (): void => {
    start.current = null
    setDragging(false)
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_LIMITS[kind].min}
      aria-valuemax={SIDEBAR_LIMITS[kind].max}
      aria-valuenow={width}
      tabIndex={0}
      data-sidebar-edge
      className="no-drag group absolute inset-y-0 z-10 w-[8px] cursor-col-resize touch-none overflow-hidden outline-none"
      style={{ ['--edge-x' as string]: `${SHELL_GAP + width - 4}px` }}
      // Else the browser starts a drag and drop of its own here and takes the pointer away.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { x: e.clientX, width, open }
        setDragging(true)
      }}
      onPointerMove={(e) => {
        line.current?.style.setProperty('--edge-y', `${e.clientY}px`)
        follow(e.clientX)
      }}
      onPointerUp={(e) => {
        // A quick release can come before the last move was seen.
        if (start.current && e.clientX !== start.current.x) follow(e.clientX)
        end()
      }}
      onPointerCancel={end}
      onDoubleClick={() => set(SIDEBAR_LIMITS[kind].first)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        set(width + (e.key === 'ArrowRight' ? 10 : -10))
      }}
    >
      <span ref={line} aria-hidden className={cx('sidebar-edge-line', dragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100')} />
    </div>
  )
}
