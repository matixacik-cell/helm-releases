import { useEffect, useState } from 'react'

/** The current time, re-read every `ms` while `active` (live timers). */
export function useNow(active: boolean, ms = 100): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [active, ms])
  return active ? now : Date.now()
}
