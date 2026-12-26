import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it('keeps Tinihero controls still on press', () => {
  const root = join(__dirname, '..')
  const offenders = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(path => /^(?:renderer|main)[\\/].*\.(?:html|css|[cm]?[jt]sx?)$/.test(path))
    .filter(path => {
      const source = readFileSync(join(root, path), 'utf8')
      return /active:(?:scale|(?:-?translate|transform|rotate)-)/.test(source) ||
        /:active\b[^{}]*\{[^{}]*\b(?:transform|scale|translate|rotate)\s*:/i.test(source)
    })
  expect(offenders).toEqual([])
})
