/**
 * Turns whatever was typed into the address bar (or passed by the AI) into a URL.
 *   "localhost:3000"      -> http://localhost:3000/
 *   "127.0.0.1:5173/app"  -> http://127.0.0.1:5173/app
 *   "example.com"         -> https://example.com/
 *   "how to center a div" -> a web search
 * Only http, https, file and about:blank are allowed; everything else is refused.
 */

export const SEARCH_URL = 'https://www.google.com/search?q='

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'file:'])
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|[\w-]+\.local)(:\d+)?(\/.*)?$/i
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i
const LOOKS_LIKE_HOST = /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/
const IP_WITH_PORT = /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#].*)?$/

export class BadUrlError extends Error {}

export function isAllowedUrl(url: string): boolean {
  if (url === 'about:blank') return true
  try {
    return ALLOWED_PROTOCOLS.has(new URL(url).protocol)
  } catch {
    return false
  }
}

export function normalizeAddress(raw: string): string {
  const input = raw.trim()
  if (!input) throw new BadUrlError('Type an address first.')
  if (input === 'about:blank') return input

  if (/^localhost$/i.test(input)) return 'http://localhost/'
  if (LOCAL_HOST.test(input) || IP_WITH_PORT.test(input)) return new URL(`http://${input}`).href
  // A bare port like ":3000" or "3000" means a local dev server.
  const port = /^:?(\d{2,5})$/.exec(input)
  if (port) return `http://localhost:${port[1]}/`

  if (input.startsWith('/') || input.startsWith('~/')) {
    throw new BadUrlError('To open a file, use a file:// address.')
  }

  if (HAS_SCHEME.test(input) && !/^[\w-]+(\.[\w-]+)*:\d+/.test(input)) {
    let url: URL
    try {
      url = new URL(input)
    } catch {
      throw new BadUrlError(`"${input}" is not a web address.`)
    }
    if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
      throw new BadUrlError(`Tinihero's browser only opens web pages (http, https or file), not ${url.protocol} links.`)
    }
    return url.href
  }

  if (!/\s/.test(input) && LOOKS_LIKE_HOST.test(input)) return new URL(`https://${input}`).href
  return SEARCH_URL + encodeURIComponent(input)
}
