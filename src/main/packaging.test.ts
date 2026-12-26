import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * electron-builder: a `files:` list under mac:/win: REPLACES the top-level one, and a list of
 * only exclusions then means "everything" (the whole repo, docs, sources and test fixtures went
 * into app.asar that way). Keep ONE top-level list.
 */
describe('config/electron-builder.yml', () => {
  const yml = readFileSync(join(__dirname, '..', '..', 'config/electron-builder.yml'), 'utf8')

  it('has exactly one files list, at the top level', () => {
    const lines = yml.split(/\r?\n/).filter((l) => /^\s*files:\s*$/.test(l))
    expect(lines).toEqual(['files:'])
  })

  it('keeps the tools’ unit tests and keys out of the app', () => {
    expect(yml).toContain('"!src/main/*/bin/*.test.*"')
    expect(yml).toContain('"!**/.env*"')
  })
})
