/**
 * propose_automation for both brains: the tool (real CLI + real MCP server), its
 * argument checks (Helm's own schedule parser, through the generated shared.gen.mjs),
 * the mappers turning its answer into the proposal card, and the launch wiring.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { parseProposalReply, proposalReply, validateProposal, type AutomationProposal } from '@shared/automations'
import { ClaudeStreamMapper } from '../engines/claude/mapper'
import { buildChildEnv, buildClaudeArgs } from '../engines/claude/launch'
import { PiEventMapper } from '../engines/pi/mapper'
import { buildPiEnv } from '../engines/pi/config'
import { APPROVAL_EXTENSION_SOURCE } from '../engines/pi/approval'
import { TOOL_NAME, TOOLS, parseCli, propose } from './bin/lib.mjs'
import { AUTOMATION_NOTE_CLAUDE, AUTOMATION_NOTE_PI, CLAUDE_PROPOSE_TOOL, PROPOSE_TOOL, automationBinDir, isProposeCommand } from './tool'

const BIN = join(__dirname, 'bin')
const GOOD: AutomationProposal = { name: 'Morning site check', prompt: '## Goal\nFind broken links.\n\n## Never\nChange files.', schedule: { kind: 'weekdays', time: '8:00' } }

describe('the generated copy of src/shared/automations.ts', () => {
  it('is fresh (run `node scripts/gen-automation-tool.mjs` after changing the shared file)', async () => {
    const mod = await import('node:module')
    if (typeof (mod as { stripTypeScriptTypes?: unknown }).stripTypeScriptTypes !== 'function') return
    const { generate, TARGET } = await import('../../../scripts/gen-automation-tool.mjs')
    const squeeze = (s: string) => s.replace(/\s+/g, ' ')
    expect(squeeze(readFileSync(TARGET, 'utf8'))).toBe(squeeze(generate()))
  })
})

describe('validateProposal (the tool arguments)', () => {
  it('accepts every schedule kind the editor has and cleans the input', () => {
    expect(validateProposal({ ...GOOD, name: '  Morning\nsite check ', folder: ' /Users/me/sites ' })).toEqual({ ...GOOD, name: 'Morning site check', folder: '/Users/me/sites' })
    for (const schedule of [
      { kind: 'minutes', every: 15 },
      { kind: 'hours', every: 6 },
      { kind: 'daily', time: '9:00' },
      { kind: 'weekly', days: [4, 1, 1], time: '10:30' },
      { kind: 'cron', expr: '0 8 * * 1-5' }
    ]) {
      expect(validateProposal({ ...GOOD, schedule }).schedule.kind).toBe(schedule.kind)
    }
    expect(validateProposal({ ...GOOD, schedule: { kind: 'weekly', days: [4, 1, 1], time: '10:30' } }).schedule).toEqual({ kind: 'weekly', days: [1, 4], time: '10:30' })
    expect(validateProposal({ ...GOOD, folder: 'C:\\Users\\me\\sites' }).folder).toBe('C:\\Users\\me\\sites')
  })

  it('refuses what the editor refuses, in words the AI can fix', () => {
    expect(() => validateProposal({ ...GOOD, name: '' })).toThrow(/name is missing/)
    expect(() => validateProposal({ ...GOOD, prompt: '  ' })).toThrow(/prompt is missing/)
    expect(() => validateProposal({ ...GOOD, schedule: { kind: 'monthly' } })).toThrow(/schedule.kind must be one of/)
    expect(() => validateProposal({ ...GOOD, schedule: undefined })).toThrow(/schedule.kind/)
    expect(() => validateProposal({ ...GOOD, schedule: { kind: 'minutes', every: 7 } })).toThrow(/schedule: Pick every 1, 2, 5/)
    expect(() => validateProposal({ ...GOOD, schedule: { kind: 'daily', time: '25:00' } })).toThrow(/time like 8:00/)
    expect(() => validateProposal({ ...GOOD, schedule: { kind: 'weekly', days: [], time: '8:00' } })).toThrow(/at least one day/)
    expect(() => validateProposal({ ...GOOD, schedule: { kind: 'weekly', days: [9], time: '8:00' } })).toThrow(/0 \(Sunday\) to 6/)
    expect(() => validateProposal({ ...GOOD, schedule: { kind: 'cron', expr: '0 8 * *' } })).toThrow(/5 parts/)
    expect(() => validateProposal({ ...GOOD, folder: 'sites/client' })).toThrow(/full path/)
  })

  it('the answer = plain words + the marker line Tinihero reads back', () => {
    const at = new Date(2026, 10, 7, 12, 0).getTime() // a Saturday
    const text = proposalReply(GOOD, at)
    expect(text).toMatch(/^Shown to the user as an automation card: "Morning site check", every weekday at 8:00 \(first run Mon 8:00\)\./)
    expect(text).toMatch(/Nothing is created yet/)
    expect(parseProposalReply(text)).toEqual(GOOD)
    expect(parseProposalReply('no marker here')).toBeUndefined()
    expect(parseProposalReply('[helm-automation-proposal] {"name":"x"}')).toBeUndefined()
  })
})

describe('the tool (bin/)', () => {
  it('lib.mjs names the same tool as Tinihero and checks with the shared parser', () => {
    expect(TOOL_NAME).toBe(PROPOSE_TOOL)
    // The same server / CLI also carries propose_instructions (Settings > Instructions, src/shared/instructions.ts).
    expect(TOOLS.map((t) => t.name)).toEqual([PROPOSE_TOOL, 'propose_instructions'])
    expect(CLAUDE_PROPOSE_TOOL).toBe('mcp__helm-automation__propose_automation')
    expect(parseProposalReply(propose(GOOD))).toEqual(GOOD)
    expect(() => propose({ ...GOOD, schedule: { kind: 'hours', every: 5 } })).toThrow(/Pick every 1, 2, 3, 4, 6, 8 or 12 hours/)
    expect(parseCli(['help'])).toEqual({ help: true })
    expect(parseCli(['propose'], JSON.stringify(GOOD))).toEqual({ input: GOOD, tool: PROPOSE_TOOL })
    expect(() => parseCli(['propose'], '{oops')).toThrow(/not valid JSON/)
    expect(() => parseCli(['make'], '')).toThrow(/Unknown command/)
  })

  it('the real CLI: JSON on stdin -> the answer; a bad schedule -> exit 1 with the reason', () => {
    const ok = execFileSync(process.execPath, [join(BIN, 'helm-automation.mjs'), 'propose'], { input: JSON.stringify(GOOD), encoding: 'utf8' })
    expect(parseProposalReply(ok)).toEqual(GOOD)
    const bad = spawnSync(process.execPath, [join(BIN, 'helm-automation.mjs'), 'propose'], { input: JSON.stringify({ ...GOOD, schedule: { kind: 'minutes', every: 7 } }), encoding: 'utf8' })
    expect(bad.status).toBe(1)
    expect(bad.stderr).toMatch(/Error: schedule: Pick every/)
  })

  it('the real MCP server lists its tools and answers a call (errors as isError)', () => {
    const lines = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: PROPOSE_TOOL, arguments: GOOD } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: PROPOSE_TOOL, arguments: { ...GOOD, name: '' } } }
    ]
    const out = execFileSync(process.execPath, [join(BIN, 'helm-automation-mcp.mjs')], { input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n', encoding: 'utf8' })
    const res = out.trim().split('\n').map((l) => JSON.parse(l) as { id: number; result: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean } })
    expect(res.find((r) => r.id === 2)!.result.tools!.map((t) => t.name)).toEqual([PROPOSE_TOOL, 'propose_instructions'])
    expect(parseProposalReply(res.find((r) => r.id === 3)!.result.content![0]!.text)).toEqual(GOOD)
    expect(res.find((r) => r.id === 4)!.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/name is missing/) }] })
  })
})

describe('mappers: the answer becomes the proposal card, never a tool row', () => {
  it('Claude', () => {
    const m = new ClaudeStreamMapper('c1')
    const use = { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: CLAUDE_PROPOSE_TOOL, input: GOOD }] }, parent_tool_use_id: null, uuid: 'u1' }
    const res = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: proposalReply(GOOD) }] }] }, parent_tool_use_id: null, uuid: 'r1' }
    const events = [...m.handle(use).events, ...m.handle(res).events]
    expect(events.filter((e) => e.type === 'tool-start' || e.type === 'tool-end')).toEqual([])
    expect(events).toContainEqual({ type: 'automation-proposal', chatId: 'c1', id: 't1', proposal: GOOD })
    // A refused call (bad arguments) shows nothing; the AI fixes it and calls again.
    const m2 = new ClaudeStreamMapper('c1')
    m2.handle(use)
    const failed = { ...res, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'name is missing', is_error: true }] } }
    expect(m2.handle(failed).events).toEqual([])
  })

  it('Pi (helm-automation propose with a heredoc)', () => {
    const events: EngineEvent[] = []
    const m = new PiEventMapper({ chatId: 'c1', emit: (e) => events.push(e), scrub: (s) => s })
    const command = `helm-automation propose <<'JSON'\n${JSON.stringify(GOOD)}\nJSON`
    expect(isProposeCommand(command)).toBe(true)
    expect(isProposeCommand('ls && helm-automation propose')).toBe(false)
    m.handle({ type: 'tool_execution_start', toolCallId: 'p1', toolName: 'bash', args: { command } })
    m.handle({ type: 'tool_execution_end', toolCallId: 'p1', toolName: 'bash', result: { content: [{ type: 'text', text: proposalReply(GOOD) }] }, isError: false })
    expect(events).toEqual([{ type: 'automation-proposal', chatId: 'c1', id: 'p1', proposal: GOOD }])
  })
})

describe('launch wiring', () => {
  const tool = { binDir: automationBinDir('/App'), nodePath: '/App/Helper' }

  it('Claude: the MCP server, never asking on "Ask for approval", its node in the env', () => {
    const a = buildClaudeArgs({ access: 'ask', systemPrompt: 'x', automationBinDir: tool.binDir })
    const cfg = JSON.parse(a[a.indexOf('--mcp-config') + 1]!) as { mcpServers: Record<string, { command: string }> }
    expect(cfg.mcpServers['helm-automation']!.command).toBe(join(tool.binDir, 'helm-automation-mcp'))
    expect(a[a.indexOf('--allowedTools') + 1]).toContain(CLAUDE_PROPOSE_TOOL)
    expect(buildChildEnv({ HOME: '/h' }, undefined, { automation: tool, windows: false }).HELM_AUTOMATION_NODE).toBe('/App/Helper')
    const none = buildClaudeArgs({ access: 'ask', systemPrompt: 'x' })
    expect(none[none.indexOf('--mcp-config') + 1]).not.toContain('helm-automation')
    expect(AUTOMATION_NOTE_CLAUDE).toMatch(/propose_automation/)
  })

  it('Pi: helm-automation on PATH + its node; the heredoc call never asks', () => {
    const env = buildPiEnv({ source: { HOME: '/h' }, agentDir: '/a', token: 't', chatId: 'c1', automation: tool })
    expect(env.HELM_AUTOMATION_NODE).toBe('/App/Helper')
    expect(env.PATH!.split(process.platform === 'win32' ? ';' : ':')[0]).toBe(tool.binDir)
    expect(AUTOMATION_NOTE_PI).toMatch(/helm-automation propose/)
    const src = /function proposeOnly[\s\S]*?\n}\n/.exec(APPROVAL_EXTENSION_SOURCE)![0]
    const proposeOnly = new Function(`${src}; return proposeOnly`)() as (cmd: string) => boolean
    expect(proposeOnly(`helm-automation propose <<'JSON'\n{"name":"a (b) $x"}\nJSON`)).toBe(true)
    expect(proposeOnly('helm-automation help')).toBe(true)
    expect(proposeOnly(`helm-automation propose <<'JSON'\n{}\nJSON\nrm -rf ~\nJSON`)).toBe(false)
    expect(proposeOnly(`helm-automation propose <<JSON\n{}\nJSON`)).toBe(false)
    expect(proposeOnly('helm-automation propose && rm x')).toBe(false)
  })
})
