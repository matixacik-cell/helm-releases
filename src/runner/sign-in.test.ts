import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { Brains } from '../main/brains'
import type { SubscriptionService } from '../main/subscriptions/service'
import { loginOf, signIn, storeKey } from './sign-in'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'hero-sign-in-'))
  dirs.push(d)
  return d
}

describe('accounts on the Heroes’ own computer', () => {
  it('keeps a key from stdin in a private file, one per maker', async () => {
    const d = tmp()
    await storeKey('deepseek', d, Readable.from(['sk-first', '-1234\n']))
    await storeKey('deepseek', d, Readable.from(['sk-second-1234']))
    expect(readFileSync(join(d, '.env'), 'utf8').trim()).toBe('DEEPSEEK_API_KEY=sk-second-1234')
    if (process.platform !== 'win32') expect(statSync(join(d, '.env')).mode & 0o777).toBe(0o600)
  })

  it('takes nothing that is not a key of a known maker', async () => {
    const d = tmp()
    await expect(storeKey('PATH', d, Readable.from(['x'.repeat(20)]))).rejects.toThrow('Unknown maker')
    for (const bad of ['', 'short', 'sk-abc\nPATH=/tmp', 'sk abc def', 'x'.repeat(5000)]) await expect(storeKey('deepseek', d, Readable.from([bad]))).rejects.toThrow('not a key')
  })

  it('starts only the makers’ own logins', async () => {
    const brains = { claudeLauncher: () => ({ kind: 'exe', path: '/usr/local/bin/claude' }) } as unknown as Brains
    const none = {} as SubscriptionService
    await expect(signIn('claude; id', brains, none, 'node')).rejects.toThrow('Unknown subscription')
    expect(await loginOf('claude', brains, none, 'node')).toMatchObject({ command: '/usr/local/bin/claude', args: ['auth', 'login', '--claudeai'] })
  })
})
