/**
 * Where the panel gets its bridge to the main process. Normally `window.helm.browser`; tests and the
 * screenshot harness pass their own.
 */
import type { HelmBrowserApi } from '../../../shared/browser'

export type { BrowserState, BrowserBounds, HelmBrowserApi } from '../../../shared/browser'
export { emptyBrowserState } from '../../../shared/browser'

export function defaultBrowserApi(): HelmBrowserApi | null {
  const helm = (window as unknown as { helm?: { browser?: HelmBrowserApi } }).helm
  return helm?.browser ?? null
}

/** "https://www.example.com/docs/" -> { host: "example.com", rest: "/docs" } for the quiet address display. */
export function displayParts(url: string): { host: string; rest: string; secure: boolean; local: boolean } {
  try {
    const u = new URL(url)
    if (u.protocol === 'file:') return { host: decodeURIComponent(u.pathname.split('/').pop() || 'file'), rest: '', secure: false, local: true }
    const host = u.host.replace(/^www\./, '')
    let rest = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '')
    if (u.search) rest += u.search
    const local = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|192\.168\.|10\.)/.test(u.hostname) || u.hostname.endsWith('.local')
    return { host, rest, secure: u.protocol === 'https:', local }
  } catch {
    return { host: url, rest: '', secure: false, local: false }
  }
}

/** Plain-English explanation for a failed page load. */
export function explainError(description: string): string {
  if (/CONNECTION_REFUSED|EMPTY_RESPONSE|CONNECTION_RESET/.test(description)) {
    return "Nothing is answering at this address. If it's your site, start it first, then try again."
  }
  if (/NAME_NOT_RESOLVED/.test(description)) return "This web address doesn't exist. Check the spelling."
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/.test(description)) return 'Your Mac is offline. Connect to the internet, then try again.'
  if (/TIMED_OUT/.test(description)) return 'The site took too long to answer. Try again in a moment.'
  if (/CERT|SSL/.test(description)) return "This site's security certificate isn't valid, so Tinihero won't open it."
  if (description === 'PAGE_CRASHED') return 'The page crashed. Reload to try again.'
  return `The page couldn't load (${description.replace(/^ERR_/, '').replace(/_/g, ' ').toLowerCase()}).`
}
