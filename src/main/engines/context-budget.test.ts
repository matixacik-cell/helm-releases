/**
 * What Helm itself adds to a plain chat's context, per part and per brain (the context
 * popover said Instructions ~28.9k). A plain chat = Settings' defaults on this Mac: built-in browser,
 * sites, automations, computer use and Helm's built-in skills on; no project file, no knowledge
 * base, no connectors. The brain's own prompt and tool definitions come on top: scripts/measure-context.mjs
 * measures those with the real programs against local stand-ins.
 *
 *   HELM_CONTEXT_TABLE=1 npx vitest run --config config/vitest.config.mts src/main/engines/context-budget.test.ts   prints the table
 *   HELM_CONTEXT_DUMP=<dir> ...                                                    writes each brain's prompt
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { STARTER_NOTE, buildStarterContext } from '@shared/starter-note'
import { REPLY_GUIDE } from '@shared/engine'
import type { Dot } from '@shared/dots'
import { starterSkillsAccess } from '../skills/starter'
import { dotNote } from '../dots/note'
import { claudePromptParts, codexPromptParts, partTokens, piPromptParts, type PromptPart, type PromptSwitches } from './prompt-parts'
import { CLAUDE_DEFERRED_SERVERS, buildClaudeArgs } from './claude/launch'
import { CLAUDE_CHECKLIST_SERVER } from '../plan'
import { checklistTool } from '../plan/bin/checklist.mjs'

const skills = starterSkillsAccess(join(process.cwd(), 'skills'), [])
const plain: PromptSwitches = { browser: {}, computer: true, subagents: true, sites: true, automation: true, checklist: true, skillsNote: skills?.note, mac: true }

const brains: Record<string, PromptPart[]> = {
  claude: [{ name: 'instructions (default)', text: STARTER_NOTE }, ...claudePromptParts(plain)],
  pi: [{ name: 'instructions (default)', text: STARTER_NOTE }, ...piPromptParts({ ...plain, plan: true, model: { provider: 'DeepSeek', model: 'deepseek-chat' } })],
  codex: [{ name: 'instructions (default)', text: STARTER_NOTE }, ...codexPromptParts({ computer: true })],
  // A set-up dot with its computer, desktop, terminal, two other dots and three apps: its brief + the reply guide.
  // Its memory rides in front of each message (dot-memory-cost.test.ts), never in this brief.
  dots: [
    {
      name: 'dot brief',
      text: dotNote({ id: 'd', name: 'Penny', look: { color: 'blue', shape: 'round' }, role: 'Finds films', brain: 'claude', model: '', effort: '', aiChosen: false, connectors: [], watches: [], dir: '/d', setupDone: true, createdAt: 0, updatedAt: 0 } as unknown as Dot, {
        job: 'Find the films on at the cinema this week and tell me the late showings.',
        notes: ['notes/cinemas.md'],
        schedules: ['Fridays at 9:00: this week’s program'],
        brain: 'claude',
        owner: 'Sam',
        apps: ['Gmail', 'Calendar', 'Notion'],
        computer: true,
        terminal: true,
        desktop: true,
        others: ['Ceo', 'Outbound Prospecting']
      })
    },
    { name: 'reply guide', text: REPLY_GUIDE }
  ]
}

const total = (parts: PromptPart[]) => parts.reduce((n, p) => n + partTokens(p.text), 0)

/** Helm's own part of a plain chat, in tokens (about 4 characters each). */
const BUDGET: Record<string, number> = { claude: 1_700, pi: 2_300, codex: 700, dots: 1_000 }

describe('a plain chat carries little of Tinihero’s own text', () => {
  if (process.env.HELM_CONTEXT_TABLE) {
    const names = [...new Set(Object.values(brains).flatMap((ps) => ps.map((p) => p.name)))]
    const row = (cells: string[]) => `| ${cells.join(' | ')} |`
    const lines = [row(['Part', ...Object.keys(brains)]), row(['---', ...Object.keys(brains).map(() => '---:')])]
    for (const n of names) lines.push(row([n, ...Object.values(brains).map((ps) => { const p = ps.find((x) => x.name === n); return p ? String(partTokens(p.text)) : '' })]))
    lines.push(row(['**total**', ...Object.values(brains).map((ps) => `**${total(ps)}**`)]))
    console.log(lines.join('\n'))
  }
  if (process.env.HELM_CONTEXT_DUMP) {
    const dir = process.env.HELM_CONTEXT_DUMP
    mkdirSync(dir, { recursive: true })
    for (const [brain, parts] of Object.entries(brains)) {
      const [first, ...notes] = parts
      writeFileSync(join(dir, `${brain}-prompt.md`), brain === 'codex' || brain === 'dots' ? parts.map((p) => p.text).join('\n\n') : buildStarterContext(undefined, notes.map((p) => p.text), first!.text))
    }
  }

  for (const brain of Object.keys(brains)) {
    it(`${brain}: under ${BUDGET[brain]} tokens`, () => {
      expect(total(brains[brain]!)).toBeLessThanOrEqual(BUDGET[brain]!)
    })
  }

  it('the parts are what the engines join (instructions first, the project file last)', () => {
    const [first, ...notes] = brains.claude!
    const prompt = buildStarterContext('# Project rules', notes.map((p) => p.text), first!.text)
    expect(prompt.startsWith(STARTER_NOTE)).toBe(true)
    expect(prompt.endsWith('# Project rules')).toBe(true)
    expect(prompt).toContain(REPLY_GUIDE)
  })

  it('Claude allows 12 built-in tools and defers the single checklist definition', () => {
    const args = buildClaudeArgs({
      access: 'full', systemPrompt: '',
      checklist: { script: '/fixture/helm-checklist-mcp.mjs', nodePath: process.execPath }
    })
    const builtIns = args[args.indexOf('--tools') + 1]!.split(',')
    expect(builtIns).toHaveLength(12)
    expect(builtIns).not.toContain('TaskCreate')
    expect(CLAUDE_DEFERRED_SERVERS).toContain(CLAUDE_CHECKLIST_SERVER)
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]!)
    expect(config.mcpServers[CLAUDE_CHECKLIST_SERVER]).not.toHaveProperty('alwaysLoad')
    expect(partTokens(JSON.stringify(checklistTool))).toBeLessThan(160)
  })
})
