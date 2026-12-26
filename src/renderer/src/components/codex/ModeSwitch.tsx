import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { CodeXml } from 'lucide-react'
import type { DesktopMode } from '@shared/settings'
import { DOT_NAME } from '@shared/edition'
import { DotFace } from '../ui/DotFace'

const THUMB_TRAVEL = 26

function ModeIcon({ mode }: { mode: DesktopMode }) {
  return mode === 'code'
    ? <CodeXml size={15} strokeWidth={1.8} aria-hidden />
    : <DotFace size={17} filled />
}

/** One switch stays mounted while the workspaces swap under it. */
/**
 * `left`: where it sits (the sections layout puts it inside the sidebar, never across the dock's
 * gutter); `bare`: the track alone, no "Code"/"Dots" title (Settings has its own heading);
 * `compact`: a little smaller, to fit the dock's 56 pt gutter when the sidebar is folded.
 */
export function ModeSwitch({ mode, onChange, left = 8, bare = false, compact = false }: { mode: DesktopMode; onChange: (mode: DesktopMode) => void; left?: number; bare?: boolean; compact?: boolean }) {
  const alternate = mode === 'code' ? 'dots' : 'code'
  const drag = useRef<{ pointer: number; x: number; mode: DesktopMode } | null>(null)
  const suppressClick = useRef(false)
  const keyboardFocus = useRef<HTMLButtonElement | null>(null)
  const [offset, setOffset] = useState<number | null>(null)

  useLayoutEffect(() => {
    keyboardFocus.current?.focus({ preventScroll: true })
    keyboardFocus.current = null
  }, [mode])

  const choose = (next: DesktopMode, keyboardTarget?: HTMLButtonElement) => {
    if (keyboardTarget === document.activeElement) keyboardFocus.current = keyboardTarget
    onChange(next)
  }

  const key = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'Home' ? 'code'
      : event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'End' ? 'dots'
      : null
    if (!next) return
    event.preventDefault()
    if (next !== mode) choose(next, event.currentTarget)
  }

  const press = (event: PointerEvent<HTMLButtonElement>) => {
    suppressClick.current = false
    if (event.button !== 0 || !event.isPrimary || !(event.target instanceof Element) ||
        !event.target.closest('[data-mode-thumb]')) return
    drag.current = { pointer: event.pointerId, x: event.clientX, mode }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const follow = (event: PointerEvent<HTMLButtonElement>) => {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId) return
    const delta = event.clientX - start.x
    if (Math.abs(delta) > 4) suppressClick.current = true
    if (!suppressClick.current) return
    const position = start.mode === 'code' ? Math.min(THUMB_TRAVEL, Math.max(0, delta)) : Math.max(-THUMB_TRAVEL, Math.min(0, delta))
    setOffset(position)
  }

  const release = (event: PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId) return
    drag.current = null
    setOffset(null)
    const delta = event.clientX - start.x
    suppressClick.current ||= !commit || Math.abs(delta) > 4
    if (commit && start.mode === mode && (mode === 'code' ? delta : -delta) >= THUMB_TRAVEL / 2) choose(alternate)
  }

  return (
    <button
      type="button"
      className="helm-mode-switch sidebar-hover-group no-drag"
      role="switch"
      aria-label={`${DOT_NAME.Dots} workspace`}
      aria-checked={mode === 'dots'}
      data-mode-switch={mode}
      data-mode-dragging={offset !== null ? '' : undefined}
      data-bare={bare || undefined}
      data-compact={compact || undefined}
      style={{ left, '--mode-travel': THUMB_TRAVEL + 'px', '--mode-drag-offset': (offset ?? 0) + 'px' } as CSSProperties}
      onKeyDown={key}
      onPointerDown={press}
      onPointerMove={follow}
      onPointerUp={(event) => release(event, true)}
      onPointerCancel={(event) => release(event, false)}
      onLostPointerCapture={(event) => release(event, false)}
      onClick={(event) => {
        if (event.detail === 0 || !suppressClick.current) choose(alternate, event.detail === 0 ? event.currentTarget : undefined)
        suppressClick.current = false
      }}
    >
      <span className="helm-mode-track sidebar-hover-row" data-mode-track aria-hidden>
        <span className="helm-mode-end" data-mode-glyph="code"><ModeIcon mode="code" /></span>
        <span className="helm-mode-end" data-mode-glyph="dots"><ModeIcon mode="dots" /></span>
        <span className="helm-mode-thumb" data-mode-thumb>
          <span data-mode-glyph="code"><ModeIcon mode="code" /></span>
          <span data-mode-glyph="dots"><ModeIcon mode="dots" /></span>
        </span>
      </span>
      <span className="helm-mode-names" aria-hidden>
        <span data-mode-glyph="code">Code</span>
        <span data-mode-glyph="dots">{DOT_NAME.Dots}</span>
      </span>
    </button>
  )
}
