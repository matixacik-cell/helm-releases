/**
 * The silence clock on Pi: signs of life from the mapper, the provider's own error words,
 * and `unstick` (abort the quiet request, then carry on in the same turn or end it honestly). Scripted fake Pi.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineEvent, TurnActivity } from '@shared/engine'
import { MSG_UNREACHABLE, providerMessages } from './errors'
import { createPiEngine } from './index'
import { PiEventMapper } from './mapper'
import { fakeSpawner, type FakePiChild } from './testing/fake-pi'
import { SETTINGS_JSON, PI_HTTP_IDLE_TIMEOUT_MS } from './config'

type Json = Record<string, unknown>
const S = (o: unknown) => JSON.stringify(o)
const acts = (events: EngineEvent[]): TurnActivity[] => events.flatMap((e) => (e.type === 'activity' ? [e.activity] : []))
const assistant = (extra: Json = {}) => ({ role: 'assistant', content: [], ...extra })

describe('Pi mapper: signs of life and the right words', () => {
  it('a request starting, thinking, a tool call being written and its own retry become activity', () => {
    const events: EngineEvent[] = []
    let now = 0
    const m = new PiEventMapper({ chatId: 'c1', emit: (e) => events.push(e), scrub: (s) => s, now: () => now })
    m.beginTurn()
    m.handle({ type: 'message_start', message: assistant() })
    m.handle({ type: 'message_update', assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } })
    m.handle({ type: 'message_update', assistantMessageEvent: { type: 'thinking_end', contentIndex: 0, content: '' } })
    m.handle({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', contentIndex: 1, partial: assistant({ content: [{}, { type: 'toolCall', name: 'write' }] }) } })
    m.handle({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 1, delta: '{"path":"site/index.html","content":"<a>\\n' } })
    now = 400
    m.handle({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 1, delta: '<b>\\n' } })
    now = 1200
    m.handle({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 1, delta: '<c>\\n' } })
    m.handle({ type: 'auto_retry_start', attempt: 1, maxAttempts: 1, delayMs: 2000, errorMessage: 'Request timed out.' })
    expect(acts(events)).toEqual([
      { kind: 'request' },
      { kind: 'thinking', open: true },
      { kind: 'thinking', open: false },
      { kind: 'writing', tool: 'write', file: 'site/index.html', lines: 2 },
      { kind: 'writing', tool: 'write', file: 'site/index.html', lines: 4 },
      { kind: 'retry', attempt: 2, of: 2 }
    ])
  })

  it('an error at the end of a turn names the provider the chat really uses (never DeepSeek for OpenRouter)', () => {
    const run = (messages?: () => ReturnType<typeof providerMessages> | undefined) => {
      const events: EngineEvent[] = []
      const m = new PiEventMapper({ chatId: 'c1', emit: (e) => events.push(e), scrub: (s) => s, ...(messages ? { messages } : {}) })
      m.beginTurn()
      m.handle({ type: 'message_end', message: assistant({ stopReason: 'error', errorMessage: '429 Rate limit exceeded: free-models-per-day' }) })
      m.handle({ type: 'agent_settled' })
      return events.filter((e) => e.type === 'error').map((e) => (e as { message: string }).message)
    }
    expect(run(() => providerMessages('OpenRouter'))).toEqual([
      "You have used today's free requests on OpenRouter. Each step of a task counts as one, so a few tasks can use them up. Try again tomorrow, add credit on OpenRouter, or pick a paid model."
    ])
    // The user's own gate keeps its words.
    expect(run(() => undefined)[0]).toMatch(/free requests on DeepSeek/)
    const t = (raw: string) => {
      const events: EngineEvent[] = []
      const m = new PiEventMapper({ chatId: 'c1', emit: (e) => events.push(e), scrub: (s) => s, messages: () => providerMessages('My server') })
      m.beginTurn()
      m.handle({ type: 'message_end', message: assistant({ stopReason: 'error', errorMessage: raw }) })
      m.handle({ type: 'agent_settled' })
      return (events.find((e) => e.type === 'error') as { message: string }).message
    }
    expect(t('Request timed out.')).toBe("Can't reach My server. Check your internet connection.")
    expect(t('Request timed out.')).not.toBe(MSG_UNREACHABLE)
  })

  it('Pi gives up on a silent server after 2 minutes, not 5', () => {
    expect(SETTINGS_JSON.httpIdleTimeoutMs).toBe(PI_HTTP_IDLE_TIMEOUT_MS)
    expect(PI_HTTP_IDLE_TIMEOUT_MS).toBe(120_000)
  })
})

let dir: string
let projectDir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-pi-stall-test-'))
  projectDir = join(dir, 'project')
  mkdirSync(projectDir)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ok = (cmd: Json) => S({ id: cmd.id, type: 'response', command: cmd.type, success: true })
const settledAborted = [S({ type: 'message_end', message: assistant({ stopReason: 'aborted', errorMessage: 'This operation was aborted' }) }), S({ type: 'agent_end', messages: [] }), S({ type: 'agent_settled' })]
const answered = (text: string) => [
  S({ type: 'message_start', message: assistant() }),
  S({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } }),
  S({ type: 'message_end', message: assistant({ content: [{ type: 'text', text }], stopReason: 'stop' }) }),
  S({ type: 'agent_end', messages: [] }),
  S({ type: 'agent_settled' })
]

/** The first prompt starts an answer and goes quiet; abort settles it; a second prompt (the note) answers when `answer`. */
function quietPi(opts: { answer?: boolean; ignoreAbort?: boolean } = {}) {
  let prompts = 0
  const spawner = fakeSpawner(() => ({
    onCommand: (cmd: Json, _child: FakePiChild) => {
      if (cmd.type === 'prompt') {
        prompts++
        if (prompts === 1) return [ok(cmd), S({ type: 'agent_start' }), S({ type: 'message_start', message: assistant() })]
        return opts.answer ? [ok(cmd), ...answered('Carrying on.')] : [ok(cmd)]
      }
      if (cmd.type === 'abort') return opts.ignoreAbort ? [ok(cmd)] : [ok(cmd), ...settledAborted]
      return undefined
    }
  }))
  const eng = createPiEngine({
    agentDir: join(dir, 'pi-agent'),
    sessionDir: join(dir, 'pi-sessions'),
    env: { HOME: '/Users/test', USER: 'test' },
    gateToken: 'test-token-not-real-0123456789',
    gateUrl: 'http://127.0.0.1:9/v1/',
    spawn: spawner.spawn,
    timings: { requestTimeoutMs: 2000, abortGraceMs: 300, exitGraceMs: 100 }
  })
  return { eng, prompts: () => prompts }
}

async function until(pred: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now()
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}

describe('Pi chat: unstick', () => {
  it('aborts the quiet request and carries on in the SAME turn with the note; the abort is never an error', async () => {
    const { eng, prompts } = quietPi({ answer: true })
    const events: EngineEvent[] = []
    const chat = await eng.startChat({ chatId: 'c1', projectDir, access: 'full' }, (e) => events.push(e))
    const sending = chat.send({ text: 'build the site' })
    await until(() => events.some((e) => e.type === 'activity' && e.activity.kind === 'request'))
    await chat.unstick!({ note: '(Note from Tinihero: carry on.)' })
    await sending
    expect(prompts()).toBe(2)
    expect(events.filter((e) => e.type === 'error')).toEqual([])
    expect(events.filter((e) => e.type === 'turn-done').map((e) => (e as { reason: string }).reason)).toEqual(['complete'])
    expect(events.some((e) => e.type === 'message-done' && e.text === 'Carrying on.')).toBe(true)
  })

  it('gives up honestly: the user\'s error words, the turn ends as an error', async () => {
    const { eng } = quietPi()
    const events: EngineEvent[] = []
    const chat = await eng.startChat({ chatId: 'c1', projectDir, access: 'full' }, (e) => events.push(e))
    const sending = chat.send({ text: 'build the site' })
    await until(() => events.some((e) => e.type === 'activity' && e.activity.kind === 'request'))
    await chat.unstick!({ error: 'The AI service sent nothing for 10 minutes.' })
    await sending
    expect(events.filter((e) => e.type === 'error').map((e) => (e as { message: string }).message)).toEqual(['The AI service sent nothing for 10 minutes.'])
    expect(events.filter((e) => e.type === 'turn-done').map((e) => (e as { reason: string }).reason)).toEqual(['error'])
  })

  it('Pi that never settles after the abort: killed, and the turn still ends with the honest error', async () => {
    const { eng } = quietPi({ ignoreAbort: true })
    const events: EngineEvent[] = []
    const chat = await eng.startChat({ chatId: 'c1', projectDir, access: 'full' }, (e) => events.push(e))
    const sending = chat.send({ text: 'build the site' })
    await until(() => events.some((e) => e.type === 'activity' && e.activity.kind === 'request'))
    await chat.unstick!({ error: 'The AI service sent nothing for 10 minutes.' })
    await sending
    expect(events.filter((e) => e.type === 'error').map((e) => (e as { message: string }).message)).toEqual(['The AI service sent nothing for 10 minutes.'])
    expect(events.filter((e) => e.type === 'turn-done').map((e) => (e as { reason: string }).reason)).toEqual(['error'])
  })

  it('a message the user slipped in before the quiet line rides along with the carry-on (it never reached the AI)', async () => {
    let lastPrompt = ''
    let prompts = 0
    const spawner = fakeSpawner(() => ({
      onCommand: (cmd: Json) => {
        if (cmd.type === 'prompt') {
          prompts++
          lastPrompt = String(cmd.message)
          if (prompts === 1) return [ok(cmd), S({ type: 'agent_start' }), S({ type: 'message_start', message: assistant() })]
          return [ok(cmd), ...answered('Here you go.')]
        }
        if (cmd.type === 'abort') return [ok(cmd), ...settledAborted]
        return undefined
      }
    }))
    const eng = createPiEngine({ agentDir: join(dir, 'pi-agent'), sessionDir: join(dir, 'pi-sessions'), env: { HOME: '/Users/test', USER: 'test' }, gateToken: 'test-token-not-real-0123456789', gateUrl: 'http://127.0.0.1:9/v1/', spawn: spawner.spawn, timings: { requestTimeoutMs: 2000, abortGraceMs: 300, exitGraceMs: 100 } })
    const events: EngineEvent[] = []
    const chat = await eng.startChat({ chatId: 'c1', projectDir, access: 'full' }, (e) => events.push(e))
    const sending = chat.send({ text: 'build the site' })
    await until(() => events.some((e) => e.type === 'activity' && e.activity.kind === 'request'))
    expect(await chat.steer!({ text: 'are you still there?' }, 'steer-1')).toBe(true)
    await chat.unstick!({ note: '(Note from Tinihero: carry on.)' })
    await sending
    expect(lastPrompt).toBe('(Note from Tinihero: carry on.)\n\nare you still there?')
    expect(events.some((e) => e.type === 'steered' && e.steerId === 'steer-1')).toBe(true)
    expect(events.filter((e) => e.type === 'turn-done').map((e) => (e as { reason: string }).reason)).toEqual(['complete'])
  })

  it('Stop pressed while Tinihero is cutting: it ends as the user\'s Stop', async () => {
    const { eng } = quietPi()
    const events: EngineEvent[] = []
    const chat = await eng.startChat({ chatId: 'c1', projectDir, access: 'full' }, (e) => events.push(e))
    const sending = chat.send({ text: 'build the site' })
    await until(() => events.some((e) => e.type === 'activity' && e.activity.kind === 'request'))
    void chat.unstick!({ note: 'n' })
    await chat.cancel()
    await sending
    expect(events.filter((e) => e.type === 'turn-done').map((e) => (e as { reason: string }).reason)).toEqual(['cancelled'])
    expect(events.filter((e) => e.type === 'error')).toEqual([])
  })
})
