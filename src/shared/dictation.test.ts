import { describe, expect, it } from 'vitest'
import { correctionHints, defaultHoldKey, holdKeyCaps, holdKeyProblem, matchesHoldKey, MAC_HOLD_KEY, normalizeWordFixes, WIN_HOLD_KEY, type HoldKey } from './dictation'

const k = (code: string, m: Partial<HoldKey> = {}): HoldKey => ({ code, alt: false, ctrl: false, meta: false, shift: false, ...m })

describe('hold-to-talk key', () => {
  it('defaults avoid Sepot, Fn Fn and Windows Alt+Space', () => {
    expect(defaultHoldKey(false)).toEqual(MAC_HOLD_KEY)
    expect(defaultHoldKey(true)).toEqual(WIN_HOLD_KEY)
    expect(holdKeyProblem(MAC_HOLD_KEY, false)).toBeNull()
    expect(holdKeyProblem(WIN_HOLD_KEY, true)).toBeNull()
  })
  it('refuses a bare modifier (Left Control is Sepot) and plain keys', () => {
    expect(holdKeyProblem(k('ControlLeft', { ctrl: true }), false)).toMatch(/modifier/)
    expect(holdKeyProblem(k('Space'), false)).toMatch(/modifier/)
  })
  it("refuses Tinihero's and macOS's own", () => {
    expect(holdKeyProblem(k('KeyD', { meta: true }), false)).toMatch(/already/)
    expect(holdKeyProblem(k('KeyD', { meta: true, shift: true }), false)).toMatch(/already/)
    expect(holdKeyProblem(k('KeyW', { meta: true }), false)).toMatch(/already/)
    expect(holdKeyProblem(k('ArrowLeft', { meta: true, alt: true }), false)).toMatch(/already/)
    expect(holdKeyProblem(k('Space', { meta: true }), false)).toMatch(/Spotlight/)
  })
  it('Left Control alone never matches the key', () => {
    expect(matchesHoldKey({ code: 'ControlLeft', altKey: false, ctrlKey: true, metaKey: false, shiftKey: false }, MAC_HOLD_KEY)).toBe(false)
    expect(matchesHoldKey({ code: 'Space', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }, MAC_HOLD_KEY)).toBe(true)
  })
  it('shows keycaps', () => expect(holdKeyCaps(MAC_HOLD_KEY, false)).toEqual(['⌥', 'Space']))
})

describe('word list', () => {
  it('drops empty and duplicate rows, trims', () => {
    expect(normalizeWordFixes([{ heard: ' helm ', write: 'Helm' }, { heard: 'HELM', write: 'x' }, { heard: '', write: 'y' }, 7])).toEqual([{ heard: 'helm', write: 'Helm' }])
    expect(normalizeWordFixes('nope')).toEqual([])
  })
  it('feeds the recognizer and smart pass the written forms', () => {
    expect(correctionHints([{ heard: 'coder', write: 'Kedara' }, { heard: 'kodo', write: 'Kedara' }])).toEqual(['Kedara'])
  })
})
