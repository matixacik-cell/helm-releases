import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { bundle, matches, programOf, site } from './place'
import { createCipheriv, randomBytes } from 'node:crypto'
import type { Protector } from './seal'
import { sealer } from './seal'
import { noStorage, Vault } from './store'

// Random decimal runs can accidentally pass the payment-card check.
const marker = () => randomUUID().replace(/\d/g, d => String.fromCharCode(103 + Number(d)))

describe('saved places', () => {
  it('uses the HTTPS host, normalises IDNs and permits only the standard port', () => {
    expect(matches('Example.com', 'https://login.example.com:443/a')).toBe(true)
    expect(matches('bücher.de', 'https://xn--bcher-kva.de/')).toBe(true)
    for (const address of ['http://example.com', 'https://example.com:444', 'https://notexample.com',
      'https://example.com.evil.net', 'https://example.com@evil.example', 'https://еxample.com', ''])
      expect(matches('example.com', address)).toBe(false)
    for (const name of ['com', 'co.uk', 'github.io', 'blogspot.com', '127.0.0.1', '*.test.com', 'example.com.'])
      expect(site(name)).toBeUndefined()
  })

  it('on Windows an app is its program, never one that many apps share, never a browser', () => {
    expect(programOf('Canvas Desktop', 'win32')).toBe('canvas desktop.exe')
    expect(programOf('com.canvas.app', 'darwin')).toBe('com.canvas.app')
    expect(programOf('', 'win32')).toBe('')
    expect(bundle('canvas desktop.exe', 'win32')).toBe('canvas desktop.exe')
    for (const id of ['', 'canvas', 'java.exe', 'electron.exe', 'python.exe', 'powershell.exe', 'chrome.exe', 'msedge.exe', 'a\\b.exe', 'c:/x.exe'])
      expect(bundle(id, 'win32'), id).toBeUndefined()
    expect(bundle('com.canvas.app', 'darwin')).toBe('com.canvas.app')
  })
})

const dir = mkdtempSync(join(tmpdir(), 'helm-vault-'))
const file = join(dir, 'test.enc')
afterEach(() => rmSync(dir, { recursive: true, force: true }))

// Throwaway in-memory key wrapping, never the system keychain or the chip.
function fake() {
  const keys = new Map<string, Buffer>()
  const state = { available: true, broken: false }
  const protector: Protector = {
    available: async () => state.available,
    async wrap(secret) { if (state.broken) throw Error(); const id = marker(); keys.set(id, Buffer.from(secret)); return Buffer.from(id) },
    async unwrap(id) { const key = keys.get(id.toString()); if (!key) throw Error(); return key }
  }
  return { state, protector }
}
const login = (username: string, place = 'book.example') => ({ id: '', kind: 'site' as const, place, username, label: '' })

it('never returns passwords, encrypts both collections and fails closed on lock or change', async () => {
  const { state, protector } = fake()
  const vault = new Vault(file, protector)
  const password = marker() + ',"' + marker()
  const value = marker()
  const csv = 'Title,URL,Username,Password,Notes,OTPAuth\r\nTest,https://book.example,user,"' +
    password.replaceAll('"', '""') + '","a\nb",\r\nTest,http://bad.example,user,x,,'
  const result = await vault.settings({ action: 'import' }, csv)
  expect(result.imported).toEqual({ added: 1, existing: 0, skipped: 1 })
  expect(JSON.stringify(result).includes(password)).toBe(false)
  expect((await vault.settings({ action: 'import' }, csv)).imported?.existing).toBe(1)
  expect((await vault.read()).logins[0]?.password === password).toBe(true)
  await vault.settings({ action: 'detail', detail: { id: '', label: 'Work', kind: 'Email', value } })
  expect((await vault.read()).details[0]?.value === value).toBe(true)
  const raw = readFileSync(file)
  expect(raw.includes(password) || raw.includes(value)).toBe(false)
  state.available = false
  expect((await vault.settings({ action: 'delete', id: result.logins[0]!.id })).storage).toBe('off')
  expect(raw.equals(readFileSync(file))).toBe(true)
  state.available = true
  state.broken = true
  expect((await vault.settings({ action: 'delete', id: result.logins[0]!.id })).error).toBeTruthy()
  expect(raw.equals(readFileSync(file))).toBe(true)
  state.broken = false
  raw[raw.length - 1] = raw.at(-1)! ^ 1
  writeFileSync(file, raw)
  expect((await vault.settings({ action: 'list' })).storage).toBe('unreadable')
  // Starting again never deletes what could not be opened.
  expect((await vault.settings({ action: 'reset' })).error).toBeUndefined()
  const aside = readdirSync(dir).find(f => f.includes('.unreadable-'))!
  expect(readFileSync(join(dir, aside)).equals(raw)).toBe(true)
})

it('says when storage does not work and never writes a fallback', async () => {
  const { state, protector } = fake()
  const vault = new Vault(file, protector)
  for (const label of ['Card number', 'creditCardNumber', 'CVV', 'Security code', 'SSN', 'Bank account', 'Passport', 'National ID', 'Password']) {
    const reply = await vault.settings({ action: 'detail', detail: { id: '', label, value: 'sample', kind: 'Other' } })
    expect(reply.error?.includes('Leave out')).toBe(true)
  }
  expect((await vault.settings({ action: 'detail', detail: { id: '', kind: 'Phone', label: '', value: '4111 1111 1111 1111' } })).error).toBeTruthy()
  state.available = false
  expect(await vault.settings({ action: 'list' })).toEqual({ logins: [], details: [], storage: 'off', error: noStorage })
  expect(await vault.save(login('jo'), marker())).toEqual({ error: noStorage })
  expect(existsSync(file)).toBe(false)
})

it('saves from the box under its own label and replaces the password of the same account', async () => {
  const vault = new Vault(file, fake().protector)
  const [first, second] = [marker(), marker()]
  const one = await vault.save(login('jo@book.example'), first)
  await vault.save(login('ax@book.example'), marker())
  expect(await vault.save(login('Jo@book.example '), second)).toEqual(one)
  const { logins } = await vault.read()
  expect(logins.map(l => [l.username, l.label])).toEqual([['ax@book.example', 'Account 2'], ['Jo@book.example', '']])
  expect(logins[1]!.password === second).toBe(true)
  expect(await vault.save(login('jo'), '4111 1111 1111 1111')).toHaveProperty('error')
  // At the same time: neither is lost.
  await Promise.all(['a', 'b', 'c'].map(name => vault.save(login(name), marker())))
  expect((await vault.read()).logins).toHaveLength(5)
})

describe('a file an older Tinihero wrote through the keychain', () => {
  const password = marker()
  const write = () => {
    const key = randomBytes(32), iv = randomBytes(12), size = Buffer.alloc(4)
    const wrap = Buffer.from('v10' + key.toString('base64'))
    size.writeUInt32BE(wrap.length)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update(JSON.stringify({ logins: [{ ...login('jo'), id: 'a', password }], details: [] })), cipher.final()])
    const raw = Buffer.concat([size, wrap, iv, cipher.getAuthTag(), body])
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, raw)
    return raw
  }
  const old = () => {
    const asked = { times: 0, refuse: false }
    return { asked, isEncryptionAvailable: () => true,
      decryptString(b: Buffer) { asked.times++; if (asked.refuse) throw Error(); return b.toString().slice(3) } }
  }

  it('is opened once, rewritten, and the keychain is never asked again', async () => {
    write()
    const { protector } = fake(), keychain = old()
    expect((await new Vault(file, protector, keychain).read()).logins[0]!.password === password).toBe(true)
    expect((await new Vault(file, protector, keychain).read()).logins[0]!.password === password).toBe(true)
    expect(keychain.asked.times).toBe(1)
  })

  it('stays byte for byte when it cannot be opened or rewritten', async () => {
    const raw = write()
    const { state, protector } = fake(), keychain = old()
    keychain.asked.refuse = true
    const vault = new Vault(file, protector, keychain)
    expect((await vault.settings({ action: 'list' })).storage).toBe('unreadable')
    expect(await vault.save(login('ax'), marker())).toHaveProperty('error')
    expect(raw.equals(readFileSync(file))).toBe(true)
    keychain.asked.refuse = false
    state.broken = true
    expect((await vault.read()).logins).toHaveLength(1)
    expect(raw.equals(readFileSync(file))).toBe(true)
    expect(readdirSync(dir)).toEqual(['test.enc'])
  })

  it('a new Mac never touches the keychain', async () => {
    const keychain = old()
    const vault = new Vault(file, fake().protector, keychain)
    await vault.save(login('jo'), marker())
    await vault.read()
    expect(keychain.asked.times).toBe(0)
  })
})

// The real chip, a throwaway file. No keychain, no prompt, nothing of the user's.
const program = join(__dirname, '../../../.cache/seal/helm-seal')
it.runIf(existsSync(program))('works with the real Secure Enclave, and is off without the program', async () => {
  const vault = new Vault(file, sealer(program))
  if (!await vault.available()) return
  const password = marker()
  await vault.save(login('jo'), password)
  expect((await new Vault(file, sealer(program)).read()).logins[0]!.password === password).toBe(true)
  expect(readFileSync(file).includes(password)).toBe(false)
  expect((await new Vault(file, sealer('/nowhere/helm-seal')).settings({ action: 'list' })).storage).toBe('off')
  // Windows asks where its program is, and starts it as `helm-tools seal wrap`. No program = nothing is saved.
  expect((await new Vault(file, sealer(async () => undefined)).settings({ action: 'list' })).storage).toBe('off')
})
