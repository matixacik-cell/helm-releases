// Monthly plans of Kimi, MiniMax and Qwen beside their API keys: told apart by the makers' own answers, kept side by
// side, and never used where nobody is in the chat. Every key is made up and every maker is a stand-in.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAKER_PLANS, detectApiKeyProvider } from '@shared/api-key-providers'
import { dotModelProblem } from '@shared/dot-model'
import { connectedRow, onApiKey, pickerTabs } from '@shared/model-picker'
import { applyBrainSetup } from '@shared/models'
import { billsKey, needsOwnPick, usageKeys, usageKind, type BrainSetup } from '@shared/providers'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { checkMakerKey } from './api-key-catalog'
import { Brains } from './brains'
import { createPiEngine } from './engines/pi'
import { ApiKeyStore, type KeyStorage } from './api-key-store'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'ZZ-TEST-plan-')); dirs.push(d); return d }

const PLAN = { moonshotai: 'sk-kimi-ZZTEST-1111', minimax: 'sk-cp-ZZTEST-2222', qwen: 'sk-sp-ZZTEST-3333' }
const API = 'sk-ZZTEST-api-4444'
const HOSTS = {
  moonshotai: { plan: 'api.kimi.ai', api: 'api.moonshot.ai', planCn: 'api.kimi.com', apiCn: 'api.moonshot.cn' },
  minimax: { plan: 'api.minimax.io', api: 'api.minimax.io', planCn: 'api.minimax.cn', apiCn: 'api.minimax.cn' },
  qwen: {
    plan: 'token-plan.ap-southeast-1.maas.aliyuncs.com', api: 'dashscope-intl.aliyuncs.com',
    planCn: 'token-plan.cn-beijing.maas.aliyuncs.com', apiCn: 'dashscope.aliyuncs.com'
  }
}
const MODELS = { moonshotai: ['k3.1-pro', 'k3.2-flash', 'kimi-k3.1-pro'], minimax: ['MiniMax-M4', 'MiniMax-M4-Highspeed'], qwen: ['qwen4-max', 'glm-5.4'] }
type Maker = keyof typeof HOSTS
const MAKERS = Object.keys(HOSTS) as Maker[]

/** A maker that takes a plan key only at its plan and an API key only at its API, in one region. */
function maker(id: Maker, cn = false) {
  const h = HOSTS[id]
  const plan = cn ? h.planCn : h.plan
  const api = cn ? h.apiCn : h.api
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    const key = headers.get('x-api-key') ?? headers.get('authorization')?.replace('Bearer ', '')
    if (url.pathname.endsWith('/remains_percent')) return Response.json({ base_resp: { status_code: key === PLAN[id] && url.host === plan ? 0 : 1016 } })
    const good = key === PLAN[id] ? url.host === plan : key === API && url.host === api
    if (!good) return new Response('', { status: 401 })
    return Response.json({ data: MODELS[id].map((m) => ({ id: m, context_length: 262144 })) })
  })
}
const hosts = (f: ReturnType<typeof maker>) => [...new Set(f.mock.calls.map(([u]) => new URL(String(u)).host))]

describe('one field, two kinds of key', () => {
  it.each(MAKERS)('%s says itself whether a key is its plan or its API key, abroad and on the mainland', async (id) => {
    for (const region of ['intl', 'cn'] as const) {
      const fake = maker(id, region === 'cn')
      const o = { fetchImpl: fake, userAgent: 'Tinihero/9.9.9' }
      const plan = await checkMakerKey(id, PLAN[id], o)
      const api = await checkMakerKey(id, API, o)
      expect(plan).toMatchObject({ ok: true, connection: { provider: `${id}-plan`, tail: PLAN[id].slice(-4), ...(region === 'cn' ? { region } : {}) } })
      expect(api).toMatchObject({ ok: true, connection: { provider: id } })
      const h = HOSTS[id]
      const official = region === 'cn' ? Object.values(h) : [h.plan, h.api]
      for (const host of hosts(fake)) expect(official).toContain(host)
      for (const [, init] of fake.mock.calls) expect(init?.redirect).toBe('error')
    }
  })

  it('a plan lists only what it runs here, with how much this plan reads', async () => {
    const kimi = await checkMakerKey('moonshotai', PLAN.moonshotai, { fetchImpl: maker('moonshotai') })
    expect(kimi.ok && kimi.connection.models.slice(0, 2)).toMatchObject([{ id: 'k3.1-pro', label: 'Kimi K3.1 Pro', contextWindow: 262144 }, { id: 'k3.2-flash' }])
    const qwen = await checkMakerKey('qwen', PLAN.qwen, { fetchImpl: maker('qwen') })
    expect(qwen.ok && qwen.connection.models.map((m) => m.id)).toEqual(['qwen4-max'])
    const minimax = await checkMakerKey('minimax', PLAN.minimax, { fetchImpl: maker('minimax') })
    expect(minimax.ok && minimax.connection.models.map((m) => m.id)).toEqual(['MiniMax-M4'])
  })

  it('a key nobody takes is turned down without repeating it, and one for another maker is never sent', async () => {
    for (const id of MAKERS) {
      const result = await checkMakerKey(id, `${PLAN[id]}-wrong`, { fetchImpl: maker(id) })
      expect(result).toMatchObject({ ok: false, rejected: true })
      expect(JSON.stringify(result)).not.toContain(PLAN[id])
    }
    const fake = maker('qwen')
    expect(await checkMakerKey('qwen', PLAN.moonshotai, { fetchImpl: fake })).toEqual({ ok: false, detail: 'That looks like a Kimi (Moonshot) key.' })
    expect(fake).not.toHaveBeenCalled()
    for (const p of MAKER_PLANS) expect(detectApiKeyProvider(p.prefix + 'ZZ')).toBe(p.maker)
  })

  it('a busy or broken maker is not a wrong key', async () => {
    for (const status of [429, 500]) {
      const fake = vi.fn<typeof fetch>(async () => new Response('', { status }))
      const result = await checkMakerKey('moonshotai', PLAN.moonshotai, { fetchImpl: fake })
      expect(result.ok || result.rejected).toBeFalsy()
      expect(fake).toHaveBeenCalledTimes(1)
    }
  })
})

describe('a plan and an API key side by side', () => {
  const setup = (over: Partial<BrainSetup> = {}): BrainSetup => ({
    claude: { path: null, loggedIn: false, auth: 'login' }, gate: false, custom: null, pi: true, gitBash: true,
    keys: ['moonshotai', 'moonshotai-plan'], keyTails: { moonshotai: '4444', 'moonshotai-plan': '1111' },
    apiKeys: [
      { provider: 'moonshotai', tail: '4444', models: [{ id: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro', hint: '' }, { id: 'kimi-k3.2-flash', label: 'Kimi K3.2 Flash', hint: '' }] },
      { provider: 'moonshotai-plan', tail: '1111', models: [{ id: 'k3.1-pro', label: 'Kimi K3.1 Pro', hint: '' }, { id: 'k3.2-flash', label: 'Kimi K3.2 Flash', hint: '' }] }
    ],
    ...over
  })

  it('are saved apart, removed apart, and only their last four characters are ever told', async () => {
    let data: ReturnType<KeyStorage['read']> = {}
    const storage: KeyStorage = { available: () => true, read: () => data, write: (next) => { data = next } }
    const env = join(temp(), '.env')
    const open = async (fake: typeof fetch) => {
      const brains = new Brains({ envFiles: () => [env], writeFile: env, settings: () => DEFAULT_SETTINGS, nodePath: '', env: { HOME: temp(), PATH: '' }, fetchImpl: fake, userAgent: 'Tinihero/9.9.9' })
      await brains.installStore(async () => new ApiKeyStore(storage))
      return brains
    }
    const fake = maker('moonshotai')
    const brains = await open(fake)
    expect(await brains.connectApiKey('moonshotai', API)).toMatchObject({ ok: true, connection: { provider: 'moonshotai' } })
    expect(await brains.connectApiKey('moonshotai', PLAN.moonshotai)).toMatchObject({ ok: true, connection: { provider: 'moonshotai-plan' } })
    const cn = await open(maker('qwen', true))
    expect(await cn.connectApiKey('qwen', PLAN.qwen)).toMatchObject({ ok: true, connection: { provider: 'qwen-plan', region: 'cn' } })
    const all = await open(fake)
    expect([all.key('moonshotai'), all.key('moonshotai-plan'), all.key('qwen-plan')]).toEqual([API, PLAN.moonshotai, PLAN.qwen])
    expect(all.apiKeyConnections().map((c) => [c.provider, c.tail])).toEqual(expect.arrayContaining([['moonshotai', '4444'], ['moonshotai-plan', '1111'], ['qwen-plan', '3333']]))
    const told = JSON.stringify([all.apiKeyConnections(), all.keyTails()])
    for (const key of [API, ...Object.values(PLAN)]) expect(told).not.toContain(key)
    // Only a plan address hears this app's name; an API key goes out as before.
    for (const [url, init] of fake.mock.calls) expect(new Headers(init?.headers).get('user-agent')).toBe(String(url).includes('api.kimi.ai') ? 'Tinihero/9.9.9' : null)
    await all.removeApiKey('moonshotai-plan')
    expect([all.key('moonshotai'), all.key('moonshotai-plan')]).toEqual([API, undefined])
  })

  it('both are under the maker, the plan first and named, and each keeps its own model', () => {
    applyBrainSetup(setup())
    const tab = pickerTabs(setup(), ['deepseek']).find((t) => t.provider.id === 'moonshotai')!
    expect(tab.rows.map((r) => [r.model.id, r.via])).toEqual([
      ['moonshotai-plan/k3.1-pro', 'subscription'], ['moonshotai-plan/k3.2-flash', 'subscription'],
      ['moonshotai/kimi-k3.1-pro', 'api'], ['moonshotai/kimi-k3.2-flash', 'api']
    ])
    expect(pickerTabs(setup(), ['deepseek']).filter((t) => t.connected)).toHaveLength(1)
    // The model the user clicked before connecting is found on the plan by its name.
    const onlyPlan = setup({ keys: ['moonshotai-plan'], apiKeys: [setup().apiKeys![1]!] })
    applyBrainSetup(onlyPlan)
    const planTab = pickerTabs(onlyPlan, ['deepseek']).find((t) => t.provider.id === 'moonshotai')!
    expect(connectedRow(planTab, { ...tab.rows[2]!, connect: true })?.model.id).toBe('moonshotai-plan/k3.1-pro')
  })

  it('a plan bills no key, still needs the user\'s own pick, and never runs a Dot', () => {
    const model = 'moonshotai-plan/k3.2-flash'
    expect([billsKey(setup(), model), needsOwnPick(setup(), model)]).toEqual([false, true])
    expect(dotModelProblem(setup(), { brain: 'deepseek', model, keyModel: model })).toBe('Your Kimi plan is for chats only. Choose another model for this Hero.')
    expect(onApiKey(setup(), model)?.entry?.id).toBe('moonshotai/kimi-k3.2-flash')
    expect(onApiKey(setup({ keys: ['moonshotai-plan'], apiKeys: [setup().apiKeys![1]!] }), model)).toMatchObject({ entry: undefined })
    expect(onApiKey(setup(), 'moonshotai/kimi-k3.2-flash')).toBeUndefined()
    expect([usageKeys(setup()), usageKind(setup(), 'moonshotai'), usageKind(setup({ keys: ['moonshotai-plan'] }), 'moonshotai')]).toEqual([['moonshotai'], 'Subscription and API key', 'Subscription'])
  })
})

it('no plan outside a chat the user is in: Dots, helpers, Live, automations and background requests', async () => {
  const model = 'qwen-plan/qwen4-max'
  const engine = createPiEngine({
    agentDir: join(temp(), 'pi'), env: { HOME: temp(), PATH: '' },
    providers: { key: () => PLAN.qwen, custom: () => null, apiKeys: () => [{ provider: 'qwen-plan', tail: '3333', models: [{ id: 'qwen4-max', label: '', hint: '' }] }], launcher: () => null }
  })
  const base = { chatId: 'ZZ-TEST', model, projectDir: temp(), access: 'full' as const }
  const refused = 'Your Qwen plan is for chats only.'
  // An automation starts a chat with no pick of the user's.
  await expect(engine.startChat(base, vi.fn())).rejects.toThrow(refused)
  await expect(engine.startChat({ ...base, keyModel: model, dot: { id: 'ZZ' } }, vi.fn())).rejects.toThrow(`${refused} Choose another model for this Hero.`)
  await expect(engine.startChat({ ...base, keyModel: model, liveMode: 'fast' }, vi.fn())).rejects.toThrow(refused)
  await expect(engine.startChat({ ...base, keyModel: model, reader: { name: 'Repo Wiki: Overview' } }, vi.fn())).rejects.toThrow(refused)
  await expect(engine.oneShot!({ prompt: 'title', model, cwd: temp() })).rejects.toThrow(refused)
})
