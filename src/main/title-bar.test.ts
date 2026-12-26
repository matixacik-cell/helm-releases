import { describe, expect, it } from 'vitest'
import { TITLE_BAR_TRANSPARENT, titleBarColor, titleBarHeight } from './title-bar'

describe('Windows caption buttons', () => {
  it('span the inset card header in the Codex layout and the top bar in Classic', () => {
    expect(titleBarHeight('codex')).toBe(52)
    expect(titleBarHeight('classic')).toBe(43)
  })
  it('take #rrggbb and #rrggbbaa, nothing else', () => {
    expect(titleBarColor(TITLE_BAR_TRANSPARENT)).toBe('#00000000')
    expect(titleBarColor('#C8C9C7')).toBe('#C8C9C7')
    expect(titleBarColor('red')).toBeNull()
    expect(titleBarColor('#123')).toBeNull()
    expect(titleBarColor(undefined)).toBeNull()
  })
})
