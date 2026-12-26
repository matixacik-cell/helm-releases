/** Gateway keys and connector logins at rest: encrypted, moved once from the older text files, refused while locked. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONNECTORS } from '@shared/connectors'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { ApiKeyStore, encryptedKeyStorage, macKeyStorage, type KeyStorage } from './api-key-store'
import { Brains } from './brains'
import { ConnectorService } from './connectors/service'
import { HelmConnectorStore, SECRETS_LOCKED, type SecretData } from './connectors/store'

const MARK = 'ZZ-TEST-marker'
const dirs: string[] = []
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-secrets-'))
  dirs.push(dir)
  return dir
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** Every file under the profile that shows a marker as text. */
function readable(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? readable(path) : readFileSync(path).includes(MARK) ? [name] : []
  })
}

const flip = (bytes: Buffer) => Buffer.from(bytes.map((b) => b ^ 0x55))
/** The two real storages (Mac: the wrapped file key, Windows: safeStorage) on stand-in encryption. */
function computer(platform: string) {
  const state = { locked: false, failWrites: false }
  const safe = {
    isEncryptionAvailable: () => !state.locked,
    encryptString: (text: string) => { if (state.failWrites) throw Error('disk'); return flip(Buffer.from(text)) },
    decryptString: (data: Buffer) => flip(data).toString()
  }
  const protector = {
    available: async () => !state.locked,
    wrap: async (key: Buffer) => { if (state.failWrites) throw Error('disk'); return flip(key) },
    unwrap: async (key: Buffer) => { if (state.locked) throw Error('locked'); return flip(key) }
  }
  const open = async <T extends object>(file: string): Promise<KeyStorage<T>> => {
    const old = encryptedKeyStorage<T>(file, safe)
    return platform === 'Mac' ? macKeyStorage(file, protector, old) : old
  }
  return { state, open }
}

describe.each(['Mac', 'Windows'])('saved secrets (%s)', (platform) => {
  const gate = (dir: string, pc: ReturnType<typeof computer>, env: Record<string, string> = {}) => {
    const file = join(dir, '.env')
    const brains = new Brains({ envFiles: () => [file], writeFile: file, settings: () => DEFAULT_SETTINGS, nodePath: '', env: { PATH: '', DEEPSEEK_GATE_URL: 'https://gate.test/v1', ...env } })
    return brains.installStore(async () => new ApiKeyStore(await pc.open(join(dir, 'api-keys.enc')))).then(() => brains)
  }
  /** What the start of the app takes from the file. */
  const fromFile = (dir: string) => ({ DEEPSEEK_GATE_TOKEN: /TOKEN=(\S+)/.exec(readFileSync(join(dir, '.env'), 'utf8'))?.[1] ?? '' })

  it('moves the gate key out of .env, keeps the other lines, and has it after a restart', async () => {
    const dir = scratch()
    const pc = computer(platform)
    writeFileSync(join(dir, '.env'), `DEEPSEEK_GATE_URL=https://gate.test/v1\nDEEPSEEK_GATE_TOKEN=${MARK}\n`)
    expect((await gate(dir, pc, fromFile(dir))).gate().key).toBe(MARK)
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('DEEPSEEK_GATE_URL=https://gate.test/v1\n')
    expect(readable(dir)).toEqual([])
    const again = await gate(dir, pc)
    expect(again.gate().key).toBe(MARK)
    await again.setGateKey(`${MARK}-2`)
    expect(readable(dir)).toEqual([])
    expect((await gate(dir, pc)).gate().key).toBe(`${MARK}-2`)
    await again.setGateKey('')
    expect((await gate(dir, pc)).gate()).toMatchObject({ saved: false })
  })

  it.each(['locked', 'failWrites'] as const)('keeps the old gate key working and unchanged when the store is not usable (%s), and refuses a new one', async (why) => {
    const dir = scratch()
    const pc = computer(platform)
    const text = `DEEPSEEK_GATE_TOKEN=${MARK}\n`
    writeFileSync(join(dir, '.env'), text)
    pc.state[why] = true
    const brains = await gate(dir, pc, fromFile(dir))
    expect(brains.gate().key).toBe(MARK)
    await expect(brains.setGateKey('ZZ-TEST-new')).rejects.toThrow('not saved')
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(text)
    pc.state[why] = false
    expect((await gate(dir, pc, fromFile(dir))).gate().key).toBe(MARK)
    expect(readable(dir)).toEqual([])
  })

  const oauth = { clientId: 'c', accessToken: `${MARK}-at`, refreshToken: `${MARK}-rt`, tokenEndpoint: 'https://n.dev/t', resource: 'https://n.dev/mcp', issuer: 'https://n.dev' }
  const connectors = async (dir: string, pc: ReturnType<typeof computer>) => {
    const home = join(dir, 'connectors')
    const store = new HelmConnectorStore(home, { open: () => pc.open<SecretData>(join(home, 'secrets.enc')) })
    await store.open()
    const svc = new ConnectorService({ home: () => dir, env: () => ({}), settings: () => DEFAULT_CONNECTORS, runDir: join(dir, 'run'), store, programs: () => ({ npx: true, uvx: true, docker: true }) })
    return { store, svc, old: join(home, process.platform === 'win32' ? 'secrets.bin' : 'secrets.json') }
  }

  it('moves connector logins and keys into the encrypted file once, and never writes text again', async () => {
    const dir = scratch()
    const pc = computer(platform)
    const { old } = await connectors(dir, pc)
    mkdirSync(join(dir, 'connectors'), { recursive: true })
    writeFileSync(old, JSON.stringify({ notes: { oauth }, search: { env: { KEY: MARK } } }))
    const first = await connectors(dir, pc)
    expect(first.store.secrets('notes').oauth).toEqual(oauth)
    expect(existsSync(old)).toBe(false)
    expect(readable(dir)).toEqual([])
    expect(await first.svc.install({ id: 'firecrawl', keys: { FIRECRAWL_API_KEY: `${MARK}-fc` } })).toMatchObject({ ok: true })
    expect((await first.svc.addCustom([{ name: 'mine', command: 'node', env: { TOKEN: `${MARK}-own` } }])).added).toEqual(['mine'])
    expect(readable(dir)).toEqual([])
    const { store } = await connectors(dir, pc)
    expect(store.secrets('notes').oauth).toEqual(oauth)
    expect(store.secrets('search').env).toEqual({ KEY: MARK })
    expect(store.secrets('firecrawl').env).toEqual({ FIRECRAWL_API_KEY: `${MARK}-fc` })
    expect(store.secrets('mine').env).toEqual({ TOKEN: `${MARK}-own` })
    await store.removeServer('notes')
    expect((await connectors(dir, pc)).store.secrets('notes')).toEqual({})
  })

  it.each(['locked', 'failWrites'] as const)('keeps old connector logins working when the store is not usable (%s), and saves nothing new', async (why) => {
    const dir = scratch()
    const pc = computer(platform)
    const { old } = await connectors(dir, pc)
    mkdirSync(join(dir, 'connectors'), { recursive: true })
    const text = JSON.stringify({ notes: { oauth } })
    writeFileSync(old, text)
    pc.state[why] = true
    const { store, svc } = await connectors(dir, pc)
    expect(store.secrets('notes').oauth).toEqual(oauth)
    expect(await svc.install({ id: 'firecrawl', keys: { FIRECRAWL_API_KEY: 'ZZ-TEST-new' } })).toEqual({ ok: false, reason: 'failed', detail: SECRETS_LOCKED })
    expect(await svc.addCustom([{ name: 'mine', command: 'node', env: { TOKEN: 'ZZ-TEST-new' } }])).toEqual({ added: [], problem: SECRETS_LOCKED })
    expect(store.servers()).toEqual([])
    // A renewed sign-in serves this run; its text is not written either.
    await store.updateSecrets('notes', { oauth: { ...oauth, accessToken: 'ZZ-TEST-renewed' } }, true)
    expect(store.secrets('notes').oauth?.accessToken).toBe('ZZ-TEST-renewed')
    expect(readFileSync(old, 'utf8')).toBe(text)
    // Without anything private a connector can still be added.
    expect((await svc.addCustom([{ name: 'plain', command: 'node' }])).added).toEqual(['plain'])
    pc.state[why] = false
    expect((await connectors(dir, pc)).store.secrets('notes').oauth).toEqual(oauth)
    expect(readable(dir)).toEqual([])
  })
})
