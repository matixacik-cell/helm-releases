/**
 * Claude Code 2.1.348 over ClaudeChat with local scripted responses. Fixtures keep
 * the relevant fields only, replace scratch paths and omit the outer hand-back.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createClaudeEngine } from '.'
import { ClaudeStreamMapper } from './mapper'
import { EventLog, FakeChild, fakeSpawner, fixtureLines } from './test-helpers'

it.each(['read', 'allow', 'refuse'])('one native agent step, including the report (%s)', (operation) => {
  const mapper = new ClaudeStreamMapper('c')
  mapper.beginTurn()
  const mapped = fixtureLines(`agent-${operation}.jsonl`).map((line) => mapper.handle(line))
  const events = mapped.flatMap((m) => m.events)
  expect(events.filter((e) => e.type === 'tool-start')).toMatchObject([{ title: 'Running a subagent: Check fruit' }])
  const report = operation === 'read' ? 'mango' : operation === 'allow' ? 'File created successfully' : 'user said no'
  expect(events.filter((e) => e.type === 'tool-end')).toMatchObject([{ title: 'Ran a subagent: Check fruit', detail: expect.stringContaining(report) }])
  expect(events.some((e) => e.type === 'message-done')).toBe(false)
  expect(mapped.filter((m) => m.controlRequest)).toHaveLength(operation === 'read' ? 0 : 1)
  expect(events.filter((e) => e.type === 'usage').at(-1)).toMatchObject({ turnOutputTokens: 48 })
  expect(mapped.at(-1)?.result?.reason).toBe('complete')
})

it('keeps approval requests even if Claude tags one with a parent tool id', () => {
  const mapper = new ClaudeStreamMapper('c')
  expect(mapper.handle({ type: 'control_request', request_id: 'p', parent_tool_use_id: 'agent', request: { subtype: 'can_use_tool', tool_name: 'Bash' } }).controlRequest).toMatchObject({ requestId: 'p', toolName: 'Bash' })
})

it.each(['deny', 'stop'])('keeps a second background write on the same turn through the last report (%s)', async (answer) => {
  const projectDir = mkdtempSync(join(tmpdir(), 'helm-bg-'))
  const child = new FakeChild()
  const log = new EventLog()
  const engine = createClaudeEngine({ spawn: fakeSpawner([child]).spawn, stopGraceMs: 20 })
  const chat = await engine.startChat({ projectDir, chatId: 'c', access: 'ask' }, log.emit)
  try {
    const done = chat.send({ text: 'Check fruit' })
    await expect.poll(() => child.written.length).toBe(1)
    for (const line of fixtureLines('agent-background.jsonl') as {type: string; request_id?: string}[]) {
      await child.play([JSON.stringify(line)])
      if (line.type !== 'control_request') continue
      expect(log.of('turn-done')).toHaveLength(0)
      expect(log.of('approval-request').at(-1)?.requestId).toBe(line.request_id)
      if (answer === 'stop' && log.of('approval-request').length === 2) {
        await chat.cancel()
        break
      }
      await chat.respond(line.request_id!, false)
    }
    await done
    expect(log.of('approval-done').map((x) => x.allowed)).toEqual([false, false])
    expect(log.of('turn-done')).toMatchObject([{ reason: answer === 'stop' ? 'cancelled' : 'complete' }])
    expect(log.of('tool-start')).toHaveLength(2)
    expect(log.of('tool-end')).toHaveLength(2)
    if (answer === 'stop') expect(child.signals).toEqual(['SIGKILL'])
    else expect(log.of('usage').at(-1)?.turnOutputTokens).toBe(108)
  } finally {
    await chat.dispose()
    rmSync(projectDir, { recursive: true, force: true })
  }
})

it('keeps a late approval after a parent error and reports the error at the end', () => {
  const mapper = new ClaudeStreamMapper('c')
  mapper.beginTurn()
  const lines = fixtureLines('agent-background.jsonl') as { type: string; subtype?: string }[]
  const at = lines.findIndex((line) => line.type === 'control_request')
  for (const line of lines.slice(0, at)) mapper.handle(line)
  expect(mapper.handle({ type: 'result', is_error: true, result: 'Parent failed' }).result).toBeUndefined()
  expect(mapper.handle(lines[at]).controlRequest?.toolName).toBe('Write')
  const rest = lines.slice(at + 1).map((line) => mapper.handle(line))
  expect(rest.filter((r) => r.result)).toHaveLength(1)
  expect(rest.at(-1)?.result).toMatchObject({ reason: 'error', errorMessage: 'Parent failed' })
})
