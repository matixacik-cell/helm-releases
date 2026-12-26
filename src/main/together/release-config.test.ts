/**
 * The channel config that ships in a release: a real scratch app.asar through the real release
 * check. The Together URL and publishable key may be in the one generated file; a gate value,
 * an .env file or the key anywhere else stops the release.
 */
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkListing, checkNativeTools, checkPublicConfig, listTree, secretValues, type ListedEntry } from '../../../scripts/lib/release-check.mjs'
import { writeArchive } from '../../../scripts/dots-vm/archive.mjs'
import { isPublishableKey, publicClientConfig } from '../../../scripts/lib/public-config.mjs'

const asar = createRequire(import.meta.url)('@electron/asar') as { createPackage(src: string, dest: string): Promise<void>; extractFile(a: string, f: string): Buffer }

const URL_ = 'https://fakeproject.supabase.co'
const KEY = 'sb_publishable_faketogetherkey123'
const GATE_TOKEN = 'deepseek-gate-token-value-123'
const GATE_URL = 'http://deepseek-gate.invalid:7777'
const jwt = (role: string) => `h.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.s`

let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A pretend built app: <dir>/app/resources/app.asar from these files. */
async function build(files: Record<string, string>): Promise<{ entries: ListedEntry[]; asarPath: string }> {
  dir = mkdtempSync(join(tmpdir(), 'helm-release-config-'))
  const src = join(dir, 'src')
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(src, name)), { recursive: true })
    writeFileSync(join(src, name), text)
  }
  mkdirSync(join(dir, 'app', 'resources'), { recursive: true })
  const asarPath = join(dir, 'app', 'resources', 'app.asar')
  await asar.createPackage(src, asarPath)
  return { entries: listTree(join(dir, 'app')), asarPath }
}

it('reads every file of the Heroes’ program inside its .tgz', () => {
  dir = mkdtempSync(join(tmpdir(), 'helm-release-config-'))
  mkdirSync(join(dir, 'src', 'deep'), { recursive: true })
  mkdirSync(join(dir, 'app'))
  writeFileSync(join(dir, 'src', 'deep', 'x.mjs'), `const t = '${GATE_TOKEN}'`)
  writeFileSync(join(dir, 'src', '.env'), 'A=1')
  writeArchive(join(dir, 'src'), join(dir, 'app', 'heroes-computer.tgz'))
  const problems = checkListing(listTree(join(dir, 'app')), { secrets: secretsFrom(), personal: [] })
  expect(JSON.stringify(problems)).toContain('heroes-computer.tgz!/deep/x.mjs')
  expect(JSON.stringify(problems)).toContain('heroes-computer.tgz!/.env')
})

function secretsFrom(): ReturnType<typeof secretValues> {
  const env = join(dir, 'build.env')
  writeFileSync(env, `HELM_TOGETHER_URL=${URL_}\nHELM_TOGETHER_KEY=${KEY}\nDEEPSEEK_GATE_TOKEN=${GATE_TOKEN}\nDEEPSEEK_GATE_URL=${GATE_URL}\n`)
  return secretValues({ envFiles: [env] })
}

const CONFIG = 'out/main/public-client-config.json'
const clean = { [CONFIG]: JSON.stringify({ url: URL_, key: KEY }), 'out/main/index.js': 'console.log("hello")', 'package.json': '{}' }

describe('what a packaged app.asar may hold', () => {
  it('a clean build: the Together URL is inside, no gate value, no .env, and the check passes', async () => {
    const { entries, asarPath } = await build(clean)
    expect(asar.extractFile(asarPath, CONFIG).toString()).toContain(URL_)
    expect(entries.some((e) => /(^|\/)\.env/.test(e.path))).toBe(false)
    const all = entries.filter((e) => e.asar).map((e) => asar.extractFile(asarPath, e.inner!).toString()).join('\n')
    expect(all).not.toContain(GATE_TOKEN)
    expect(all).not.toContain(GATE_URL)
    expect(checkListing(entries, { secrets: secretsFrom(), personal: [] }).problems).toEqual([])
    expect(checkPublicConfig(entries).problems).toEqual([])
  })
  it('the key anywhere but that one file stops the release', async () => {
    const { entries } = await build({ ...clean, 'out/main/index.js': `const k = "${KEY}"` })
    expect(checkListing(entries, { secrets: secretsFrom(), personal: [] }).problems.join()).toContain('HELM_TOGETHER_KEY')
  })
  it('a gate token or address stops the release, even inside the allowed file', async () => {
    const { entries } = await build({ ...clean, [CONFIG]: JSON.stringify({ url: URL_, key: KEY, gate: GATE_TOKEN, gateUrl: GATE_URL }) })
    const problems = checkListing(entries, { secrets: secretsFrom(), personal: [] }).problems.join()
    expect(problems).toContain('DEEPSEEK_GATE_TOKEN')
    expect(problems).toContain('DEEPSEEK_GATE_URL')
    expect(checkPublicConfig(entries).problems.join()).toContain('other fields')
  })
  it('an .env inside the archive stops the release', async () => {
    const { entries } = await build({ ...clean, 'out/.env': 'A=1' })
    expect(checkListing(entries, { secrets: [], personal: [] }).problems.join()).toContain('.env file')
  })
  it('a build with no channel, or a broken one, stops the release', async () => {
    const empty = await build({ ...clean, [CONFIG]: JSON.stringify({ url: '', key: '' }) })
    expect(checkPublicConfig(empty.entries).problems.join()).toContain('empty')
    rmSync(dir, { recursive: true, force: true })
    const none = await build({ 'out/main/index.js': '' })
    expect(checkPublicConfig(none.entries).problems.join()).toContain('missing')
  })
  it('no problem message ever holds a value', async () => {
    const { entries } = await build({ ...clean, 'out/main/index.js': `${KEY} ${GATE_TOKEN}` })
    const text = checkListing(entries, { secrets: secretsFrom(), personal: [] }).problems.join()
    expect(text).not.toContain(KEY)
    expect(text).not.toContain(GATE_TOKEN)
  })
})

describe('the Rust tools in a build', () => {
  const ok = (cmd: string): string => (cmd === 'otool' ? 'x:\n\t/usr/lib/libSystem.B.dylib (v)\n\t/System/Library/Frameworks/IOKit.framework/IOKit (v)\n' : '')
  it('a missing binary stops the release', () => {
    expect(checkNativeTools('/x', 'win32', { present: () => false }).problems[0]).toContain('missing')
  })
  it('system libraries and a good signature pass', () => {
    expect(checkNativeTools('/x', 'darwin', { present: () => true, run: ok }).problems).toEqual([])
  })
  it('a Homebrew library stops it', () => {
    const run = (cmd: string): string => (cmd === 'otool' ? 'x:\n\t/opt/homebrew/lib/libz.dylib (v)\n' : '')
    expect(checkNativeTools('/x', 'darwin', { present: () => true, run }).problems.join()).toContain('/opt/homebrew/lib/libz.dylib')
  })
  it('a bad signature stops it', () => {
    const run = (cmd: string): string => {
      if (cmd === 'codesign') throw new Error('invalid')
      return ok(cmd)
    }
    expect(checkNativeTools('/x', 'darwin', { present: () => true, run }).problems.join()).toContain('signed')
  })
})

describe('publicClientConfig', () => {
  const env = (url?: string, key?: string) => ({ HELM_TOGETHER_URL: url, HELM_TOGETHER_KEY: key })
  it('takes only the two values', () => {
    expect(publicClientConfig({ ...env(URL_, KEY), DEEPSEEK_GATE_TOKEN: GATE_TOKEN, DEEPSEEK_GATE_URL: GATE_URL })).toEqual({ url: URL_, key: KEY })
    expect(publicClientConfig({})).toEqual({ url: '', key: '' })
  })
  it('refuses half a pair, a non-https URL and any non-publishable key', () => {
    expect(() => publicClientConfig(env(URL_))).toThrow()
    expect(() => publicClientConfig(env('http://x.supabase.co', KEY))).toThrow()
    expect(() => publicClientConfig(env(URL_, 'sb_secret_abc'))).toThrow()
    expect(() => publicClientConfig(env(URL_, jwt('service_role')))).toThrow()
    expect(publicClientConfig(env(URL_, jwt('anon'))).key).toBe(jwt('anon'))
    expect(isPublishableKey('anything')).toBe(false)
  })
})
