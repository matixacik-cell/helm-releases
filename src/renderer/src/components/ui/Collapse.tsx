import { useEffect, useState, type ReactNode } from 'react'

/** `panel`: a card folding away after an answer (approval cards): 220 ms height + fade instead of 140 ms. */
export function Collapse({ open, children, className, panel = false }: { open: boolean; children: ReactNode; className?: string; panel?: boolean }) {
  const [present, setPresent] = useState(open)

  useEffect(() => {
    if (open) {
      setPresent(true)
      return
    }
    const timeout = setTimeout(() => setPresent(false), panel ? 260 : 180)
    return () => clearTimeout(timeout)
  }, [open])

  if (!open && !present) return null
  return (
    <div
      className={panel ? 'disclosure disclosure-panel' : 'disclosure'}
      data-open={open}
      aria-hidden={!open}
      inert={!open}
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget && event.propertyName === 'grid-template-rows') setPresent(false)
      }}
    >
      <div className={className}>{children}</div>
    </div>
  )
}
