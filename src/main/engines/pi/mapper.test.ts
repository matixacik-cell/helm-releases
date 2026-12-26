/**
 * Replays the real probe fixtures straight through the mapper.
 */
import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { MSG_BAD_KEY, MSG_UNREACHABLE, makeScrubber } from './errors'
import { PiEventMapper } from './mapper'
import { loadSegments } from './testing/fake-pi'
import { toolTitle } from './tools'

type Json = Record<string, unknown>

function replay(lines: string[], mapper: PiEventMapper) {
  const reasons: string[] = []
  for (const line of lines) {
    const ev = JSON.parse(line) as Json
    if (ev.type === 'response') continue
    const r = mapper.handle(ev)
    if (r) reasons.push(r)
  }
  return reasons
}

function setup(token?: string) {
  const events: EngineEvent[] = []
  const mapper = new PiEventMapper({
    chatId: 'c1',
    emit: (e) => events.push(e),
    scrub: makeScrubber(() => token)
  })
  return { events, mapper }
}

function deltasFor(events: EngineEvent[], messageId: string): string {
  return events
    .filter((e): e is Extract<EngineEvent, { type: 'text-delta' }> => e.type === 'text-delta' && e.messageId === messageId)
    .map((e) => e.text)
    .join('')
}

describe('PiEventMapper with real fixtures', () => {
  const s01 = loadSegments('01-rpc-plain-tools-followup.jsonl')
  const s02 = loadSegments('02-rpc-resume-thinking-abort.jsonl')

  it('plain turn: deltas add up to message-done, usage, settles complete', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    const reasons = replay(s01[1]!.lines, mapper)
    expect(reasons).toEqual(['complete'])
    const done = events.filter((e) => e.type === 'message-done')
    expect(done).toHaveLength(1)
    const d = done[0] as Extract<EngineEvent, { type: 'message-done' }>
    expect(d.text.length).toBeGreaterThan(0)
    expect(deltasFor(events, d.messageId)).toBe(d.text)
    const usage = events.filter((e) => e.type === 'usage')
    expect(usage.at(-1)).toMatchObject({ limitTokens: 1048576 })
    expect((usage.at(-1) as { usedTokens: number }).usedTokens).toBeGreaterThan(1000)
    expect(events.some((e) => e.type === 'error')).toBe(false)
  })

  it('tool turn: read + bash start/end with friendly titles and summaries', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    expect(replay(s01[2]!.lines, mapper)).toEqual(['complete'])
    const starts = events.filter((e) => e.type === 'tool-start')
    expect(starts).toEqual([
      expect.objectContaining({ kind: 'read', title: 'Read index.html', detail: 'index.html' }),
      expect.objectContaining({ kind: 'bash', title: 'Looked through the folder', detail: 'ls' })
    ])
    const ends = events.filter((e) => e.type === 'tool-end')
    expect(ends).toEqual([
      expect.objectContaining({ ok: true, summary: '3 lines' }),
      expect.objectContaining({ ok: true, summary: 'index.html' })
    ])
    // every tool-end matches a tool-start id
    const ids = new Set(starts.map((s) => (s as { id: string }).id))
    for (const e of ends) expect(ids.has((e as { id: string }).id)).toBe(true)
    // the empty "\n\n" pre-tool message never shows up as text
    for (const e of events) {
      if (e.type === 'text-delta' || e.type === 'message-done') expect(e.text.trim().length).toBeGreaterThan(0)
    }
    expect(events.filter((e) => e.type === 'message-done')).toHaveLength(1)
  })

  it('follow-up turn completes on its own', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    expect(replay(s01[3]!.lines, mapper)).toEqual(['complete'])
    expect(events.filter((e) => e.type === 'message-done')).toHaveLength(1)
  })

  it('thinking deltas are not shown as answer text', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    expect(replay(s02[1]!.lines, mapper)).toEqual(['complete'])
    const done = events.find((e) => e.type === 'message-done') as Extract<EngineEvent, { type: 'message-done' }>
    expect(done.text).toBe('I read `index.html` earlier. 17 × 23 = 391.')
    expect(deltasFor(events, done.messageId)).toBe(done.text)
    const allText = events.map((e) => ('text' in e ? e.text : '')).join('')
    expect(allText).not.toContain('17*23 = 391. File read')
  })

  it('abort: cancelled, tool ends not-ok with "Command aborted", no error event', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    expect(replay(s02[2]!.lines, mapper)).toEqual([])
    mapper.markCancelled()
    expect(replay(s02[3]!.lines, mapper)).toEqual(['cancelled'])
    expect(events.filter((e) => e.type === 'tool-start')).toEqual([
      expect.objectContaining({ kind: 'bash', title: 'Ran a quick Python script' })
    ])
    expect(events.filter((e) => e.type === 'tool-end')).toEqual([
      expect.objectContaining({ ok: false, summary: 'Command aborted' })
    ])
    expect(events.some((e) => e.type === 'error')).toBe(false)
  })

  it('unreachable gate: one plain error after the retries, settles error', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    const reasons = replay(loadSegments('03-error-unreachable-port.jsonl')[0]!.lines, mapper)
    expect(reasons).toEqual(['error'])
    expect(events.filter((e) => e.type === 'error')).toEqual([
      { type: 'error', chatId: 'c1', message: MSG_UNREACHABLE }
    ])
    expect(events.some((e) => e.type === 'message-done' || e.type === 'usage')).toBe(false)
  })

  it.each([
    ['429 Too many requests', 'DeepSeek is busy right now.'],
    ['503 Server unavailable', 'DeepSeek couldn’t complete the request (503).'],
    ['Connection error: ECONNREFUSED', 'Couldn’t reach DeepSeek.']
  ])('reports one short Dot error only after retries are exhausted (%s)', (errorMessage, message) => {
    const events: EngineEvent[] = []
    const mapper = new PiEventMapper({ chatId: 'dot_scout', emit: (e) => events.push(e), scrub: (s) => s })
    mapper.beginTurn()
    for (let attempt = 1; attempt <= 3; attempt++) {
      mapper.handle({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage } })
      if (attempt < 3) mapper.handle({ type: 'auto_retry_start', attempt, maxAttempts: 2, errorMessage })
    }
    mapper.handle({ type: 'auto_retry_end', success: false, attempt: 2, finalError: errorMessage })
    expect(events.filter((e) => e.type === 'error')).toEqual([])
    expect(mapper.handle({ type: 'agent_settled' })).toBe('error')
    expect(events.filter((e) => e.type === 'error')).toEqual([{ type: 'error', chatId: 'dot_scout', message }])
  })

  it('bad token: plain key error, settles error', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    expect(replay(loadSegments('04-error-bad-token.jsonl')[0]!.lines, mapper)).toEqual(['error'])
    expect(events.filter((e) => e.type === 'error')).toEqual([{ type: 'error', chatId: 'c1', message: MSG_BAD_KEY }])
  })

  it('write / edit / grep / find: kinds and summaries', () => {
    const { events, mapper } = setup()
    const segs = loadSegments('05-rpc-write-edit-grep-find.jsonl')
    for (const seg of segs) {
      if (seg.stdin.type !== 'prompt') continue
      mapper.beginTurn()
      replay(seg.lines, mapper)
    }
    const starts = events.filter((e) => e.type === 'tool-start') as Extract<EngineEvent, { type: 'tool-start' }>[]
    const ends = events.filter((e) => e.type === 'tool-end') as Extract<EngineEvent, { type: 'tool-end' }>[]
    const byTitle = Object.fromEntries(
      starts.map((s) => [s.title, { kind: s.kind, summary: ends.find((e) => e.id === s.id)?.summary }])
    )
    expect(byTitle).toMatchObject({
      'Found files matching *.html': { kind: 'search', summary: '1 file' },
      'Searched for "<h1"': { kind: 'search', summary: '1 match' },
      'Wrote notes.txt': { kind: 'write', summary: '1 line' },
      'Edited notes.txt': { kind: 'edit', summary: '+1 -1' }
    })
  })

  it('a reply names the model its server says answered (pi-ai responseModel)', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    mapper.handle({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Hi!' }], model: 'bleeding_edge', responseModel: 'DeepSeek-V4.1-Flash', stopReason: 'stop' } })
    mapper.handle({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Same name.' }], model: 'gpt-5.5', stopReason: 'stop' } })
    const done = events.filter((e): e is Extract<EngineEvent, { type: 'message-done' }> => e.type === 'message-done')
    expect(done.map((e) => e.servedBy)).toEqual(['DeepSeek-V4.1-Flash', undefined])
  })

  it('never lets the token through in errors', () => {
    const token = 'sk-test-SECRET-1234567890'
    const { events, mapper } = setup(token)
    mapper.beginTurn()
    mapper.handle({
      type: 'message_end',
      message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: `weird failure with ${token} inside` }
    })
    expect(mapper.handle({ type: 'agent_settled' })).toBe('error')
    expect(JSON.stringify(events)).not.toContain(token)
    expect(JSON.stringify(events)).toContain('[hidden]')
  })
})

describe('browser command titles', () => {
  it('names helm-browser commands in plain words', async () => {
    const { toolTitle } = await import('./tools')
    expect(toolTitle('bash', { command: 'helm-browser navigate http://127.0.0.1:8000 && helm-browser snapshot' })).toBe(
      'Opened http://127.0.0.1:8000 in the browser'
    )
    expect(toolTitle('bash', { command: 'helm-browser click "Say hello"' })).toBe('Clicked Say hello in the browser')
    expect(toolTitle('bash', { command: 'ls -la' })).toBe('Looked through the folder')
  })
})

describe('PiEventMapper with real Pi 1.5.1 runs (bundled Pi on the fake OpenAI server)', () => {
  it('every built-in tool: titles and summaries unchanged, the error read ends not-ok, settles complete', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    const [seg] = loadSegments('06-pi151-tools.jsonl')
    expect(replay(seg!.lines, mapper)).toEqual(['complete'])
    const titles = events.filter((e) => e.type === 'tool-start').map((e) => (e as { title: string }).title)
    expect(titles).toEqual(['Wrote notes.txt', 'Read notes.txt', 'Edited notes.txt', 'Searched for "bye"', 'Found files matching *.txt', 'Looked through the folder', toolTitle('bash', { command: 'echo hi' }), 'Read missing.txt'])
    const ends = events.filter((e) => e.type === 'tool-end') as Extract<EngineEvent, { type: 'tool-end' }>[]
    expect(ends.map((e) => [e.ok, e.summary])).toEqual([
      [true, '2 lines'],
      [true, '2 lines'],
      [true, '+1 -1'],
      [true, '1 match'],
      [true, '1 file'],
      [true, '1 item'],
      [true, 'hi'],
      [false, expect.stringContaining('ENOENT')]
    ])
    const done = events.find((e) => e.type === 'message-done') as Extract<EngineEvent, { type: 'message-done' }>
    expect(deltasFor(events, done.messageId)).toBe(done.text)
    expect(events.filter((e) => e.type === 'usage').length).toBeGreaterThan(0)
    expect(events.some((e) => e.type === 'error')).toBe(false)
  })

  it('a connector: tool search, then the tool it loaded (the approval request is the chat’s, not the mapper’s)', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    const [seg] = loadSegments('07-pi151-mcp-ask.jsonl')
    expect(replay(seg!.lines, mapper)).toEqual(['complete'])
    expect(events.filter((e) => e.type === 'tool-start')).toEqual([
      expect.objectContaining({ kind: 'search', title: 'Looked for tools: weather lookup', tool: 'tool_search' }),
      expect.objectContaining({ kind: 'other', title: 'Used weather lookup in fake', tool: 'mcp__fake__weather_lookup', detail: '{"note":"from helm"}' })
    ])
    expect(events.filter((e) => e.type === 'tool-end').map((e) => (e as { summary?: string }).summary)).toEqual(['1 tool ready', 'fake weather_lookup ran with {"note":"from helm"}'])
    const done = events.find((e) => e.type === 'message-done') as Extract<EngineEvent, { type: 'message-done' }>
    expect(done.text).toContain('fake weather_lookup ran with')
  })

  it('unreachable server: Pi 1.5 adds the cause ("Connection error.: bad port"), still one plain message', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    const [seg] = loadSegments('08-pi151-unreachable.jsonl')
    expect(replay(seg!.lines, mapper)).toEqual(['error'])
    expect(events.filter((e) => e.type === 'error')).toEqual([expect.objectContaining({ message: MSG_UNREACHABLE })])
  })

  it('stop mid-command: "Command aborted", settled with aborted:true, cancelled, no error', () => {
    const { events, mapper } = setup()
    mapper.beginTurn()
    const segs = loadSegments('09-pi151-abort.jsonl')
    expect(replay(segs[0]!.lines, mapper)).toEqual([])
    mapper.markCancelled()
    expect(replay(segs.slice(1).flatMap((s) => s.lines), mapper)).toEqual(['cancelled'])
    const ends = events.filter((e) => e.type === 'tool-end') as Extract<EngineEvent, { type: 'tool-end' }>[]
    expect(ends.at(-1)).toMatchObject({ ok: false, summary: 'Command aborted' })
    expect(events.some((e) => e.type === 'error')).toBe(false)
  })
})
