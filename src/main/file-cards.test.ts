import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// The other half of the guard is src/renderer/src/lib/turn-files.test.tsx.
it('only TurnFiles draws file cards, so a new place cannot skip the rule for how many a turn shows', () => {
  const root = join(__dirname, '../renderer')
  const users = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.tsx') && !path.endsWith('.test.tsx') && /<Artifact(?:Set)?Card\b/.test(readFileSync(join(root, path), 'utf8')))
  expect(users.map((path) => path.split(/[\\/]/).pop())).toEqual(['TurnFiles.tsx'])
})
