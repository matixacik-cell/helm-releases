/**
 * The "New site" gallery covers (renderer/src/features/sites/thumbs): every
 * template has a small card image and a full-page image, rendered from a
 * self-contained page in scripts/site-templates/pages, and none of that
 * generator ships (only the images, bundled by Vite).
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..')
const SITES = join(ROOT, 'src', 'renderer', 'src', 'features', 'sites')
const PAGES = join(ROOT, 'scripts', 'site-templates', 'pages')
const ids = [...readFileSync(join(SITES, 'templates.ts'), 'utf8').matchAll(/^\s+id: '([a-z0-9-]+)',$/gm)].map((m) => m[1]!)
const cover = (name: string) => [`${name}.webp`, `${name}.jpg`].map((f) => join(SITES, 'thumbs', f)).find((p) => existsSync(p))

describe('site template covers', () => {
  it('finds the templates', () => {
    expect(ids.length).toBeGreaterThanOrEqual(12)
  })

  for (const id of ids) {
    it(`${id}: a small card cover, a full-page cover and a self-contained source page`, () => {
      const card = cover(id)
      const full = cover(`${id}-full`)
      expect(card, 'card cover').toBeTruthy()
      expect(full, 'full cover').toBeTruthy()
      expect(statSync(card!).size).toBeLessThan(60 * 1024)
      expect(statSync(full!).size).toBeLessThan(70 * 1024)
      const page = readFileSync(join(PAGES, `${id}.html`), 'utf8')
      expect(page).not.toMatch(/(src|href)=["']https?:\/\//)
      expect(page).not.toMatch(/@import\s+url\(["']?https?:/)
    })
  }

  it('the generator never ships: electron-builder packs only out/ (the bundled images), not scripts/', () => {
    const yml = readFileSync(join(ROOT, 'config/electron-builder.yml'), 'utf8')
    expect(yml).not.toMatch(/^\s*-\s*['"]?scripts\/site-templates/m)
  })
})
