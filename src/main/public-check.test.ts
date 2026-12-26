/** The check before anything is published (scripts/public-check.mjs). The samples are put together here so the check does not find them in this file. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkFile, parseWords } from '../../scripts/public-check.mjs'

const rules = (text: string, file = 'src/a.ts', lists = {}) => checkFile(file, Buffer.from(text), lists).map((f) => f.rule)
const join = (...parts: string[]) => parts.join('')

describe('the public check', () => {
  it('finds home folders, private addresses, emails and keys', () => {
    expect(rules(join('/Us', 'ers/realname/x'))).toEqual(['home folder'])
    expect(rules(join('C:\\Us', 'ers\\realname\\x'))).toEqual(['home folder'])
    expect(rules(join('http://192.', '168.1.20:3000'))).toEqual(['private address'])
    expect(rules(join('someone', '@', 'mailhost.net'))).toEqual(['email'])
    const key = checkFile('a.txt', Buffer.from(join('ghp', '_Zk8Qw3Rt7Yp2Lm9Xc4Vb6Nh1Jd5Fs0Ga')))
    expect(key.map((f) => f.rule)).toEqual(['key shape'])
    expect(key[0]!.text).toBeUndefined() // never repeats a key
  })
  it('allows only the reviewed licence contacts and still checks the notices for private data', () => {
    const file = 'docs/THIRD_PARTY_NOTICES.md'
    const text = readFileSync(file, 'utf8')
    expect(rules(text, file)).toEqual([])
    expect(rules(join(text, '\nsomeone', '@', 'mailhost.net'), file)).toContain('email')
    expect(rules(join(text, '\n/Us', 'ers/realname/x'), file)).toEqual(['home folder'])
  })
  it('leaves examples alone', () => {
    expect(rules('/Users/you/site amy@example.com jo@shop.example git@github.com:a/b.git icon@2x.png 1.10.0.12.3')).toEqual([])
    expect(rules(join('sk-ant', '-fake-key-for-the-tests-only'))).toEqual([])
  })
  it('refuses environment and key files by name', () => {
    expect(rules('', '.env')).toEqual(['environment file'])
    expect(rules('', 'keys/a.pem')).toEqual(['key or database file'])
    expect(rules('', '.env.example')).toEqual([])
  })
  it('reads the strings inside binaries, one and two bytes a letter', () => {
    const plain = Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(join('/Us', 'ers/realname/x')), Buffer.from([0])])
    expect(checkFile('a.bin', plain).map((f) => f.rule)).toEqual(['home folder'])
    const wide = Buffer.concat([Buffer.from([0, 1]), Buffer.from(join('/Us', 'ers/realname/x'), 'utf16le')])
    expect(checkFile('a.bin', wide).map((f) => f.rule)).toEqual(['home folder'])
  })
  it('takes private words from a list, and an exception covers only its own text', () => {
    const lists = parseWords('# a note\nacorn labs\n=Sam\n#allow ^credits | Sam Hill | a photo credit')
    expect(rules('Acorn Labs', 'a.md', lists)).toEqual(['private word'])
    expect(rules('the same sample', 'a.md', lists)).toEqual([])
    expect(rules('photo: Sam Hill', 'credits.json', lists)).toEqual([])
    expect(rules('photo: Sam Hill, sent by Sam', 'credits.json', lists)).toEqual(['private word'])
    expect(rules('photo: Sam Hill', 'a.md', lists)).toEqual(['private word'])
    expect(() => parseWords('#allow ^a | b')).toThrow(/needs/)
  })
})
