import { describe, expect, it } from 'vitest'
import { TEMPLATES } from '@shared/automations'
import { SITE_CATEGORIES, SITE_TEMPLATES, templatesIn } from './templates'
import { distinctIcons as automationIcons } from '@shared/automations'
import { ICON_COMPONENTS } from '../automations/icons'
import { distinctIcons } from '../../lib/distinct-icons'

describe('New site gallery templates', () => {
  it('6 tabs, 2 to 3 templates each, 12 to 15 in all, unique ids', () => {
    expect(SITE_CATEGORIES.map((c) => c.label)).toEqual(['Landing pages', 'Local business', 'Portfolios', 'Dashboards', 'Internal tools', 'Games'])
    for (const c of SITE_CATEGORIES) expect(templatesIn(c.id).length, c.label).toBeGreaterThanOrEqual(2)
    for (const c of SITE_CATEGORIES) expect(templatesIn(c.id).length, c.label).toBeLessThanOrEqual(3)
    expect(SITE_TEMPLATES.length).toBeGreaterThanOrEqual(12)
    expect(SITE_TEMPLATES.length).toBeLessThanOrEqual(15)
    expect(new Set(SITE_TEMPLATES.map((t) => t.id)).size).toBe(SITE_TEMPLATES.length)
  })

  it('never repeats an icon among the cards', () => {
    expect(new Set(SITE_TEMPLATES.map((t) => t.icon)).size).toBe(SITE_TEMPLATES.length)
  })

  it('every brief is specific: style, sections, interactions, phones + desktop, restrained motion, no AI look', () => {
    for (const t of SITE_TEMPLATES) {
      expect(t.brief, t.id).toContain(t.name.replace(/ & /, ' & '))
      expect(t.brief, t.id).toMatch(/Visual style:/)
      expect(t.brief, t.id).toMatch(/Interactions:/)
      expect(t.brief, t.id).toMatch(/phones and desktop/)
      expect(t.brief, t.id).toMatch(/motion restrained/)
      expect(t.brief, t.id).toMatch(/No gradients/)
      expect(t.brief.length, t.id).toBeGreaterThan(600)
    }
  })
})

describe('automation templates in the composer menu', () => {
  it('all 8 templates, each with its own icon (the Automations page icon set)', () => {
    expect(TEMPLATES).toHaveLength(8)
    const icons = automationIcons(TEMPLATES).map((i) => ICON_COMPONENTS[i])
    expect(icons.every(Boolean)).toBe(true)
    expect(new Set(icons).size).toBe(TEMPLATES.length)
  })

  it('lists Tinihero does not write (skills, / commands) get distinct icons too', () => {
    const words = ['seo-audit Run a full-site SEO audit', 'seo-page Analyze one URL', 'seo-technical crawlability', 'ship-site deploy flow', 'env-doctor keys', 'grilling questions', 'stop kill a server', 'website-design ui router', 'write-human copy', 'x', 'y', 'z']
    const icons = distinctIcons(words)
    expect(new Set(icons).size).toBe(words.length)
  })
})
