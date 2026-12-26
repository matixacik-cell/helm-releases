import { describe, expect, it, vi } from 'vitest'
import { GATE_MODEL_ID } from '@shared/providers'
import { ChatCompletions, reflexRoute } from './provider'
import { lines, parseLine, SYSTEM } from './grammar'

const gate = { DEEPSEEK_GATE_TOKEN: 'test-only', DEEPSEEK_GATE_URL: 'https://test.invalid/v1/' }

describe('fast model selection', () => {
  it('only uses the private gate and requires both settings, even when provider keys are saved', () => {
    const keys = { OPENAI_API_KEY: 'saved', DEEPSEEK_API_KEY: 'saved', ANTHROPIC_API_KEY: 'saved' }
    expect(reflexRoute({ ...keys, ...gate })).toEqual({ model: GATE_MODEL_ID, key: 'test-only', baseUrl: gate.DEEPSEEK_GATE_URL })
    expect(reflexRoute(keys)).toBeUndefined()
    expect(reflexRoute({ ...keys, ...gate, DEEPSEEK_GATE_URL: ' ' })).toBeUndefined()
    expect(reflexRoute({ ...keys, ...gate, DEEPSEEK_GATE_TOKEN: ' ' })).toBeUndefined()
  })

})

const delta = (content: string) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n'
function response(data: string): Response {
  return new Response(new ReadableStream({
    start(c) {
      for (const byte of new TextEncoder().encode(data)) c.enqueue(Uint8Array.of(byte))
      c.close()
    }
  }))
}
const collect = async (iter: AsyncIterable<string>) => {
  const values: string[] = []
  for await (const line of lines(iter)) values.push(line)
  return values
}

describe('streaming chat completions', () => {
  it('joins fragmented UTF-8 lines and uses one request per prompt with a stable prefix and thinking off', async () => {
    const request = vi.fn(async (_url: unknown, _init?: RequestInit) =>
      response(': keepalive\n\n' + delta('t kaf') + delta('é\r\nk cmd+s\ndone saved') + 'data: [DONE]\n\n'))
    const model = new ChatCompletions(reflexRoute(gate)!, 'chat', request)
    for (const prompt of ['one', 'two']) {
      const signal = new AbortController().signal
      expect(await collect(model.stream(prompt, signal))).toEqual(['t kafé', 'k cmd+s', 'done saved'])
      const [url, init] = request.mock.calls.at(-1)!
      expect(url).toBe('https://test.invalid/v1/chat/completions')
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', signal, headers: { 'X-Session-Id': 'chat' } })
      expect(JSON.parse(String(init?.body))).toMatchObject({
        stream: true, max_tokens: 256, chat_template_kwargs: { thinking: false },
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }]
      })
    }
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each(['', 'data: {"choices":[{"finish_reason":"length"}]}\n', 'data: {"error":"bad"}\n'])('never executes an unfinished action at a broken end %s', async (end) => {
    const model = new ChatCompletions(reflexRoute(gate)!, 'chat', async () => response(delta('k cmd+s') + end))
    const stream = lines(model.stream('job', new AbortController().signal))
    await expect(stream.next()).rejects.toThrow()
  })
})

describe('one action per line', () => {
  it('covers the complete act vocabulary and preserves literal whitespace', () => {
    const commands = ['c e8', 'd -1,200', 'r e11', 't@e9  two\\nlines ', 'k cmd+s', 's -5 1 e10', 'm File>Save As', 'o Notes', 'f TextEdit', 'w 10', 'until 250ms Name', 'gone e12']
    expect(commands.map(parseLine)).toEqual([
      { do: 'click', id: 'e8' }, { do: 'double_click', x: -1, y: 200 }, { do: 'right_click', id: 'e11' },
      { do: 'type', id: 'e9', text: ' two\nlines ' }, { do: 'key', keys: 'cmd+s' },
      { do: 'scroll', dx: 1, dy: -5, id: 'e10' }, { do: 'menu', path: ['File', 'Save As'] },
      { do: 'open_app', app: 'Notes' }, { do: 'focus_app', app: 'TextEdit' }, { do: 'wait', ms: 10 },
      { do: 'wait_for', label: 'Name', timeout_ms: 250 }, { do: 'wait_for', id: 'e12', gone: true }
    ].map((action) => ({ action })))
    for (const bad of ['c e1 c e2', 'k cmd+', 'd 12', 'm File>', 't@wrong hello', 'w -10', 'tree Mail', 'done']) expect(parseLine(bad)).toBeNull()
  })
})

it('uses one explicit route and rejects a malformed or insecure override', () => {
  const route = { baseUrl: 'https://test.invalid/v1', key: 'stub', model: 'swift' }
  const override = (baseUrl: string) => reflexRoute({ ...gate, HELM_LIVE_PILOT: JSON.stringify({ ...route, baseUrl }) })
  expect(override(route.baseUrl)).toEqual(route)
  expect(override('http://test.invalid')).toBeUndefined()
  expect(reflexRoute({ ...gate, HELM_LIVE_PILOT: '{' })).toBeUndefined()
})

it('preserves the prompt prefix and gives the next decision only the changed rows as new input', async () => {
  const request = vi.fn(async (_url: unknown, _init?: RequestInit) =>
    response(delta('k cmd+l') + 'data: [DONE]\n\n'))
  const model = new ChatCompletions(reflexRoute(gate)!, 'chat', request)
  const signal = new AbortController().signal
  const view = 'Chrome\ne1 textfield "Search"\ne2 link "Stable result from our previous search"\ne3 link "Other result"'
  await collect(model.stream('first', signal, view))
  await collect(model.stream('second', signal, view.replace('Other result', 'Pricing')))
  const [first, second] = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
  expect(second.max_tokens).toBe(512)
  expect(second.messages.slice(0, 2)).toEqual(first.messages)
  expect(second.messages.at(-1).content).toContain('e3 link "Pricing"')
  expect(second.messages.at(-1).content).not.toContain('Stable result')
})

it.each([400, 404])('recovers once from a rejected model name (%i), caching only for this gate session', async status => {
  const route = reflexRoute(gate)!
  const session = {}
  const seen: string[] = []
  const request: typeof fetch = async (url, init) => {
    expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' })
    if (String(url).endsWith('/models')) {
      seen.push('list')
      return Response.json({ data: [{ id: 'bleeding_edge' }, { id: 'other' }] })
    }
    const { model, messages } = JSON.parse(String(init?.body))
    expect(messages).toHaveLength(2)
    seen.push(model)
    if (model === GATE_MODEL_ID) return Response.json({ error: { message: 'Unknown model ' + model } }, { status })
    return response(delta('done Opened.') + 'data: [DONE]\n\n')
  }
  for (const id of ['one', 'two']) {
    const pilot = new ChatCompletions(route, id, request, session)
    expect(await collect(pilot.stream('test', new AbortController().signal, 'Notes'))).toEqual(['done Opened.'])
    expect(pilot.modelId).toBe('bleeding_edge')
  }
  expect(seen).toEqual([GATE_MODEL_ID, 'list', 'bleeding_edge', 'bleeding_edge'])
  expect(route.model).toBe(GATE_MODEL_ID)
})

it('does not discover models for an unrelated bad request or retry a second rejection', async () => {
  for (const message of ['bad parameter', 'model_not_found']) {
    const request = vi.fn(async (url: unknown) => String(url).endsWith('/models')
      ? Response.json({ data: [{ id: 'another' }] }) : Response.json({ error: { message } }, { status: 400 }))
    const pilot = new ChatCompletions(reflexRoute(gate)!, 'one', request)
    await expect(collect(pilot.stream('test', new AbortController().signal))).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(message === 'bad parameter' ? 1 : 3)
    expect(pilot.modelId).toBe(GATE_MODEL_ID)
  }
})
