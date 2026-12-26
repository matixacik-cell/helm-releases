import { useCallback, useEffect, useRef, useState } from 'react'

// Allow a paint for the newly mounted card before its transition starts.
export const CARD_DELAY_MS = 200
export const CARD_LEAVE_MS = 75
export const CARD_FADE_MS = 100
export const CARD_WIDTH = 256
const CARD_GAP = 7
const INSET = 8

type Preview = {
  id: string
  host: HTMLElement
  x: number
  y: number
  left: boolean
  shown: boolean
}

/** The old card fades at its own tile while the next tile waits for a full hover. */
export function usePinnedPreview() {
  const [card, setCard] = useState<Preview | null>(null)
  // A pointer can leave between a timer firing and React committing its update.
  const owner = useRef<string | null>(null)
  const opening = useRef<number | undefined>(undefined)
  const closing = useRef<number | undefined>(undefined)
  const clear = useCallback(() => {
    owner.current = null
    window.clearTimeout(opening.current)
    window.clearTimeout(closing.current)
  }, [])
  const dismiss = useCallback(() => {
    clear()
    setCard(null)
  }, [clear])

  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') dismiss() }
    window.addEventListener('keydown', escape)
    window.addEventListener('resize', dismiss)
    return () => {
      clear()
      window.removeEventListener('keydown', escape)
      window.removeEventListener('resize', dismiss)
    }
  }, [clear, dismiss])

  const enter = (id: string, tile: HTMLButtonElement) => {
    window.clearTimeout(opening.current)
    if (owner.current === id) {
      // A quick excursion outside this same tile must not flash the preview.
      window.clearTimeout(closing.current)
      setCard((prev) => prev && !prev.shown ? { ...prev, shown: true } : prev)
      return
    }
    opening.current = window.setTimeout(() => {
      const host = tile.closest<HTMLElement>('[data-dots-desktop]')
      if (!host || !tile.isConnected) return
      const bounds = tile.getBoundingClientRect()
      const width = Math.min(CARD_WIDTH, window.innerWidth - 2 * INSET)
      const right = bounds.right + CARD_GAP
      const left = right + width + INSET > window.innerWidth
      window.clearTimeout(closing.current)
      owner.current = id
      setCard({
        id,
        host,
        left,
        x: left ? Math.max(INSET, bounds.left - CARD_GAP - width) : right,
        y: bounds.top + bounds.height / 2,
        shown: true
      })
    }, CARD_DELAY_MS)
  }

  const leave = (id: string) => {
    window.clearTimeout(opening.current)
    if (owner.current !== id) return
    closing.current = window.setTimeout(() => {
      setCard((prev) => prev && { ...prev, shown: false })
      closing.current = window.setTimeout(() => {
        owner.current = null
        setCard(null)
      }, CARD_FADE_MS)
    }, CARD_LEAVE_MS)
  }

  return { card, enter, leave, dismiss }
}
