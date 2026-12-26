/**
 * propose_setup (a dot's setup interview): the third tool on the helm-automation server / CLI,
 * listed only in a dot's chat (HELM_DOT=1). The real CLI + MCP server, the generated copy of
 * src/shared/dots.ts, both mappers turning its answer into setup cards (no tool row), and
 * Claude's guard hook catching every tool in a dot's chat.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { parseSetupReply, setupReply, type SetupProposal } from '@shared/dots'
import { ClaudeStreamMapper } from '../engines/claude/mapper'
import { buildClaudeArgs, claudeGuardHook } from '../engines/claude/launch'
import { PiEventMapper } from '../engines/pi/mapper'
import { CLAUDE_SETUP_TOOL, automationBinDir, isProposeCommand, isSetupCommand } from './tool'

const BIN = join(__dirname, 'bin')
const GOOD: SetupProposal = { cards: [{ kind: 'app', app: 'gmail', why: 'To draft replies' }, { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '9:00' }, task: 'Chase late invoices', why: '' }] }

describe('propose_setup: the tool', () => {
  it('the generated copy of src/shared/dots.ts is fresh (npm run gen:automation-tool)', async () => {
    const mod = await import('node:module')
    if (typeof (mod as { stripTypeScriptTypes?: unknown }).stripTypeScriptTypes !== 'function') return
    const { generate, SOURCE_DOTS, TARGET_DOTS } = await import('../../../scripts/gen-automation-tool.mjs')
    const squeeze = (s: string) => s.replace(/\s+/g, ' ')
    expect(squeeze(readFileSync(TARGET_DOTS, 'utf8'))).toBe(squeeze(generate(readFileSync(SOURCE_DOTS, 'utf8'), 'src/shared/dots.ts')))
  })

  it('the real CLI: only in a dot’s chat, checks cards and times', () => {
    const run = (input: unknown, dot = true) => spawnSync(process.execPath, [join(BIN, 'helm-automation.mjs'), 'propose-setup'], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, HELM_DOT: dot ? '1' : '' } })
    const ok = run(GOOD)
    expect(ok.status).toBe(0)
    expect(parseSetupReply(ok.stdout)).toEqual(GOOD)
    expect(run(GOOD, false).stderr).toMatch(/only for a Hero/)
    expect(run({ cards: [{ kind: 'schedule', schedule: { kind: 'daily', time: '25:00' }, task: 'x' }] }).stderr).toMatch(/not a time/)
  })

  it('the real MCP server lists it only with HELM_DOT=1', () => {
    const lines = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'propose_setup', arguments: GOOD } }
    ]
    const call = (dot: boolean) =>
      execFileSync(process.execPath, [join(BIN, 'helm-automation-mcp.mjs')], { input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n', encoding: 'utf8', env: { ...process.env, HELM_DOT: dot ? '1' : '' } })
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { id: number; result: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean } })
    const on = call(true)
    expect(on[0]!.result.tools!.map((t) => t.name)).toContain('propose_setup')
    expect(parseSetupReply(on[1]!.result.content![0]!.text)).toEqual(GOOD)
    const off = call(false)
    expect(off[0]!.result.tools!.map((t) => t.name)).not.toContain('propose_setup')
    expect(off[1]!.result.isError).toBe(true)
  })
})

describe('propose_setup: the cards, never a tool row', () => {
  it('Claude', () => {
    const m = new ClaudeStreamMapper('dot_1')
    const use = { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: CLAUDE_SETUP_TOOL, input: GOOD }] }, parent_tool_use_id: null, uuid: 'u1' }
    const res = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: setupReply(GOOD) }] }] }, parent_tool_use_id: null, uuid: 'r1' }
    const events = [...m.handle(use).events, ...m.handle(res).events]
    expect(events.filter((e) => e.type === 'tool-start' || e.type === 'tool-end')).toEqual([])
    expect(events).toContainEqual({ type: 'dot-setup', chatId: 'dot_1', id: 't1', proposal: GOOD })
  })

  it('Pi (helm-automation propose-setup with a heredoc)', () => {
    const events: EngineEvent[] = []
    const m = new PiEventMapper({ chatId: 'dot_1', emit: (e) => events.push(e), scrub: (s) => s })
    const command = `helm-automation propose-setup <<'JSON'\n${JSON.stringify(GOOD)}\nJSON`
    expect(isSetupCommand(command)).toBe(true)
    expect(isProposeCommand(command)).toBe(false)
    m.handle({ type: 'tool_execution_start', toolCallId: 'p1', toolName: 'bash', args: { command } })
    m.handle({ type: 'tool_execution_end', toolCallId: 'p1', toolName: 'bash', result: { content: [{ type: 'text', text: setupReply(GOOD) }] }, isError: false })
    expect(events).toEqual([{ type: 'dot-setup', chatId: 'dot_1', id: 'p1', proposal: GOOD }])
  })

  it('Claude: unasked only in a dot’s chat; the guard hook sees every tool there', () => {
    const allowed = (dot: boolean) => {
      const a = buildClaudeArgs({ access: 'ask', systemPrompt: 'x', automationBinDir: automationBinDir('/App'), ...(dot ? { dot: true } : {}) })
      return a[a.indexOf('--allowedTools') + 1]!.split(',')
    }
    expect(allowed(true)).toContain(CLAUDE_SETUP_TOOL)
    expect(allowed(false)).not.toContain(CLAUDE_SETUP_TOOL)
    expect(claudeGuardHook('http://g', false, undefined, true).matcher).toBe('.*')
    expect(claudeGuardHook('http://g', false).matcher).toBe('Bash')
  })
})
