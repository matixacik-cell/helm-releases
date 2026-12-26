import { useLayoutEffect, useRef, type RefObject } from 'react'

/** Measure the text separately so a layout transition never gets in the way of measuring the next edit. */
export function useComposerHeight(input: RefObject<HTMLTextAreaElement | null>, minimum: number, maximum: number) {
  const measure = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const field = input.current
    const mirror = measure.current
    if (!field || !mirror) return
    const resize = () => {
      const height = mirror.offsetHeight
      field.style.height = `${Math.min(Math.max(height, minimum), maximum)}px`
      field.style.overflowY = height > maximum ? 'auto' : 'hidden'
    }
    resize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(resize)
    observer.observe(mirror)
    return () => observer.disconnect()
  }, [input, minimum, maximum])
  return measure
}

export const composerMirror = 'pointer-events-none invisible absolute inset-x-0 top-0 whitespace-pre-wrap [overflow-wrap:break-word]'
