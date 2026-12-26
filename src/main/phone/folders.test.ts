import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { folderName, listFolders, newProjectFolder, resolveFolder } from './folders'

let home: string
let projects: string
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'helm-folders-')))
  projects = join(home, 'Helm', 'Projects')
  mkdirSync(join(home, 'Developer', 'site', '.git'), { recursive: true })
  mkdirSync(join(home, 'Developer', 'notes'), { recursive: true })
  mkdirSync(join(home, 'Developer', '.secret'), { recursive: true })
  mkdirSync(join(home, 'Desktop'), { recursive: true })
  mkdirSync(projects, { recursive: true })
  writeFileSync(join(home, 'Developer', 'readme.txt'), 'x')
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe("the user's Mac's folders for the phone", () => {
  it('starts at Tinihero Projects and the common folders that exist', () => {
    const r = listFolders(home, '', projects)
    expect('folders' in r && r.folders.map((f) => [f.name, f.path])).toEqual([
      ['Tinihero Projects', '~/Helm/Projects'],
      ['Desktop', '~/Desktop'],
      ['Developer', '~/Developer']
    ])
  })

  it('lists the folders inside one, git projects first, no hidden folders or files, and the way up', () => {
    const r = listFolders(home, '~/Developer', projects)
    expect('folders' in r && r.folders.map((f) => [f.name, f.git])).toEqual([
      ['site', true],
      ['notes', false]
    ])
    expect('up' in r && r.up).toBe('')
    const deeper = listFolders(home, '~/Developer/site', projects)
    expect('up' in deeper && deeper.up).toBe('~/Developer')
  })

  it('never leaves the user\'s home: .., hidden folders, links out, full paths', () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'helm-outside-')))
    symlinkSync(outside, join(home, 'Developer', 'away'))
    expect(resolveFolder(home, '~/Developer/../..')).toBeNull()
    expect(resolveFolder(home, '~/Developer/.secret')).toBeNull()
    expect(resolveFolder(home, '~/Developer/away')).toBeNull()
    expect(resolveFolder(home, '/etc')).toBeNull()
    expect(resolveFolder(home, '~/Developer/readme.txt')).toBeNull()
    expect(resolveFolder(home, '~/Developer/site')).toBe(join(home, 'Developer', 'site'))
    expect('why' in listFolders(home, '~/../', projects)).toBe(true)
    rmSync(outside, { recursive: true, force: true })
  })

  it('makes a new project folder in Tinihero Projects with git, a second one with the same name gets "2"', async () => {
    const a = await newProjectFolder(projects, 'Bakery site')
    const b = await newProjectFolder(projects, 'Bakery site')
    expect('abs' in a && a.abs).toBe(join(projects, 'Bakery site'))
    expect('abs' in b && b.abs).toBe(join(projects, 'Bakery site 2'))
    expect(existsSync(join(projects, 'Bakery site', '.git'))).toBe(true)
    expect(await newProjectFolder(projects, '  ..  ')).toEqual({ why: 'Give the project a name.' })
    expect(folderName('../etc/passwd')).toBe('-etc-passwd')
  })
})
