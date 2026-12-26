/**
 * The user's big picture on the profile page: under the pointer it greys in its own shape and says
 * "Edit". The general button hover (styles.css) painted a square behind it. The DOM half is WorkspaceProfile.test.tsx.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../renderer/src/workspace.css'), 'utf8')
const rule = (sel: string) => css.split('\n').find((l) => l.startsWith(`${sel} {`)) ?? ''
const on = '.workspace-profile-picture:is(:hover, :focus-visible)'

describe('the profile picture under the pointer', () => {
  it.each([['a character', 'svg'], ['a photo', 'img']])('greys the picture itself: %s', (_name, tag) => {
    const grey = rule(`${on} > :is(svg, img)`)
    expect(grey).toContain(tag)
    expect(grey).toMatch(/filter: grayscale\([\d.]+\) .*brightness\([\d.]+\)/)
  })

  it('shows the word only then', () => {
    expect(rule('.workspace-profile-picture > span')).toMatch(/opacity: 0;/)
    expect(rule(`${on} > span`)).toMatch(/opacity: 1;/)
  })

  it('has a hand and no square, box or ring behind it', () => {
    expect(rule('.workspace-profile-picture')).toMatch(/background: none;.*cursor: pointer;/)
    expect(css).not.toMatch(/\.workspace-profile-picture[^{]*\{[^}]*(?:background: (?!none)|border|box-shadow)/)
  })

  it('switches at once with reduced motion', () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.workspace-profile-picture > :is\(svg, img, span\) \{ transition: none; \}/)
  })
})
