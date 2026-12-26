import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compareVersions, feedUrl, parseMacFeed, sha512File, verifyFileSignature, verifySignature } from './verify'
import { UPDATE_PUBLIC_KEY } from './public-key'

const kp = generateKeyPairSync('ed25519')
const pub = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const sig = (b: Buffer) => sign(null, b, kp.privateKey).toString('base64')

describe('verifySignature', () => {
  const data = Buffer.from('Tinihero 0.2.0 zip bytes')
  it('accepts a signature by our key', () => {
    expect(verifySignature(data, sig(data), pub)).toBe(true)
  })
  it('refuses tampered data, another key, garbage or a missing signature', () => {
    expect(verifySignature(Buffer.from('Tinihero 0.2.0 zip bytes!'), sig(data), pub)).toBe(false)
    expect(verifySignature(data, sig(data), other)).toBe(false)
    expect(verifySignature(data, 'not base64 at all', pub)).toBe(false)
    expect(verifySignature(data, '', pub)).toBe(false)
    expect(verifySignature(data, undefined, pub)).toBe(false)
    expect(verifySignature(data, sig(data), 'bad key')).toBe(false)
  })
  it('the baked public key is a valid Ed25519 key (signatures by others fail)', () => {
    expect(verifySignature(data, sig(data), UPDATE_PUBLIC_KEY)).toBe(false)
    expect(Buffer.from(UPDATE_PUBLIC_KEY, 'base64').length).toBe(44)
  })
  it('works on files, with sha512 like electron-builder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-upd-'))
    const f = join(dir, 'a.zip')
    const bytes = Buffer.from('zip!')
    writeFileSync(f, bytes)
    expect(await verifyFileSignature(f, sig(bytes), pub)).toBe(true)
    expect(await verifyFileSignature(join(dir, 'missing.zip'), sig(bytes), pub)).toBe(false)
    expect(await sha512File(f)).toBe(createHash('sha512').update(bytes).digest('base64'))
  })
})

describe('compareVersions', () => {
  it('orders semver, prereleases before releases', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1)
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0)
    expect(compareVersions('0.1.10', '0.1.9')).toBe(1)
    expect(compareVersions('1.0.0', '1.0.0-beta.2')).toBe(1)
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBe(-1)
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBe(-1)
    expect(compareVersions('v0.3.0', '0.2.9')).toBe(1)
    expect(compareVersions('junk', '0.0.1')).toBe(-1)
  })
})

describe('parseMacFeed', () => {
  const good = {
    version: '0.2.0',
    file: 'Helm-0.2.0-arm64-mac.zip',
    sha512: createHash('sha512').update('x').digest('base64'),
    size: 123,
    signature: 'c2ln'
  }
  it('takes a good feed', () => {
    expect(parseMacFeed({ ...good, notes: 'Faster' })).toMatchObject({ version: '0.2.0', notes: 'Faster' })
  })
  it('refuses unsigned, path tricks, bad versions and non-zips', () => {
    expect(() => parseMacFeed({ ...good, signature: undefined })).toThrow(/not signed/)
    expect(() => parseMacFeed({ ...good, file: '../evil.zip' })).toThrow()
    expect(() => parseMacFeed({ ...good, file: 'a/b.zip' })).toThrow()
    expect(() => parseMacFeed({ ...good, file: 'Tinihero.dmg' })).toThrow()
    expect(() => parseMacFeed({ ...good, version: 'latest' })).toThrow()
    expect(() => parseMacFeed({ ...good, sha512: 'abc' })).toThrow()
    expect(() => parseMacFeed({ ...good, size: 0 })).toThrow()
    expect(() => parseMacFeed(null)).toThrow()
  })
  it('joins feed URLs', () => {
    expect(feedUrl('https://x/y/', 'Tinihero Setup.exe')).toBe('https://x/y/Tinihero%20Setup.exe')
  })
})
