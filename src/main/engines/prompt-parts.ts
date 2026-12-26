/**
 * What Helm adds to each brain's own system prompt, as named parts. ONE place for every engine, so the parts can be
 * measured (context-budget.test.ts, scripts/measure-context.mjs) and stay lean: every chat carries
 * all of them on every request.
 */
import { PLAN_NOTE_CLAUDE, PLAN_NOTE_PI, REPLY_GUIDE } from '@shared/engine'
import { effortNote, modelNote, type ToldEffort } from '@shared/served-model'
import { toolGuideNote } from '@shared/tool-guide'
import { FOLDER_PERMISSION_NOTE, LONG_FILE_NOTE_PI } from '@shared/waits'
import { AUTOMATION_NOTE_CLAUDE, AUTOMATION_NOTE_PI } from '../automations/tool'
import { BROWSER_NOTE_CLAUDE, BROWSER_NOTE_PI, BROWSER_NOTE_PI_TOOLS, NO_SHELL_NOTE_PI, WEB_NOTE_CLAUDE, WEB_NOTE_PI } from '../browser/engine-glue'
import { COMPUTER_NOTE_PI, COMPUTER_NOTE_PI_TOOL, COMPUTER_NOTE_PI_TOOL_CHROME } from '../computer/engine-glue'
import { readerNote } from './reader'
import type { ReaderRole } from '@shared/engine'
import type { KnowledgeAccess } from '@shared/knowledge'
import { knowledgeNote } from '../knowledge/service'
import { SITES_NOTE_CLAUDE, SITES_NOTE_PI } from '../sites/engine-glue'
import { CHECKS_NOTE_PI } from './pi/checks-note'
import { SHELL_LIMIT_NOTE_PI } from './pi/shell-limit'

export interface PromptPart {
  /** Plain name for tables ("browser", "skills list"). */
  name: string
  text: string
}

/** The switches a chat starts with (the same ones that give the brain its tools). */
export interface PromptSwitches {
  role?: ReaderRole | undefined
  browser?: { chrome?: boolean | undefined } | undefined
  computer?: boolean
  computerOff?: string | undefined
  subagents?: boolean
  sites?: boolean
  knowledge?: { bases: KnowledgeAccess['bases']; add?: boolean } | undefined
  automation?: boolean
  checklist?: boolean
  /** The built-in skills' note (empty = none on). */
  skillsNote?: string | undefined
  connectors?: boolean
  /** macOS (the permission-box note). */
  mac?: boolean
  /** The effort level it runs at (Pi's sits in its model line). */
  effort?: ToldEffort | undefined
}

/** The computer tool's `overlay` action exists on the Mac and on Windows (computer/bin/lib.mjs). */
const drawsOnScreen = (mac = process.platform === 'darwin'): boolean => mac || process.platform === 'win32'

const part = (name: string, text: string | undefined | false): PromptPart[] => (text && text.trim() ? [{ name, text }] : [])

export function claudePromptParts(s: PromptSwitches): PromptPart[] {
  const role = s.role
  return [
    ...part('reply guide', REPLY_GUIDE),
    ...part(
      'tool guide',
      toolGuideNote({
        brain: 'claude',
        shell: !role,
        edit: !role,
        web: true,
        browser: !!s.browser,
        chrome: !!s.browser?.chrome,
        computer: !role && !!s.computer,
        overlays: drawsOnScreen(s.mac),
        ...(s.computerOff ? { computerOff: s.computerOff } : {}),
        subagents: !!s.subagents,
        sites: !!s.sites,
        knowledge: !!s.knowledge,
        automation: !!s.automation,
        skills: !!s.skillsNote,
        connectors: !role && !!s.connectors
      })
    ),
    ...part('macOS permission boxes', s.mac && FOLDER_PERMISSION_NOTE),
    ...part('effort', s.effort && effortNote(s.effort)),
    ...part('web reading', WEB_NOTE_CLAUDE),
    ...part('plan', !!s.checklist && !role && PLAN_NOTE_CLAUDE),
    ...part('browser', !!s.browser && BROWSER_NOTE_CLAUDE),
    ...part('sites', !!s.sites && SITES_NOTE_CLAUDE),
    ...part('automations', !!s.automation && AUTOMATION_NOTE_CLAUDE),
    ...part('knowledge', !!s.knowledge && knowledgeNote(s.knowledge.bases, 'claude', !!s.knowledge.add)),
    ...part('skills list', s.skillsNote),
    ...part('reader', !!role && readerNote(role))
  ]
}

export interface PiPromptSwitches extends PromptSwitches {
  /** The model line (provider + model name, and the real one once the server named it). */
  model?: { provider: string; model: string; servedBy?: string | undefined; effort?: ToldEffort | undefined } | undefined
  /** Windows without Git Bash: no shell; the browser and computer arrive as MCP tools. */
  noShell?: boolean
  /** helm-plan is on PATH. */
  plan?: boolean
  /** A hidden test of a real model: computer use stays the `helm-computer` command. */
  cage?: boolean
}

export function piPromptParts(s: PiPromptSwitches): PromptPart[] {
  const role = s.role
  const noShell = !!s.noShell
  return [
    ...part('reply guide', REPLY_GUIDE),
    ...part(
      'tool guide',
      toolGuideNote({
        brain: 'pi',
        shell: !noShell && !role,
        ...(noShell ? { shellOff: 'Git for Windows is missing (see below)', piTools: true } : {}),
        edit: !role,
        web: !!s.browser && !noShell,
        browser: !!s.browser,
        chrome: !!s.browser?.chrome,
        computer: !role && !!s.computer,
        overlays: drawsOnScreen(s.mac),
        ...(s.computer && !s.cage ? { piComputerTool: true } : {}),
        ...(s.computerOff ? { computerOff: s.computerOff } : {}),
        sites: !!s.sites,
        knowledge: !!s.knowledge,
        automation: !!s.automation && !role,
        subagents: !role && !!s.subagents,
        skills: !!s.skillsNote,
        connectors: !role && !!s.connectors
      })
    ),
    ...part('shell time limit', SHELL_LIMIT_NOTE_PI),
    ...part('long files', LONG_FILE_NOTE_PI),
    ...part('macOS permission boxes', s.mac && FOLDER_PERMISSION_NOTE),
    ...part('plan', !!s.plan && !role && PLAN_NOTE_PI),
    // helm-web lives next to helm-browser (same bin folder on PATH).
    ...(noShell
      ? [...part('no shell', NO_SHELL_NOTE_PI), ...part('browser', !!s.browser && BROWSER_NOTE_PI_TOOLS)]
      : s.browser
        ? [...part('web reading', WEB_NOTE_PI), ...part('browser', BROWSER_NOTE_PI)]
        : []),
    ...part('sites', !!s.sites && SITES_NOTE_PI),
    ...part('automations', !!s.automation && !role && AUTOMATION_NOTE_PI),
    ...part('computer', !!s.computer && !role && (s.cage ? COMPUTER_NOTE_PI : s.browser?.chrome ? COMPUTER_NOTE_PI_TOOL_CHROME : COMPUTER_NOTE_PI_TOOL)),
    ...part('checking your work', CHECKS_NOTE_PI),
    ...part('model', s.model && modelNote(s.model)),
    ...part('knowledge', !!s.knowledge && knowledgeNote(s.knowledge.bases, 'pi', !!s.knowledge.add)),
    ...part('skills list', s.skillsNote),
    ...part('reader', !!role && readerNote(role))
  ]
}

export function codexPromptParts(s: Pick<PromptSwitches, 'role' | 'computer' | 'computerOff' | 'effort'>): PromptPart[] {
  const role = s.role
  return [
    ...part('reply guide', REPLY_GUIDE),
    ...part(
      'tool guide',
      toolGuideNote({
        brain: 'codex',
        shell: !role,
        edit: !role,
        web: true,
        browser: false,
        computer: !!s.computer,
        overlays: drawsOnScreen(),
        ...(s.computerOff ? { computerOff: s.computerOff } : {})
      })
    ),
    ...part('effort', s.effort && effortNote(s.effort))
  ]
}

/** Rough tokens (about 4 characters per token, like Helm's other estimates). */
export const partTokens = (text: string): number => Math.ceil(text.length / 4)
