import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { STARTER_SKILLS, starterSettingName } from '@shared/starter-skills'
import { fullCatalog } from './catalog'
import { isInsideFolder, isStarterSkillsRead, starterSkillInfos, starterSkillsAccess } from './starter'

let root: string
let dir: string
const ALL = STARTER_SKILLS.map((s) => s.name)
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helm starter-'))
  dir = join(root, 'skills')
  for (const s of ALL) {
    mkdirSync(join(dir, s), { recursive: true })
    writeFileSync(join(dir, s, 'SKILL.md'), `---\nname: other-${s}\n---\nbody\n`)
  }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const fallback = { binDir: '/app/bin', nodePath: '/app/Helper' }

describe('built-in skills on disk', () => {
  it('lists all nine under Tinihero’s short names, whatever the frontmatter says', () => {
    expect(starterSkillInfos(dir).map((s) => [s.name, s.helm])).toEqual(ALL.map((n) => [n, true]))
  })

  it('skips one that is missing from the build', () => {
    rmSync(join(dir, 'design'), { recursive: true })
    expect(starterSkillInfos(dir).map((s) => s.name)).toEqual(ALL.filter((n) => n !== 'design'))
  })

  it('the note lists what is on, and leaves out what is off', () => {
    const access = starterSkillsAccess(dir, [starterSettingName('writing')])!
    expect(access.note).toContain('- taste:')
    expect(access.note).toContain('- design:')
    expect(access.note).not.toContain('- writing:')
    expect(access.note).toContain('- grill-me: only when the person asks')
    expect(access.note).toContain(`"${join(dir, '<name>', 'SKILL.md')}"`)
  })

  it('a switched-off personal skill of the same name does not switch Tinihero’s off', () => {
    expect(starterSkillsAccess(dir, ['writing'])!.note).toContain('- writing:')
  })

  it('all off = nothing at all in the chat', () => {
    expect(starterSkillsAccess(dir, ALL.map(starterSettingName))).toBeUndefined()
  })

  it('the Node stand-in comes only with the skills that run Node', () => {
    expect(starterSkillsAccess(dir, [], fallback)!.nodeFallback).toEqual(fallback)
    const off = (...keep: string[]) => ALL.filter((n) => !keep.includes(n)).map(starterSettingName)
    for (const n of ['taste', 'word', 'powerpoint']) expect(starterSkillsAccess(dir, off(n), fallback)!.nodeFallback).toEqual(fallback)
    expect(starterSkillsAccess(dir, off('design', 'pdf', 'excel', 'diagnosing-bugs'), fallback)!.nodeFallback).toBeUndefined()
  })

  it('Python keeps its cache out of the app only while an office skill or ui-ux is on', () => {
    expect(starterSkillsAccess(dir, [])!.noPythonCache).toBe(true)
    const off = ['pdf', 'word', 'excel', 'powerpoint'].map(starterSettingName)
    expect(starterSkillsAccess(dir, off)!.noPythonCache).toBe(true)
    expect(starterSkillsAccess(dir, [...off, starterSettingName('ui-ux')])!.noPythonCache).toBeUndefined()
  })

  it('the catalog puts them first and keeps every personal skill for the screen to sort out', () => {
    const skills = join(root, 'own')
    mkdirSync(join(skills, 'taste'), { recursive: true })
    writeFileSync(join(skills, 'taste', 'SKILL.md'), '---\nname: design-taste-frontend\ndescription: old\n---\n')
    const cat = fullCatalog({ HELM_HOME: join(root, 'Helm'), HELM_SKILLS_DIR: skills }, dir)
    expect(cat.skills.map((s) => s.name)).toEqual([...ALL, 'design-taste-frontend'])
  })
})

describe('reads that never ask', () => {
  const file = () => join(dir, 'taste', 'SKILL.md')

  it('allows Read inside the folder, on a path with spaces', () => {
    expect(file()).toContain(' ')
    expect(isStarterSkillsRead('Read', { file_path: file() }, dir)).toBe(true)
  })

  it('allows Grep and Glob inside the folder', () => {
    expect(isStarterSkillsRead('Grep', { path: join(dir, 'taste'), pattern: 'x' }, dir)).toBe(true)
    expect(isStarterSkillsRead('Glob', { path: join(dir, 'taste'), pattern: '**/*.md' }, dir)).toBe(true)
  })

  it('refuses anything outside, climbing out, or a look-alike folder', () => {
    expect(isStarterSkillsRead('Read', { file_path: join(root, 'other.md') }, dir)).toBe(false)
    expect(isStarterSkillsRead('Read', { file_path: join(dir, '..', 'other.md') }, dir)).toBe(false)
    expect(isStarterSkillsRead('Read', { file_path: `${dir}-private/a.md` }, dir)).toBe(false)
  })

  it('refuses a link inside the folder that points out of it', () => {
    writeFileSync(join(root, 'private.md'), 'x')
    symlinkSync(join(root, 'private.md'), join(dir, 'taste', 'link.md'))
    expect(isStarterSkillsRead('Read', { file_path: join(dir, 'taste', 'link.md') }, dir)).toBe(false)
  })

  it('refuses a Glob whose pattern climbs out', () => {
    expect(isStarterSkillsRead('Glob', { path: dir, pattern: '../**' }, dir)).toBe(false)
    expect(isStarterSkillsRead('Glob', { path: dir, pattern: '/etc/*' }, dir)).toBe(false)
    expect(isStarterSkillsRead('Glob', { path: dir }, dir)).toBe(false)
  })

  it('never covers tools that change something, or a relative path', () => {
    expect(isStarterSkillsRead('Write', { file_path: file() }, dir)).toBe(false)
    expect(isStarterSkillsRead('Edit', { file_path: file() }, dir)).toBe(false)
    expect(isStarterSkillsRead('Bash', { command: `cat ${file()}` }, dir)).toBe(false)
    expect(isStarterSkillsRead('Read', { file_path: 'taste/SKILL.md' }, dir)).toBe(false)
    expect(isStarterSkillsRead('Read', {}, dir)).toBe(false)
  })

  it('compares without case on Windows only', () => {
    expect(isInsideFolder(join(dir, 'taste'), dir.toUpperCase(), true)).toBe(true)
    expect(isInsideFolder(join(dir, 'taste'), dir.toUpperCase(), false)).toBe(false)
  })
})
