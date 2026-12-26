import { describe, expect, it } from 'vitest'
import type { CommandCatalog, SkillInfo } from './ipc'
import { MISSING_PROGRAMS_NOTE, STARTER_SKILLS, quotedPath, skillSettingName, starterSettingName, starterSkillsNote, withoutShadowed } from './starter-skills'

const helm = (name: string): SkillInfo => ({ name, description: name, path: `/app/skills/${name}/SKILL.md`, helm: true })
const own = (name: string, folder = name): SkillInfo => ({ name, description: name, path: `/home/me/.claude/skills/${folder}/SKILL.md` })
const catalog = (skills: SkillInfo[], commands: string[] = []): CommandCatalog => ({
  skills,
  commands: commands.map((name) => ({ name, description: '', path: `/h/${name}.md`, body: 'x' })),
  commandsDir: '/h'
})
const names = (c: CommandCatalog) => c.skills.map((s) => s.name)

describe('built-in skills list', () => {
  it('has all ten', () => {
    expect(STARTER_SKILLS.map((s) => s.name)).toEqual(['taste', 'design', 'ui-ux', 'writing', 'grill-me', 'diagnosing-bugs', 'pdf', 'word', 'excel', 'powerpoint'])
  })

  it('keeps the upstream names as aliases, so a person’s own copy is hidden while Tinihero’s is on', () => {
    const aliases = Object.fromEntries(STARTER_SKILLS.map((s) => [s.name, s.aliases]))
    expect(aliases.word).toContain('docx')
    expect(aliases.excel).toContain('xlsx')
    expect(aliases.powerpoint).toContain('pptx')
    const all = (['word', 'excel', 'powerpoint', 'pdf'] as const).map((n) => helm(n))
    expect(names(withoutShadowed(catalog([...all, own('docx'), own('xlsx'), own('pptx'), own('pdf')]), []))).toEqual(['word', 'excel', 'powerpoint', 'pdf'])
    expect(names(withoutShadowed(catalog([...all, own('docx')]), [starterSettingName('word')]))).toContain('docx')
  })

  it('ui-ux is a lookup next to taste and design, never a third main design skill', () => {
    const s = STARTER_SKILLS.find((x) => x.name === 'ui-ux')!
    expect(s).toMatchObject({ folder: 'ui-ux', needsPrograms: true, aliases: ['ui-ux', 'ui-ux-pro-max'] })
    expect(s.when).toBe('a lookup, not a main skill: colors, fonts, styles or UX rules for one question, with its scripts/search.py (python3); taste stays the skill for websites, design for apps')
    const note = starterSkillsNote([{ ...s, path: '/A B/skills/ui-ux/SKILL.md' }])
    expect(note).toContain(`- ui-ux: ${s.when}`)
    expect(note).toContain('"/A B/skills/<name>/SKILL.md"')
    expect(note).toContain(MISSING_PROGRAMS_NOTE)
    expect(names(withoutShadowed(catalog([helm('ui-ux'), own('ui-ux-pro-max')]), []))).toEqual(['ui-ux'])
    expect(names(withoutShadowed(catalog([helm('ui-ux'), own('ui-ux-pro-max')]), [starterSettingName('ui-ux')]))).toContain('ui-ux-pro-max')
  })

  it('tells the AI how to act on a missing program only when a skill needs one', () => {
    expect(starterSkillsNote([{ name: 'word', when: 'docs', path: '/a/SKILL.md', needsPrograms: true }])).toContain(MISSING_PROGRAMS_NOTE)
    expect(starterSkillsNote([{ name: 'writing', when: 'text', path: '/a/SKILL.md' }])).not.toContain(MISSING_PROGRAMS_NOTE)
    expect(MISSING_PROGRAMS_NOTE).toMatch(/never install anything without asking/)
  })

  it('only grill-me waits to be asked, and its line in the AI’s list says so', () => {
    expect(STARTER_SKILLS.filter((s) => s.onlyWhenAsked).map((s) => s.name)).toEqual(['grill-me'])
    const s = STARTER_SKILLS.find((x) => x.name === 'grill-me')!
    expect(starterSkillsNote([{ ...s, path: '/a/SKILL.md' }])).toContain('- grill-me: only when the person asks to be questioned about a plan or to stress-test an idea. /a/SKILL.md')
  })

  it('the note names each skill and when it fits, and their one folder once (quoted when it has a space)', () => {
    const note = starterSkillsNote([{ name: 'taste', when: 'websites', path: '/My Apps/skills/taste/SKILL.md' }, { name: 'pdf', when: 'PDF files', path: '/My Apps/skills/pdf/SKILL.md' }])
    expect(note).toContain('"/My Apps/skills/<name>/SKILL.md"')
    expect(note).toContain('- taste: websites\n- pdf: PDF files')
    expect(note).toMatch(/first read its SKILL\.md/)
    expect(note.split('\n')).toHaveLength(3)
    expect(note.match(/My Apps/g)).toHaveLength(1)
  })

  it('a skill outside the shared folder (or a Windows path) still gets a usable path', () => {
    expect(starterSkillsNote([{ name: 'taste', when: 'websites', path: 'C:\\Helm\\skills\\taste\\SKILL.md' }])).toContain('C:\\Helm\\skills\\<name>\\SKILL.md')
    const mixed = starterSkillsNote([{ name: 'taste', when: 'websites', path: '/a/taste/SKILL.md' }, { name: 'pdf', when: 'PDFs', path: '/b/pdf/SKILL.md' }])
    expect(mixed).toContain('- taste: websites. /a/taste/SKILL.md')
    expect(mixed).toContain('- pdf: PDFs. /b/pdf/SKILL.md')
  })

  it('says nothing when the list is empty', () => {
    expect(starterSkillsNote([])).toBe('')
  })

  it('quotes only paths with spaces', () => {
    expect(quotedPath('/a/b')).toBe('/a/b')
    expect(quotedPath('C:\\Users\\A B\\x')).toBe('"C:\\Users\\A B\\x"')
  })

  it('a built-in has its own switch name, a personal skill keeps its name', () => {
    expect(skillSettingName(helm('taste'))).toBe('helm:taste')
    expect(skillSettingName(own('taste'))).toBe('taste')
  })
})

describe('withoutShadowed', () => {
  const skills = [helm('taste'), helm('design'), helm('writing'), helm('grill-me')]

  it('hides a personal skill with the same name', () => {
    expect(names(withoutShadowed(catalog([...skills, own('writing')]), []))).toEqual(['taste', 'design', 'writing', 'grill-me'])
  })

  it('catches an older taste: folder taste, frontmatter name design-taste-frontend', () => {
    expect(names(withoutShadowed(catalog([...skills, own('design-taste-frontend', 'taste')]), []))).toEqual(['taste', 'design', 'writing', 'grill-me'])
  })

  it('catches a copy that only shares the frontmatter name, in another folder', () => {
    expect(names(withoutShadowed(catalog([...skills, own('design-taste-frontend', 'my-design')]), []))).toEqual(['taste', 'design', 'writing', 'grill-me'])
  })

  it('catches a personal grilling skill: the shipped text is the same one', () => {
    expect(names(withoutShadowed(catalog([...skills, own('grilling')]), []))).toEqual(['taste', 'design', 'writing', 'grill-me'])
    expect(names(withoutShadowed(catalog([...skills, own('grilling')]), [starterSettingName('grill-me')]))).toContain('grilling')
  })

  it('brings it back when Tinihero’s is off', () => {
    const visible = withoutShadowed(catalog([...skills, own('design-taste-frontend', 'taste')]), [starterSettingName('taste')])
    expect(names(visible)).toContain('design-taste-frontend')
  })

  it('switching off a personal skill called taste does not switch Tinihero’s off', () => {
    expect(names(withoutShadowed(catalog([...skills, own('taste')]), ['taste']))).toEqual(['taste', 'design', 'writing', 'grill-me'])
  })

  it('leaves unrelated skills and plugin skills alone', () => {
    const plugin: SkillInfo = { ...own('frontend-design:frontend-design', 'frontend-design'), source: 'frontend-design' }
    const out = names(withoutShadowed(catalog([...skills, own('bakery-notes'), plugin]), []))
    expect(out).toContain('bakery-notes')
    expect(out).toContain('frontend-design:frontend-design')
  })

  it('hides a saved command with the same name while Tinihero’s is on', () => {
    const on = withoutShadowed(catalog(skills, ['taste', 'fix-typos']), [])
    expect(on.commands.map((c) => c.name)).toEqual(['fix-typos'])
    const off = withoutShadowed(catalog(skills, ['taste']), [starterSettingName('taste')])
    expect(off.commands.map((c) => c.name)).toEqual(['taste'])
  })

  it('hides nothing when the app has no built-ins (old catalog, tests)', () => {
    expect(names(withoutShadowed(catalog([own('taste')]), []))).toEqual(['taste'])
  })
})
