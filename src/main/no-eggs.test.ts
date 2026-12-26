import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** The user replaced the egg avatars with profile avatars: none of it may come back. */
describe('no eggs left', () => {
  const root = join(__dirname, '..')
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n)
      if (statSync(p).isDirectory()) return files(p)
      return /\.(tsx?|css)$/.test(n) && !n.endsWith('no-eggs.test.ts') ? [p] : []
    })
  it('nothing imports an Egg, and no egg animation or wobble remains', () => {
    const hits = files(root).filter((f) => /components\/together\/Eggs|\bEggsRow\b|<Egg\b|egg-wobble|egg-hatch|helm-egg/.test(readFileSync(f, 'utf8')))
    expect(hits).toEqual([])
  })
})
