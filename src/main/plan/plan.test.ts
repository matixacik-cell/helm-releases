/**
 * The AI's plan from both brains: Claude's TaskCreate / TaskUpdate (shapes recorded
 * live on Claude Code 2.1.319), Pi's helm-plan command (the real CLI), and the
 * engine plumbing around them (flags, env, notes, approvals).
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLAN_NOTE_CLAUDE, PLAN_NOTE_PI, type EngineEvent } from '@shared/engine'
import { ClaudeStreamMapper, taskTodos } from '../engines/claude/mapper'
import { buildClaudeArgs } from '../engines/claude/launch'
import { PiEventMapper } from '../engines/pi/mapper'
import { buildPiEnv } from '../engines/pi/config'
import { APPROVAL_EXTENSION_SOURCE } from '../engines/pi/approval'
import { toolTitle } from '../engines/pi/tools'
import { oneShotArgs } from '../engines/claude'
import { piOneShotArgs } from '../engines/pi'
import { FakeEngine } from '@shared/fake-engine'
import { applyPlanCommand, formatPlan } from './bin/plan-lib.mjs'
import { CLAUDE_CHECKLIST_TOOL, isPlanCommand, mentionsPlan, parsePlanOutput, planBinDir, planCommandTitle, planFile } from './index'

const BIN = join(__dirname, 'bin')

/** One `assistant` line with a tool_use block + its `user` tool_result line, as Claude 2.1.319 streams them. */
function claudeCall(id: string, name: string, input: object, result: object, content: string) {
  return [
    { type: 'assistant', message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null, uuid: `u-${id}` },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, parent_tool_use_id: null, tool_use_result: result, uuid: `r-${id}` }
  ]
}

describe('Claude: TaskCreate / TaskUpdate -> plan events', () => {
  it('maps the recorded calls to merge events and shows no tool row for them', () => {
    const m = new ClaudeStreamMapper('c1')
    const lines = [
      ...claudeCall('t1', 'TaskCreate', { subject: 'Gather bread ingredients', description: 'x' }, { task: { id: '1', subject: 'Gather bread ingredients', description: 'x' } }, 'Task #1 created successfully: Gather bread ingredients'),
      ...claudeCall('t2', 'TaskCreate', { subject: 'Mix and knead', description: 'y' }, { task: { id: '2', subject: 'Mix and knead' } }, 'Task #2 created successfully: Mix and knead'),
      ...claudeCall('t3', 'TaskUpdate', { taskId: '1', status: 'in_progress' }, { success: true, taskId: '1', updatedFields: ['status'], statusChange: { from: 'pending', to: 'in_progress' } }, 'Updated task #1 status'),
      ...claudeCall('t4', 'TaskUpdate', { taskId: '1', status: 'completed' }, { success: true, taskId: '1', statusChange: { from: 'in_progress', to: 'completed' } }, 'Updated task #1 status'),
      ...claudeCall('t5', 'TaskList', {}, { tasks: [] }, 'No tasks'),
      ...claudeCall('t6', 'Read', { file_path: '/x/a.txt' }, { type: 'text', file: { numLines: 3 } }, 'abc')
    ]
    const events = lines.flatMap((l) => m.handle(l).events)
    const todos = events.filter((e): e is Extract<EngineEvent, { type: 'todos' }> => e.type === 'todos')
    expect(todos.map((t) => t.items)).toEqual([
      [{ id: '1', text: 'Gather bread ingredients', status: 'pending' }],
      [{ id: '2', text: 'Mix and knead', status: 'pending' }],
      [{ id: '1', status: 'in_progress' }],
      [{ id: '1', status: 'done' }]
    ])
    expect(todos.every((t) => t.mode === 'merge')).toBe(true)
    const starts = events.filter((e) => e.type === 'tool-start')
    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({ title: 'Read a.txt', tool: 'Read' })
    expect(events.filter((e) => e.type === 'tool-end')).toHaveLength(1)
    // A plan call cut off by a stop leaves no dangling row to close.
    m.handle({ type: 'assistant', message: { id: 'm9', role: 'assistant', content: [{ type: 'tool_use', id: 't9', name: 'TaskUpdate', input: { taskId: '2', status: 'in_progress' } }] }, parent_tool_use_id: null })
    expect(m.flushOpen().filter((e) => e.type === 'tool-end')).toEqual([])
  })

  it('reads the id from the text when the structured result is missing; deleted = removed; failed calls are ignored', () => {
    expect(taskTodos('TaskCreate', { subject: 'Ship it' }, undefined, [{ type: 'text', text: 'Task #7 created successfully: Ship it' }])).toEqual([{ id: '7', text: 'Ship it', status: 'pending' }])
    expect(taskTodos('TaskUpdate', { taskId: 3, status: 'deleted' }, {}, '')).toEqual([{ id: '3', status: 'removed' }])
    expect(taskTodos('TaskUpdate', { taskId: '3', subject: 'Renamed' }, {}, '')).toEqual([{ id: '3', text: 'Renamed' }])
    expect(taskTodos('TaskUpdate', { taskId: '3' }, {}, '')).toBeUndefined()
    const m = new ClaudeStreamMapper('c1')
    const [use, res] = claudeCall('t1', 'TaskCreate', { subject: 'A' }, {}, 'error')
    m.handle(use)
    const failed = { ...res!, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'boom', is_error: true }] } }
    expect(m.handle(failed).events).toEqual([])
  })

  it('the checklist runs without asking; read-only helpers do not get it', () => {
    const a = buildClaudeArgs({ access: 'ask', systemPrompt: 'x', checklist: { script: join(BIN, 'helm-checklist-mcp.mjs'), nodePath: process.execPath } })
    expect(a[a.indexOf('--tools') + 1]).not.toMatch(/TaskCreate|TaskUpdate|TaskList|TaskGet/)
    expect(a[a.indexOf('--allowedTools') + 1]).toBe(`WebFetch,WebSearch,${CLAUDE_CHECKLIST_TOOL}`)
    const ro = buildClaudeArgs({ access: 'ask', systemPrompt: 'x', readOnly: true })
    expect(ro[ro.indexOf('--tools') + 1]).not.toMatch(/Task/)
    expect(ro[ro.indexOf('--allowedTools') + 1] ?? '').not.toMatch(/Task/)
    expect(PLAN_NOTE_CLAUDE).toMatch(/multi-step work/)
  })

  it('reports the full checklist after an accepted tool call and supports clearing it', () => {
    const calls = [
      { steps: [{ text: 'Read the recipe', status: 'done' }, { text: 'Bake', status: 'in_progress' }] },
      { steps: [] },
      { steps: [{ text: 'Invalid', status: 'unknown' }] }
    ]
    const messages = calls.map((args, index) => ({ jsonrpc: '2.0', id: index + 1, method: 'tools/call', params: { name: 'checklist', arguments: args } }))
    const result = execFileSync(process.execPath, [join(BIN, 'helm-checklist-mcp.mjs')], {
      input: messages.map(message => JSON.stringify(message)).join('\n') + '\n', encoding: 'utf8', timeout: 5000
    }).trim().split('\n').map(line => JSON.parse(line).result)
    expect(result.map(r => !!r.isError)).toEqual([false, false, true])
    const mapper = new ClaudeStreamMapper('c')
    const events = calls.flatMap((args, index) => {
      const [use, response] = claudeCall(String(index), CLAUDE_CHECKLIST_TOOL, args, result[index], result[index].content[0].text)
      const block = response!.message.content[0]!
      const reply = { ...response, message: { ...response!.message, content: [{ ...block, is_error: result[index].isError }] } }
      return [...mapper.handle(use).events, ...mapper.handle(reply).events]
    })
    expect(events).toEqual([
      { type: 'todos', chatId: 'c', mode: 'replace', items: [{ id: '1', text: 'Read the recipe', status: 'done' }, { id: '2', text: 'Bake', status: 'in_progress' }] },
      { type: 'todos', chatId: 'c', mode: 'replace', items: [] }
    ])
  })
})

describe('helm-plan (Pi)', () => {
  it('plan-lib: set / start / done / add / undo / remove / clear, and the printout', () => {
    let items = applyPlanCommand([], 'set', ['Read the code', ' Make   the change ', 'Test it'])
    expect(items.map((i) => i.id)).toEqual(['1', '2', '3'])
    items = applyPlanCommand(items, 'start', ['1'])
    items = applyPlanCommand(items, 'done', ['1'])
    items = applyPlanCommand(items, 'start', ['#2'])
    items = applyPlanCommand(items, 'add', ['Write it up'])
    expect(formatPlan(items)).toBe('Plan: 1 of 4 done\n[x] 1. Read the code\n[>] 2. Make the change\n[ ] 3. Test it\n[ ] 4. Write it up')
    expect(applyPlanCommand(items, 'show', [])).toBe(items)
    expect(applyPlanCommand(applyPlanCommand(items, 'undo', ['1']), 'remove', ['4']).map((i) => `${i.id}:${i.status}`)).toEqual(['1:pending', '2:in_progress', '3:pending'])
    expect(formatPlan(applyPlanCommand(items, 'clear', []))).toBe('Plan: (empty)')
    expect(() => applyPlanCommand(items, 'done', ['9'])).toThrow(/no item 9/)
    expect(() => applyPlanCommand(items, 'set', [])).toThrow(/Give the plan items/)
    expect(() => applyPlanCommand(items, 'frobnicate', [])).toThrow(/Unknown command/)
  })

  it('the real CLI keeps the plan in HELM_PLAN_FILE and prints what Tinihero parses back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-plan-'))
    const file = planFile(dir, 'chat_1/x')
    expect(file).toBe(join(dir, 'chat_1_x.json'))
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [join(BIN, 'helm-plan.mjs'), ...args], { env: { HELM_PLAN_FILE: file, PATH: process.env.PATH ?? '' }, encoding: 'utf8' })
    run('set', 'Write the page', 'Check the docs')
    run('start', '1')
    const out = run('done', '1')
    expect(parsePlanOutput(out)).toEqual([
      { id: '1', text: 'Write the page', status: 'done' },
      { id: '2', text: 'Check the docs', status: 'pending' }
    ])
    expect(JSON.parse(readFileSync(file, 'utf8')).items).toHaveLength(2)
    expect(() => execFileSync(process.execPath, [join(BIN, 'helm-plan.mjs'), 'show'], { env: { PATH: '' }, stdio: 'pipe' })).toThrow()
    expect(execFileSync(process.execPath, [join(BIN, 'helm-plan.mjs'), 'help'], { encoding: 'utf8' })).toMatch(/helm-plan set/)
  })

  it('parsePlanOutput reads the LAST checklist and ignores other output', () => {
    expect(parsePlanOutput('Plan: 0 of 1 done\n[ ] 1. A\nPlan: 1 of 1 done\n[x] 1. A\n')).toEqual([{ id: '1', text: 'A', status: 'done' }])
    expect(parsePlanOutput('Error: There is no item 4')).toBeUndefined()
    expect(parsePlanOutput('Plan: (empty)')).toEqual([])
  })

  it('Pi mapper: a bare helm-plan call has no tool row and becomes the whole plan; a chained one keeps its row', () => {
    const events: EngineEvent[] = []
    const m = new PiEventMapper({ chatId: 'c1', emit: (e) => events.push(e), scrub: (s) => s })
    m.beginTurn()
    const plan = 'Plan: 0 of 2 done\n[>] 1. Write the page\n[ ] 2. Fetch the docs'
    m.handle({ type: 'tool_execution_start', toolCallId: 'a', toolName: 'bash', args: { command: 'helm-plan set "Write the page" "Fetch the docs"' } })
    m.handle({ type: 'tool_execution_end', toolCallId: 'a', toolName: 'bash', isError: false, result: { content: [{ type: 'text', text: plan }] } })
    expect(events).toEqual([
      { type: 'todos', chatId: 'c1', mode: 'replace', items: [{ id: '1', text: 'Write the page', status: 'in_progress' }, { id: '2', text: 'Fetch the docs', status: 'pending' }] }
    ])
    events.length = 0
    m.handle({ type: 'tool_execution_start', toolCallId: 'b', toolName: 'bash', args: { command: 'npm test && helm-plan done 2' } })
    m.handle({ type: 'tool_execution_end', toolCallId: 'b', toolName: 'bash', isError: false, result: { content: [{ type: 'text', text: 'ok\nPlan: 2 of 2 done\n[x] 1. Write the page\n[x] 2. Fetch the docs' }] } })
    expect(events.map((e) => e.type)).toEqual(['tool-start', 'todos', 'tool-end'])
    // The shared plain-English title (src/shared/step-titles.ts) names the chain.
    expect(events[0]).toMatchObject({ tool: 'bash', title: 'Ran the tests' })
    // A failed helm-plan (bad item) changes nothing.
    events.length = 0
    m.handle({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'bash', args: { command: 'helm-plan done 9' } })
    m.handle({ type: 'tool_execution_end', toolCallId: 'c', toolName: 'bash', isError: true, result: { content: [{ type: 'text', text: 'Error: There is no item 9' }] } })
    m.closeOpenTools('stopped')
    expect(events).toEqual([])
  })

  it('titles, command checks, env, PATH, and Ask for approval lets a bare helm-plan run unasked', () => {
    expect(planCommandTitle('helm-plan set "a" "b"')).toBe('Wrote a plan')
    expect(planCommandTitle('helm-plan done 2')).toBe('Checked off a plan step')
    expect(toolTitle('bash', { command: 'helm-plan start 2' })).toBe('Started a plan step')
    expect(isPlanCommand('helm-plan set "Read (the) code"')).toBe(false)
    expect(isPlanCommand('  helm-plan show ')).toBe(true)
    expect(isPlanCommand('helm-plan done 1; rm -rf /')).toBe(false)
    expect(mentionsPlan('npm test && helm-plan done 2')).toBe(true)
    expect(mentionsPlan('echo helm-planner')).toBe(false)
    expect(planBinDir('/app')).toBe(join('/app', 'src', 'main', 'plan', 'bin'))
    const env = buildPiEnv({ source: { HOME: '/h', USER: 'u' }, agentDir: '/a', token: 't', chatId: 'chat_9', plan: { binDir: '/helm/plan-bin', nodePath: '/helm/node', plansDir: '/data/plans' } })
    expect(env.HELM_PLAN_FILE).toBe(join('/data/plans', 'chat_9.json'))
    expect(env.HELM_PLAN_NODE).toBe('/helm/node')
    expect(env.PATH!.split(process.platform === 'win32' ? ';' : ':')[0]).toBe('/helm/plan-bin')
    const re = new RegExp(/BROWSER_ONLY = (\/.*\/);/.exec(APPROVAL_EXTENSION_SOURCE)![1]!.slice(1, -1))
    expect(re.test('helm-plan done 2')).toBe(true)
    expect(re.test('helm-plan done 2 && rm x')).toBe(false)
    expect(PLAN_NOTE_PI).toMatch(/helm-plan set/)
  })
})

describe('recap one-shot', () => {
  it('Claude: haiku, no tools, no MCP, none of the user\'s settings, nothing saved', () => {
    const a = oneShotArgs('haiku')
    expect(a.slice(0, 3)).toEqual(['-p', '--model', 'haiku'])
    expect(a[a.indexOf('--tools') + 1]).toBe('')
    expect(a[a.indexOf('--setting-sources') + 1]).toBe('')
    expect(a[a.indexOf('--mcp-config') + 1]).toBe('{"mcpServers":{}}')
    expect(a).toContain('--no-session-persistence')
    expect(a).toContain('--strict-mcp-config')
  })
  it('Pi: print mode, no tools, no session, thinking off, the chat\'s model', () => {
    const a = piOneShotArgs('helm-custom/fake-coder')
    expect(a).toEqual(expect.arrayContaining(['-p', '--no-session', '--no-tools', '--no-extensions', '--no-context-files']))
    expect(a[a.indexOf('--thinking') + 1]).toBe('off')
    expect(a[a.indexOf('--model') + 1]).toBe('helm-custom/fake-coder')
    expect(piOneShotArgs(undefined)).not.toContain('--model')
  })
  it('the FakeEngine answers with a canned recap', async () => {
    expect(await new FakeEngine({ stepMs: 0 }).oneShot({ prompt: 'x\nTask: Make a page\n', cwd: '/' })).toMatch(/You asked: Make a page/)
  })
})
