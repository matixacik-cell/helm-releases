import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, normalizeSettings } from '@shared/settings'
import { moveNavItem, navLayout } from './nav'
import { filterCounts, groupCards, setEnabled, skillCards } from './skills/groups'
import { parseChangelog } from './whats-new/changelog'
import changelog from '../../../../CHANGELOG.md?raw'
import { updateMessage } from '../lib/updates'
import { heatmapWeeks } from '../components/settings/ProfilePage'
import { tokenLevel } from '@shared/token-activity'
import type { CommandCatalog } from '@shared/ipc'

describe('sidebar nav settings', () => {
  it('defaults: five rows in the sidebar (Together next to Sites), Terminal + Repo Wiki in More', () => {
    const { shown, more } = navLayout(DEFAULT_SETTINGS.sidebar)
    expect(shown.map((n) => n.label)).toEqual(['Automations', 'Sites', 'Together', 'Knowledge', 'Extensions'])
    expect(more.map((n) => n.label)).toEqual(['Terminal', 'Repo Wiki', 'Memory', 'Archived'])
  })

  it('normalize keeps the user\'s order, drops junk, appends missing items; old files get defaults', () => {
    const s = normalizeSettings({ sidebar: { order: ['skills', 'nope', 'skills', 'sites'], hidden: ['sites', 7] } })
    expect(s.sidebar.order).toEqual(['skills', 'sites', 'together', 'automations', 'knowledge', 'terminal', 'wiki', 'memory', 'archive'])
    expect(s.sidebar.hidden).toEqual(['sites', 'memory', 'archive'])
    expect(normalizeSettings({}).sidebar).toEqual(DEFAULT_SETTINGS.sidebar)
    // A saved order from before Together: Together lands right after Sites, the user's hidden items stay hidden.
    const old = normalizeSettings({ sidebar: { order: ['automations', 'sites', 'knowledge', 'skills', 'terminal', 'wiki'], hidden: ['terminal', 'wiki'] } })
    expect(old.sidebar.order).toEqual(['automations', 'sites', 'together', 'knowledge', 'skills', 'terminal', 'wiki', 'memory', 'archive'])
    expect(old.sidebar.hidden).toEqual(['terminal', 'wiki', 'memory', 'archive'])
  })

  it('move up / down stays in bounds', () => {
    const o = DEFAULT_SETTINGS.sidebar.order
    expect(moveNavItem(o, 'sites', -1).slice(0, 2)).toEqual(['sites', 'automations'])
    expect(moveNavItem(o, 'automations', -1)).toEqual(o)
    expect(moveNavItem(o, 'archive', 1)).toEqual(o)
  })
})

describe('profile settings', () => {
  it('bio, accent and photo are validated', () => {
    const ok = normalizeSettings({ profile: { name: 'Morgan', bio: ' Builds\nsites ', accent: 'teal', photo: 'data:image/jpeg;base64,AAAA' } }).profile
    expect(ok).toMatchObject({ bio: 'Builds sites', accent: 'ice', photo: 'data:image/jpeg;base64,AAAA' })
    const bad = normalizeSettings({ profile: { accent: 'neon', photo: 'https://evil/x.png' } }).profile
    expect(bad).toMatchObject({ accent: 'gray', photo: '', bio: '' })
  })
})

const CATALOG: CommandCatalog = {
  skills: [
    { name: 'grilling', description: 'Interview', path: '/s/grilling/SKILL.md' },
    { name: 'claude-seo:seo-audit', description: 'Audit a site', path: '/p/seo-audit/SKILL.md', source: 'claude-seo', details: 'Audit a site, fully' },
    { name: 'ui:pro', description: 'Design', path: '/p/pro/SKILL.md', source: 'ui' }
  ],
  commands: [{ name: 'fix-typos', description: 'Fix typos', path: '/c/fix-typos.md', body: 'x' }],
  commandsDir: '/c'
}

describe('Skills page groups', () => {
  const cards = skillCards(CATALOG, { disabledSkills: ['ui:pro'], disabledCommands: [] })

  it('groups by source, plugin cards drop the prefix, disabled shows Off', () => {
    const g = groupCards(cards, 'all', '')
    expect(g.map((x) => [x.label, x.cards.length])).toEqual([
      ['Your skills', 1],
      ['claude-seo', 1],
      ['ui', 1],
      ['Your commands', 1],
      ['Built in', g[4]!.cards.length]
    ])
    expect(g[1]!.cards[0]).toMatchObject({ title: 'seo-audit', name: 'claude-seo:seo-audit', details: 'Audit a site, fully' })
    expect(g[2]!.cards[0]!.enabled).toBe(false)
  })

  it('filters and search', () => {
    expect(groupCards(cards, 'plugins', '').map((g) => g.label)).toEqual(['claude-seo', 'ui'])
    expect(groupCards(cards, 'all', 'audit').map((g) => g.label)).toEqual(['claude-seo'])
    expect(groupCards(cards, 'mine', 'zzz')).toEqual([])
    expect(filterCounts(cards)).toEqual({ all: 4, mine: 1, plugins: 2, commands: 1 })
  })

  it('one switch flips the right list', () => {
    const s = setEnabled(DEFAULT_SETTINGS, cards.find((c) => c.name === 'fix-typos')!, false)
    expect(s.commands.disabledCommands).toEqual(['fix-typos'])
    expect(setEnabled(s, cards.find((c) => c.name === 'fix-typos')!, true).commands.disabledCommands).toEqual([])
  })
})

describe("What's new", () => {
  it('the bundled CHANGELOG.md parses into dated releases with bullets', () => {
    const r = parseChangelog(changelog)
    expect(r.length).toBeGreaterThan(3)
    expect(r[0]!.date).toMatch(/2026/)
    expect(r[0]!.items.length).toBeGreaterThan(0)
    expect(r[0]!.items[0]!.lead).not.toContain('**')
  })
})

describe('Check for updates wording', () => {
  it('says what happened', () => {
    expect(updateMessage({ state: 'idle', enabled: true, current: '0.1.0' })).toBe('You have the latest Tinihero (0.1.0).')
    expect(updateMessage({ state: 'idle', enabled: false, current: '0.1.0' })).toMatch(/does not update itself/)
    expect(updateMessage({ state: 'ready', version: '0.2.0', enabled: true, current: '0.1.0' })).toBe('Tinihero 0.2.0 is ready. Restart to update.')
    expect(updateMessage(null)).toMatch(/could not/)
  })
})

describe('profile heatmap', () => {
  it('53 Monday-first weeks ending this week; levels by rank, so one huge day cannot flatten the rest', () => {
    const today = new Date(2026, 10, 7, 15)
    const w = heatmapWeeks(new Map([['2026-11-07', 5]]), today)
    expect(w).toHaveLength(53)
    expect(w[0]![0]!.date.getDay()).toBe(1)
    const last = w[52]!
    expect(last.find((c) => c.key === '2026-11-07')?.n).toBe(5)
    expect(last.find((c) => c.key === '2026-11-08')?.future).toBe(true)
    const sorted = [1, 3, 5, 8_000_000]
    expect([0, 1, 3, 5, 8_000_000].map((n) => tokenLevel(n, sorted))).toEqual([0, 1, 2, 3, 4])
  })
})
