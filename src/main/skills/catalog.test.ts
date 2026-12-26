import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeDir, createCommand, enabledPlugins, fullCatalog, pluginSkills } from './catalog'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-skills-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const write = (p: string, text: string) => {
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, text)
}

/** A fake ~/.claude with two installed plugins, one switched on. */
function fakeClaude(): string {
  const claude = join(dir, 'claude')
  const seo = join(claude, 'plugins', 'cache', 'mk', 'claude-seo', '2.4.0')
  const off = join(claude, 'plugins', 'cache', 'mk', 'off-plugin', '1.0.0')
  write(join(seo, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'claude-seo', version: '2.4.0', description: 'SEO   tools' }))
  write(join(seo, 'skills', 'seo-audit', 'SKILL.md'), '---\nname: seo-audit\ndescription: Audit a site\n---\n')
  write(join(seo, 'skills', 'seo-page', 'SKILL.md'), '---\nname: seo-page\ndescription: ' + 'x'.repeat(300) + '\n---\n')
  write(join(off, 'skills', 'hidden', 'SKILL.md'), '---\nname: hidden\n---\nNope')
  write(
    join(claude, 'plugins', 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'claude-seo@agricidaniel-claude-seo': [{ scope: 'user', installPath: seo, version: '2.4.0' }],
        'off-plugin@mk': [{ scope: 'user', installPath: off }],
        'gone@mk': [{ scope: 'user', installPath: join(dir, 'nowhere') }]
      }
    })
  )
  write(join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'claude-seo@agricidaniel-claude-seo': true, 'off-plugin@mk': false, 'gone@mk': true } }))
  return claude
}

describe('plugin skills', () => {
  it('lists only enabled, installed plugins', () => {
    const p = enabledPlugins(fakeClaude())
    expect(p.map((x) => x.name)).toEqual(['claude-seo'])
    expect(p[0]).toMatchObject({ marketplace: 'agricidaniel-claude-seo', version: '2.4.0', description: 'SEO tools' })
  })

  it('names skills <plugin>:<skill>, keeps the long description in details', () => {
    const skills = pluginSkills({ HELM_CLAUDE_DIR: fakeClaude() })
    expect(skills.map((s) => s.name)).toEqual(['claude-seo:seo-audit', 'claude-seo:seo-page'])
    expect(skills[0]).toMatchObject({ source: 'claude-seo', marketplace: 'agricidaniel-claude-seo', description: 'Audit a site' })
    expect(skills[1]!.description.length).toBeLessThanOrEqual(200)
    expect(skills[1]!.details?.length).toBe(300)
  })

  it('tests that only set HELM_SKILLS_DIR never read the user\'s real plugins', () => {
    expect(claudeDir({ HELM_SKILLS_DIR: '/x' })).toBeNull()
    expect(pluginSkills({ HELM_SKILLS_DIR: join(dir, 'skills') })).toEqual([])
  })

  it('the full catalog: the user\'s skills first, then plugin skills', () => {
    write(join(dir, 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: Mine\n---\n')
    const cat = fullCatalog({ HELM_HOME: join(dir, 'Helm'), HELM_SKILLS_DIR: join(dir, 'skills'), HELM_CLAUDE_DIR: fakeClaude() })
    expect(cat.skills.map((s) => s.name)).toEqual(['mine', 'claude-seo:seo-audit', 'claude-seo:seo-page'])
    expect(cat.skills[0]!.source).toBeUndefined()
  })
})

describe('New command', () => {
  it('writes a template and never overwrites', () => {
    const c = join(dir, 'commands')
    const a = createCommand(c, 'Fix Typos!')
    expect(a).toBe(join(c, 'fix-typos.md'))
    expect(readFileSync(a, 'utf8')).toContain('/fix-typos')
    writeFileSync(a, 'mine')
    expect(createCommand(c, 'fix typos')).toBe(join(c, 'fix-typos-2.md'))
    expect(readFileSync(a, 'utf8')).toBe('mine')
    expect(createCommand(c, '!!!')).toBe(join(c, 'new-command.md'))
  })
})
