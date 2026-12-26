/**
 * propose_automation for both brains (Electron-free; engines import this). Same
 * pattern as helm-plan / helm-sites: Claude gets a one-tool MCP server
 * (`helm-automation-mcp`), Pi the `helm-automation propose` command on PATH.
 * The tool creates nothing: its answer ends with a marker line that the mappers
 * turn into an `automation-proposal` event (the chat's proposal card).
 */
import { join } from 'node:path'
import { parseProposalReply, type AutomationProposal } from '@shared/automations'
import { parseInstructionsReply, type InstructionsProposal } from '@shared/instructions'
import { parseSetupReply, type SetupProposal } from '@shared/dots'

export interface AutomationTool {
  /** Folder with `helm-automation(-mcp)` (+ .cmd). */
  binDir: string
  /** A Node runtime for the tool (Helm's Node runner). */
  nodePath: string
}

export function automationBinDir(appPath: string): string {
  return join(appPath, 'src', 'main', 'automations', 'bin')
}

export const AUTOMATION_MCP_SERVER = 'helm-automation'
/** Must match bin/lib.mjs TOOL_NAME (a unit test checks). */
export const PROPOSE_TOOL = 'propose_automation'
export const CLAUDE_PROPOSE_TOOL = `mcp__${AUTOMATION_MCP_SERVER}__${PROPOSE_TOOL}`
/** propose_instructions lives on the same server / CLI (bin/lib.mjs INSTRUCTIONS_TOOL). */
export const INSTRUCTIONS_TOOL = 'propose_instructions'
export const CLAUDE_INSTRUCTIONS_TOOL = `mcp__${AUTOMATION_MCP_SERVER}__${INSTRUCTIONS_TOOL}`
/** propose_setup, a dot's setup cards (bin/lib.mjs SETUP_TOOL; listed only with HELM_DOT=1). */
export const SETUP_TOOL = 'propose_setup'
export const CLAUDE_SETUP_TOOL = `mcp__${AUTOMATION_MCP_SERVER}__${SETUP_TOOL}`

/** `helm-automation propose-setup ...`: hidden too; the setup cards show instead. */
export function isSetupCommand(cmd: string): boolean {
  return /^\s*helm-automation\s+propose-setup\b/.test(cmd)
}

/** A dot's setup cards in a tool's answer (its marker line), or undefined. */
export function setupFrom(text: string): SetupProposal | undefined {
  return parseSetupReply(text)
}

export function automationEnv(tool: AutomationTool): Record<string, string> {
  return { HELM_AUTOMATION_NODE: tool.nodePath }
}

/** The `mcpServers` entry for Claude's --mcp-config. */
export function automationMcpServers(binDir: string): Record<string, unknown> {
  return { [AUTOMATION_MCP_SERVER]: { type: 'stdio', command: join(binDir, 'helm-automation-mcp'), args: [] } }
}

/** A bare `helm-automation propose ...` command (a heredoc is fine): its tool row is hidden, the card shows instead. */
export function isProposeCommand(cmd: string): boolean {
  return /^\s*helm-automation\s+propose(?![\w-])/.test(cmd)
}

/** `helm-automation propose-instructions ...`: hidden too; the instructions card shows instead. */
export function isInstructionsCommand(cmd: string): boolean {
  return /^\s*helm-automation\s+propose-instructions\b/.test(cmd)
}

/** The instructions proposal in a tool's answer (its marker line), or undefined. */
export function instructionsFrom(text: string): InstructionsProposal | undefined {
  return parseInstructionsReply(text)
}

/** The proposal in a tool's answer (the marker line), or undefined. */
export function proposalFrom(text: string): AutomationProposal | undefined {
  return parseProposalReply(text)
}

export const AUTOMATION_NOTE_CLAUDE = `## Automations
- Something on a schedule: propose_automation (a card the user confirms). Never set up cron jobs, launchd or scheduled tasks yourself.`

export const AUTOMATION_NOTE_PI = `## Automations
- Something on a schedule: \`helm-automation propose\` with one JSON object on stdin (\`helm-automation help\` shows the fields): a card the user confirms. Never set up cron jobs, launchd or scheduled tasks yourself.`
