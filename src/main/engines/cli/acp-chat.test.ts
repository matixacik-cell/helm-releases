/**
 * Google AI (Antigravity CLI) and Copilot chats against FakeAgy / FakeCopilot
 * (scripts/lib/fake-acp.mjs): the real ACP path, a scratch HOME, no network, no account.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { RpcChild, RpcError } from '../../subscriptions/jsonrpc'
import { ACP_DEFS } from '../../subscriptions/acp'
import { AcpChat } from './acp-chat'
import { CliEngine } from '.'

const LIB = resolve(__dirname, '../../../../scripts/lib')
let dir: string
let logFile: string

const FAKE = { gemini: 'fake-agy.mjs', copilot: 'fake-copilot.mjs', kimi: 'fake-kimi.mjs' } as const
const launch = (vendor: keyof typeof FAKE, modes = '') => () => ({
  def: ACP_DEFS[vendor],
  program: { launcher: { kind: 'node' as const, path: join(LIB, FAKE[vendor]) }, helmOwned: false },
  env: { HOME: dir, PATH: process.env.PATH ?? '', HELM_FAKE_ACP_LOG: logFile, HELM_FAKE_ACP_MODES: modes },
  nodeRunner: process.execPath
})

function signIn(vendor: keyof typeof FAKE) {
  const d = vendor === 'gemini' ? join(dir, '.gemini', 'antigravity-cli') : join(dir, vendor === 'kimi' ? '.kimi-code' : '.copilot')
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'fake-auth.json'), '{}')
}

function chat(vendor: 'gemini' | 'copilot', extra: Partial<ConstructorParameters<typeof AcpChat>[0]> = {}, modes = '') {
  const events: EngineEvent[] = []
  const model = vendor === 'gemini' ? 'gemini/gemini-4-carbon' : 'copilot/gpt-6-astra'
  const c = new AcpChat({ chatId: 'c1', projectDir: dir, access: 'full', model, ...extra }, (e) => events.push(e), launch(vendor, modes))
  return { c, events }
}

const calls = () =>
  readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown>; permissionAnswer?: unknown })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-acp-'))
  logFile = join(dir, 'calls.jsonl')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe.each(['gemini', 'copilot'] as const)('AcpChat on Fake %s', (vendor) => {
  beforeEach(() => signIn(vendor))

  it('a turn streams the answer; Tinihero notes ride along once; the model is set', async () => {
    const { c, events } = chat(vendor)
    await c.send({ text: 'hi there' })
    await c.send({ text: 'again' })
    await c.dispose()
    expect(events[0]).toMatchObject({ type: 'session' })
    const done = events.filter((e) => e.type === 'message-done').map((e) => (e as { text: string }).text)
    expect(done).toEqual([`Hello from ${vendor === 'gemini' ? 'Gemini' : 'Copilot'}. You said: hi there`, `Hello from ${vendor === 'gemini' ? 'Gemini' : 'Copilot'}. You said: again`])
    expect(events.filter((e) => e.type === 'turn-done')).toHaveLength(2)
    const prompts = calls().filter((x) => x.method === 'session/prompt').map((x) => JSON.stringify(x.params))
    expect(prompts[0]).toContain('<helm-instructions>')
    expect(prompts[1]).not.toContain('<helm-instructions>')
    // Antigravity picks the model through its "Model" config option; Copilot through set_model.
    if (vendor === 'gemini') {
      expect(calls().find((x) => x.method === 'session/set_config_option' && x.params?.configId === 'model')?.params).toMatchObject({ value: 'gemini-4-carbon' })
      expect(calls().some((x) => x.method === 'session/set_model')).toBe(false)
    } else expect(calls().find((x) => x.method === 'session/set_model')?.params).toMatchObject({ modelId: 'gpt-6-astra' })
  })

  it('steps, a file edit and the plan reach the timeline', async () => {
    const { c, events } = chat(vendor)
    await c.send({ text: 'use a tool' })
    await c.dispose()
    expect(events.filter((e) => e.type === 'tool-start').map((e) => (e as { title: string }).title)).toEqual([expect.any(String), 'Edited notes.md'])
    expect(events.filter((e) => e.type === 'tool-end').every((e) => (e as { ok: boolean }).ok)).toBe(true)
    expect(events.some((e) => e.type === 'todos')).toBe(true)
    expect(events.some((e) => e.type === 'usage')).toBe(true)
  })

  it('Bypass permissions answers the permission request itself', async () => {
    const { c, events } = chat(vendor)
    await c.send({ text: 'ask before installing' })
    await c.dispose()
    expect(events.some((e) => e.type === 'approval-request')).toBe(false)
    expect(calls().find((x) => x.permissionAnswer)?.permissionAnswer).toEqual({ outcome: { outcome: 'selected', optionId: 'proceed_once' } })
  })

  it('Ask for approval shows the card; Deny rejects', async () => {
    const { c, events } = chat(vendor, { access: 'ask' })
    const sent = c.send({ text: 'ask before installing' })
    for (let i = 0; i < 150 && !events.some((e) => e.type === 'approval-request'); i++) await new Promise((r) => setTimeout(r, 20))
    const req = events.find((e) => e.type === 'approval-request') as Extract<EngineEvent, { type: 'approval-request' }>
    expect(req).toMatchObject({ kind: 'bash', detail: 'npm install left-pad', toolId: 'tc-3' })
    await c.respond(req.requestId, false)
    await sent
    await c.dispose()
    expect(calls().find((x) => x.permissionAnswer)?.permissionAnswer).toEqual({ outcome: { outcome: 'selected', optionId: 'cancel' } })
    expect(events.find((e) => e.type === 'tool-end')).toMatchObject({ ok: false, summary: 'Not allowed' })
  })

  it('gives a fresh approval card its own id after reopening a session', async () => {
    let session: string | undefined
    const ids: string[] = []
    for (let turn = 0; turn < 2; turn++) {
      const { c, events } = chat(vendor, { access: 'ask', ...(session ? { resumeSessionId: session } : {}) })
      const sent = c.send({ text: 'ask before installing' })
      try {
        for (let i = 0; i < 100 && !events.some((e) => e.type === 'approval-request'); i++) await new Promise((r) => setTimeout(r, 20))
        const approval = events.find((e) => e.type === 'approval-request') as Extract<EngineEvent, { type: 'approval-request' }>
        ids.push(approval.requestId)
        await c.respond(approval.requestId, false)
        await sent
        session = c.sessionId
      } finally {
        await c.dispose()
      }
    }
    expect(new Set(ids).size).toBe(2)
    expect(calls().filter((call) => call.permissionAnswer)).toHaveLength(2)
  })

  it('a plan limit is one plain line', async () => {
    const { c, events } = chat(vendor)
    await c.send({ text: 'hit the limit' })
    await c.dispose()
    const message =
      vendor === 'gemini'
        ? "Your Google AI plan hit its Gemini limit for now. That is Google's limit, not Tinihero's. Wait a while and try again, pick another model, or use a Gemini API key (Settings > Subscriptions > Google AI > Settings)."
        : 'Your GitHub Copilot plan hit its usage limit for now. Try again later, or pick another model.'
    expect(events.filter((e) => e.type === 'error')).toEqual([{ type: 'error', chatId: 'c1', message }])
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'error' })
  })

  it('Stop cancels the turn', async () => {
    const { c, events } = chat(vendor)
    const sent = c.send({ text: 'slow please' })
    for (let i = 0; i < 150 && !events.some((e) => e.type === 'text-delta'); i++) await new Promise((r) => setTimeout(r, 20))
    await c.cancel()
    await sent
    await c.dispose()
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'cancelled' })
    expect(calls().some((x) => x.method === 'session/cancel')).toBe(true)
  })

  it('resume loads the saved session without replaying its history', async () => {
    const { c, events } = chat(vendor, { resumeSessionId: 'saved-1' })
    await c.send({ text: 'hello' })
    await c.dispose()
    expect(calls().find((x) => x.method === 'session/load')?.params).toMatchObject({ sessionId: 'saved-1' })
    expect(JSON.stringify(events)).not.toContain('old answer')
    expect(events.some((e) => e.type === 'session')).toBe(false)
  })
})

it.each(['', 'edit,explain'])('preserves Ask and Plan permission handling with unmatched mode IDs %j', async modes => {
  signIn('copilot')
  const { c, events } = chat('copilot', { access: 'ask' }, modes)
  await c.send({ text: 'first' })
  await c.send({ text: 'second', plan: true })
  await c.dispose()
  expect(calls().filter(x => x.method === 'session/prompt')).toHaveLength(2)
  expect(calls().some(x => x.method === 'session/set_mode')).toBe(false)
  expect(events.some(e => e.type === 'error')).toBe(false)
})

it('sends the complete mode ID when Ask and Plan are listed as URLs', async () => {
  signIn('copilot')
  const ids = ['https://example.test/modes/agent', 'https://example.test/modes#plan']
  const { c } = chat('copilot', { access: 'ask' }, ids.join(','))
  await c.send({ text: 'first' })
  await c.send({ text: 'second', plan: true })
  await c.dispose()
  expect(calls().filter(x => x.method === 'session/set_mode').map(x => x.params?.modeId)).toEqual(ids)
  expect(calls().filter(x => x.method === 'session/prompt')).toHaveLength(2)
})

it('cannot fall back to permission requests after enabling automatic edits', async () => {
  signIn('copilot')
  const { c, events } = chat('copilot', {}, 'https://example.test/modes#autopilot,explain')
  await c.send({ text: 'first' })
  await c.send({ text: 'second', plan: true })
  await c.dispose()
  expect(calls().filter(x => x.method === 'session/prompt')).toHaveLength(1)
  expect(events.at(-2)).toMatchObject({ type: 'error', message: expect.stringContaining('Plan mode') })
})

it.each(['refused', 'timeout', 'unchanged'] as const)('no Plan prompt after a Bypass turn if the mode is %s', async (failure) => {
  signIn('gemini')
  const { c, events } = chat('gemini')
  await c.send({ text: 'first' })
  const request = vi.spyOn(RpcChild.prototype, 'request')
  try {
    if (failure === 'unchanged') request.mockResolvedValueOnce({ configOptions: [{ id: 'mode', currentValue: 'accept-edits' }] })
    if (failure === 'refused' || failure === 'timeout') request.mockRejectedValueOnce(new RpcError(failure === 'timeout' ? 'The program did not answer in time.' : 'Mode refused'))
    await c.send({ text: 'second', plan: true })
    expect(calls().filter(x => x.method === 'session/prompt')).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'error' })
    expect(events.at(-2)).toMatchObject({ type: 'error', message: expect.stringContaining('Plan mode') })
    expect(events.some(e => e.type === 'approval-request')).toBe(false)
  } finally {
    request.mockRestore()
    await c.dispose()
  }
})

it.each(['refused', 'timeout', 'unchanged'] as const)('Bypass sends even if the automatic mode is %s', async failure => {
  signIn('gemini')
  const { c, events } = chat('gemini')
  await c.send({ text: 'first', plan: true })
  const request = vi.spyOn(RpcChild.prototype, 'request')
  try {
    if (failure === 'unchanged') request.mockResolvedValueOnce({ configOptions: [{ id: 'mode', currentValue: 'plan' }] })
    else request.mockRejectedValueOnce(new RpcError(failure === 'timeout' ? 'The program did not answer in time.' : 'Mode refused'))
    await c.send({ text: 'second' })
    expect(calls().filter(x => x.method === 'session/prompt')).toHaveLength(2)
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'complete' })
  } finally {
    request.mockRestore()
    await c.dispose()
  }
})

/** What each message to the program says about the effort level. */
const levelsTold = () => calls().filter((x) => x.method === 'session/prompt').map((x) => JSON.stringify(x.params).match(/This (?:chat's effort level is [^.]+|model has no effort level to set)\./g) ?? [])

describe('AcpChat details', () => {
  it('Google AI: Antigravity\'s own mode follows the access switch (accept-edits / default / plan)', async () => {
    signIn('gemini')
    const full = chat('gemini')
    await full.c.send({ text: 'hi' })
    await full.c.dispose()
    const ask = chat('gemini', { access: 'ask' })
    await ask.c.send({ text: 'hi' })
    await ask.c.dispose()
    const plan = chat('gemini', { access: 'ask' })
    await plan.c.send({ text: 'hi', plan: true })
    await plan.c.dispose()
    // agy's mode is its "Mode" config option.
    expect(calls().filter((x) => x.method === 'session/set_config_option' && x.params?.configId === 'mode').map((x) => x.params?.value)).toEqual(['accept-edits', 'default', 'plan'])
    expect(calls().some((x) => x.method === 'session/set_mode')).toBe(false)
  })

  it("Google AI: Tinihero's effort goes to Antigravity's Thinking level (max -> its top, xhigh)", async () => {
    signIn('gemini')
    for (const effort of ['low', 'max']) {
      const { c } = chat('gemini', { effort })
      await c.send({ text: 'hi' })
      await c.dispose()
    }
    expect(calls().filter((x) => x.method === 'session/set_config_option' && x.params?.configId === 'thought_level').map((x) => x.params?.value)).toEqual(['low', 'xhigh'])
    // The AI hears the level that was really set.
    expect(levelsTold()).toEqual([["This chat's effort level is Low."], ["This chat's effort level is Extra high."]])
  })

  it('a program that lists no levels gets none, and its AI hears that; a chat opened again hears its level once more', async () => {
    signIn('copilot')
    const one = chat('copilot', { effort: 'high' })
    await one.c.send({ text: 'hi' })
    await one.c.send({ text: 'and now' })
    await one.c.dispose()
    expect(calls().some((x) => x.params?.configId === 'thought_level')).toBe(false)
    expect(levelsTold()).toEqual([['This model has no effort level to set.'], []])
    signIn('gemini')
    const again = chat('gemini', { effort: 'high', resumeSessionId: 'saved-1' })
    await again.c.send({ text: 'hi' })
    await again.c.dispose()
    expect(levelsTold().at(-1)).toEqual(["This chat's effort level is High."])
  })

  it('Google AI signed out: one plain line that says to sign in again', async () => {
    const { c, events } = chat('gemini')
    await c.send({ text: 'hi' })
    await c.dispose()
    expect(events.find((e) => e.type === 'error')).toMatchObject({ message: 'Antigravity is not signed in to Google any more. Sign in again: Settings > Subscriptions > Google AI > Add account.' })
  })

  it('a model the plan does not list is never forced on Antigravity (its own default stands)', async () => {
    signIn('gemini')
    const { c } = chat('gemini', { model: 'gemini/gemini-3.1-pro-preview' })
    await c.send({ text: 'hi' })
    await c.dispose()
    expect(calls().some((x) => (x.method === 'session/set_config_option' && x.params?.configId === 'model') || x.method === 'session/set_model')).toBe(false)
  })

  it('signed out: one plain line to sign in again', async () => {
    const { c, events } = chat('copilot')
    await c.send({ text: 'hi' })
    await c.dispose()
    expect(events.find((e) => e.type === 'error')).toMatchObject({ message: 'GitHub Copilot needs you to sign in again: Settings > Subscriptions > GitHub Copilot > Settings.' })
  })

  it('the engine routes by subscription and the recap works', async () => {
    signIn('gemini')
    const e = new CliEngine({ codex: () => null, acp: (id) => launch(id)(), state: async () => ({ installed: true, connected: true }) })
    expect(await e.oneShot!({ prompt: 'recap', model: 'gemini/gemini-4-neon', cwd: dir })).toMatch(/^Hello from Gemini/)
    expect(calls().find((x) => x.method === 'session/set_config_option' && x.params?.configId === 'model')?.params).toMatchObject({ value: 'gemini-4-neon' })
    expect(calls().find((x) => x.method === 'session/set_config_option' && x.params?.configId === 'thought_level')?.params).toMatchObject({ value: 'low' })
  })
})

describe('Kimi on its membership (FakeKimi)', () => {
  const kimi = (extra: Partial<ConstructorParameters<typeof AcpChat>[0]> = {}) => {
    const events: EngineEvent[] = []
    return { events, c: new AcpChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'kimi/kimi-code/k3.1-pro', ...extra }, (e) => events.push(e), launch('kimi')) }
  }
  const answers = () => calls().flatMap((x) => (x.permissionAnswer as { outcome?: { optionId?: string } } | undefined)?.outcome?.optionId ?? [])
  const option = (id: string) => calls().filter((x) => x.method === 'session/set_config_option' && x.params?.configId === id).map((x) => x.params?.value)

  it('runs on the membership model, at the picked effort, in its own no-questions mode under Bypass permissions', async () => {
    signIn('kimi')
    const { c, events } = kimi({ effort: 'max' })
    await c.send({ text: 'hi there' })
    await c.dispose()
    expect(events.find((e) => e.type === 'message-done')).toMatchObject({ text: 'Hello from Kimi. You said: hi there' })
    // The effort option only exists once a Kimi model is picked.
    expect([option('model'), option('thinking'), option('mode')]).toEqual([['kimi-code/k3.1-pro'], ['max'], ['yolo']])
  })

  it('a model the plan does not have never runs on the other API key the program holds', async () => {
    signIn('kimi')
    for (const model of ['kimi/kimi-code/gone', 'kimi/openai/gpt-6']) {
      const { c, events } = kimi({ model })
      await c.send({ text: 'hi there' })
      await c.dispose()
      expect(events.find((e) => e.type === 'error')).toMatchObject({ message: 'That model is not on your Kimi plan. Pick another one in the model menu.' })
    }
    expect(calls().some((x) => x.method === 'session/prompt')).toBe(false)
  })

  it('Ask for approval shows the card; Bypass permissions answers by itself', async () => {
    signIn('kimi')
    const ask = kimi({ access: 'ask' })
    const turn = ask.c.send({ text: 'ask me' })
    await expect.poll(() => ask.events.find((e) => e.type === 'approval-request')).toBeTruthy()
    await ask.c.respond((ask.events.find((e) => e.type === 'approval-request') as { requestId: string }).requestId, false)
    await turn
    await ask.c.dispose()
    const full = kimi()
    await full.c.send({ text: 'ask me' })
    await full.c.dispose()
    expect(full.events.some((e) => e.type === 'approval-request')).toBe(false)
    expect(answers()).toEqual(['cancel', 'proceed_once'])
  })

  it('plan mode: its finished plan becomes the Plan card, and it is not sent back to plan again', async () => {
    signIn('kimi')
    const { c, events } = kimi()
    await c.send({ text: 'review it', plan: true })
    await c.dispose()
    expect(events.find((e) => e.type === 'plan')).toEqual({ type: 'plan', chatId: 'c1', text: '1. Read the page\n2. Fix the title' })
    expect(answers()).toEqual(['plan_reject_and_exit'])
    expect(option('mode')).toEqual(['plan'])
  })

  it.each(['ask', 'full'] as const)('a question with choices is never answered for him, and makes no card (%s)', async (access) => {
    signIn('kimi')
    const { c, events } = kimi({ access })
    await c.send({ text: 'choose one' })
    await c.dispose()
    expect(answers()).toEqual(['q0_skip'])
    expect(events.some((e) => e.type === 'approval-request')).toBe(false)
  })

  it('signed out and used up are plain lines; used up offers his API key', async () => {
    const out = kimi()
    await out.c.send({ text: 'hi' })
    await out.c.dispose()
    expect(out.events.find((e) => e.type === 'error')).toMatchObject({ message: 'Kimi needs you to sign in again: Settings > Subscriptions > Kimi > Log in.' })
    signIn('kimi')
    const used = kimi()
    await used.c.send({ text: 'limit' })
    await used.c.dispose()
    expect(used.events.find((e) => e.type === 'error')).toMatchObject({ message: 'Your Kimi plan hit its usage limit for now. Try again later, or pick another model.', planLimit: true })
  })

  it('is for chats only: no Dot, helper, or one-off question starts it', async () => {
    signIn('kimi')
    const e = new CliEngine({ codex: () => null, acp: (id) => launch(id)(), state: async () => ({ installed: true, connected: true }) })
    const model = 'kimi/kimi-code/k3.1-pro'
    const base = { chatId: 'c1', projectDir: dir, access: 'full' as const, model }
    await expect(e.startChat({ ...base, dot: { id: 'd1' } }, () => undefined)).rejects.toThrow(/^Your Kimi plan is for chats only\. Choose another model for this /)
    await expect(e.startChat({ ...base, reader: { name: 'Repo Wiki: Overview' } as never }, () => undefined)).rejects.toThrow('Your Kimi plan is for chats only.')
    await expect(e.oneShot!({ prompt: 'recap', model, cwd: dir })).rejects.toThrow('Your Kimi plan is for chats only.')
    const own = await e.startChat(base, () => undefined)
    await own.dispose()
  })
})

describe('the program missing for a moment (an update swapping it)', () => {
  beforeEach(() => signIn('copilot'))

  it('not found, then its file gone at spawn, then there: the turn runs, no error', async () => {
    let looks = 0
    const real = launch('copilot')
    const sometimes = () => {
      const n = looks++
      if (n === 0) return null
      if (n === 1) return { ...real(), program: { launcher: { kind: 'exe' as const, path: '/nonexistent/helm-test/copilot' }, helmOwned: false } }
      return real()
    }
    const events: EngineEvent[] = []
    const c = new AcpChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'copilot/gpt-6-astra' }, (e) => events.push(e), sometimes)
    await c.send({ text: 'hi there' })
    await c.dispose()
    expect(looks).toBe(3)
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(events.find((e) => e.type === 'message-done')).toMatchObject({ text: 'Hello from Copilot. You said: hi there' })
    expect(events.at(-1)).toEqual({ type: 'turn-done', chatId: 'c1', reason: 'complete' })
  })
})
