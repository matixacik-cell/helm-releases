/** Log in with Claude against the fake Claude Code, on a scratch HOME (no network, no account, no browser). */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SubscriptionProgress } from '@shared/subscriptions'
import { findClaude, realFs } from '../platform'
import { claudeRelease } from './install'
import { SubscriptionService } from './service'

const FAKE = resolve(__dirname, '../../../scripts/lib/fake-claude.mjs')
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'helm-claude-login-')) })
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

function service(how: 'browser' | 'code' | 'fail', env: Record<string, string> = { HELM_CLAUDE_PATH: FAKE }, fetchImpl?: typeof fetch) {
  writeFileSync(join(dir, 'fake-claude-login'), how)
  const progress: SubscriptionProgress[] = []
  const s = new SubscriptionService({
    userData: join(dir, 'userData'),
    nodeRunner: process.execPath,
    env: { HOME: dir, TMPDIR: dir, PATH: '/usr/bin:/bin', ...env },
    progress: (p) => progress.push(p),
    fetchImpl: fetchImpl ?? (async () => { throw new Error('no network in tests') })
  })
  return { s, progress, waiting: () => vi.waitFor(() => expect(progress.at(-1)?.code).toBe(true), 8000) }
}
const login = () => JSON.parse(readFileSync(join(dir, '.claude', 'fake-login.json'), 'utf8')) as { args: string[]; code: string | null }

it('one press: the official login, its page as a link, connected by itself, and it is in the account list', async () => {
  const { s, progress } = service('browser')
  expect(await s.connect('claude')).toMatchObject({ connected: true, account: 'amy@example.com', plan: 'max' })
  expect(login()).toEqual({ args: ['auth', 'login', '--claudeai'], code: null })
  expect(progress.map((p) => p.step)).toEqual(expect.arrayContaining(['signin', 'done']))
  expect(progress.find((p) => p.url)?.url).toMatch(/^https:\/\/claude\.ai\/oauth\/authorize\?/)
  expect(progress.at(-1)).toEqual({ id: 'claude', step: 'done', text: 'Connected as amy@example.com' })
  expect(s.pool.accounts('claude')).toMatchObject([{ email: 'amy@example.com', connected: true, enabled: true }])
  // Signed in already: nothing opens again.
  progress.length = 0
  expect(await s.connect('claude')).toMatchObject({ connected: true })
  expect(progress.map((p) => p.step)).toEqual(['done'])
})

it('a code from the page: half of one is turned down in plain words, the whole one logs in and is kept nowhere', async () => {
  const { s, progress, waiting } = service('code')
  const done = s.connect('claude')
  await waiting()
  expect(s.loginCode('two words')).toBe(false)
  expect(progress.at(-1)!.text).toMatch(/not the whole code/)
  expect(s.loginCode('onlyhalf')).toBe(true)
  await vi.waitFor(() => expect(progress.at(-1)!.text).toMatch(/also the # in the middle/), 8000)
  expect(s.loginCode(' first-half#second-half ')).toBe(true)
  expect(await done).toMatchObject({ connected: true })
  expect(login().code).toBe('first-half#second-half')
  expect(JSON.stringify(progress)).not.toMatch(/second-half|onlyhalf/)
  const saved = join(dir, 'userData', 'subscription-accounts.json')
  if (existsSync(saved)) expect(readFileSync(saved, 'utf8')).not.toContain('second-half')
  expect(s.loginCode('late#code')).toBe(false)
})

it('pressed again while it waits it is the same login; Cancel ends it and the next press starts fresh', async () => {
  const { s, progress, waiting } = service('code')
  const first = s.connect('claude')
  await waiting()
  const second = s.connect('claude')
  expect(progress.at(-1)).toMatchObject({ step: 'signin', code: true, url: expect.stringContaining('claude.ai') })
  s.cancel('claude')
  await expect(first).rejects.toThrow('Stopped.')
  await expect(second).rejects.toThrow('Stopped.')
  writeFileSync(join(dir, 'fake-claude-login'), 'browser')
  expect(await s.connect('claude')).toMatchObject({ connected: true })
})

it('a login that fails is one plain line, without the program\'s own words', async () => {
  const { s, progress } = service('fail')
  await expect(s.connect('claude')).rejects.toThrow('Claude did not finish the login. Try again.')
  expect(progress.at(-1)).toMatchObject({ step: 'error', text: 'Claude did not finish the login. Try again.' })
})

it("no Claude Code: it comes from Anthropic's release server (sha256 checked) into Tinihero's folder, then logs in", async () => {
  const isFile = realFs.isFile
  vi.spyOn(realFs, 'isFile').mockImplementation((path) => path.startsWith(dir + '/') && isFile(path))
  const bytes = Buffer.from(`#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`)
  const base = 'https://fake.test/claude'
  const at = `${process.platform}-${process.arch}`
  let sha = 'f'.repeat(64)
  const { s, progress } = service('browser', { HELM_CLAUDE_MANIFEST_URL: base }, (async (u: string | URL) => {
    const url = String(u)
    if (url === `${base}/latest`) return new Response('2.1.358\n')
    if (url === `${base}/2.1.358/manifest.json`) return Response.json({ platforms: { [at]: { binary: 'claude', checksum: sha } } })
    if (url === `${base}/2.1.358/${at}/claude`) return new Response(bytes, { headers: { 'content-length': String(bytes.length) } })
    return new Response('nope', { status: 404 })
  }) as typeof fetch)
  const program = join(dir, 'userData', 'clis', 'claude', 'claude')
  expect(s.claude()).toBeNull()
  await expect(s.connect('claude')).rejects.toThrow("did not match Anthropic's checksum, so Tinihero did not use it. Try Log in with Claude again.")
  expect(existsSync(program)).toBe(false)
  sha = createHash('sha256').update(bytes).digest('hex')
  expect(await s.connect('claude')).toMatchObject({ connected: true })
  expect(progress.some((p) => p.step === 'install' && p.percent === 100)).toBe(true)
  expect(s.claude()).toEqual({ kind: 'exe', path: program })
})

it('no internet: one plain line, and nothing half-done stays behind', async () => {
  const isFile = realFs.isFile
  vi.spyOn(realFs, 'isFile').mockImplementation((path) => path.startsWith(dir + '/') && isFile(path))
  const { s } = service('browser', {}, async () => { throw new TypeError('fetch failed') })
  await expect(s.connect('claude')).rejects.toThrow('The download of Claude Code stopped. Check your internet and try again.')
  expect(s.claude()).toBeNull()
})

it('the release address takes only a version and a plain file name; Windows gets claude.exe', async () => {
  const get = (version: string, binary: string) => async (url: string) => (url.endsWith('/latest') ? new Response(version) : Response.json({ platforms: { 'win32-x64': { binary, checksum: 'A'.repeat(64) } } }))
  expect(await claudeRelease('https://x.test', 'win32-x64')(get('2.1.358', 'claude.exe'))).toEqual({ version: '2.1.358', url: 'https://x.test/2.1.358/win32-x64/claude.exe', hash: 'sha256', checksum: 'a'.repeat(64) })
  expect((await claudeRelease('https://x.test', 'win32-x64')(get('../../elsewhere', 'claude.exe'))).url).toBe('')
  expect((await claudeRelease('https://x.test', 'win32-x64')(get('2.1.358', '../evil.exe'))).url).toBe('')
})

it("the computer's own Claude Code wins over Tinihero's copy", () => {
  const own = join(dir, 'own')
  mkdirSync(own, { recursive: true })
  const fs = (paths: string[]) => ({ ...realFs, isFile: (p: string) => paths.includes(p), read: () => undefined })
  const env = { HOME: '/Users/you', PATH: '' }
  expect(findClaude(env, 'darwin', fs(['/own/claude']), '/own')?.path).toBe('/own/claude')
  expect(findClaude(env, 'darwin', fs(['/own/claude', '/Users/you/.local/bin/claude']), '/own')?.path).toBe('/Users/you/.local/bin/claude')
  expect(findClaude({ USERPROFILE: 'C:\\Users\\you' }, 'win32', fs(['C:\\own\\claude.exe']), 'C:\\own')?.path).toBe('C:\\own\\claude.exe')
})
