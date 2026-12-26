/**
 * Recorded on Codex app-server 0.177.3 through CodexChat against a local
 * scripted model. Only relevant notifications, with scratch paths and ids shortened.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CodexMapper } from './codex-mapper'

it.each([
  ['read', 'The fruit is mango.'],
  ['allow', 'Child finished.'],
  ['refuse', 'Write refused.'],
  ['v2', 'Child finished.']
])('shows only the agent and its report (%s)', (operation, detail) => {
  const mapper = new CodexMapper({ chatId: 'test', model: 'parent' })
  mapper.beginTurn()
  const lines = readFileSync(join(__dirname, 'fixtures', `agent-${operation}.jsonl`), 'utf8').trim().split('\n')
  const mapped = lines.map((line) => {
    const { method, params } = JSON.parse(line)
    return mapper.map(method, params, params.threadId === 'main' ? undefined : params.threadId)
  })
  const events = mapped.flatMap((m) => m.events)
  const task = operation === 'v2' ? 'fruit' : 'Child fixture: check fruit'
  expect(events.filter((e) => e.type === 'tool-start')).toMatchObject([{ title: 'Running a subagent: ' + task }])
  expect(events.filter((e) => e.type === 'tool-end')).toMatchObject([{ title: 'Ran a subagent: ' + task, detail }])
  expect(events.filter((e) => e.type === 'message-done')).toMatchObject([{ text: 'Parent finished.' }])
  expect(mapper.agents.running).toBe(false)
  if (operation === 'read') {
    const spend = mapped.flatMap(({ spend }) => spend ?? [])
    expect(spend.reduce((sum, s) => sum + s.output, 0)).toBe(21)
    expect(spend.filter((s) => s.model === 'gpt-5.5').map((s) => s.output)).toEqual([4, 5])
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(4)
  }
})

it('a partial wait finishes only the right agent, even without child notifications', () => {
  const mapper = new CodexMapper({ chatId: 'test' })
  const item = (data: object) => mapper.map('item/completed', { item: { type: 'collabAgentToolCall', ...data } }).events
  for (const id of ['one', 'two']) item({ id, tool: 'spawnAgent', receiverThreadIds: [id] })
  expect(item({ id: 'bad', tool: 'spawnAgent', status: 'failed' }).at(-1)).toMatchObject({ type: 'tool-end', ok: false })
  expect(item({ id: 'wait', tool: 'wait', agentsStates: {
    one: { status: 'running' }, two: { status: 'completed', message: 'Two finished.' }
  } })).toMatchObject([{ id: 'two', detail: 'Two finished.' }])
  expect(mapper.agents.running).toBe(true)
  expect(mapper.agents.stop(true)).toMatchObject([{ id: 'one', ok: false, summary: 'Stopped' }])
})

it.each(['sendInput', 'interacted'])('tracks a new child turn despite a stale %s receipt and wait', (mode) => {
  const mapper = new CodexMapper({ chatId: 'test' })
  const item = (data: object) => mapper.map('item/completed', { item: { type: 'collabAgentToolCall', ...data } }).events
  const turn = (id: string, method: 'started' | 'completed') =>
    mapper.map('turn/' + method, { turn: { id, status: method === 'started' ? 'inProgress' : 'completed' } }, 'child').events
  const agentsStates = { child: { status: 'completed', message: 'Old answer' } }
  item({ id: 'one', tool: 'spawnAgent', receiverThreadIds: ['child'], prompt: 'Check the file' })
  turn('first', 'started')
  expect(turn('first', 'completed')).toMatchObject([{ id: 'one', type: 'tool-end' }])
  const reopened = mode === 'sendInput'
    ? item({ id: 'two', tool: mode, receiverThreadIds: ['child'], agentsStates })
    : item({ id: 'two', type: 'subAgentActivity', kind: mode, agentThreadId: 'child' })
  expect(mapper.agents.running).toBe(true)
  expect(item({ id: 'previous-wait', tool: 'wait', agentsStates })).toEqual([])
  expect([...reopened, ...turn('second', 'started')]).toMatchObject([{ id: 'one', type: 'tool-start' }])
  expect(mapper.agents.confirmInteraction('child', false)).toEqual([])
  expect(turn('first', 'completed')).toEqual([])
  expect(item({ id: 'wait', tool: 'wait', agentsStates })).toEqual([])
  expect(mapper.agents.running).toBe(true)
  mapper.map('item/completed', { item: { type: 'agentMessage', text: 'New answer' } }, 'child')
  expect(turn('second', 'completed')).toMatchObject([{ id: 'one', type: 'tool-end', detail: 'New answer' }])
  expect(mapper.agents.running).toBe(false)
})

it('does not expect a reply to an ordinary v2 message sent to an idle agent', () => {
  const mapper = new CodexMapper({ chatId: 'test' })
  const item = { type: 'subAgentActivity', id: 'msg', kind: 'interacted', agentThreadId: 'child', agentPath: '/root/reader' }
  expect(mapper.map('item/completed', { item }).events).toEqual([])
  expect(mapper.agents.unconfirmed).toEqual(['child'])
  expect(mapper.agents.confirmInteraction('child', false)).toEqual([])
  expect(mapper.agents.running).toBe(false)
})
