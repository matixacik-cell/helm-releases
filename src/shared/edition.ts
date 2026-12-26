// The app's identity, in one place. Installed copies depend on the id, the protocol, the update address and DATA_NAME.
export const EDITION = {
  id: 'helm',
  name: 'Tinihero',
  appId: 'com.matixacik.helm',
  protocol: 'helm',
  updateUrl: 'https://github.com/matixacik-cell/tinihero/releases/latest/download'
}

/**
 * The name the computer knows: the data folders (`~/Helm`, `Application Support/Helm`), the Task
 * Scheduler folder and the .app inside an update. It stays when the readable name changes.
 */
export const TOOLS_NAME = 'tinihero-tools'
export const DATA_NAME = 'Helm'
/**
 * What people and the AI read for a helper that works on its own: a Hero, Heroes.
 * The code, ids, folders and saved data still say dot. `dot` and `dots` are for the middle of a sentence
 * (a Hero always has its capital).
 */
export const DOT_NAME = { Dot: 'Hero', Dots: 'Heroes', dot: 'Hero', dots: 'Heroes' } as const
export const DOTS_ENABLED = true
export const DOTS_COMPUTER_ENABLED = true
export const AUTO_UPDATES_ENABLED = true

/** Keys go only to HTTPS addresses. Plain HTTP is for a server on this computer. */
export function safeBaseUrl(address: string | undefined): string | undefined {
  if (!address) return undefined
  try {
    const url = new URL(address)
    if (url.username || url.password || url.search || url.hash) return undefined
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) return undefined
    return url.href.replace(/\/+$/, '')
  } catch {
    return undefined
  }
}
