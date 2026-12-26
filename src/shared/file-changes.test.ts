import { describe, expect, it } from 'vitest'
import type { FileChange } from './engine'
import { capFileChanges, changesTotals, fileCount, MAX_TURN_FILES } from './file-changes'

const file = (path: string, adds = 1, dels = 0): FileChange => ({ path, name: path, status: 'added', adds, dels })

describe('capFileChanges', () => {
  it('a short list is handed back as it is', () => {
    const files = [file('a.ts'), file('src/b.ts')]
    const r = capFileChanges(files)
    expect(r.files).toBe(files)
    expect(r.omitted).toBeUndefined()
    expect(fileCount(r)).toBe(2)
  })

  it('keeps the small folders and the loose files, cuts the big dump, and counts what it cut', () => {
    const dump = Array.from({ length: 3000 }, (_, i) => file(`rust/cargo/registry/crate-${i}.rs`, 10, 0))
    const real = [file('README.md', 5, 2), file('src/app.ts', 20, 3), file('src/lib/util.ts', 1, 1), file('inventory/bench.mjs', 70, 0)]
    // The dump sits first in git's order: the order of what is kept still follows the original.
    const r = capFileChanges([...dump.slice(0, 1500), ...real, ...dump.slice(1500)], 500)
    expect(r.files.length).toBe(500)
    expect(r.files.filter((f) => !f.path.startsWith('rust/')).map((f) => f.path)).toEqual(real.map((f) => f.path))
    expect(r.files.slice(0, 2).map((f) => f.path)).toEqual(['rust/cargo/registry/crate-0.rs', 'rust/cargo/registry/crate-1.rs'])
    expect(r.omitted).toEqual({ files: 2504, adds: 25040, dels: 0 })
    expect(fileCount(r)).toBe(3004)
    expect(changesTotals(r)).toEqual({ adds: 30096, dels: 6 })
  })

  it('the default cap', () => {
    const files = Array.from({ length: MAX_TURN_FILES + 1 }, (_, i) => file(`vendor/${i}.js`))
    expect(capFileChanges(files).files.length).toBe(MAX_TURN_FILES)
    expect(capFileChanges(files.slice(1)).omitted).toBeUndefined()
  })

  it('totals without an omitted part', () => {
    expect(changesTotals({ files: [file('a', 2, 3), file('b', 4, 5)] })).toEqual({ adds: 6, dels: 8 })
  })
})
