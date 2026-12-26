// One paste field per maker: the app finds out by itself what a key is and where its account lives. Every maker is one
// real server on this computer that hears which address was meant. All keys are made up.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_KEY_PROVIDERS, LEAD_MAKERS, type ApiKeyProvider } from '@shared/api-key-providers'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { checkMakerKey, keyBaseUrl } from './api-key-catalog'
import { ApiKeyStore, type KeyStorage } from './api-key-store'
import { Brains } from './brains'
import { discoveredProviders } from './engines/pi/discovered-models'
import { keyRelay } from './engines/pi/key-relay'

/** Each maker's official addresses, written out here on purpose: a new one in the code must be added by hand. */
const OFFICIAL = {
  deepseek: { intl: ['api.deepseek.com'], cn: [] },
  moonshotai: { intl: ['api.moonshot.ai', 'api.kimi.ai'], cn: ['api.moonshot.cn', 'api.kimi.com'] },
  minimax: { intl: ['api.minimax.io'], cn: ['api.minimax.cn'] },
  zai: { intl: ['api.z.ai'], cn: ['open.bigmodel.cn'] },
  qwen: {
    intl: ['dashscope-intl.aliyuncs.com', 'token-plan.ap-southeast-1.maas.aliyuncs.com'],
    cn: ['dashscope.aliyuncs.com', 'token-plan.cn-beijing.maas.aliyuncs.com']
  }
} satisfies Record<(typeof LEAD_MAKERS)[number], { intl: string[]; cn: string[] }>
type Maker = keyof typeof OFFICIAL
const API = 'sk-ZZTEST-api-4444'
const PLAN: Partial<Record<Maker, string>> = { moonshotai: 'sk-kimi-ZZTEST-1111', minimax: 'sk-cp-ZZTEST-2222', qwen: 'sk-sp-ZZTEST-3333' }
const MODEL: Record<Maker, string> = { deepseek: 'deepseek-flash', moonshotai: 'kimi-k3.1-pro', minimax: 'MiniMax-M4', zai: 'glm-5.4', qwen: 'qwen4-max' }
const TWO_SERVICES = ['moonshotai', 'minimax', 'zai', 'qwen'] as const
const WITH_PLAN = ['moonshotai', 'minimax', 'qwen'] as const

type Answer = 'yes' | 'no' | 'down' | 'silent' | 'elsewhere' | 'broken'
let answer: (host: string, key: string, path: string) => Answer
let asked: { host: string; path: string; key: string }[] = []
let server: Server
let base = ''
beforeAll(async () => {
  server = createServer((req, res) => {
    const host = req.url === '/another-maker' ? 'followed-a-redirect' : String(req.headers['x-asked-host'])
    const key = String(req.headers['x-api-key'] ?? req.headers.authorization ?? '').replace('Bearer ', '')
    const path = new URL(req.url!, 'http://x').pathname
    asked.push({ host, path, key })
    const what = answer(host, key, path)
    if (what === 'down') return void req.socket.destroy()
    if (what === 'silent') return
    if (what === 'elsewhere') return void res.writeHead(302, { location: `${base}/another-maker` }).end()
    if (what === 'broken') return void res.writeHead(500).end()
    if (path.endsWith('/remains_percent')) return void res.end(JSON.stringify({ base_resp: { status_code: what === 'yes' && key === PLAN.minimax ? 0 : 1016 } }))
    if (what === 'no') return void res.writeHead(401).end('{}')
    res.end(JSON.stringify({ data: Object.values(MODEL).concat('k3.1-pro').map((id) => ({ id })) }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.closeAllConnections(); server.close() })
beforeEach(() => { asked = [] })
const dirs: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const fetchImpl: typeof fetch = (input, init) => {
  const url = new URL(String(input))
  expect(url.protocol).toBe('https:')
  return fetch(base + url.pathname + url.search, { ...init, headers: { ...(init?.headers as Record<string, string>), 'x-asked-host': url.host } })
}
const paste = (maker: ApiKeyProvider, key: string) => checkMakerKey(maker, key, { fetchImpl, userAgent: 'Tinihero/9.9.9' })
const hosts = () => [...new Set(asked.map((a) => a.host))]
/** A key that only works at one region's own address for its kind. */
const livesIn = (maker: Maker, region: 'intl' | 'cn', key: string) => {
  const at = OFFICIAL[maker][region]
  const home = key === PLAN[maker] ? at.at(-1) : at[0]
  answer = (host, k) => (host === home && k === key ? 'yes' : 'no')
}

describe('one field takes every key of a maker', () => {
  const kinds = TWO_SERVICES.flatMap((maker) => [{ maker, kind: 'API key', key: API }, ...(PLAN[maker] ? [{ maker, kind: 'plan key', key: PLAN[maker] }] : [])])

  it.each(kinds)('$maker: an international $kind never leaves the international service', async ({ maker, kind, key }) => {
    livesIn(maker, 'intl', key)
    const result = await paste(maker, key)
    expect(result).toMatchObject({ ok: true, connection: { provider: kind === 'plan key' ? `${maker}-plan` : maker, tail: key.slice(-4) } })
    expect(result.ok && result.connection.region).toBeUndefined()
    for (const host of hosts()) expect(OFFICIAL[maker].intl).toContain(host)
  })

  it.each(kinds)('$maker: a mainland $kind is accepted after the international no, and remembers where', async ({ maker, kind, key }) => {
    livesIn(maker, 'cn', key)
    expect(await paste(maker, key)).toMatchObject({ ok: true, connection: { provider: kind === 'plan key' ? `${maker}-plan` : maker, region: 'cn' } })
    const abroad = OFFICIAL[maker].intl as string[]
    const regions = asked.map((a) => abroad.includes(a.host) ? 'intl' : 'cn')
    expect(regions).toEqual([...regions].sort().reverse())
    expect(new Set(regions).size).toBe(2)
    expect(asked.length).toBeLessThanOrEqual(4)
  })

  it.each(TWO_SERVICES)('%s: turned down everywhere is one plain line, with no word about regions', async (maker) => {
    answer = () => 'no'
    const name = { moonshotai: 'Kimi', minimax: 'MiniMax', zai: 'GLM', qwen: 'Qwen' }[maker]
    expect(await paste(maker, API)).toEqual({ ok: false, detail: `${name} turned that key down. Check it and paste it again.`, rejected: true })
    expect(hosts().sort()).toEqual([...OFFICIAL[maker].intl, ...OFFICIAL[maker].cn].sort())
    expect(asked.length).toBeLessThanOrEqual(4)
  })

  it('a maker with one service is asked once', async () => {
    answer = () => 'no'
    expect(await paste('deepseek', API)).toMatchObject({ ok: false, detail: 'That key was rejected by DeepSeek.' })
    expect(asked.map((a) => a.host)).toEqual(['api.deepseek.com'])
  })
})

describe('no answer is not a no', () => {
  it.each(TWO_SERVICES)('%s: an international service that cannot be reached ends the check there', async (maker) => {
    for (const key of [API, PLAN[maker]].filter((k) => k !== undefined)) {
      asked = []
      answer = () => 'down'
      const result = await paste(maker, key)
      expect(result).toMatchObject({ ok: false, detail: expect.stringMatching(/^Couldn’t reach .+\. Check your internet connection and try again\.$/) })
      expect(result.ok || result.rejected).toBeFalsy()
      for (const host of hosts()) expect(OFFICIAL[maker].intl).toContain(host)
    }
  })

  it('the same for a server that never answers, and for one that is broken', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController()
      setTimeout(() => c.abort(), 60)
      return c.signal
    })
    answer = () => 'silent'
    expect(await paste('zai', API)).toMatchObject({ ok: false, detail: expect.stringContaining('Couldn’t reach GLM') })
    answer = () => 'broken'
    expect(await paste('zai', API)).toMatchObject({ ok: false, detail: 'GLM (Z.ai) couldn’t list its models (500). Try again.' })
    expect(asked.map((a) => a.host)).toEqual(['api.z.ai', 'api.z.ai'])
  })

  it('a second kind of address that cannot be reached also stops before the mainland', async () => {
    answer = (host) => (host === 'api.kimi.ai' ? 'down' : 'no')
    expect(await paste('moonshotai', API)).toMatchObject({ ok: false, detail: expect.stringContaining('Couldn’t reach Kimi') })
    expect(hosts()).toEqual(['api.moonshot.ai', 'api.kimi.ai'])
  })
})

describe('a key only ever goes to the maker the person picked', () => {
  it('whatever the answers are, no other maker is asked', async () => {
    for (const maker of LEAD_MAKERS) for (const says of ['yes', 'no', 'down', 'broken', 'elsewhere'] as const) for (const key of [API, PLAN[maker as Maker] ?? API]) {
      asked = []
      answer = () => says
      await paste(maker, key)
      expect(asked.length).toBeGreaterThan(0)
      // A followed redirect would show up here as a host of its own.
      for (const { host } of asked) expect([...OFFICIAL[maker].intl, ...OFFICIAL[maker].cn], `${maker} ${says}`).toContain(host)
    }
  })

  it('a key that plainly belongs to another maker is sent nowhere, not even to ask what it is', async () => {
    answer = () => 'yes'
    for (const maker of LEAD_MAKERS) for (const key of ['sk-ant-ZZTEST-1', 'sk-or-ZZTEST-1', ...Object.values(PLAN)]) {
      if (key === PLAN[maker as Maker]) continue
      expect(await paste(maker, key)).toMatchObject({ ok: false, detail: expect.stringMatching(/^That looks like a .+ key\.$/) })
    }
    expect(asked).toEqual([])
  })

  it('every address the app can send a key to is on the list above, and no other maker has a mainland one', () => {
    for (const maker of LEAD_MAKERS) for (const id of [maker, ...(WITH_PLAN.some((m) => m === maker) ? [`${maker}-plan` as 'qwen-plan'] : [])]) {
      expect(OFFICIAL[maker].intl).toContain(new URL(keyBaseUrl(id)).host)
      expect(OFFICIAL[maker].cn.length ? OFFICIAL[maker].cn : OFFICIAL[maker].intl).toContain(new URL(keyBaseUrl(id, 'cn')).host)
    }
    for (const { id } of API_KEY_PROVIDERS) if (!(id in OFFICIAL)) expect(keyBaseUrl(id, 'cn')).toBe(keyBaseUrl(id))
  })
})

describe('the region that worked stays with the key', () => {
  const open = async (storage: KeyStorage) => {
    const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-one-key-'))
    dirs.push(dir)
    const brains = new Brains({ envFiles: () => [join(dir, '.env')], writeFile: join(dir, '.env'), settings: () => DEFAULT_SETTINGS, nodePath: '', env: { HOME: dir, PATH: '' }, fetchImpl })
    await brains.installStore(async () => new ApiKeyStore(storage))
    return brains
  }

  it('a pasted mainland GLM key is saved with it, and its chats go there', async () => {
    let data: ReturnType<KeyStorage['read']> = {}
    const storage: KeyStorage = { available: () => true, read: () => data, write: (next) => { data = next } }
    livesIn('zai', 'cn', API)
    expect(await (await open(storage)).connectApiKey('zai', API)).toMatchObject({ ok: true, connection: { provider: 'zai', region: 'cn' } })
    const saved = (await open(storage)).apiKeyConnections().find((c) => c.provider === 'zai')!
    expect(saved.region).toBe('cn')
    expect(discoveredProviders([saved])).toHaveProperty('zai')
    asked = []
    const relay = await keyRelay({ provider: 'zai', model: 'glm-5.4', region: () => saved.region, credential: () => API, fetchImpl })
    await fetch(`${relay.baseUrl}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${relay.ticket}` }, body: JSON.stringify({ model: 'glm-5.4', messages: [] }) })
    relay.close()
    expect(asked).toEqual([{ host: 'open.bigmodel.cn', path: '/api/paas/v4/chat/completions', key: API }])
  })

  it('a connection saved earlier with a region is checked where it was saved, with no new paste', async () => {
    const connection = { provider: 'moonshotai-plan' as const, region: 'cn' as const, tail: '1111', models: [{ id: 'k3.1-pro', label: 'Kimi K3.1 Pro', hint: '' }] }
    const brains = await open({ available: () => true, read: () => ({ 'moonshotai-plan': { key: PLAN.moonshotai!, connection } }), write: vi.fn() })
    livesIn('moonshotai', 'cn', PLAN.moonshotai!)
    expect(brains.apiKeyConnections()).toEqual([connection])
    expect((await brains.test('moonshotai-plan')).ok).toBe(true)
    expect(hosts()).toEqual(['api.kimi.com'])
  })
})
