/**
 * The template covers (rendered by scripts/site-templates/render.mjs):
 * `thumbs/<id>.webp` = the card (first screen), `thumbs/<id>-full.webp` = the whole page for Preview.
 * Vite turns each into a URL at build time; `preloadCovers` fetches and decodes a tab's
 * cards before the gallery shows (no blank cards, no pop-in).
 */
import { templatesIn, type SiteCategory } from './templates'

const FILES = import.meta.glob<string>('./thumbs/*.{webp,jpg}', { eager: true, query: '?url', import: 'default' })

export function coverOf(id: string, size: 'card' | 'full' = 'card'): string | undefined {
  const name = `./thumbs/${id}${size === 'full' ? '-full' : ''}`
  return FILES[`${name}.webp`] ?? FILES[`${name}.jpg`]
}

/** Cover URLs already fetched and decoded (an <img> with one paints in its first frame). */
const decoded = new Set<string>()
const pending = new Map<string, Promise<void>>()

export function isDecoded(url: string): boolean {
  return decoded.has(url)
}

/**
 * Fetch + decode a gallery tab's card covers ahead of time (the Sites page and the
 * New site button call it), so the gallery never paints blank cards first.
 */
export function preloadCovers(category: SiteCategory = 'landing'): Promise<void> {
  const urls = templatesIn(category).flatMap((t) => coverOf(t.id) ?? [])
  return Promise.all(
    urls.map((url) => {
      if (decoded.has(url)) return Promise.resolve()
      let p = pending.get(url)
      if (!p) {
        const img = new Image()
        img.src = url
        p = img.decode().then(
          () => void decoded.add(url),
          () => undefined
        )
        pending.set(url, p)
      }
      return p
    })
  ).then(() => undefined)
}

/** Start loading a template's full-page cover (hover on its Preview pill), so the sheet opens with it. */
export function preloadFull(id: string): void {
  const url = coverOf(id, 'full')
  if (!url || decoded.has(url) || pending.has(url)) return
  const img = new Image()
  img.src = url
  pending.set(url, img.decode().then(() => void decoded.add(url), () => undefined))
}
