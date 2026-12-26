import { describe, expect, it } from 'vitest'
import { searchPages, searchSettings } from './SettingsNav'

describe('the Dynamic Island is easy to find', () => {
  it('search finds its two switches in Appearance by "island" and "notch"', () => {
    for (const q of ['island', 'notch']) {
      expect(searchPages(q).map((p) => p.id)).toEqual(['appearance'])
      expect(searchSettings(q).map((h) => [h.page, h.id])).toEqual([['appearance', 'island-on'], ['appearance', 'island-idle']])
    }
  })
})

it('finds every Heroes setting by the new name and by the old one', () => {
  const ids = ['dots-memory', 'dots-home', 'dots-pair', 'dots-move']
  for (const word of ['heroes', 'hero', 'dots', 'dot']) {
    expect(searchPages(word).map((p) => p.id)).toContain('dots')
    expect(searchSettings(word).filter((s) => s.page === 'dots').map((s) => s.id)).toEqual(ids)
  }
})
