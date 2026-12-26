import { expect, it } from 'vitest'
import { COLORWAY_IDS, COLORWAYS } from './colorways'
import { normalizeSettings } from './settings'

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
const luminance = (rgb: number[]) => rgb.reduce((sum, channel, i) => {
  const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  return sum + linear * [0.2126, 0.7152, 0.0722][i]!
}, 0)
const contrast = (a: number[], b: number[]) => {
  const [lo, hi] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (hi! + 0.05) / (lo! + 0.05)
}

it.each(COLORWAY_IDS)('%s keeps text, links and button labels readable on the theme surfaces', (id) => {
  for (const mode of ['light', 'dark'] as const) {
    const { surface, sidebar, raised, text, muted, accent, accentText, link } = COLORWAYS[id][mode]
    for (const background of [surface, sidebar, raised]) {
      for (const ink of [text, muted, link]) {
        expect(contrast(channels(ink), channels(background)), `${mode} ${ink} on ${background}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(contrast(channels(accentText), channels(accent))).toBeGreaterThanOrEqual(4.5)
  }
})

it('keeps Liquid Glass readable against the lightest and darkest possible backdrop', () => {
  for (const mode of ['light', 'dark'] as const) {
    const { surface, sidebar, raised, text, muted, accent } = COLORWAYS['liquid-glass'][mode]
    for (const [tint, alpha] of [[surface, 0.79], [sidebar, 0.82], [raised, 0.90]] as const) {
      const backdrop = mode === 'dark' ? 1 : 0
      const mixed = channels(tint).map((part) => part * alpha + backdrop * (1 - alpha))
      for (const ink of [text, muted, accent]) expect(contrast(channels(ink), mixed)).toBeGreaterThanOrEqual(4.5)
    }
  }
})

it('offers one theme list and defaults to Codex', () => {
  expect(COLORWAY_IDS).toEqual(['codex', 'mono', 'ember', 'liquid-glass'])
  expect(normalizeSettings(undefined).appearance.colorway).toBe('codex')
})

it.each(['forest', 'mint', 'bee', 'parchment', 'unknown'])('drops the legacy %s palette and defaults to Codex', (palette) => {
  const appearance = normalizeSettings({ appearance: { palette, theme: 'light' } }).appearance
  expect(appearance).toMatchObject({ colorway: 'codex', theme: 'light' })
  expect(appearance).not.toHaveProperty('palette')
})

it.each(['graphite', 'midnight', 'glacier', 'grape', 'rose', 'bee', 'parchment'])(
  'migrates %s to Codex without changing other saved settings',
  (colorway) => {
    const saved = normalizeSettings({
      profile: { name: 'ZZ-TEST', onboarded: true },
      appearance: { colorway: 'codex', theme: 'light', chatFont: 'serif', reduceMotion: true }
    })
    expect(normalizeSettings({ ...saved, appearance: { ...saved.appearance, colorway } })).toEqual(saved)
  }
)

it.each(COLORWAY_IDS)('keeps a saved %s theme even if the file also has an old palette', (colorway) => {
  expect(normalizeSettings({ appearance: { palette: 'parchment', colorway } }).appearance).toMatchObject({ colorway })
})
