import { useState, type ReactNode } from 'react'

/**
 * A pen stroke under a word (the workspace look). It draws itself once when it appears and then stays.
 * With `again` it draws once more each time the pointer comes onto the word. The stroke itself never
 * catches the pointer: when it did, every redraw lost the pointer and found it again, and so never stopped.
 */
export function Underlined({ children, again = false }: { children: ReactNode; again?: boolean }) {
  const [turn, setTurn] = useState(0)
  return (
    <span className="underlined" {...(again ? { onMouseEnter: () => setTurn((n) => n + 1) } : {})}>
      {children}
      <svg key={turn} aria-hidden viewBox="0 0 87 13" preserveAspectRatio="none" fill="none" style={{ pointerEvents: 'none' }}>
        <path d="M1 8.5C16 3.6 36 1.7 54 2c5.5.1 9 1.5 6.8 3.2M51 7.9C60 5.8 75 5.6 86 7.9" pathLength={1} stroke="currentColor" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  )
}
