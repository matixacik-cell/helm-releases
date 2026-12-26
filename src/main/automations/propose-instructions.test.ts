/**
 * propose_instructions (Settings > Instructions "Create with Helm"): the second tool
 * on the helm-automation server / CLI. The real CLI + MCP server, the generated
 * copy of src/shared/instructions.ts, the Pi approval shape, both mappers turning
 * its answer into the instructions card (no tool row), and Claude's never-ask list.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { instructionsReply, parseInstructionsReply, type InstructionsProposal } from '@shared/instructions'
import { ClaudeStreamMapper } from '../engines/claude/mapper'
import { buildClaudeArgs } from '../engines/claude/launch'
import { PiEventMapper } from '../engines/pi/mapper'
import { APPROVAL_EXTENSION_SOURCE } from '../engines/pi/approval'
import { INSTRUCTIONS_TOOL as LIB_TOOL, parseCli, proposeInstructions } from './bin/lib.mjs'
import { CLAUDE_INSTRUCTIONS_TOOL, INSTRUCTIONS_TOOL, automationBinDir, isInstructionsCommand, isProposeCommand } from './tool'

const BIN = join(__dirname, 'bin')
const GOOD: InstructionsProposal = { sections: { about: '- Runs a bakery in Austin.', talk: '- Short answers, plain English.' } }

describe('propose_instructions: the tool', () => {
  it('the generated copy of src/shared/instructions.ts is fresh (npm run gen:automation-tool)', async () => {
    const mod = await import('node:module')
    if (typeof (mod as { stripTypeScriptTypes?: unknown }).stripTypeScriptTypes !== 'function') return
    const { generate, SOURCE_INSTRUCTIONS, TARGET_INSTRUCTIONS } = await import('../../../scripts/gen-automation-tool.mjs')
    const squeeze = (s: string) => s.replace(/\s+/g, ' ')
    expect(squeeze(readFileSync(TARGET_INSTRUCTIONS, 'utf8'))).toBe(squeeze(generate(readFileSync(SOURCE_INSTRUCTIONS, 'utf8'), 'src/shared/instructions.ts')))
  })

  it('lib.mjs: same name as Tinihero, checks the arguments, CLI parsing', () => {
    expect(LIB_TOOL).toBe(INSTRUCTIONS_TOOL)
    expect(CLAUDE_INSTRUCTIONS_TOOL).toBe('mcp__helm-automation__propose_instructions')
    expect(parseInstructionsReply(proposeInstructions(GOOD))).toEqual(GOOD)
    expect(() => proposeInstructions({ sections: { vibe: 'x' } })).toThrow(/Unknown section/)
    expect(parseCli(['propose-instructions'], JSON.stringify(GOOD))).toEqual({ input: GOOD, tool: INSTRUCTIONS_TOOL })
  })

  it('the real CLI and the real MCP server', () => {
    const ok = execFileSync(process.execPath, [join(BIN, 'helm-automation.mjs'), 'propose-instructions'], { input: JSON.stringify(GOOD), encoding: 'utf8' })
    expect(parseInstructionsReply(ok)).toEqual(GOOD)
    const bad = spawnSync(process.execPath, [join(BIN, 'helm-automation.mjs'), 'propose-instructions'], { input: JSON.stringify({ sections: {} }), encoding: 'utf8' })
    expect(bad.status).toBe(1)
    expect(bad.stderr).toMatch(/at least one section/)
    const lines = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: INSTRUCTIONS_TOOL, arguments: GOOD } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: INSTRUCTIONS_TOOL, arguments: { sections: { other: 'word '.repeat(700) } } } }
    ]
    const out = execFileSync(process.execPath, [join(BIN, 'helm-automation-mcp.mjs')], { input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n', encoding: 'utf8' })
    const res = out.trim().split('\n').map((l) => JSON.parse(l) as { id: number; result: { content?: { text: string }[]; isError?: boolean } })
    expect(parseInstructionsReply(res.find((r) => r.id === 2)!.result.content![0]!.text)).toEqual(GOOD)
    expect(res.find((r) => r.id === 3)!.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/under about 400 words/) }] })
  })
})

describe('propose_instructions: the card, never a tool row', () => {
  it('Claude', () => {
    const m = new ClaudeStreamMapper('c1')
    const use = { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: CLAUDE_INSTRUCTIONS_TOOL, input: GOOD }] }, parent_tool_use_id: null, uuid: 'u1' }
    const res = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: instructionsReply(GOOD) }] }] }, parent_tool_use_id: null, uuid: 'r1' }
    const events = [...m.handle(use).events, ...m.handle(res).events]
    expect(events.filter((e) => e.type === 'tool-start' || e.type === 'tool-end')).toEqual([])
    expect(events).toContainEqual({ type: 'instructions-proposal', chatId: 'c1', id: 't1', proposal: GOOD })
  })

  it('Pi (helm-automation propose-instructions with a heredoc), never confused with propose', () => {
    const events: EngineEvent[] = []
    const m = new PiEventMapper({ chatId: 'c1', emit: (e) => events.push(e), scrub: (s) => s })
    const command = `helm-automation propose-instructions <<'JSON'\n${JSON.stringify(GOOD)}\nJSON`
    expect(isInstructionsCommand(command)).toBe(true)
    expect(isProposeCommand(command)).toBe(false)
    m.handle({ type: 'tool_execution_start', toolCallId: 'p1', toolName: 'bash', args: { command } })
    m.handle({ type: 'tool_execution_end', toolCallId: 'p1', toolName: 'bash', result: { content: [{ type: 'text', text: instructionsReply(GOOD) }] }, isError: false })
    expect(events).toEqual([{ type: 'instructions-proposal', chatId: 'c1', id: 'p1', proposal: GOOD }])
  })

  it('never asks: Claude lists it as unasked on "Ask for approval"; Pi lets the heredoc shape through', () => {
    const a = buildClaudeArgs({ access: 'ask', systemPrompt: 'x', automationBinDir: automationBinDir('/App') })
    expect(a[a.indexOf('--allowedTools') + 1]).toContain(CLAUDE_INSTRUCTIONS_TOOL)
    const src = /function proposeOnly[\s\S]*?\n}\n/.exec(APPROVAL_EXTENSION_SOURCE)![0]
    const proposeOnly = new Function(`${src}; return proposeOnly`)() as (cmd: string) => boolean
    expect(proposeOnly(`helm-automation propose-instructions <<'JSON'\n{"sections":{"about":"x"}}\nJSON`)).toBe(true)
    expect(proposeOnly(`helm-automation propose-instructions <<'JSON'\n{}\nJSON\nrm -rf ~\nJSON`)).toBe(false)
  })
})
