/**
 * The silence clock on Claude: the mapper turns keep-alives, retries, thinking blocks,
 * tool calls being written and tool heartbeats into `activity`, and `unstick` cuts a quiet request (carry on in the
 * same turn, or end it honestly). Fake child, hand-made lines; the real program is proved by scripts/e2e-freeze.mjs.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineEvent, TurnActivity } from '@shared/engine'
import { createClaudeEngine } from './index'
import { ClaudeStreamMapper } from './mapper'
import { EventLog, FakeChild, fakeSpawner, loadSegments, type Segment } from './test-helpers'

const S = (o: unknown) => JSON.stringify(o)
const ev = (event: unknown) => S({ type: 'stream_event', event, session_id: 's1', parent_tool_use_id: null })
const acts = (events: EngineEvent[]): TurnActivity[] => events.flatMap((e) => (e.type === 'activity' ? [e.activity] : []))

describe('Claude mapper: signs of life', () => {
  it('keep-alives, retries, thinking blocks and tool heartbeats become activity, never words', () => {
    const m = new ClaudeStreamMapper('c1')
    m.beginTurn()
    const out = [
      { type: 'system', subtype: 'status', status: 'requesting' },
      { type: 'stream_event', event: { type: 'ping' } },
      { type: 'keep_alive' },
      { type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 1000, error_status: 529 },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      { type: 'tool_progress', tool_use_id: 'toolu_1-heartbeat-0', tool_name: 'mcp__blender__get_scene_info', parent_tool_use_id: 'toolu_1', elapsed_time_seconds: 30, heartbeat: true }
    ].flatMap((l) => m.handle(l).events)
    expect(acts(out)).toEqual([
      { kind: 'request' },
      { kind: 'keepalive' },
      { kind: 'keepalive' },
      { kind: 'retry', attempt: 3, of: 11, error: 'error 529' },
      { kind: 'thinking', open: true },
      { kind: 'thinking', open: false },
      { kind: 'tool-wait', tool: 'mcp__blender__get_scene_info', seconds: 30 }
    ])
    expect(out.filter((e) => e.type !== 'activity')).toEqual([])
  })

  it('a long file written in one call: "lines so far" at most once a second, with its file', () => {
    let now = 0
    const m = new ClaudeStreamMapper('c1', undefined, () => now)
    m.beginTurn()
    const out: EngineEvent[] = []
    out.push(...m.handle({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't1', name: 'Write', input: {} } } }).events)
    const part = (s: string) => out.push(...m.handle({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: s } } }).events)
    part('{"file_path":"/p/Hero.tsx","content":"a\\n')
    now = 300
    part('b\\nc\\n')
    now = 1100
    part('d\\n')
    expect(acts(out)).toEqual([
      { kind: 'writing', tool: 'Write', file: '/p/Hero.tsx', lines: 2 },
      { kind: 'writing', tool: 'Write', file: '/p/Hero.tsx', lines: 5 }
    ])
  })
})

let projectDir: string
beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'helm-claude-stall-test-'))
})
afterEach(() => rmSync(projectDir, { recursive: true, force: true }))

/** The first user message gets an answer that starts and then only pings; Helm's interrupt gets an aborted result. */
function stalled(after: Segment[]): Segment[] {
  const init = loadSegments('07-plain-lean-default-model.jsonl')[0]!.lines[0]!
  return [
    { trigger: 'user', lines: [init, S({ type: 'system', subtype: 'status', status: 'requesting', session_id: 's1' }), ev({ type: 'message_start', message: { id: 'msg_1', content: [] } }), ev({ type: 'ping' })] },
    { trigger: 'control_request', lines: [S({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming', session_id: 's1', result: '' })] },
    ...after
  ]
}

function setup(segments: Segment[], opts: { ignoreInterrupt?: boolean } = {}) {
  const child = new FakeChild({ segments, ...opts })
  const engine = createClaudeEngine({ spawn: fakeSpawner([child]).spawn, claudePath: '/fake/claude', sourceEnv: { HOME: '/Users/test', USER: 'test' }, interruptTimeoutMs: 200, stopGraceMs: 20, exitFlushMs: 20 })
  const log = new EventLog()
  const start = () => engine.startChat({ chatId: 'c1', projectDir, access: 'full' }, log.emit)
  return { child, log, start }
}

describe('Claude chat: unstick', () => {
  it('cuts the quiet request and carries on in the SAME turn with the hidden note', async () => {
    const answer = loadSegments('07-plain-lean-default-model.jsonl')[0]!
    const { child, log, start } = setup(stalled([{ trigger: 'user', lines: answer.lines }]))
    const chat = await start()
    const sending = chat.send({ text: 'build the site' })
    await log.waitFor((e) => e.type === 'activity' && e.activity.kind === 'keepalive')
    await chat.unstick!({ note: '(Note from Tinihero: carry on.)' })
    await sending
    const written = child.written.map((m) => (m.type === 'control_request' ? `interrupt` : m.type === 'user' ? `user:${JSON.stringify((m.message as { content: unknown }).content)}` : String(m.type)))
    expect(written.at(-2)).toBe('interrupt')
    expect(written.at(-1)).toContain('(Note from Tinihero: carry on.)')
    // One turn, ended normally by the carried-on answer; the cut is never shown as an error or a Stop.
    expect(log.of('turn-done').map((e) => e.reason)).toEqual(['complete'])
    expect(log.of('error')).toEqual([])
    expect(log.of('message-done').length).toBeGreaterThan(0)
  })

  it('gives up honestly: the error the user reads, and the turn ends as an error (so the user\'s queued question goes out)', async () => {
    const { log, start } = setup(stalled([]))
    const chat = await start()
    const sending = chat.send({ text: 'build the site' })
    await log.waitFor((e) => e.type === 'activity' && e.activity.kind === 'keepalive')
    await chat.unstick!({ error: 'Claude sent nothing for 10 minutes.' })
    await sending
    expect(log.of('error').map((e) => e.message)).toEqual(['Claude sent nothing for 10 minutes.'])
    expect(log.of('turn-done').map((e) => e.reason)).toEqual(['error'])
  })

  it('a CLI that does not answer the interrupt either: stopped, and the turn still ends with the honest error', async () => {
    const { child, log, start } = setup(stalled([]), { ignoreInterrupt: true })
    const chat = await start()
    const sending = chat.send({ text: 'build the site' })
    await log.waitFor((e) => e.type === 'activity' && e.activity.kind === 'keepalive')
    await chat.unstick!({ error: 'Claude sent nothing for 10 minutes.' })
    await sending
    expect(log.of('error').map((e) => e.message)).toEqual(['Claude sent nothing for 10 minutes.'])
    expect(log.of('turn-done').map((e) => e.reason)).toEqual(['error'])
    expect(child.stdinClosed).toBe(true)
  })

  it('Stop pressed while Tinihero is cutting: it ends as the user\'s Stop', async () => {
    const { log, start } = setup(stalled([]))
    const chat = await start()
    const sending = chat.send({ text: 'build the site' })
    await log.waitFor((e) => e.type === 'activity' && e.activity.kind === 'keepalive')
    void chat.unstick!({ note: 'n' })
    await chat.cancel()
    await sending
    expect(log.of('turn-done').map((e) => e.reason)).toEqual(['cancelled'])
  })
})
