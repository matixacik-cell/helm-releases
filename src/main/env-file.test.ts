import { describe, expect, it } from 'vitest'
import { envFileCandidates, loadHelmEnv, parseEnvFile } from './env-file'

describe('parseEnvFile', () => {
  it('reads plain, quoted, exported and commented lines', () => {
    const parsed = parseEnvFile(
      ['# comment', '', 'A=1', 'export B="two words"', "C='x # y'", 'D=plain # trailing', 'bad line', 'E='].join('\n')
    )
    expect(parsed).toEqual({ A: '1', B: 'two words', C: 'x # y', D: 'plain', E: '' })
  })
})

describe('envFileCandidates', () => {
  it('dev: explicit, userData, then the repo root', () => {
    expect(envFileCandidates({ explicit: '/x/.env', userData: '/u', appPath: '/repo', packaged: false })).toEqual([
      '/x/.env',
      '/u/.env',
      '/repo/.env'
    ])
  })
  it('packaged: never the app bundle', () => {
    expect(envFileCandidates({ userData: '/u', appPath: '/Helm.app/Contents/Resources/app.asar', packaged: true })).toEqual(['/u/.env'])
  })
})

describe('loadHelmEnv', () => {
  const files: Record<string, string> = {
    '/a': 'DEEPSEEK_GATE_TOKEN=from-a\nOTHER=nope',
    '/b': 'DEEPSEEK_GATE_TOKEN=from-b\nDEEPSEEK_GATE_URL=http://gate/v1'
  }
  const read = (p: string) => files[p]

  it('takes only Tinihero keys, first file wins, missing files are skipped', () => {
    const env: Record<string, string | undefined> = {}
    const r = loadHelmEnv(['/missing', '/a', '/b'], env, read)
    expect(env).toEqual({ DEEPSEEK_GATE_TOKEN: 'from-a', DEEPSEEK_GATE_URL: 'http://gate/v1' })
    expect(r.files).toEqual(['/a', '/b'])
    expect(r.keys).toEqual(['DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL'])
  })

  it('never overrides a value already in the environment', () => {
    const env: Record<string, string | undefined> = { DEEPSEEK_GATE_TOKEN: 'shell' }
    loadHelmEnv(['/a'], env, read)
    expect(env.DEEPSEEK_GATE_TOKEN).toBe('shell')
  })

  it('reports key names, never values', () => {
    const r = loadHelmEnv(['/a'], {}, read)
    expect(JSON.stringify(r)).not.toContain('from-a')
  })
})

describe('setEnvKey (Settings > Subscriptions writes the DeepSeek key)', async () => {
  const { mkdtempSync, readFileSync, statSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { setEnvKey } = await import('./env-file')

  it('adds, replaces and removes one key, keeps the rest, owner-only file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'helm-env-')), 'sub', '.env')
    setEnvKey(file, 'DEEPSEEK_GATE_TOKEN', 'abc123')
    expect(readFileSync(file, 'utf8')).toBe('DEEPSEEK_GATE_TOKEN=abc123\n')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    writeFileSync(file, '# mine\nOTHER=1\nexport DEEPSEEK_GATE_TOKEN=old\nDEEPSEEK_GATE_URL=http://x/v1\n')
    setEnvKey(file, 'DEEPSEEK_GATE_TOKEN', ' new value\n')
    expect(readFileSync(file, 'utf8')).toBe('# mine\nOTHER=1\nDEEPSEEK_GATE_URL=http://x/v1\nDEEPSEEK_GATE_TOKEN="new value"\n')
    expect(parseEnvFile(readFileSync(file, 'utf8')).DEEPSEEK_GATE_TOKEN).toBe('new value')
    setEnvKey(file, 'DEEPSEEK_GATE_URL', '')
    expect(readFileSync(file, 'utf8')).toBe('# mine\nOTHER=1\nDEEPSEEK_GATE_TOKEN="new value"\n')
  })
})
