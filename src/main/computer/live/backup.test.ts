import { randomUUID } from 'node:crypto'
import { LiveTrace } from './timing'
import { afterEach, expect, it, vi } from 'vitest'
import { GateHealth, RefreshPilot, resilientPilot } from './backup'
import { ChatCompletions, ReflexUnavailable, type ReflexBrain } from './provider'
import { HelperPilot } from './helper-pilot'
import type { Engine, EngineChat, EmitEvent } from '@shared/engine'

afterEach(() => vi.useRealTimers())

async function answer(model: ReflexBrain, signal = new AbortController().signal) {
  let s = ''
  for await (const chunk of model.stream('Goal', signal, 'e2 button "New"')) s += chunk
  return s
}

function recording() {
  const log: string[] = []
  const trace = new LiveTrace(randomUUID(), 'opus', line => log.push(line), true)
  return { trace, log }
}

it.each([0, 503])('backs off after failure %i and recovers on the first good probe', async status => {
  vi.useFakeTimers()
  let count = 0
  const check = vi.fn(async () => ++count >= 6)
  const health = new GateHealth(check)
  const { trace, log } = recording()
  const stream = vi.fn(async function* () {
    if (!check.mock.calls.length) throw status ? new ReflexUnavailable(status) : new TypeError('connection refused')
    yield 'done primary'
  })
  const backup = vi.fn(async function* () { yield 'done backup' })
  const model = resilientPilot({ modelId: 'flash', stream }, { modelId: 'haiku', stream: backup }, health, trace)
  try {
    expect(await answer(model)).toBe('done backup')
    expect(log.join(' ')).toContain('flash gate_down ' + Date.now() + ' ' + status)
    for (const [i, delay] of [2, 5, 15, 30, 60, 60].entries()) {
      await vi.advanceTimersByTimeAsync(delay * 1000 - 1)
      expect(await answer(model)).toBe('done backup')
      expect(check).toHaveBeenCalledTimes(i)
      await vi.advanceTimersByTimeAsync(1)
      expect(check).toHaveBeenCalledTimes(i + 1)
    }
    expect(stream).toHaveBeenCalledOnce()
    expect(await answer(model)).toBe('done primary')
    expect(health.down).toBe(false)
    expect(log.join(' ')).toContain('flash gate_back')
    health.failed()
    await vi.advanceTimersByTimeAsync(2000)
    expect(health.down).toBe(false)
  } finally { health.close() }
})

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

it.each([900, 1600])('delivers just one complete command when the gate needs %i ms', async ms => {
  vi.useFakeTimers()
  const health = new GateHealth(async () => true)
  const { trace, log } = recording()
  const cancelled: string[] = []
  function driver(modelId: string, wait: number, id: string): ReflexBrain {
    return { modelId, async *stream(_, signal) {
      signal.addEventListener('abort', () => cancelled.push(modelId))
      yield ''
      await delay(wait)
      yield 'c '
      // Even if the loser ignores cancellation and finishes its action first.
      await delay(950)
      yield id + '\ndone ' + modelId
    } }
  }
  const model = resilientPilot(driver('gate', ms, 'e1'), driver('backup', 350, 'e2'), health, trace)
  try {
    const result = answer(model)
    await vi.advanceTimersByTimeAsync(1200)
    expect(cancelled).toEqual([ms === 900 ? 'backup' : 'gate'])
    await vi.advanceTimersByTimeAsync(2000)
    expect(await result).toBe(ms === 900 ? 'c e1\ndone gate' : 'c e2\ndone backup')
    expect(health.down).toBe(false)
    expect(log.join(' ')).toMatch(/gate gate_deadline_408 \d+ 800 /)
    expect(log.join(' ')).toContain(ms === 900 ? 'gate gate_won' : 'backup backup_won')
    expect(log.join(' ')).not.toContain('gate_down')
  } finally { health.close() }
})

it('only trips after repeated misses and cancels both drivers on Stop', async () => {
  vi.useFakeTimers()
  const probe = vi.fn(async () => true)
  const health = new GateHealth(probe)
  const aborted = vi.fn()
  const gate: ReflexBrain = { async *stream(_, signal) {
    await new Promise(resolve => signal.addEventListener('abort', () => { aborted(); resolve(true) }))
  } }
  const backup: ReflexBrain = { async *stream(_, signal) {
    signal.addEventListener('abort', aborted)
    await delay(100)
    yield 'done backup'
  } }
  const model = resilientPilot(gate, backup, health)
  try {
    const stop = new AbortController()
    const result = expect(answer(model, stop.signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(810)
    stop.abort()
    await vi.advanceTimersByTimeAsync(100)
    await result
    expect(aborted).toHaveBeenCalledTimes(2)
    expect(health.down).toBe(false)
    const next = answer(model)
    await vi.advanceTimersByTimeAsync(900)
    expect(await next).toBe('done backup')
    expect(health.down).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(probe).toHaveBeenCalledOnce()
    expect(health.down).toBe(false)
  } finally { health.close() }
})

it('keeps waiting for a viable gate if the spare fails first', async () => {
  vi.useFakeTimers()
  const health = new GateHealth(async () => true)
  const model = resilientPilot({ async *stream() { await delay(1200); yield 'done gate' } },
    { async *stream() { throw new Error() } }, health)
  const result = answer(model)
  await vi.advanceTimersByTimeAsync(1200)
  expect(await result).toBe('done gate')
  expect(health.down).toBe(false)
})

it('warms at startup and on foreground intent after idle with no retries or background loop', async () => {
  vi.useFakeTimers()
  const probe = vi.fn().mockRejectedValueOnce(Error()).mockResolvedValue(true)
  const health = new GateHealth(probe)
  await health.warm(false)
  expect(probe).not.toHaveBeenCalled()
  await Promise.all([health.warm(true), health.warm(true)])
  await vi.advanceTimersByTimeAsync(239999)
  await health.warm(true)
  expect(probe).toHaveBeenCalledOnce()
  expect(health.down).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  await health.warm(false)
  expect(probe).toHaveBeenCalledOnce()
  await health.warm(true)
  expect(probe).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(240000)
  const model = resilientPilot({ async *stream() { yield 'done primary' } }, { async *stream() {} }, health)
  await answer(model)
  await health.warm(true)
  await vi.advanceTimersByTimeAsync(600000)
  expect(probe).toHaveBeenCalledTimes(2)
  await health.warm(true)
  health.close()
  expect(probe).toHaveBeenCalledTimes(3)
})

it.each([true, false, undefined])('records socket reuse only if fetch exposes it (%s)', async reusedSocket => {
  const { trace, log } = recording()
  const model = new ChatCompletions({ model: 'flash', baseUrl: 'https://test.invalid', key: 'stub' }, 'check',
    async () => Object.assign(new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n'), { reusedSocket }), {}, trace)
  await answer(model)
  expect(log.join(' ')).toContain('connection_' + (reusedSocket === undefined ? 'unknown' : reusedSocket ? 'reused' : 'new'))
})

it('does not retry a refusal or a cancelled stream on another model', async () => {
  const health = new GateHealth(async () => true)
  const backup = vi.fn(async function* () { yield 'bad' })
  const model = resilientPilot({ async *stream() { throw new ReflexUnavailable(403) } }, { stream: backup }, health)
  await expect(answer(model)).rejects.toThrow(ReflexUnavailable)
  await expect(answer(model, AbortSignal.abort())).rejects.toThrow()
  expect(backup).not.toHaveBeenCalled()
  expect(health.down).toBe(false)
})

it('asks for a fresh proposal on a broken stream after a click', async () => {
  const health = new GateHealth(async () => true)
  const backup = vi.fn(async function* () { yield 'done backup' })
  const model = resilientPilot({ async *stream() { yield 'c e2\nt ha'; throw Error() } }, { stream: backup }, health)
  try {
    await expect(answer(model)).rejects.toThrow(RefreshPilot)
    expect(backup).not.toHaveBeenCalled()
    expect(await answer(model)).toBe('done backup')
  } finally { health.close() }
})

it('probes with no session history or app data and a four-token cap', async () => {
  const gate = new ChatCompletions({ model: 'test', baseUrl: 'https://test.invalid', key: 'stub' }, 'check', async (_url, init) => {
    const data = JSON.parse(String(init?.body))
    expect(data.max_tokens).toBe(4)
    expect(data.messages.map((m: { content: string }) => m.content)).toEqual(['Reply OK.', 'Reply OK.'])
    return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\n')
  })
  expect(await gate.probe(new AbortController().signal)).toBe(true)
})

it('streams driver lines before completion and does not repeat the final message', async () => {
  let emit!: EmitEvent
  let finish!: () => void
  const send = vi.fn(() => new Promise<void>(resolve => {
    finish = resolve
    emit({ type: 'text-delta', chatId: 'c', messageId: 'm', text: 'c e2\n' })
  }))
  const model = new HelperPilot({ brain: 'claude', startChat: async (_, out) => {
    emit = out
    return { send, dispose: async () => {} } as unknown as EngineChat
  } } as Engine, 'sonnet')
  try {
    const s = model.stream('Goal', new AbortController().signal, 'p1 text "New" at 12,24')
    expect((await s.next()).value).toBe('c e2\n')
    emit({ type: 'message-done', chatId: 'c', messageId: 'm', text: 'c e2\ndone Opened.' })
    finish()
    expect((await s.next()).value).toBe('done Opened.')
    expect((await s.next()).done).toBe(true)
    expect(send).toHaveBeenCalledWith({ text: expect.stringContaining('p1 text "New" at 12,24') })
  } finally { await model.close() }
})

it('sends the second head its own words only, on a session without tools', async () => {
  const start = vi.fn(async (_: unknown, out: EmitEvent) => ({ send: async () => {
    out({ type: 'text-delta', chatId: 'c', messageId: 'm', text: 'done' })
  }, dispose: async () => {} } as unknown as EngineChat))
  const model = new HelperPilot({ brain: 'claude', startChat: start } as unknown as Engine, 'opus')
  try {
    const out: string[] = []
    for await (const part of model.say('Think ahead', new AbortController().signal)) out.push(part)
    expect(out).toEqual(['done'])
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ pilotOnly: true, access: 'ask', model: 'opus', effort: 'low' }), expect.anything())
  } finally { await model.close() }
})

it('does not retry or discover models after a rejected warm-up', async () => {
  const request = vi.fn(async () => new Response('unknown model', { status: 400 }))
  const gate = new ChatCompletions({ model: 'flash', baseUrl: 'https://test.invalid', key: 'stub' }, 'check', request)
  const health = new GateHealth(signal => gate.probe(signal))
  await health.warm(true)
  expect(request).toHaveBeenCalledOnce()
  expect(health.down).toBe(false)
  health.close()
})
