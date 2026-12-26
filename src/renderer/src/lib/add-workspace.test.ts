import { describe, expect, it } from 'vitest'
import type { PathKind } from '@shared/ipc'
import { DROP_FILE_MESSAGE, DROP_UNREADABLE_MESSAGE, findWorkspace, folderFromDrop } from './add-workspace'

const disk: Record<string, PathKind> = { '/site': 'folder', '/a.txt': 'file' }
const kindOf = async (p: string): Promise<PathKind> => disk[p] ?? 'missing'

describe('folderFromDrop', () => {
  it('accepts a folder', async () => expect(await folderFromDrop(['/site'], kindOf)).toEqual({ path: '/site' }))
  it('finds the folder among several items', async () => expect(await folderFromDrop(['/a.txt', '/site'], kindOf)).toEqual({ path: '/site' }))
  it('says so when it is a file', async () => expect(await folderFromDrop(['/a.txt'], kindOf)).toEqual({ error: DROP_FILE_MESSAGE }))
  it('copes with items that have no path or a failing check', async () => {
    expect(await folderFromDrop(['', '/gone'], kindOf)).toEqual({ error: DROP_UNREADABLE_MESSAGE })
    expect(await folderFromDrop(['/x'], () => Promise.reject(new Error('no')))).toEqual({ error: DROP_UNREADABLE_MESSAGE })
  })
})

describe('findWorkspace', () => {
  const projects = [{ path: '/x/site' }, { path: 'C:\\Users\\you\\Bakery' }]
  it('matches an exact path and ignores a trailing slash', () => {
    expect(findWorkspace(projects, '/x/site')).toBe(projects[0])
    expect(findWorkspace(projects, '/x/site/')).toBe(projects[0])
  })
  it('keeps Mac paths case sensitive and Windows paths not', () => {
    expect(findWorkspace(projects, '/x/Site')).toBeUndefined()
    expect(findWorkspace(projects, 'c:/users/YOU/bakery')).toBe(projects[1])
  })
})
