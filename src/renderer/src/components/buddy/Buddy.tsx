import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import type { BuddyPack, BuddyPacks } from '@shared/buddy'
import { cx } from '../ui/cx'
import { drawPose } from './draw'

const none: BuddyPacks = { own: null, hero: null }
let packs = none
const listeners = new Set<() => void>()
const show = (next: BuddyPacks) => { packs = next; for (const tell of listeners) tell() }
const subscribe = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell) } }

/** Asked for once, before the window draws anything, so no page ever shows something else first. */
export async function loadBuddyPacks() {
  show(await window.helm.settings.buddyPack().catch(() => none))
}
export async function removeBuddyPack() {
  await window.helm.settings.buddyPackRemove()
  show({ ...packs, own: null })
}
export const useBuddyPacks = () => useSyncExternalStore(subscribe, () => packs)

const BASE = `
div, svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible }
:host([data-still]) * { animation: none !important }
:host([data-paused]) * { animation-play-state: paused !important }
@media (prefers-reduced-motion: reduce) { * { animation: none !important } }`

/** Adds a state's class until everything it started has played to its end. Asking again meanwhile changes nothing. */
function playOnce(stage: HTMLElement, state: 'enter' | 'hover') {
  if (stage.classList.contains(state)) return
  const before = new Set(stage.getAnimations({ subtree: true }))
  stage.classList.add(state)
  const started = stage.getAnimations({ subtree: true }).filter((a) => !before.has(a) && Number.isFinite(Number(a.effect?.getComputedTiming().endTime)))
  void Promise.allSettled(started.map((a) => a.finished)).then(() => stage.classList.remove(state))
}

/**
 * A pose standing on the bottom edge of a `width` x `height` slot. The pack's box says how large the figure is in the
 * drawing; it is made at most `figure` high, and what the drawing holds around it may reach past the slot.
 * The states are classes on the drawing: `idle` always, `enter` once, `hover` once per entry of the slot (the slot itself
 * never moves, so a hopping figure cannot slip out from under the pointer and start again).
 */
export function Buddy({ pack, pose, width, height, figure, still = false, className, children }: {
  pack: BuddyPack; pose: string; width: number; height: number; figure: number; still?: boolean; className?: string
  /** Shown instead of a drawing that cannot be read. */
  children?: ReactNode
}) {
  const host = useRef<HTMLDivElement>(null)
  const entered = useRef(false)
  const drawn = useMemo(() => drawPose(pack, pose), [pack, pose])

  useLayoutEffect(() => {
    if (!host.current || !drawn) return
    // Drawn in the file's own units and scaled as a whole, so a px in the pack's motion is one of its units.
    Object.assign(drawn.stage.style, { width: `${drawn.view[2]}px`, height: `${drawn.view[3]}px`, transformOrigin: '0 0', scale: 'var(--k)' })
    const root = host.current.shadowRoot ?? host.current.attachShadow({ mode: 'open' })
    // Helm's own sheet comes last: it can always stop what the pack moves.
    const sheets = [drawn.css, BASE].map((css) => Object.assign(document.createElement('style'), { textContent: css }))
    root.replaceChildren(...sheets, drawn.stage)
    drawn.stage.classList.add('idle')
    if (!entered.current) playOnce(drawn.stage, 'enter')
    entered.current = true
  }, [drawn])

  useEffect(() => {
    const pause = () => host.current?.toggleAttribute('data-paused', document.hidden)
    pause()
    document.addEventListener('visibilitychange', pause)
    return () => document.removeEventListener('visibilitychange', pause)
  }, [])

  if (!drawn) return children ?? null
  const [x, y, w, h] = pack.box
  const [left, top, viewW, viewH] = drawn.view
  const k = Math.min(width / w, figure / h)
  return (
    <div
      aria-hidden
      data-buddy={pose}
      className={cx('buddy relative shrink-0', className)}
      style={{ width, height }}
      onPointerEnter={() => playOnce(drawn.stage, 'hover')}
    >
      <div
        ref={host}
        data-still={still || undefined}
        className="pointer-events-none absolute contain-strict"
        style={{ '--k': k, width: viewW * k, height: viewH * k, left: width / 2 - (x + w / 2 - left) * k, top: height - (y + h - top) * k } as CSSProperties}
      />
    </div>
  )
}
