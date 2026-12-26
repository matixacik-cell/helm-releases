import { describe, expect, it } from 'vitest'
import { base32Decode, base32Encode, decodeShareCode, encodeShareCode, extractCode, packRepo, repoName, stripCredentials, tryDecodeShareCode, unpackRepo } from '@shared/together-code'
import { makeShare, newShortCode, roomName } from './code'

const info = { repo: 'https://github.com/acme/rescue-animals', branch: 'main' }

describe('share codes', () => {
  it('round-trips the repo and branch, in readable HELM- groups', () => {
    const { code, link } = makeShare(info)
    expect(code).toMatch(/^HELM(-[0-9A-HJKMNP-TV-Z]{1,4})+$/)
    expect(link).toBe(`helm://join/${code}`)
    const d = decodeShareCode(code)
    const invite = expect.stringMatching(/^[0-9A-Z]{16}$/)
    expect(d.info).toEqual({ ...info, invite })
    expect(d.code).toBe(code)
    // The project itself still fits in 24 groups. The invite (80 random bits, since a code adds the friend on
    // GitHub) costs 9 more. Nobody types this one: it travels in the link, people get the short code.
    const groups = (c: string) => c.split('-').length - 1
    const plain = groups(encodeShareCode(info, new Uint8Array(16).fill(255)))
    expect(plain).toBeLessThanOrEqual(24)
    expect(groups(code) - plain).toBeLessThanOrEqual(9)
    expect(groups(newShortCode())).toBe(2)
    const feature = makeShare({ ...info, branch: 'feature/sticky-header' })
    expect(decodeShareCode(feature.code).info.branch).toBe('feature/sticky-header')
  })

  it('carries a 128-bit secret from the OS: two shares of the same project never match', () => {
    const codes = new Set(Array.from({ length: 200 }, () => makeShare(info).code))
    expect(codes.size).toBe(200)
    const a = decodeShareCode(makeShare(info).code)
    expect(a.secret.length * 8).toBeGreaterThanOrEqual(100)
    // The secret bits really vary: across 200 codes every secret byte position takes many values.
    const secrets = [...codes].map((c) => decodeShareCode(c).secret)
    for (let i = 0; i < 16; i++) expect(new Set(secrets.map((s) => s[i])).size).toBeGreaterThan(50)
  })

  it('accepts a link, lower case, spaces, missing dashes and O/I/L look-alikes', () => {
    const { code, link } = makeShare(info)
    expect(decodeShareCode(link).code).toBe(code)
    expect(decodeShareCode(`  ${code.toLowerCase()}  `).code).toBe(code)
    expect(decodeShareCode(code.replace(/-/g, ' ')).code).toBe(code)
    expect(decodeShareCode(`Join me in Tinihero: ${link} see you`).code).toBe(code)
    const swapped = code.replace(/0/g, 'O').replace(/1/g, 'l')
    expect(decodeShareCode(swapped).code).toBe(code)
  })

  it('a typo or a cut-off code fails in plain words, never a wrong project', () => {
    const { code } = makeShare(info)
    const chars = code.split('')
    const i = chars.length - 7
    chars[i] = chars[i] === 'A' ? 'B' : 'A'
    expect(() => decodeShareCode(chars.join(''))).toThrow(/typo/)
    expect(() => decodeShareCode(code.slice(0, 30))).toThrow(/too short/)
    expect(() => decodeShareCode('')).toThrow(/Paste the code/)
    expect(() => decodeShareCode('HELM-UUUU-!!!!')).toThrow()
    expect(tryDecodeShareCode('nope')).toMatchObject({ ok: false })
  })

  it('never puts a token in a code; GitHub URLs shrink and come back as https', () => {
    expect(stripCredentials('https://matt:ghp_secret123@github.com/a/b.git')).toBe('https://github.com/a/b.git')
    expect(packRepo('git@github.com:a/b.git')).toBe('gh:a/b')
    expect(packRepo('https://github.com/a/b.git')).toBe('gh:a/b')
    expect(unpackRepo('gh:a/b')).toBe('https://github.com/a/b')
    expect(packRepo('/tmp/remote.git')).toBe('/tmp/remote.git')
    expect(repoName('https://github.com/a/rescue-animals')).toBe('rescue-animals')
    expect(repoName('C:\\scratch\\remote.git')).toBe('remote')
    expect(repoName(null, 'game')).toBe('game')
  })

  it('base32 round-trips any bytes', () => {
    for (const n of [0, 1, 5, 16, 33]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255)
      expect([...base32Decode(base32Encode(bytes))]).toEqual([...bytes])
    }
  })
})

describe('room names', () => {
  it('come from the secret only: every spelling of a code meets in one room; the name does not reveal the code', () => {
    const { code, link } = makeShare(info)
    const r = roomName(code)
    expect(r).toMatch(/^helm-[0-9a-f]{32}$/)
    expect(roomName(link)).toBe(r)
    expect(roomName(code.toLowerCase().replace(/-/g, ''))).toBe(r)
    expect(r).not.toContain(extractCode(code).slice(0, 8).toLowerCase())
    expect(roomName(makeShare(info).code)).not.toBe(r)
  })
})
