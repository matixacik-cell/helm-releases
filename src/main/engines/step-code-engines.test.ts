/** Real edits become code cards with the right lines, from the shapes the two brains really send (see their fixtures). */
import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { ClaudeStreamMapper } from './claude/mapper'
import { PiEventMapper } from './pi/mapper'

type Ev<T extends EngineEvent['type']> = Extract<EngineEvent, { type: T }>

function claude(name: string, input: Record<string, unknown>, result: unknown, ok = true) {
  const m = new ClaudeStreamMapper('c')
  m.beginTurn()
  const start = m.handle({ type: 'assistant', message: { id: 'a', content: [{ type: 'tool_use', id: 't', name, input }] } }).events[0] as Ev<'tool-start'>
  const end = m.handle({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: !ok, content: 'done' }] }, tool_use_result: result }).events[0] as Ev<'tool-end'>
  return { start, end }
}

describe('Claude', () => {
  it('an Edit: the lines at once, the real numbers with the result', () => {
    const { start, end } = claude('Edit', { file_path: '/w/notes.txt', old_string: 'hello', new_string: 'bye' }, { structuredPatch: [{ oldStart: 4, newStart: 4, lines: ['-hello', '+bye'] }] })
    expect(start.code).toMatchObject({ file: 'notes.txt', adds: 1, dels: 1 })
    expect(start.code!.hunks![0]!.lines[0]!.oldNo).toBeUndefined()
    expect(end.code!.hunks![0]!.lines).toEqual([{ kind: 'del', text: 'hello', oldNo: 4 }, { kind: 'add', text: 'bye', newNo: 4 }])
  })
  it('a Write: green, and the result says it is new', () => {
    const { start, end } = claude('Write', { file_path: '/w/a.txt', content: 'one\ntwo' }, { type: 'create', structuredPatch: [] })
    expect(start.code).toMatchObject({ adds: 2, dels: 0 })
    expect(end.code).toMatchObject({ adds: 2, isNew: true })
  })
  it('a Write over a file shows the real change', () => {
    const { end } = claude('Write', { file_path: '/w/a.txt', content: 'two' }, { type: 'update', structuredPatch: [{ oldStart: 1, newStart: 1, lines: ['-one', '+two'] }] })
    expect(end.code).toMatchObject({ adds: 1, dels: 1, isNew: false })
  })
  it('a Write with the same text changed nothing: no green lines', () => {
    const { end } = claude('Write', { file_path: '/w/a.txt', content: 'same\nlines' }, { type: 'update', structuredPatch: [] })
    expect(end.code).toEqual({ file: 'a.txt', adds: 0, dels: 0, isNew: false })
  })
  it('a secret file never carries its contents', () => {
    const { start, end } = claude('Edit', { file_path: '/w/.env', old_string: 'K=hush', new_string: 'K=quiet' }, { structuredPatch: [{ oldStart: 1, newStart: 1, lines: ['-K=hush', '+K=quiet'] }] })
    expect(JSON.stringify([start.code, end.code])).not.toMatch(/hush|quiet/)
    expect(end.code).toMatchObject({ adds: 1, dels: 1, secret: true })
  })
  it('other tools have no code', () => {
    expect(claude('Read', { file_path: '/w/a.txt' }, {}).start.code).toBeUndefined()
  })
  it('turn tokens add up per API message and start over each turn', () => {
    const m = new ClaudeStreamMapper('c')
    m.beginTurn()
    const delta = (n: number) => ({ type: 'stream_event', event: { type: 'message_delta', usage: { input_tokens: 10, output_tokens: n } } })
    const start = (id: string) => m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id } } })
    const tokens = (o: { events: EngineEvent[] }) => (o.events[0] as Ev<'usage'>).turnOutputTokens
    start('m1')
    expect(tokens(m.handle(delta(100)))).toBe(100)
    expect(tokens(m.handle(delta(150)))).toBe(150)
    start('m2')
    expect(tokens(m.handle(delta(20)))).toBe(170)
    m.beginTurn()
    start('m3')
    expect(tokens(m.handle(delta(5)))).toBe(5)
  })
})

function pi() {
  const events: EngineEvent[] = []
  const m = new PiEventMapper({ chatId: 'c', emit: (e) => events.push(e), scrub: (s) => s.replaceAll('sk-private', '[hidden]') })
  m.beginTurn()
  const of = <T extends EngineEvent['type']>(t: T) => events.filter((e) => e.type === t) as Ev<T>[]
  return { m, of }
}

describe('Pi', () => {
  it("an edit: edits[] at once, details.diff's numbers at the end, scrubbed", () => {
    const { m, of } = pi()
    const args = { path: 'notes.txt', edits: [{ oldText: 'hello sk-private', newText: 'bye' }] }
    m.handle({ type: 'tool_execution_start', toolCallId: 't', toolName: 'edit', args })
    expect(of('tool-start')[0]!.code).toMatchObject({ file: 'notes.txt', adds: 1, dels: 1 })
    expect(JSON.stringify(of('tool-start')[0]!.code)).not.toContain('sk-private')
    m.handle({ type: 'tool_execution_end', toolCallId: 't', toolName: 'edit', isError: false, result: { content: [{ type: 'text', text: 'ok' }], details: { diff: '-1 hello sk-private\n+1 bye' } } })
    expect(of('tool-end')[0]!.code!.hunks![0]!.lines).toEqual([{ kind: 'del', text: 'hello [hidden]', oldNo: 1 }, { kind: 'add', text: 'bye', newNo: 1 }])
  })
  it('the older single-edit args work too', () => {
    const { m, of } = pi()
    m.handle({ type: 'tool_execution_start', toolCallId: 't', toolName: 'edit', args: { path: 'a', oldText: 'x', newText: 'y' } })
    expect(of('tool-start')[0]!.code).toMatchObject({ adds: 1, dels: 1 })
  })
  it('a write is green, a failed edit carries nothing new', () => {
    const { m, of } = pi()
    m.handle({ type: 'tool_execution_start', toolCallId: 'w', toolName: 'write', args: { path: 'a.txt', content: 'one\ntwo' } })
    expect(of('tool-start')[0]!.code).toMatchObject({ adds: 2, dels: 0 })
    m.handle({ type: 'tool_execution_end', toolCallId: 'w', toolName: 'write', isError: true, result: { content: [{ type: 'text', text: 'no' }] } })
    expect(of('tool-end')[0]!.code).toBeUndefined()
  })
  it('turn tokens add up from what Pi reports, and drop when it reports none', () => {
    const { m, of } = pi()
    const end = (usage: unknown) => m.handle({ type: 'message_end', message: { role: 'assistant', content: [], usage } })
    end({ totalTokens: 50, output: 30 })
    end({ totalTokens: 90, output: 12 })
    expect(of('usage').map((u) => u.turnOutputTokens)).toEqual([30, 42])
    const fresh = pi()
    fresh.m.handle({ type: 'message_end', message: { role: 'assistant', content: [], usage: { totalTokens: 50 } } })
    expect(fresh.of('usage')[0]!.turnOutputTokens).toBeUndefined()
  })
})
