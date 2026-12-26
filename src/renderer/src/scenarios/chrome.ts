/**
 * Settings > Browser > Your Chrome ("Control your Chrome", shared/chrome.ts), on a fake host:
 *   settings-chrome-waiting    the switch on, Helm for Chrome not added yet (the three steps)
 *   settings-chrome-connected  connected: Helm's tabs are in Chrome's "Helm" group, Stop
 * `npm run shots -- settings-chrome-waiting--dark settings-chrome-connected--light --sizes=1280x820`
 */
import type { ChromeStatus } from '@shared/chrome'
import type { AppState } from '../state/store'
import { localFakeBackend } from '../lib/backend'
import type { Scenario } from './index'

export const CHROME_SCENARIOS = ['settings-chrome-waiting', 'settings-chrome-connected'] as const

export async function buildChrome(name: string, o: { fullSidebar: () => Promise<AppState> }): Promise<Scenario | null> {
  if (!(CHROME_SCENARIOS as readonly string[]).includes(name)) return null
  const base = await o.fullSidebar()
  const status: ChromeStatus = name === 'settings-chrome-connected'
    ? { enabled: true, state: 'connected', version: '0.1.0', extensionDir: '/Users/you/Library/Application Support/Helm/chrome-extension' }
    : { enabled: true, state: 'waiting' }
  const same = async () => status
  return {
    backend: localFakeBackend(),
    initialState: { ...base, settingsPage: 'browser', settings: { ...base.settings, browser: { ...base.settings.browser, chromeControl: true } } },
    host: { chrome: { status: same, showExtension: same, stop: same, resume: same, onStatus: () => () => undefined } },
    run: async () => {
      await new Promise((r) => setTimeout(r, 500))
      document.querySelector('[data-setting="chrome-control"], #chrome-control')?.scrollIntoView({ block: 'center' })
    }
  }
}
