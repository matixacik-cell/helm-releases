/** Which address the "Open link?" popup is asking about (null = closed). No React tree needed, so the Browser panel can watch it too. */
import { useSyncExternalStore } from 'react'
import { webHref } from './links'

let current: string | null = null
const listeners = new Set<() => void>()

function set(next: string | null): void {
  current = next
  for (const l of listeners) l()
}

/** Show the popup for this address. Only http and https ever open. */
export function askToOpenLink(href: string | undefined): void {
  const real = webHref(href)
  if (real) set(real)
}

export function closeLinkPopup(): void {
  set(null)
}

export function useLinkPopup(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => current
  )
}
