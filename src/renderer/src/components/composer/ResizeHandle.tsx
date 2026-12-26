import { useRef, useState, useSyncExternalStore } from 'react'

/** The chat box's height in the workspace look: dragged by its top edge, kept for every chat on this computer. */
export const BOX_MIN = 120
export const BOX_MAX = 360
/** What is not text in the box: its two edges and the button row. */
const BOX_CHROME = 44
const STEP = 16
const KEY = 'helm.composer.height'

const clamp = (n: number) => Math.round(Math.min(BOX_MAX, Math.max(BOX_MIN, n)) * 2) / 2
function read(): number {
  try {
    const saved = Number(localStorage.getItem(KEY))
    return Number.isFinite(saved) && saved > 0 ? clamp(saved) : BOX_MIN
  } catch { return BOX_MIN }
}

let height = typeof localStorage === 'undefined' ? BOX_MIN : read()
const listeners = new Set<() => void>()
function set(next: number, save: boolean) {
  height = clamp(next)
  if (save) try { localStorage.setItem(KEY, String(height)) } catch { /* private mode: this session only */ }
  for (const tell of listeners) tell()
}
const subscribe = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell) } }

export const useBoxHeight = () => useSyncExternalStore(subscribe, () => height, () => BOX_MIN)
/** The least room the text gets at a box height. */
export const textRoom = (box: number) => box - BOX_CHROME

/** The short line on the box's top edge: drag it (or use the arrow keys) to make the box taller; a double click resets it. */
export function ResizeHandle({ onDragging }: { onDragging: (on: boolean) => void }) {
  const box = useBoxHeight()
  const [dragging, setDragging] = useState(false)
  const start = useRef<{ y: number; height: number } | null>(null)
  const end = () => {
    if (!start.current) return
    start.current = null
    set(height, true)
    setDragging(false)
    onDragging(false)
  }
  return (
    <div
      role="separator"
      aria-label="Chat box height"
      aria-orientation="horizontal"
      aria-valuemin={BOX_MIN}
      aria-valuemax={BOX_MAX}
      aria-valuenow={box}
      tabIndex={0}
      className="composer-resize no-drag"
      data-composer-resize
      data-dragging={dragging || undefined}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        start.current = { y: e.clientY, height: box }
        e.currentTarget.setPointerCapture(e.pointerId)
        setDragging(true)
        onDragging(true)
      }}
      onPointerMove={(e) => { if (start.current) set(start.current.height + start.current.y - e.clientY, false) }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => set(BOX_MIN, true)}
      onKeyDown={(e) => {
        const next = e.key === 'ArrowUp' ? box + STEP : e.key === 'ArrowDown' ? box - STEP : e.key === 'Home' ? BOX_MIN : e.key === 'End' ? BOX_MAX : null
        if (next === null) return
        e.preventDefault()
        set(next, true)
      }}
    >
      <span aria-hidden />
    </div>
  )
}
