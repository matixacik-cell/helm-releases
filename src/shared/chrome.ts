/**
 * "Control your Chrome" (Settings > Browser): Helm's AI drives the user's own Chrome, with their
 * own logins, through the Helm for Chrome extension (src/main/chrome). Off until the user turns it
 * on; then it acts on any site without asking each time, always showing
 * "Helm is controlling this tab" with a Stop button in Chrome and a Stop here.
 */

export type ChromeLinkState = 'off' | 'waiting' | 'connected' | 'stopped' | 'error'

export interface ChromeStatus {
  /** The switch in Settings > Browser. */
  enabled: boolean
  /** off = switch off; waiting = on, no extension connected yet; stopped = the user pressed Stop. */
  state: ChromeLinkState
  /** The connected extension's version. */
  version?: string
  error?: string
  /** The user's copy of the extension, once Helm wrote it (Show extension folder). */
  extensionDir?: string
}

export const CHROME_IPC = {
  status: 'chrome:status',
  changed: 'chrome:status-changed',
  showExtension: 'chrome:show-extension',
  stop: 'chrome:stop',
  resume: 'chrome:resume'
} as const

export const CHROME_EXTENSION_NAME = 'Tinihero for Chrome'
