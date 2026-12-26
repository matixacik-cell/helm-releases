/**
 * Only for scripts/measure-context.mjs (skipped otherwise): writes a plain chat's exact launch for the real
 * programs, built by the same functions the engines use. HELM_CONTEXT_DUMP=<dir>, HELM_CONTEXT_PI_URL=<fake OpenAI>.
 *   claude-args.json  the Claude program's argv (Helm's MCP servers from this repo's bin folders)
 *   claude-env.json   the CLAUDE_CODE_* switches Helm sets for it (lean context)
 *   pi-args.json      Pi's argv; pi-agent/ its agent folder (a custom server = the fake OpenAI)
 *   codex-prompt.md   the developer instructions Helm gives Codex
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'vitest'
import { STARTER_NOTE, buildStarterContext } from '@shared/starter-note'
import { CUSTOM_PI_PROVIDER } from '@shared/providers'
import { starterSkillsAccess } from '../skills/starter'
import { claudeComputer } from '../computer/engine-glue'
import { buildChildEnv, buildClaudeArgs } from './claude/launch'
import { buildPiArgs, readContextExtensionPath, replyLimitExtensionPath, shellLimitExtensionPath, textToolsExtensionPath, writeAgentConfig } from './pi/config'
import { claudePromptParts, codexPromptParts, piPromptParts, type PromptSwitches } from './prompt-parts'

const dir = process.env.HELM_CONTEXT_DUMP

describe.runIf(!!dir)('context dump for scripts/measure-context.mjs', () => {
  it('writes the launches', () => {
    const out = dir!
    mkdirSync(out, { recursive: true })
    const bin = (s: string) => join(process.cwd(), 'src', 'main', s, 'bin')
    const skills = starterSkillsAccess(join(process.cwd(), 'skills'), [])
    const plain: PromptSwitches = { browser: {}, computer: true, subagents: true, sites: true, automation: true, checklist: true, skillsNote: skills?.note, mac: true }
    const computer = claudeComputer({ binDir: bin('computer') } as Parameters<typeof claudeComputer>[0], 'measure')
    const claudePrompt = buildStarterContext(undefined, claudePromptParts(plain).map((p) => p.text), STARTER_NOTE)
    const claudeArgs = buildClaudeArgs({
      access: 'full',
      systemPrompt: claudePrompt,
      browserBinDir: bin('browser'),
      sitesBinDir: bin('sites'),
      automationBinDir: bin('automations'),
      checklist: { script: join(bin('plan'), 'helm-checklist-mcp.mjs'), nodePath: process.execPath },
      computerMcp: { servers: computer.mcpServers, unasked: computer.unasked }
    })
    writeFileSync(join(out, 'claude-args.json'), JSON.stringify(claudeArgs))
    const childEnv = buildChildEnv({ HOME: '/nonexistent' })
    writeFileSync(join(out, 'claude-env.json'), JSON.stringify(Object.fromEntries(Object.entries(childEnv).filter(([k]) => k.startsWith('CLAUDE_CODE_')))))
    writeFileSync(join(out, 'claude-prompt.md'), claudePrompt)

    const agentDir = join(out, 'pi-agent')
    const model = 'measure-model'
    writeAgentConfig(agentDir, join(out, 'pi-sessions'), '', undefined, { gate: false, custom: { baseUrl: process.env.HELM_CONTEXT_PI_URL ?? 'http://127.0.0.1:9/v1', model } })
    const piPrompt = buildStarterContext(undefined, piPromptParts({ ...plain, plan: true, model: { provider: 'Your server', model } }).map((p) => p.text), STARTER_NOTE)
    const piArgs = buildPiArgs({
      sessionDir: join(out, 'pi-sessions'),
      access: 'full',
      systemPrompt: piPrompt,
      model: `${CUSTOM_PI_PROVIDER}/${model}`,
      shellLimitExtension: shellLimitExtensionPath(agentDir),
      replyLimitExtension: replyLimitExtensionPath(agentDir),
      readContextExtension: readContextExtensionPath(agentDir),
      textToolsExtension: textToolsExtensionPath(agentDir)
    })
    writeFileSync(join(out, 'pi-args.json'), JSON.stringify(piArgs))
    writeFileSync(join(out, 'pi-prompt.md'), piPrompt)
    writeFileSync(join(out, 'codex-prompt.md'), [STARTER_NOTE, ...codexPromptParts({ computer: true }).map((p) => p.text)].join('\n\n'))
  })
})
