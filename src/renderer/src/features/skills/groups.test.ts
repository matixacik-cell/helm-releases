import { describe, expect, it } from 'vitest'
import type { CommandCatalog, SkillInfo } from '@shared/ipc'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { filterCounts, groupCards, setEnabled, skillCards } from './groups'
import { buildItems } from '../../lib/slash'

const helm = (name: string): SkillInfo => ({
  name,
  description: name,
  path: `/app/${name}/SKILL.md`,
  helm: true
})
const own = (name: string, folder = name): SkillInfo => ({
  name,
  description: name,
  path: `/home/.claude/skills/${folder}/SKILL.md`
})
const cat = (skills: SkillInfo[]): CommandCatalog => ({
  skills,
  commands: [],
  commandsDir: '/h'
})
const none = DEFAULT_SETTINGS.commands

describe('Tinihero skills on the Skills page', () => {
  const all = [helm('taste'), helm('design'), helm('writing'), helm('grill-me')]

  it('get their own first group on All, and no other filter', () => {
    const cards = skillCards(cat(all), none)
    expect(groupCards(cards, 'all', '')[0]).toMatchObject({
      id: 'helm',
      cards: [{ name: 'taste' }, { name: 'design' }, { name: 'writing' }, { name: 'grill-me', onlyWhenAsked: true }]
    })
    expect(groupCards(cards, 'mine', '').flatMap((g) => g.cards)).toEqual([])
    expect(filterCounts(cards)).toMatchObject({ all: 4, mine: 0, plugins: 0 })
  })

  it('hide a personal copy and show it again once switched off', () => {
    const skills = [...all, own('design-taste-frontend', 'taste')]
    expect(skillCards(cat(skills), none).map((c) => c.name)).not.toContain('design-taste-frontend')
    const card = skillCards(cat(skills), none).find((c) => c.name === 'taste')!
    const after = setEnabled(DEFAULT_SETTINGS, card, false).commands
    expect(after.disabledSkills).toEqual(['helm:taste'])
    const cards = skillCards(cat(skills), after)
    expect(cards.find((c) => c.key === 'helm:taste')!.enabled).toBe(false)
    expect(cards.find((c) => c.name === 'design-taste-frontend')).toMatchObject({ enabled: true, key: 'skill:design-taste-frontend' })
  })

  it('a personal taste and Tinihero’s taste never share a card key', () => {
    const cards = skillCards(cat([...all, own('taste')]), {
      ...none,
      disabledSkills: ['helm:taste']
    })
    const keys = cards.filter((c) => c.name === 'taste').map((c) => c.key)
    expect(keys).toEqual(['helm:taste', 'skill:taste'])
    expect(cards.find((c) => c.key === 'skill:taste')!.enabled).toBe(true)
  })

  it('appear in the / menu as skills under /taste, /design, /writing, /grill-me', () => {
    const items = buildItems(cat(all))
    expect(items.filter((i) => i.kind === 'skill').map((i) => i.name)).toEqual(['taste', 'design', 'writing', 'grill-me'])
  })
})

describe('market skills on Yours', () => {
  const market = (name: string): SkillInfo => ({ name, description: name, path: `/h/Helm/Skills/${name}/SKILL.md`, market: true })

  it('get their own group after Your skills, counted in My skills, with their own switch name', () => {
    const cards = skillCards(cat([helm('taste'), own('mine-1'), market('canvas-design')]), none)
    expect(groupCards(cards, 'all', '').map((g) => g.id)).toEqual(['helm', 'mine', 'market', 'commands', 'builtin'])
    expect(groupCards(cards, 'mine', '').map((g) => [g.id, g.cards.map((c) => c.name)])).toEqual([
      ['mine', ['mine-1']],
      ['market', ['canvas-design']]
    ])
    const card = cards.find((c) => c.market)!
    expect(card.key).toBe('market:canvas-design')
    expect(setEnabled(DEFAULT_SETTINGS, card, false).commands.disabledSkills).toEqual(['market/canvas-design'])
  })

  it('no market group when nothing is installed', () => {
    expect(groupCards(skillCards(cat([helm('taste')]), none), 'all', '').map((g) => g.id)).not.toContain('market')
  })
})
