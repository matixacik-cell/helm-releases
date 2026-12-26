import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import type { AccountProvider } from '@shared/subscription-accounts'
import { createEngineRegistry } from '../engines'
import { SubscriptionService } from './service'

const fake = fileURLToPath(new URL('../../../scripts/lib/fake-subscription-rotation.mjs', import.meta.url))
const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup(provider: AccountProvider, autoSwitch = true) {
  const dir = mkdtempSync(join(tmpdir(), 'helm-rotation-'))
  dirs.push(dir)
  const home = join(dir, 'home')
  mkdirSync(home)
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  for (const [k, v] of Object.entries({ HOME: home, TMPDIR: dir, HELM_CODEX_PATH: fake, HELM_CLAUDE_PATH: fake, CODEX_HOME: join(home, '.codex') })) {
    vi.stubEnv(k, v)
  }
  vi.stubEnv('OPENAI_API_KEY', 'do-not-passthrough')
  vi.stubEnv('ANTHROPIC_API_KEY', 'do-not-passthrough')
  const service = new SubscriptionService({ userData: dir, nodeRunner: process.execPath, progress: () => undefined })
  service.pool.setAutoSwitch(autoSwitch)
  const reset = Math.floor(now / 1000) + 30
  for (const [id, email, limit] of [['one', 'one@example.test', true], ['two', 'two@example.test', false]] as const) {
    service.files.prepare(provider, id)
    writeFileSync(join(service.files.home(provider, id), 'fake-auth.json'), JSON.stringify({ email, limit, plan: 'pro', resetAt: reset }))
    service.pool.add(provider, id, { connected: true, email, plan: 'pro' })
  }
  const getEngine = createEngineRegistry({
    useFake: false, subscriptions: service,
    claudeRuntime: () => ({ launcher: { kind: 'node', path: fake }, nodePath: process.execPath }),
    cli: { codex: () => service.codexLaunch(), state: (id, fresh) => service.state(id, fresh) }
  })
  const sendLog = () => readFileSync(join(dir, 'rotation.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((x) => x.action === 'send')
  return { dir, reset, clock, service, getEngine, sendLog }
}

describe.each(['chatgpt', 'claude'] as const)('%s account rotation', (provider) => {
  it('resumes the same conversation once, preserves the interrupted request, and returns to a reset account', async () => {
    const { dir, service, reset, clock, getEngine, sendLog } = setup(provider)
    const events: EngineEvent[] = []
    const chat = await getEngine(provider === 'claude' ? 'claude' : 'cli').startChat({
      chatId: 'test', projectDir: dir, access: 'full', model: provider === 'claude' ? 'sonnet' : 'chatgpt/gpt-6.2-sol'
    }, (e) => events.push(e))
    try {
      await chat.send({ text: 'remember the blue atlas' })
      const session = chat.sessionId
      await chat.send({ text: 'rotate now' })
      const log = sendLog()
      expect(log.map((l) => l.email)).toEqual(['one@example.test', 'one@example.test', 'two@example.test'])
      expect(log.every((l) => l.session === session && !l.apiKey)).toBe(true)
      expect(log.filter((l) => l.text === 'rotate now')).toHaveLength(1)
      expect(events.filter((e) => e.type === 'error')).toEqual([])
      expect(events).toContainEqual({ type: 'subscription-switch', chatId: 'test', message: 'Switched to two@example.test (the other plan ran out)' })
      expect(events.some((e) => e.type === 'message-done' && e.text === 'Continued the blue atlas on two@example.test')).toBe(true)
      expect(events.filter((e) => e.type === 'turn-done')).toHaveLength(2)
      expect(service.pool.find('one')?.outUntil).toBe(reset * 1000)
      clock.mockReturnValue((reset + 1) * 1000)
      await chat.send({ text: 'after reset' })
      expect(sendLog().at(-1)).toMatchObject({ email: 'one@example.test', session, text: 'after reset' })
    } finally {
      await chat.dispose()
    }
  }, 20_000)
})

it('a Claude conversation that is gone when the account switches goes on in a fresh one, and says so', async () => {
  const { dir, getEngine, sendLog } = setup('claude')
  const events: EngineEvent[] = []
  const chat = await getEngine('claude').startChat({ chatId: 'test', projectDir: dir, access: 'full', model: 'sonnet' }, (e) => events.push(e))
  try {
    await chat.send({ text: 'remember the blue atlas' })
    const dead = chat.sessionId
    await chat.send({ text: 'rotate now and lose the file', subscriptionContext: '- User: remember the blue atlas' })
    const last = sendLog().at(-1)
    expect(last).toMatchObject({ email: 'two@example.test', resumed: false })
    expect(last.text).toMatch(/remember the blue atlas[^]*rotate now and lose the file$/)
    expect(chat.sessionId).not.toBe(dead)
    expect(events.filter((e) => e.type === 'error')).toEqual([])
    expect(events).toContainEqual(expect.objectContaining({ type: 'session', sessionId: chat.sessionId, replacesContext: true, reloaded: true }))
    expect(events.filter((e) => e.type === 'turn-done').map((e) => e.reason)).toEqual(['complete', 'complete'])
  } finally {
    await chat.dispose()
  }
}, 20_000)

it('returns a reconnected Claude profile to service when its fresh usage shows room', async () => {
  const { dir, service, reset, getEngine, sendLog } = setup('claude')
  const chat = await getEngine('claude').startChat({
    chatId: 'claude-reauth', projectDir: dir, model: 'sonnet', access: 'full'
  }, () => undefined)
  try {
    await chat.send({ text: 'remember the blue atlas' })
    await chat.send({ text: 'rotate now' })
    expect(service.pool.find('one')?.outUntil).toBe(reset * 1000)
    expect(service.pool.next('claude', 'sonnet')?.id).toBe('two')

    const auth = join(service.files.home('claude', 'one'), 'fake-auth.json')
    writeFileSync(auth, JSON.stringify({
      email: 'one@example.test', plan: 'pro', limit: true, fiveHour: 0, weekly: 100, resetAt: reset
    }))
    await service.accountView(true)
    expect(service.pool.next('claude', 'sonnet')?.id).toBe('two')

    // Signing in again can give the same Claude profile and email a fresh subscription.
    writeFileSync(auth, JSON.stringify({
      email: 'one@example.test', plan: 'max', limit: false, fiveHour: 0, weekly: 5, resetAt: reset
    }))
    const view = await service.accountView(true)
    const account = view.accounts.find((row) => row.id === 'one')
    expect(account).toMatchObject({ connected: true, plan: 'max', fiveHour: { used: 0 }, weekly: { used: 5 } })
    expect(account?.outUntil).toBeUndefined()
    expect(service.pool.next('claude', 'sonnet')?.id).toBe('one')
    await chat.send({ text: 'use my Max plan' })
    expect(sendLog().at(-1)).toMatchObject({ email: 'one@example.test', text: 'use my Max plan' })
  } finally {
    await chat.dispose()
  }
}, 20_000)

it('uses the Ultra label for the legacy Max 20x tier and honors the reported windows', async () => {
  const { service, reset } = setup('claude')
  const auth = join(service.files.home('claude', 'one'), 'fake-auth.json')
  const profile = { email: 'one@example.test', plan: 'max', planTier: 'max_20x', weekly: 93, resetAt: reset }
  writeFileSync(auth, JSON.stringify({ ...profile, fiveHour: 100 }))
  const temporary = (await service.accountView(true)).accounts.find((row) => row.id === 'one')
  expect(temporary).toMatchObject({ plan: 'Ultra', fiveHour: { used: 100 }, outUntil: reset * 1000 })

  writeFileSync(auth, JSON.stringify({ ...profile, fiveHour: null }))
  const verified = (await service.accountView(true)).accounts.find((row) => row.id === 'one')
  expect(verified).toMatchObject({ plan: 'Ultra', weekly: { used: 93 } })
  expect(verified?.fiveHour).toBeUndefined()
  expect(service.pool.next('claude', 'sonnet')?.id).toBe('one')
}, 20_000)

it('stays on the first enabled account with switching off and reports the reset', async () => {
  const { dir, getEngine, sendLog, service, reset, clock } = setup('chatgpt', false)
  const events: EngineEvent[] = []
  const opts = { chatId: 'test', projectDir: dir, model: 'chatgpt/gpt-6.2-sol', access: 'full' } as const
  const chat = await getEngine('cli').startChat(opts, (e) => events.push(e))
  try {
    await chat.send({ text: 'remember the blue atlas' })
    const confirmed = events.findLast(e => e.type === 'turn-mark')!
    await chat.send({ text: 'rotate now' })
    expect(sendLog()).toHaveLength(2)
    expect(events).toContainEqual(expect.objectContaining({ type: 'error', message: expect.stringMatching(/The first ChatGPT plan is out.*next reset/) }))
    expect(events).not.toContainEqual(expect.objectContaining({ type: 'subscription-switch' }))
    const sessionId = chat.sessionId
    expect(service.files.codexContinuation('test')).toMatchObject({
      session: sessionId, account: 'one', requestSaved: true, lastConfirmedTurn: confirmed.mark.after
    })
    await chat.dispose()
    clock.mockReturnValue((reset + 1) * 1000)
    const reopened = await getEngine('cli').startChat({ ...opts, resumeSessionId: sessionId }, e => events.push(e))
    try {
      await reopened.send({ text: 'please continue' })
      expect(sendLog().at(-1)).toMatchObject({
        session: sessionId, email: 'one@example.test', text: expect.stringMatching(/native conversation has the unfinished request[\s\S]*please continue$/)
      })
      expect(service.files.codexContinuation('test')).toBeUndefined()
    } finally { await reopened.dispose() }
  } finally {
    await chat.dispose()
    await getEngine.dispose()
  }
}, 20_000)

it('routes a plan-only model to its account and preserves the order after reload', async () => {
  const { dir, service, getEngine, sendLog } = setup('chatgpt')
  const email = 'two@example.test'
  writeFileSync(join(service.files.home('chatgpt', 'two'), 'fake-auth.json'), JSON.stringify({ email, plan: 'pro', models: ['gpt-exclusive'] }))
  const chat = await getEngine('cli').startChat({ chatId: 'exclusive', projectDir: dir, model: 'chatgpt/gpt-exclusive', access: 'full' }, () => undefined)
  try {
    await chat.send({ text: 'use this model' })
    expect(sendLog().map((l) => l.email)).toEqual([email])
    service.pool.move('two', 'one')
    const reopened = new SubscriptionService({ userData: dir, nodeRunner: process.execPath, progress: () => undefined })
    expect(reopened.pool.accounts('chatgpt').map((a) => a.id)).toEqual(['two', 'one'])
  } finally {
    await chat.dispose()
  }
}, 20_000)
