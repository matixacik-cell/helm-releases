import { describe, expect, it } from 'vitest'
import { encodeShareCode, extractCode, makeShortCode, readCode, shareLink, SHORT_ALPHABET } from './together-code'

const randomish = (seed: number) => {
  let n = seed
  return (len: number) => Uint8Array.from({ length: len }, () => (n = (n * 31 + 17) % 256))
}

describe('short codes', () => {
  it('look like HELM-7K2Q-XM9 and only use letters nobody mixes up', () => {
    for (let i = 0; i < 200; i++) {
      const code = makeShortCode(randomish(i + 1))
      expect(code).toMatch(/^HELM-[2-9A-Z]{4}-[2-9A-Z]{3}$/)
      expect(code.slice(5)).not.toMatch(/[01ILO]/)
    }
    expect(SHORT_ALPHABET).toHaveLength(31)
  })
  it('read back however they were typed', () => {
    const code = makeShortCode(randomish(7))
    expect(readCode(code)).toEqual({ kind: 'short', code })
    expect(readCode(`  ${code.toLowerCase()}  `)).toEqual({ kind: 'short', code })
    expect(readCode(code.replace(/-/g, ' '))).toEqual({ kind: 'short', code })
    expect(readCode(shareLink(code))).toEqual({ kind: 'short', code })
  })
  it('catch every single wrong letter and every swap of neighbours', () => {
    const code = makeShortCode(randomish(11))
    const chars = extractCode(code)
    for (let i = 0; i < chars.length; i++) {
      for (const c of SHORT_ALPHABET) {
        if (c === chars[i]) continue
        const wrong = chars.slice(0, i) + c + chars.slice(i + 1)
        expect(readCode(wrong).kind, wrong).toBe('bad')
      }
      if (i < chars.length - 1 && chars[i] !== chars[i + 1]) {
        const swapped = chars.slice(0, i) + chars[i + 1] + chars[i] + chars.slice(i + 2)
        expect(readCode(swapped).kind, swapped).toBe('bad')
      }
    }
  })
  it('have letters only from the alphabet: an O or a 1 is a typo', () => {
    expect(readCode('HELM-7K2O-XM9')).toMatchObject({ kind: 'bad', whole: true })
    expect(readCode('HELM-7K21-XM9')).toMatchObject({ kind: 'bad', whole: true })
  })
  it('half typed says nothing yet; too long for short but too short for full says so', () => {
    expect(readCode('HELM-7K')).toMatchObject({ kind: 'bad', whole: false })
    expect(readCode('HELM-7K2Q-XM9A-BC')).toMatchObject({ kind: 'bad', whole: true })
  })
  it('old long codes and full links still work', () => {
    const long = encodeShareCode({ repo: 'https://github.com/a/b', branch: 'main' }, new Uint8Array(16).fill(9))
    expect(readCode(long).kind).toBe('long')
    expect(readCode(shareLink(long)).kind).toBe('long')
  })
})
