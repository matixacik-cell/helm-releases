import { describe, expect, it } from 'vitest'
import { untilNextWord, WORD_MAX_MS, WORD_MIN_MS, WORKING_WORDS, workingWord } from './working-words'

describe('working words', () => {
  it('is a long list of unique -ing words with the user\'s two', () => {
    expect(WORKING_WORDS.length).toBeGreaterThanOrEqual(60)
    expect(new Set(WORKING_WORDS).size).toBe(WORKING_WORDS.length)
    for (const w of WORKING_WORDS) expect(w).toMatch(/ing$/)
    expect(WORKING_WORDS).toContain('Mindboggling')
    expect(WORKING_WORDS).toContain('Googleblobbling')
  })
  it('is the same word for the same seed and moment, and differs per seed', () => {
    expect(workingWord('turn-a', 45_000)).toBe(workingWord('turn-a', 45_000))
    const words = new Set(Array.from({ length: 40 }, (_, i) => workingWord(`turn-${i}`, 0)))
    expect(words.size).toBeGreaterThan(10)
  })
  it('changes every 6 to 12 seconds', () => {
    let t = 0
    let word = workingWord('turn-x', 0)
    for (let i = 0; i < 40; i++) {
      const wait = untilNextWord('turn-x', t)
      if (i > 0) {
        expect(wait).toBeGreaterThanOrEqual(WORD_MIN_MS)
        expect(wait).toBeLessThanOrEqual(WORD_MAX_MS)
      }
      expect(workingWord('turn-x', t + wait - 1)).toBe(word)
      t += wait
      const next = workingWord('turn-x', t)
      expect(WORKING_WORDS).toContain(next)
      expect(next).not.toBe(word)
      word = next
    }
  })
})
