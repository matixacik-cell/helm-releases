/** Keys already on this computer: made-up environments, a made-up shell profile and a fake maker only. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { ApiKeyStore } from './api-key-store'
import { Brains } from './brains'
import { findKeys, readShellKeys } from './found-keys'

const KEY = 'ZZ-TEST-found-key-1234'
const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup(env: Record<string, string>, good = KEY) {
  const data: Record<string, unknown> = {}
  const store = new ApiKeyStore({ available: () => true, read: () => ({ ...data }), write: (next) => { Object.assign(data, next) } })
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const sent = (init?.headers as Record<string, string>).authorization
    return sent === `Bearer ${good}` ? Response.json({ data: [{ id: 'deepseek-flash' }] }) : new Response('no', { status: 401 })
  })
  const brains = new Brains({ envFiles: () => [], writeFile: '', nodePath: '', settings: () => DEFAULT_SETTINGS, env: { PATH: '', ...env }, apiKeyStore: store, fetchImpl })
  return { brains, fetchImpl }
}

describe('keys already on this computer', () => {
  it('reads only the seven makers the menu lists, and the shell wins over the app', async () => {
    const env = { DEEPSEEK_API_KEY: 'ZZ-TEST-app', MOONSHOT_API_KEY: ' ZZ-TEST-kimi ', MINIMAX_API_KEY: '  ', GROQ_API_KEY: 'ZZ-TEST-other', ANTHROPIC_AUTH_TOKEN: 'ZZ-TEST-token' }
    const found = await findKeys(env, '/ZZ-TEST/shell', async () => ({ DEEPSEEK_API_KEY: 'ZZ-TEST-shell' }))
    expect(Object.fromEntries(found)).toEqual({
      deepseek: { key: 'ZZ-TEST-shell', source: 'DEEPSEEK_API_KEY' }, moonshotai: { key: 'ZZ-TEST-kimi', source: 'MOONSHOT_API_KEY' }
    })
    expect((await findKeys({}, null)).size).toBe(0)
  })

  it('tells who and where, never the value; nothing is checked or saved before the click', async () => {
    const { brains, fetchImpl } = setup({ DEEPSEEK_API_KEY: KEY })
    const found = await brains.foundApiKeys()
    expect(found).toEqual([{ provider: 'deepseek', source: 'DEEPSEEK_API_KEY' }])
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(brains.key('deepseek')).toBeUndefined()
    expect((await brains.setup()).keys).toEqual([])
  })

  it('Use it checks the key at that maker only, saves it, and it is not offered again', async () => {
    const { brains, fetchImpl } = setup({ DEEPSEEK_API_KEY: KEY })
    const logs: unknown[] = []
    for (const name of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, name).mockImplementation((...line) => { logs.push(line) })
    const result = await brains.connectFoundApiKey('deepseek')
    expect(result).toMatchObject({ ok: true, connection: { provider: 'deepseek', tail: '1234' } })
    expect(JSON.stringify([result, logs])).not.toContain(KEY)
    expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual(['https://api.deepseek.com/models'])
    expect(brains.key('deepseek')).toBe(KEY)
    expect(await brains.foundApiKeys()).toEqual([])
  })

  it('a bad found key says why and saves nothing; a maker with none found is refused', async () => {
    const { brains } = setup({ DEEPSEEK_API_KEY: 'ZZ-TEST-expired' })
    expect(await brains.connectFoundApiKey('deepseek')).toEqual({ ok: false, detail: 'That key was rejected by DeepSeek.' })
    expect(brains.key('deepseek')).toBeUndefined()
    expect((await brains.connectFoundApiKey('zai')).ok).toBe(false)
  })

  it.skipIf(process.platform !== 'darwin')('asks a real shell for what its start file exports, past anything it prints', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ZZ-TEST-shell-'))
    dirs.push(home)
    writeFileSync(join(home, '.zshrc'), `echo welcome\nexport DEEPSEEK_API_KEY='${KEY}'\nexport GROQ_API_KEY=ZZ-TEST-other\nZAI_API_KEY=ZZ-TEST-not-exported\n`)
    expect(await readShellKeys('/bin/zsh', { HOME: home })).toEqual({ DEEPSEEK_API_KEY: KEY })
    writeFileSync(join(home, '.zshrc'), 'sleep 30\n')
    const start = Date.now()
    expect(await readShellKeys('/bin/zsh', { HOME: home }, 400)).toEqual({})
    expect(Date.now() - start).toBeLessThan(5000)
    expect(await readShellKeys('/ZZ-TEST/no-shell', { HOME: home })).toEqual({})
  })
})
