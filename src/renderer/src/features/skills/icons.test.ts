import { describe, expect, it } from 'vitest'
import { STARTER_SKILLS } from '@shared/starter-skills'
import { SKILL_ICONS, skillHue, skillIcons, skillLooks, tileFor } from './icons'

describe('skill icons', () => {
  it('hand-picked icons are all different, and every built-in has one', () => {
    const icons = Object.values(SKILL_ICONS)
    expect(new Set(icons).size).toBe(icons.length)
    for (const s of STARTER_SKILLS) expect(SKILL_ICONS[s.name]).toBeDefined()
  })
  it('same name, same icon, whatever list it is in', () => {
    const a = skillIcons([{ key: 'a', name: 'pdf', text: 'pdf' }, { key: 'b', name: 'canvas-design', text: '' }])
    const b = skillIcons([{ key: 'x', name: 'canvas-design', text: '' }, { key: 'y', name: 'zzz', text: 'make posters' }, { key: 'z', name: 'pdf', text: '' }])
    expect(a.get('a')).toBe(b.get('z'))
    expect(a.get('b')).toBe(b.get('x'))
  })
  it('never two alike among siblings, even with two cards of one name', () => {
    const m = skillIcons([{ key: '1', name: 'pdf', text: 'pdf' }, { key: '2', name: 'pdf', text: 'pdf files' }, { key: '3', name: 'q', text: 'pdf' }])
    expect(new Set(m.values()).size).toBe(3)
  })
})

describe('skill hues', () => {
  it('Tinihero’s built-ins: neighbours in the Yours grid never share a hue', () => {
    const order = STARTER_SKILLS.map((s) => skillHue(s.name))
    for (let i = 1; i < order.length; i++) expect(order[i], STARTER_SKILLS[i]!.name).not.toBe(order[i - 1])
    for (let i = 4; i < order.length; i++) expect(order[i], `${STARTER_SKILLS[i]!.name} under ${STARTER_SKILLS[i - 4]!.name}`).not.toBe(order[i - 4])
  })
  it('a name always gets the same hue, known or not', () => {
    expect(skillHue('pdf')).toBe('rose')
    expect(skillHue('someone-elses-skill')).toBe(skillHue('someone-elses-skill'))
    expect(skillLooks([{ key: 'k', name: 'canvas-design', text: '' }]).get('k')).toMatchObject({ hue: 'sky' })
  })
})

describe('publisher tiles (the one exception to distinct icons)', () => {
  it('a company shows its logo, a person GitHub’s, Tinihero’s own the Tinihero mark, the rest a colored icon', () => {
    expect(tileFor({ publisher: 'nextlevelbuilder', publisherKind: 'company' })).toEqual({ kind: 'avatar', owner: 'nextlevelbuilder' })
    expect(tileFor({ publisher: 'Leonxlnx', publisherKind: 'person' })).toEqual({ kind: 'mark', mark: 'github' })
    expect(tileFor({ publisher: 'someone' })).toEqual({ kind: 'mark', mark: 'github' })
    expect(tileFor({ helmOwn: true })).toEqual({ kind: 'helm' })
    expect(tileFor({})).toEqual({ kind: 'hue' })
  })

  it('Anthropic’s skills all wear the Anthropic mark, and do not use up icons', () => {
    const m = skillLooks([
      { key: 'a', name: 'canvas-design', text: '', publisher: 'anthropics' },
      { key: 'b', name: 'pdf', text: '', publisher: 'Anthropics' },
      { key: 'c', name: 'tdd', text: '', publisher: 'mattpocock', publisherKind: 'person' as const },
      { key: 'd', name: 'code-review', text: '' }
    ])
    expect(m.get('a')?.tile).toEqual({ kind: 'mark', mark: 'anthropic' })
    expect(m.get('b')?.tile).toEqual({ kind: 'mark', mark: 'anthropic' })
    // A person: GitHub's logo. No publisher: the colored icon.
    expect(m.get('c')?.tile).toEqual({ kind: 'mark', mark: 'github' })
    expect(m.get('d')?.tile).toEqual({ kind: 'hue' })
    // The colored ones still never share an icon (logo tiles do not use one up).
    expect(m.get('d')!.icon).toBe(SKILL_ICONS['code-review'])
  })
})
