import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { pathKind } from './path-kind'

describe('pathKind', () => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-path-kind-'))
  const file = join(dir, 'notes.txt')
  writeFileSync(file, 'x')
  const link = join(dir, 'link')
  symlinkSync(dir, link)

  it('tells a folder from a file, following symlinks', async () => {
    expect(await pathKind(dir)).toBe('folder')
    expect(await pathKind(link)).toBe('folder')
    expect(await pathKind(file)).toBe('file')
  })
  it('says missing for anything it should not look at', async () => {
    expect(await pathKind(join(dir, 'nope'))).toBe('missing')
    expect(await pathKind('relative/path')).toBe('missing')
    expect(await pathKind(42)).toBe('missing')
  })
})
