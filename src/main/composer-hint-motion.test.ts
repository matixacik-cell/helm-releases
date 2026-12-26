import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The home box's example words: a clean vertical
// roll inside a one-line window, 420 ms on cubic-bezier(0.22, 1, 0.36, 1), a small fade at the edges, no blur.
// Reduce motion: a plain crossfade.
describe('the home box hint change', () => {
  const css = readFileSync(join(__dirname, '..', 'renderer', 'src', 'styles.css'), 'utf8')
  const glass = readFileSync(join(__dirname, '..', 'renderer', 'src', 'glass.css'), 'utf8')
  const rules = css.split('\n').filter((l) => l.includes('composer-hint'))
  it('rolls up one line inside a clipped one-line window', () => {
    expect(css).toContain('.composer-hint-window { display: block; height: 1lh; overflow: hidden; }')
    expect(css).toContain('@keyframes composer-hint-roll { from { transform: translateY(0); } to { transform: translateY(-1lh); } }')
    expect(css).toContain('.composer-hint-roll { animation: composer-hint-roll 420ms cubic-bezier(0.22, 1, 0.36, 1) both; }')
  })
  it('never blurs (the last version did), nothing of it in glass.css', () => {
    expect(rules.length).toBeGreaterThan(5)
    expect(rules.join('\n')).not.toMatch(/blur|filter/)
    expect(glass).not.toContain('composer-hint')
  })
  it('Reduce motion: opacity only, in place', () => {
    expect(css).toContain("[data-motion='reduce'] .composer-hint-track { position: relative; animation: none; }")
    expect(css).toContain("[data-motion='reduce'] .composer-hint-from { position: absolute; inset: 0; animation: composer-hint-fade 240ms ease-out both; }")
  })
})
