import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  COMMANDS_README,
  commandCatalog,
  commandName,
  ensureCommandsDir,
  listCustomCommands,
  listSkills,
  MAX_INSTRUCTIONS_CHARS,
  parseFrontmatter,
  readInstructions,
  resetInstructions,
  saveInstructions
} from './helm-home'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-home-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function skill(folder: string, text: string): string {
  mkdirSync(join(dir, 'skills', folder), { recursive: true })
  const p = join(dir, 'skills', folder, 'SKILL.md')
  writeFileSync(p, text)
  return p
}

describe('frontmatter', () => {
  it('plain, quoted and commented values', () => {
    const fm = parseFrontmatter('---\nname: website-design\ndescription: "Route UI work: no \\"slop\\""\nmodel: opus # comment\n---\n# Body\ntext\n')
    expect(fm.data).toEqual({ name: 'website-design', description: 'Route UI work: no "slop"', model: 'opus' })
    expect(fm.body).toBe('# Body\ntext\n')
  })

  it('folded (>) and literal (|) blocks, continuation lines, lists skipped', () => {
    const fm = parseFrontmatter(
      '---\nname: video\ndescription: >\n  Author a video\n  with scenes.\nnotes: |\n  line one\n  line two\ntags:\n  - a\n  - b\nlong: first part\n  second part\n---\nbody'
    )
    expect(fm.data.description).toBe('Author a video with scenes.')
    expect(fm.data.notes).toBe('line one\nline two')
    expect(fm.data.tags).toBeUndefined()
    expect(fm.data.long).toBe('first part second part')
    expect(fm.body).toBe('body')
  })

  it('no frontmatter, unclosed frontmatter, CRLF and BOM', () => {
    expect(parseFrontmatter('# Just text')).toEqual({ data: {}, body: '# Just text' })
    expect(parseFrontmatter('---\nname: x\nno end').data).toEqual({})
    expect(parseFrontmatter('﻿---\r\nname: crlf\r\n---\r\nhi').data.name).toBe('crlf')
  })

  it('command names are menu-safe', () => {
    expect(commandName('My Thing!')).toBe('my-thing')
    expect(commandName('  website-design ')).toBe('website-design')
  })
})

describe('skill discovery', () => {
  it('lists name + description + path, sorted, from frontmatter or the folder', () => {
    const a = skill('website-design', '---\nname: website-design\ndescription: MANDATORY router before any UI work.\n---\nRead me.')
    skill('explain', '---\ndescription: Explains code in plain English.\n---\n')
    skill('nofm', '# No Frontmatter Skill\n\nDoes a thing.')
    const list = listSkills(join(dir, 'skills'))
    expect(list.map((s) => s.name)).toEqual(['explain', 'nofm', 'website-design'])
    expect(list.find((s) => s.name === 'website-design')).toEqual({ name: 'website-design', description: 'MANDATORY router before any UI work.', path: a })
    expect(list.find((s) => s.name === 'nofm')?.description).toBe('No Frontmatter Skill')
  })

  it('skips missing, empty, huge, hidden and unreadable entries; dedupes names', () => {
    mkdirSync(join(dir, 'skills', 'no-skill-file'), { recursive: true })
    skill('empty', '   \n')
    skill('huge', `---\nname: huge\n---\n${'x'.repeat(300 * 1024)}`)
    skill('.hidden', '---\nname: hidden\n---\n')
    const locked = skill('locked', '---\nname: locked\n---\n')
    chmodSync(locked, 0o000)
    skill('dup-a', '---\nname: same\n---\n')
    skill('dup-b', '---\nname: same\n---\n')
    writeFileSync(join(dir, 'skills', 'stray.md'), 'not a folder')
    const names = listSkills(join(dir, 'skills')).map((s) => s.name)
    chmodSync(locked, 0o644)
    expect(names).toEqual(['same'])
  })

  it('follows a symlinked skills folder (the user\'s ~/.claude/skills is one)', () => {
    skill('linked', '---\nname: linked\ndescription: via a link\n---\n')
    symlinkSync(join(dir, 'skills'), join(dir, 'link'))
    expect(listSkills(join(dir, 'link')).map((s) => s.name)).toEqual(['linked'])
  })

  it('a missing skills folder is just an empty list', () => {
    expect(listSkills(join(dir, 'nope'))).toEqual([])
  })
})

describe('custom commands (~/Helm/commands)', () => {
  it('creates the folder with a README once and never overwrites it', () => {
    const c = join(dir, 'Helm', 'commands')
    ensureCommandsDir(c)
    expect(readFileSync(join(c, 'README.md'), 'utf8')).toBe(COMMANDS_README)
    expect(COMMANDS_README).toMatch(/One \.md file in this folder = one \/ command/)
    writeFileSync(join(c, 'README.md'), 'mine')
    ensureCommandsDir(c)
    expect(readFileSync(join(c, 'README.md'), 'utf8')).toBe('mine')
  })

  it('one .md = one command; text is the prompt; README and empty files are not commands', () => {
    const c = join(dir, 'cmds')
    mkdirSync(c)
    writeFileSync(join(c, 'README.md'), 'readme')
    writeFileSync(join(c, 'Fix Typos.md'), '---\ndescription: Fix spelling\n---\nCheck every page for spelling mistakes.\n')
    writeFileSync(join(c, 'deploy-check.md'), '# Deploy check\nIs it safe to deploy?')
    writeFileSync(join(c, 'empty.md'), '---\ndescription: nothing\n---\n')
    writeFileSync(join(c, 'notes.txt'), 'not markdown')
    const list = listCustomCommands(c)
    expect(list.map((x) => x.name)).toEqual(['deploy-check', 'fix-typos'])
    expect(list[1]).toMatchObject({ description: 'Fix spelling', body: 'Check every page for spelling mistakes.' })
    expect(list[0]).toMatchObject({ description: 'Deploy check', body: '# Deploy check\nIs it safe to deploy?' })
  })

  it('the catalog uses HELM_HOME and HELM_SKILLS_DIR (tests never touch the user\'s real folders)', () => {
    skill('scratch', '---\nname: scratch\ndescription: test skill\n---\n')
    const env = { HELM_HOME: join(dir, 'Helm'), HELM_SKILLS_DIR: join(dir, 'skills') }
    const cat = commandCatalog(env)
    expect(cat.skills.map((s) => s.name)).toEqual(['scratch'])
    expect(cat.commandsDir).toBe(join(dir, 'Helm', 'commands'))
    expect(existsSync(join(dir, 'Helm', 'commands', 'README.md'))).toBe(true)
    expect(cat.commands).toEqual([])
  })
})

describe('instructions file', () => {
  const DEFAULT = 'You are Tinihero.\n\nBe short.'

  it('is created from the default on first read', () => {
    const p = join(dir, 'Helm', 'instructions.md')
    const info = readInstructions(p, DEFAULT)
    expect(info).toEqual({ text: DEFAULT, path: p, defaultText: DEFAULT })
    expect(readFileSync(p, 'utf8')).toBe(`${DEFAULT}\n`)
  })

  it('save keeps the user\'s text; empty saves the default; too long is refused; reset restores', () => {
    const p = join(dir, 'instructions.md')
    expect(saveInstructions(p, 'My rules\r\nLine two  ', DEFAULT).text).toBe('My rules\nLine two')
    expect(readInstructions(p, DEFAULT).text).toBe('My rules\nLine two')
    expect(saveInstructions(p, '   ', DEFAULT).text).toBe(DEFAULT)
    expect(() => saveInstructions(p, 'x'.repeat(MAX_INSTRUCTIONS_CHARS + 1), DEFAULT)).toThrow(/Too long/)
    saveInstructions(p, 'changed', DEFAULT)
    expect(resetInstructions(p, DEFAULT).text).toBe(DEFAULT)
  })

  it('an unwritable place falls back to the default text', () => {
    const ro = join(dir, 'ro')
    mkdirSync(ro)
    chmodSync(ro, 0o500)
    const info = readInstructions(join(ro, 'sub', 'instructions.md'), DEFAULT)
    chmodSync(ro, 0o700)
    expect(info.text).toBe(DEFAULT)
  })
})
