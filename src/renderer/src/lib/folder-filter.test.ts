import { describe, expect, it } from 'vitest'
import { filterFolders, stepRow } from './folder-filter'

const FOLDERS = [
  { name: 'ZZ-TEST tower', path: '/tmp/zz/Games/tower' },
  { name: 'ZZ-TEST bakery', path: '/tmp/zz/Sites/bakery' },
  { name: 'ZZ-TEST notes', path: 'C:\\zz\\Sites\\notes' }
]
const names = (query: string) => filterFolders(FOLDERS, query).map((f) => f.name.slice(8))

describe('the folder picker search', () => {
  it('finds by name or by path, in any case, and shows all for nothing typed', () => {
    expect(names('TOWER')).toEqual(['tower'])
    expect(names('sites')).toEqual(['bakery', 'notes'])
    expect(names('  bakery ')).toEqual(['bakery'])
    expect(names('zz\\sites')).toEqual(['notes'])
    expect(names('   ')).toEqual(['tower', 'bakery', 'notes'])
    expect(names('nowhere')).toEqual([])
  })
  it('the arrows go round, starting from either end', () => {
    expect([stepRow(-1, 3, 1), stepRow(-1, 3, -1), stepRow(2, 3, 1), stepRow(0, 3, -1), stepRow(-1, 0, 1)]).toEqual([0, 2, 0, 2, -1])
  })
})
