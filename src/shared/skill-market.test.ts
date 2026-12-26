import { describe, expect, it } from 'vitest'
import { changeSummary, diffFiles, exampleFor, installName, isTrustedRepo, licenseName, marketSettingName, marketSkillsNote, programsFor, scriptsIn, skillFolders, whenLine } from './skill-market'
import { BUILT_IN_UPSTREAMS, SKILL_EXAMPLES, SKILL_SOURCES } from './skill-sources'
import { skillSettingName, STARTER_SKILLS, withoutShadowed } from './starter-skills'

describe('the sources file', () => {
  it('has Anthropic and the three Tinihero-picked repos, all trusted', () => {
    expect(SKILL_SOURCES.map((s) => [s.repo, s.shelf, s.trusted])).toEqual([
      ['anthropics/skills', 'anthropic', true],
      ['mattpocock/skills', 'picked', true],
      ['Leonxlnx/taste-skill', 'picked', true],
      ['nextlevelbuilder/ui-ux-pro-max-skill', 'picked', true]
    ])
  })
  it('every entry is well formed', () => {
    for (const s of SKILL_SOURCES) {
      expect(s.repo).toMatch(/^[\w.-]+\/[\w.-]+$/)
      expect(s.by.trim()).not.toBe('')
      for (const f of [...(s.folders ?? []), ...(s.skip ?? [])]) expect(f.startsWith('/')).toBe(false)
    }
    expect(new Set(SKILL_SOURCES.map((s) => s.repo.toLowerCase())).size).toBe(SKILL_SOURCES.length)
  })
  it('built-in upstreams name real built-ins', () => {
    const names = new Set(STARTER_SKILLS.map((s) => s.name))
    for (const n of Object.values(BUILT_IN_UPSTREAMS)) expect(names.has(n)).toBe(true)
  })
  it('Anthropic’s built-ins are design, pdf, word, excel and powerpoint (their tiles wear its mark)', () => {
    expect(Object.entries(BUILT_IN_UPSTREAMS).filter(([k]) => k.startsWith('anthropics/')).map(([, v]) => v).sort()).toEqual(['design', 'excel', 'pdf', 'powerpoint', 'word'])
  })
  it('examples are one line each', () => {
    for (const e of Object.values(SKILL_EXAMPLES)) expect(e).not.toMatch(/\n/)
  })
})

describe('finding skills in a repo', () => {
  const paths = [
    'README.md',
    'template/SKILL.md',
    'skills/pdf/SKILL.md',
    'skills/pdf/scripts/fill.py',
    'skills/pdf/inner/SKILL.md',
    'skills/in-progress/x/SKILL.md',
    'skills/a/node_modules/b/SKILL.md',
    'other/thing/SKILL.md',
    'SKILL.md'
  ]
  it('only under folders, never skipped ones, templates, the root, nested skills or node_modules', () => {
    expect(skillFolders(paths, { folders: ['skills/'], skip: ['skills/in-progress/'] })).toEqual(['skills/pdf'])
  })
  it('anywhere when no folders are given', () => {
    expect(skillFolders(paths, {})).toEqual(['other/thing', 'skills/in-progress/x', 'skills/pdf'])
  })
  it('skip without a trailing slash still means the whole folder, not a prefix of a name', () => {
    expect(skillFolders(['skills/e/setup/SKILL.md', 'skills/e/setup-more/SKILL.md'], { skip: ['skills/e/setup'] })).toEqual(['skills/e/setup-more'])
  })
})

describe('what a card says', () => {
  it('scripts and what they need', () => {
    const s = scriptsIn(['SKILL.md', 'scripts/a.py', 'scripts/b.mjs', 'run.sh', 'data/x.csv', 'LICENSE'])
    expect(s).toEqual(['run.sh', 'scripts/a.py', 'scripts/b.mjs'])
    expect(programsFor(s)).toEqual(['Node', 'Python', 'a shell'])
  })
  it('licence names', () => {
    expect(licenseName('MIT License\n\nCopyright (c) 2025')).toBe('MIT')
    expect(licenseName('                                 Apache License\n                           Version 2.0, January 2004')).toBe('Apache-2.0')
    expect(licenseName('All rights reserved. Do not copy.')).toBe('Own licence')
    expect(licenseName('')).toBe('')
    expect(licenseName(undefined)).toBe('')
  })
  it('an example from the list, else a plain one', () => {
    expect(exampleFor('canvas-design', SKILL_EXAMPLES)).toBe('/canvas-design Design a poster for a Saturday bake sale as a PNG')
    expect(exampleFor('zzz', SKILL_EXAMPLES)).toBe('/zzz then say what you want, in your own words')
  })
})

describe('install names', () => {
  it('its own name when free, else with the owner, else numbered', () => {
    expect(installName('pdf', 'anthropics', new Set())).toBe('pdf')
    expect(installName('pdf', 'anthropics', new Set(['pdf']))).toBe('pdf-anthropics')
    expect(installName('pdf', 'anthropics', new Set(['pdf', 'pdf-anthropics']))).toBe('pdf-anthropics-2')
    expect(installName('../Evil Name', 'x', new Set())).toBe('evil-name')
  })
})

describe('the AI’s list', () => {
  const list = [
    { name: 'canvas-design', description: 'Make posters and visual art as PNG or PDF files.', path: '/Users/a b/Helm/Skills/canvas-design/SKILL.md', programs: [] },
    { name: 'webapp-testing', description: 'Test web apps with Playwright.', path: '/h/Skills/webapp-testing/SKILL.md', programs: ['Python'] }
  ]
  it('one line each, quoted paths, the missing-programs line only when asked and needed', () => {
    const note = marketSkillsNote(list, true)
    expect(note.split('\n')[1]).toBe('- canvas-design: Make posters and visual art as PNG or PDF files. "/Users/a b/Helm/Skills/canvas-design/SKILL.md"')
    expect(note).toContain('- webapp-testing: Test web apps with Playwright. /h/Skills/webapp-testing/SKILL.md')
    expect(note).toContain('never install anything without asking')
    expect(marketSkillsNote(list, false)).not.toContain('never install anything without asking')
    expect(marketSkillsNote(list.slice(0, 1), true)).not.toContain('never install anything without asking')
    expect(marketSkillsNote([], true)).toBe('')
  })
  it('long descriptions are cut', () => {
    expect(whenLine('x'.repeat(400)).length).toBeLessThanOrEqual(180)
  })
})

describe('switches and shadowing', () => {
  it('a market skill has its own name in disabledSkills', () => {
    expect(skillSettingName({ name: 'pdf', market: true })).toBe(marketSettingName('pdf'))
    expect(marketSettingName('pdf')).toBe('market/pdf')
  })
  it('a built-in never hides a market skill', () => {
    const cat = { skills: [{ name: 'grill-me', description: '', path: '/a/grill-me/SKILL.md', helm: true as const }, { name: 'grilling', description: '', path: '/h/Skills/grilling/SKILL.md', market: true as const }], commands: [] }
    expect(withoutShadowed(cat, []).skills.map((s) => s.name)).toEqual(['grill-me', 'grilling'])
  })
})

describe('updates', () => {
  it('diff of two folders', () => {
    const before = new Map([['SKILL.md', 'a'], ['old.py', 'b'], ['same.txt', 'c']])
    const after = new Map([['SKILL.md', 'a2'], ['new.py', 'd'], ['same.txt', 'c']])
    const d = diffFiles(before, after)
    expect(d).toEqual({ added: ['new.py'], changed: ['SKILL.md'], removed: ['old.py'] })
    expect(changeSummary(d)).toBe('3 files changed')
  })
  it('trust follows today’s list', () => {
    expect(isTrustedRepo('Anthropics/Skills', SKILL_SOURCES)).toBe(true)
    expect(isTrustedRepo('someone/else', SKILL_SOURCES)).toBe(false)
  })
})
