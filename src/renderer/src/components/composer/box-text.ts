/**
 * What a message box holds. Spaces and new lines alone are nothing: the box shows its grey hint then
 * (ComposerHint.tsx), so keeping them gave the cursor places to go in a box that looks empty, and it was drawn
 * through the hint's first letter. The box keeps '' instead: empty has one cursor position.
 */
import { useCallback, useState } from 'react'

/** True when the box shows nothing a person would call text. */
export const looksEmpty = (text: string): boolean => text.trim() === ''

export const boxText = (text: string): string => (looksEmpty(text) ? '' : text)

/** useState for a message box's text. */
export function useBoxText(initial: string) {
  const [text, set] = useState(() => boxText(initial))
  const setText = useCallback((next: string | ((now: string) => string)) => set((now) => boxText(typeof next === 'function' ? next(now) : next)), [])
  return [text, setText] as const
}
