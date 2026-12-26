/**
 * How Helm launches the Claude CLI: the command line, the clean environment,
 * and the starter context (Helm's note + the project's own CLAUDE.md).
 * Spec: helm-engine-probe/report.md sections A1, A6, A7, A9.
 */
import { readFile } from 'node:fs/promises'
import { join, resolve, relative, isAbsolute } from 'node:path'
import { homedir, userInfo } from 'node:os'
import type { AccessMode, GuardHookRunner, StarterSkillsAccess } from '@shared/engine'
import type { BrowserAccess } from '@shared/browser'
import { CLAUDE_BROWSER_TOOLS, CLAUDE_CHROME_TOOLS, CLAUDE_DOT_TOOLS, CLAUDE_HANDOFF_TOOL, browserEnv, claudeMcpConfig, pathWithBrowserTools } from '../../browser/engine-glue'
import { CLAUDE_SITE_READ_TOOLS, SITES_MCP_SERVER, pathWithSitesTools, sitesEnv, sitesMcpServers } from '../../sites/engine-glue'
import type { SitesAccess } from '@shared/sites'
import type { KnowledgeAccess } from '@shared/knowledge'
import { CLAUDE_KNOWLEDGE_TOOLS, knowledgeEnv, knowledgeMcpServers, pathWithKnowledgeTools } from '../../knowledge/engine-glue'
import { AUTOMATION_MCP_SERVER, CLAUDE_INSTRUCTIONS_TOOL, CLAUDE_PROPOSE_TOOL, CLAUDE_SETUP_TOOL, automationEnv, automationMcpServers, type AutomationTool } from '../../automations/tool'
import { withNativeTools } from '../../native-tools'
import { IS_WIN, appendPath, childPath, windowsBaseEnv } from '../../platform'
import { CLAUDE_CHECKLIST_SERVER, CLAUDE_CHECKLIST_TOOL } from '../../plan'
import { CLAUDE_EDIT_TOOLS } from '../../together/locks'

/** The shell guard's hook: every Bash command asks Helm first (in the cage: every tool). An answer may wait on Helm's card. */
export function claudeGuardHook(url: string, cage: boolean, runner?: GuardHookRunner, all = false): Record<string, unknown> {
  const hook = runner ? { type: 'command', command: guardHookCommand(url, runner) } : { type: 'http', url }
  // A dot's chat: every tool asks too (sending, posting and spending stop for the user's OK, shared/dot-gate.ts).
  return { matcher: cage || all ? '.*' : 'Bash', hooks: [{ ...hook, timeout: 3600, onFailure: 'block' }] }
}

/** A word for the hook's shell (sh, or Git Bash on Windows, which also wants forward slashes). */
const shellWord = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The hook's command line. Exit 2 blocks the tool on every Claude version, so anything that keeps
 * the hook from giving an answer, including its program not starting, has to end up as exit 2.
 * `onFailure: 'block'` adds the case a command cannot handle itself: being timed out.
 */
export function guardHookCommand(url: string, runner: GuardHookRunner, windows = IS_WIN): string {
  const path = (p: string) => shellWord(windows ? p.replace(/\\/g, '/') : p)
  if (runner.native) return `${path(runner.native)} guard-hook ${shellWord(url)}${runner.judge ? ` --judge ${shellWord(runner.judge)}` : ''}${runner.socket ? ` --socket ${shellWord(runner.socket)}` : ''} || exit 2`
  return `ELECTRON_RUN_AS_NODE=1 ${path(runner.node)} ${path(runner.script)} ${shellWord(url)} || exit 2`
}

/** Claude settings `hooks`: ask Helm's lock endpoint before any file edit (Work together). Fails closed like the guard's. */
export function claudeLockHooks(url: string, runner?: GuardHookRunner): Record<string, unknown> {
  // The lock's answer lives in Helm: never judged in the hook.
  const hook = runner ? { type: 'command', command: guardHookCommand(url, { ...runner, judge: undefined, socket: undefined } as GuardHookRunner) } : { type: 'http', url }
  return { hooks: { PreToolUse: [{ matcher: CLAUDE_EDIT_TOOLS.join('|'), hooks: [{ ...hook, timeout: 30, onFailure: 'block' }] }] } }
}

export const DEFAULT_CLAUDE_PATH = '/opt/homebrew/bin/claude'

/**
 * Claude Code's own web tools: one call reads a page (WebFetch) or searches (WebSearch),
 * instead of a dozen curl commands. Verified on the user's subscription login.
 * They only read the web, so "Ask for approval" never asks about them.
 */
export const CLAUDE_WEB_TOOLS = ['WebFetch', 'WebSearch'] as const
/** Claude's own retries of one failing request (2.1.325 reads CLAUDE_CODE_MAX_RETRIES; proved with a fake API). */
export const CLAUDE_MAX_RETRIES = 4
/**
 * Every connector of the user's gets this per-server limit for one tool call: without it a connector tool that never
 * answers held a Claude turn with no end (30+ minutes measured). Claude reads a per-server `timeout` (ms). Helm's own
 * servers keep theirs: Sites waits up to 20 minutes.
 */
export const CONNECTOR_TOOL_TIMEOUT_MS = 10 * 60_000
/** The only tools a Helm chat gets (the first six verified in the probe). */
export const CLAUDE_TOOLS = ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', ...CLAUDE_WEB_TOOLS] as const
/**
 * MCP tools stay out of every request until Claude searches for them (proved free with the real
 * CLI: 32 connector tools sent up front without it, 0 with it, and a deferred tool still called;
 * `node scripts/proof-claude-mcp.mjs`). It only finds tools, so it never needs approval.
 */
export const CLAUDE_TOOL_SEARCH = 'ToolSearch'
/** A chat that only reads: reading and searching only (plus the web and the browser's MCP tools). */
export const CLAUDE_READONLY_TOOLS = ['Read', 'Grep', 'Glob', ...CLAUDE_WEB_TOOLS] as const

/**
 * Plan mode's "here is my plan" tool. Listed always so a chat can switch into plan
 * mode without a restart (`set_permission_mode`); outside plan mode it is never
 * called. Its call reaches Helm as a `can_use_tool` request carrying the plan
 * (verified live on 2.1.319), which becomes the Plan card.
 */
export const CLAUDE_PLAN_TOOL = 'ExitPlanMode'

/**
 * Where plan mode writes its plan file, relative to the project (Claude only accepts
 * a folder inside the project). Inside `.git` so it never shows up as a change.
 * Without this Claude writes to ~/.claude/plans.
 */
export const CLAUDE_PLANS_DIR = '.git/helm-plans'

export interface ClaudeLaunchOptions {
  memoryTools?: boolean
  access: AccessMode
  systemPrompt: string
  model?: string
  /** `--effort` level (low, medium, high, xhigh, max). */
  effort?: string
  noThinking?: boolean
  resumeSessionId?: string
  /**
   * Leave slash commands on. Only for the one-off /compact process: Claude runs
   * "/compact" only when slash commands are enabled (verified on 2.1.319: with
   * --disable-slash-commands it answers "/compact isn't available in this environment.").
   */
  slashCommands?: boolean
  /**
   * With resumeSessionId: keep the conversation only up to this message uuid, as a
   * NEW session (`--resume-session-at <uuid> --fork-session`, verified live on 2.1.319).
   */
  resumeAtMessage?: string
  /** `.git` is a folder in the project: plan files go to `.git/helm-plans`. */
  plansInGit?: boolean
  /** Work together: the chat's lock URL; a PreToolUse HTTP hook asks it before every edit (locks.ts). */
  locksUrl?: string
  /** The shell guard's URL for this chat (a PreToolUse hook on Bash; every tool in a dot's chat). */
  guardUrl?: string
  /** A dot's chat: propose_setup is listed (HELM_DOT=1) and every tool goes through the guard. */
  dot?: boolean
  /** What runs the guard's and the lock's hooks, so a failure to reach Helm blocks the tool. */
  guardRunner?: GuardHookRunner
  /** A hidden test run of a real model: no built-in tools, only the computer MCP server. */
  cage?: boolean
  /** Built-in browser: adds the helm-browser MCP server (and, on "Ask for approval", lets its tools run unasked). */
  browserBinDir?: string
  dotTools?: boolean
  /** The dots computer: the browser's hand-off tool (it only shows the user a card) runs unasked too. */
  browserHandoff?: boolean
  /** "Control your Chrome" is on: its extra tools never ask. */
  browserChrome?: boolean
  /** Omit native subagents for a plan or a chat that only reads. */
  noAgents?: boolean
  /** Sites: adds the helm-sites MCP server (start/stop ask on "Ask for approval"; status/logs/list never ask). */
  sitesBinDir?: string
  /** Knowledge bases: adds the helm-knowledge MCP server (its tools only read, so they never ask). */
  knowledgeBinDir?: string
  /** propose_automation: adds the helm-automation MCP server (it creates nothing, so it never asks). */
  automationBinDir?: string
  checklist?: { script: string; nodePath: string }
  chatSearch?: { nodePath: string; script: string }
  /** Computer use (Mac): the helm-computer MCP server + its tool (Helm asks itself, so never Claude's "Ask for approval"). */
  computerMcp?: { servers: Record<string, unknown>; unasked: string[] }
  /** A chat that only reads: only Read/Grep/Glob. */
  readOnly?: boolean
  /** The user's MCP servers that are on (full definitions: may hold tokens). Never reaches the command line. */
  connectors?: Record<string, Record<string, unknown>>
  /** Writes the MCP config to a private file and returns its path (needed whenever `connectors` has any). */
  writeMcpConfig?: (json: string) => string
  /**
   * Windows: the system prompt is passed as a FILE (`--append-system-prompt-file`):
   * a Windows command line is capped at 32k characters and a project's CLAUDE.md
   * alone may be that long.
   */
  systemPromptFile?: string
  /** Windows: Helm's Electron (runs the MCP tools as Node; the sh wrappers do not run there). */
  nodePath?: string
}

/**
 * Helm's servers whose tools wait behind ToolSearch (named in the first message, loaded when used): rarely
 * needed, and every request would carry their definitions (~1.5k tokens). A dot's automation server stays up
 * front: its setup cards are how a dot starts.
 */
export const CLAUDE_DEFERRED_SERVERS: readonly string[] = [SITES_MCP_SERVER, AUTOMATION_MCP_SERVER, CLAUDE_CHECKLIST_SERVER]

/** Value for --mcp-config: Helm's own servers, plus the user's connectors that are on (Helm's win a name clash). */
export function mcpConfig(opts: Pick<ClaudeLaunchOptions, 'browserBinDir' | 'sitesBinDir' | 'knowledgeBinDir' | 'automationBinDir' | 'computerMcp' | 'nodePath' | 'connectors' | 'dot' | 'chatSearch' | 'checklist'>): string {
  const servers: Record<string, unknown> = {}
  if (opts.browserBinDir) Object.assign(servers, (JSON.parse(claudeMcpConfig(opts.browserBinDir)) as { mcpServers: object }).mcpServers)
  if (opts.sitesBinDir) Object.assign(servers, sitesMcpServers(opts.sitesBinDir))
  if (opts.knowledgeBinDir) Object.assign(servers, knowledgeMcpServers(opts.knowledgeBinDir))
  if (opts.automationBinDir) Object.assign(servers, automationMcpServers(opts.automationBinDir))
  if (opts.computerMcp) Object.assign(servers, opts.computerMcp.servers)
  if (opts.nodePath) {
    // Windows: no sh wrappers; run each server's .mjs on Helm's Electron as Node.
    for (const [name, raw] of Object.entries(servers)) {
      const s = raw as { command: string }
      servers[name] = { type: 'stdio', command: opts.nodePath, args: [`${s.command}.mjs`], env: { ELECTRON_RUN_AS_NODE: '1' } }
    }
  }
  if (opts.chatSearch) servers['helm-chats'] = {
    type: 'stdio', command: opts.chatSearch.nodePath, args: [opts.chatSearch.script], env: { ELECTRON_RUN_AS_NODE: '1' }
  }
  if (opts.checklist) servers[CLAUDE_CHECKLIST_SERVER] = {
    type: 'stdio',
    command: opts.checklist.nodePath,
    args: [opts.checklist.script],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  }
  // Helm's own tools stay loaded up front, except the rarely needed ones; the user's connectors wait behind ToolSearch (proof-claude-mcp.mjs).
  for (const [name, raw] of Object.entries(servers)) {
    const deferred = CLAUDE_DEFERRED_SERVERS.includes(name) && !(opts.dot && name === AUTOMATION_MCP_SERVER)
    servers[name] = deferred ? raw : { ...(raw as object), alwaysLoad: true }
  }
  // The user's connectors: one tool call may take at most CONNECTOR_TOOL_TIMEOUT_MS (a server's own, longer one wins).
  const connectors: Record<string, unknown> = {}
  for (const [name, raw] of Object.entries(opts.connectors ?? {})) {
    const own = (raw as { timeout?: unknown }).timeout
    connectors[name] = typeof own === 'number' && own > CONNECTOR_TOOL_TIMEOUT_MS ? raw : { ...(raw as object), timeout: CONNECTOR_TOOL_TIMEOUT_MS }
  }
  // After the Windows rewrite: that loop is only for Helm's own wrappers.
  return JSON.stringify({ mcpServers: { ...connectors, ...servers } })
}

/** The --mcp-config value: inline for Helm's own servers; a private file once any connector is in it. */
function mcpConfigArg(opts: ClaudeLaunchOptions): string {
  if (opts.cage) return JSON.stringify({ mcpServers: opts.computerMcp?.servers ?? {} })
  const { connectors, writeMcpConfig, ...own } = opts
  if (!connectors || !Object.keys(connectors).length || !writeMcpConfig) return mcpConfig(own)
  return writeMcpConfig(mcpConfig({ ...own, connectors }))
}

/** The tools that run without a question, in every mode. */
export function claudeUnaskedTools(opts: ClaudeLaunchOptions): string[] {
  // Browsing never needs approval (it cannot touch the user's files). Verified: --tools does not hide MCP tools.
  return [
    ...CLAUDE_WEB_TOOLS,
    ...(opts.memoryTools ? ['mcp__helm-memory__read_memory', 'mcp__helm-memory__propose_memory'] : []),
    ...(opts.browserBinDir ? CLAUDE_BROWSER_TOOLS : []),
    ...(opts.dotTools ? CLAUDE_DOT_TOOLS : []),
    ...(opts.browserBinDir && opts.browserHandoff ? [CLAUDE_HANDOFF_TOOL] : []),
    // "Control your Chrome" acts without asking once the user turned it on.
    ...(opts.browserBinDir && opts.browserChrome ? CLAUDE_CHROME_TOOLS : []),
    ...(opts.sitesBinDir ? CLAUDE_SITE_READ_TOOLS : []),
    ...(opts.knowledgeBinDir ? CLAUDE_KNOWLEDGE_TOOLS : []),
    // Proposing an automation only shows a card (the user still clicks Create).
    ...(opts.automationBinDir ? [CLAUDE_PROPOSE_TOOL, CLAUDE_INSTRUCTIONS_TOOL, ...(opts.dot ? [CLAUDE_SETUP_TOOL] : [])] : []),
    ...(opts.chatSearch ? ['mcp__helm-chats__search_chats', 'mcp__helm-chats__read_chat_passage'] : []),
    // Keeping the plan never asks either (it touches nothing of the user's).
    ...(opts.checklist ? [CLAUDE_CHECKLIST_TOOL] : []),
    // Computer use: Helm's own cards ask (first use of an app, risky steps).
    ...(opts.computerMcp?.unasked ?? [])
  ]
}

/** Flags for one long-lived chat process (report A1). */
export function buildClaudeArgs(opts: ClaudeLaunchOptions): string[] {
  const args = [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    ...permissionArgs(opts.access),
    // Lean context: none of the user's settings, hooks, plugins' skills or slash commands, and only the MCP servers the user switched on in Helm.
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    mcpConfigArg(opts),
    ...(opts.slashCommands ? [] : ['--disable-slash-commands']),
    '--tools',
    opts.cage ? '' : opts.dotTools ? CLAUDE_TOOL_SEARCH : [...(opts.readOnly ? CLAUDE_READONLY_TOOLS : [...CLAUDE_TOOLS, ...(opts.noAgents || opts.dot || opts.slashCommands ? [] : ['Agent', 'Task']), CLAUDE_PLAN_TOOL]), CLAUDE_TOOL_SEARCH].join(','),
    ...(opts.systemPromptFile ? ['--append-system-prompt-file', opts.systemPromptFile] : ['--append-system-prompt', opts.systemPrompt])
  ]
  if (opts.access === 'ask') args.push('--allowedTools', claudeUnaskedTools(opts).join(','))
  if (opts.model) args.push('--model', opts.model)
  if (opts.effort) args.push('--effort', opts.effort)
  const preToolUse: unknown[] = [
    ...(opts.guardUrl ? [claudeGuardHook(opts.guardUrl, !!opts.cage, opts.guardRunner, !!opts.dot)] : []),
    ...(opts.locksUrl && !opts.readOnly ? (claudeLockHooks(opts.locksUrl, opts.guardRunner).hooks as { PreToolUse: unknown[] }).PreToolUse : [])
  ]
  const settings = {
    ...(opts.noThinking ? { alwaysThinkingEnabled: false } : {}),
    ...(opts.plansInGit ? { plansDirectory: CLAUDE_PLANS_DIR } : {}),
    // A hook's deny wins over bypassPermissions (verified live on 2.1.319); `{}` back = no opinion.
    ...(preToolUse.length ? { hooks: { PreToolUse: preToolUse } } : {})
  }
  if (Object.keys(settings).length) args.push('--settings', JSON.stringify(settings))
  if (opts.resumeSessionId) {
    args.push('--resume', opts.resumeSessionId)
    if (opts.resumeAtMessage) args.push('--resume-session-at', opts.resumeAtMessage, '--fork-session')
  }
  return args
}

/**
 * - full: edits + commands without prompting (verified, report A6).
 * - ask:  Claude's "manual" mode: every edit or command becomes a
 *         `control_request {subtype:"can_use_tool"}` on stdout, which Helm shows as
 *         an approval card and answers on stdin (verified live on 2.1.319: without
 *         `--permission-prompt-tool stdio` the CLI silently denies instead of asking).
 * Both keep `--permission-prompt-tool stdio`: plan mode's ExitPlanMode always asks,
 * and that question is how Helm receives the plan.
 */
export function permissionArgs(access: AccessMode): string[] {
  return ['--permission-mode', permissionModeFor(access), '--permission-prompt-tool', 'stdio']
}

/** Claude's permission mode for a chat's access level (also sent with `set_permission_mode`). */
export function permissionModeFor(access: AccessMode): 'bypassPermissions' | 'manual' {
  return access === 'full' ? 'bypassPermissions' : 'manual'
}

/** Variables the child may inherit from Helm's own environment. */
const INHERIT = ['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR'] as const

/** Never passed on from Helm's own env, even if Helm itself was started with them (they would bill the API). */
const FORBIDDEN = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const

export interface ChildEnvExtras {
  /**
   * The user CHOSE to run Claude on their own Anthropic API key (Settings > Subscriptions):
   * it goes in as ANTHROPIC_API_KEY (API billing, their account). Otherwise the
   * CLI's own login is used and no key ever reaches it.
   */
  apiKey?: string
  /** Windows: Git Bash (Claude Code needs it: CLAUDE_CODE_GIT_BASH_PATH). */
  gitBash?: string | null
  /** Test seam: which platform's env to build. */
  windows?: boolean
  /** Sites: the MCP server reaches Helm through HELM_SITES_* (+ helm-sites on PATH). */
  sites?: SitesAccess
  /** propose_automation: its MCP server runs on HELM_AUTOMATION_NODE. */
  automation?: AutomationTool
  /** Built-in taste skill: a `node` last on PATH, for a computer with none. */
  nodeFallback?: StarterSkillsAccess['nodeFallback']
  noPythonCache?: boolean
}

/**
 * A clean child environment, `env -i` style (report A1 + A9): an allowlist, so no
 * API keys and none of the CLAUDECODE / CLAUDE_CODE_* vars a parent Claude session leaks.
 */
export function buildChildEnv(
  source: NodeJS.ProcessEnv = process.env,
  browser?: { access: BrowserAccess; chatId: string },
  extras: ChildEnvExtras = {},
  knowledge?: { access: KnowledgeAccess; chatId: string }
): Record<string, string> {
  const windows = extras.windows ?? IS_WIN
  const env: Record<string, string> = {}
  if (windows) {
    // Windows programs need these (TEMP, APPDATA, SystemRoot...); USERPROFILE is "home".
    Object.assign(env, windowsBaseEnv(source))
    if (source.HOME) env.HOME = source.HOME
    env.PATH = childPath(source, 'win32', extras.gitBash)
    if (extras.gitBash) env.CLAUDE_CODE_GIT_BASH_PATH = extras.gitBash
  } else {
    for (const key of INHERIT) {
      const value = source[key]
      if (value) env[key] = value
    }
    env.HOME ??= homedir()
    env.USER ??= safeUsername()
    env.LOGNAME ??= env.USER
    env.LANG ??= 'en_US.UTF-8'
    env.PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
    env.SHELL = '/bin/zsh'
  }
  // Lean context (report A7, combo E): Helm passes the project's CLAUDE.md itself.
  env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = '1'
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
  env.CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS = '1'
  // Claude's own retries of a failing request (default 10, and a quiet service takes 5 to 10 minutes per try: about
  // an hour of "Working"). Helm's silence clock now bounds a quiet turn; fewer tries keep a broken service from
  // looking like work (docs/HANDOFF-freezes.md).
  env.CLAUDE_CODE_MAX_RETRIES = String(CLAUDE_MAX_RETRIES)
  // Claude Code keeps WebSearch behind ToolSearch: a lookup of 2 to 4 s before the first search of a chat. This puts it
  // in the first request (about 215 tokens; 2.1.353, measured on a stand-in). A version without the setting ignores it.
  env.CLAUDE_CODE_UPFRONT_TOOLS = 'WebSearch'
  if (browser) {
    // The MCP server (a child of Claude) reaches the browser through these.
    Object.assign(env, browserEnv(browser.access, browser.chatId))
    env.PATH = pathWithBrowserTools(env.PATH, browser.access.binDir)
  }
  if (extras.sites) {
    Object.assign(env, sitesEnv(extras.sites))
    env.PATH = pathWithSitesTools(env.PATH, extras.sites.binDir)
  }
  if (knowledge) {
    Object.assign(env, knowledgeEnv(knowledge.access, knowledge.chatId))
    env.PATH = pathWithKnowledgeTools(env.PATH, knowledge.access.binDir)
  }
  if (extras.automation) Object.assign(env, automationEnv(extras.automation))
  if (extras.nodeFallback) {
    env.HELM_SKILLS_NODE = extras.nodeFallback.nodePath
    env.PATH = appendPath(env.PATH, extras.nodeFallback.binDir, windows ? 'win32' : 'darwin')
  }
  if (extras.noPythonCache) env.PYTHONDONTWRITEBYTECODE = '1'
  env.PATH = withNativeTools(env.PATH, windows ? 'win32' : 'darwin')
  for (const key of FORBIDDEN) delete env[key]
  if (extras.apiKey) env.ANTHROPIC_API_KEY = extras.apiKey
  return env
}

function safeUsername(): string {
  try {
    return userInfo().username
  } catch {
    return 'user'
  }
}

/** Max size of project context we pass along (a runaway CLAUDE.md should not eat the context). */
const MAX_CONTEXT_CHARS = 32_000

/**
 * The project's own CLAUDE.md (else its AGENTS.md), or undefined. Lines that are just `@some/file.md`
 * (Claude Code's import syntax) are replaced by that file, one level deep, only
 * for files inside the project folder.
 */
export async function readProjectClaudeMd(projectDir: string): Promise<string | undefined> {
  const main = (await readText(join(projectDir, 'CLAUDE.md'))) ?? (await readText(join(projectDir, 'AGENTS.md')))
  if (main === undefined) return undefined
  const lines = await Promise.all(
    main.split('\n').map(async (line) => {
      const match = /^@(\S+)\s*$/.exec(line.trim())
      if (!match?.[1]) return line
      const target = resolve(projectDir, match[1])
      const rel = relative(projectDir, target)
      if (rel.startsWith('..') || isAbsolute(rel)) return line
      const imported = await readText(target)
      return imported === undefined ? line : imported.trim()
    })
  )
  const text = lines.join('\n').trim()
  if (!text) return undefined
  return text.length > MAX_CONTEXT_CHARS ? `${text.slice(0, MAX_CONTEXT_CHARS)}\n\n[...cut, file too long]` : text
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}
