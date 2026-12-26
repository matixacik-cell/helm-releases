/** `window.helm.phone`, or a stand-in for screenshot scenarios and component tests. */
import type { PhoneLinkApi } from '@shared/phone-link'

let override: PhoneLinkApi | null = null

export function setPhoneApi(api: PhoneLinkApi | null): void {
  override = api
}

export function phoneApi(): PhoneLinkApi | null {
  if (override) return override
  return (globalThis as { helm?: { phone?: PhoneLinkApi } }).helm?.phone ?? null
}
