/**
 * A bot looks at you while the pointer is in its hover target: the pinned tile, or the face in a row or stack.
 * The pointer goes into a ref the shared motion loop reads each frame:
 * one render on enter and one on leave, none per move. At the face's rim the eyes reach as far as they go.
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Gaze } from '@shared/blob'

export function useHoverLook(target: 'host' | 'face' = 'host') {
  const [looking, setLooking] = useState(false)
  const pointer = useRef<Gaze | null>(null)
  const aim = (e: ReactPointerEvent<HTMLElement>) => {
    const face = (e.currentTarget.querySelector('[data-blob]') ?? e.currentTarget).getBoundingClientRect()
    // A tile includes its label, but the eyes should reach the bottom of the face at its rim.
    pointer.current = hoverGaze({ x: e.clientX, y: e.clientY }, face, target === 'face' ? face : e.currentTarget.getBoundingClientRect())
  }
  return {
    looking,
    pointer,
    onPointerEnter: (e: ReactPointerEvent<HTMLElement>) => { aim(e); setLooking(true) },
    onPointerMove: aim,
    onPointerLeave: () => { pointer.current = null; setLooking(false) }
  }
}

type Box = { left: number; top: number; width: number; height: number }
/** Where the pointer is from the face's middle: -1..1 at the hover area's far edges (beyond, the clamp holds). Pure. */
export function hoverGaze(p: { x: number; y: number }, face: Box, host: Box): Gaze {
  const cx = face.left + face.width / 2, cy = face.top + face.height / 2
  // The reach: from the face's middle to the area's edge on that side, at least to the face's own edge (a pointer at
  // the face's rim or the tile's edge already looks as far as the eyes go).
  const rx = Math.max(face.width / 2, p.x >= cx ? host.left + host.width - cx : cx - host.left)
  const ry = Math.max(face.height / 2, p.y >= cy ? host.top + host.height - cy : cy - host.top)
  return { x: (p.x - cx) / rx, y: (p.y - cy) / ry }
}
