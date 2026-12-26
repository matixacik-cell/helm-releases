/**
 * What the engines need to give their AI the browser. Electron-free.
 *
 * Both brains reach the control API through env vars on their child process:
 *   HELM_BROWSER_URL    http://127.0.0.1:<port>
 *   HELM_BROWSER_TOKEN  random per launch (never log it)
 *   HELM_BROWSER_CHAT   the Helm chat id (picks that chat's browser view)
 *   HELM_BROWSER_NODE   a Node runtime for the tools (Helm passes its own Electron binary)
 * plus `<binDir>` prepended to PATH so `helm-browser` is a plain command.
 *
 * Claude also gets an MCP server (`helm-browser-mcp`) so it sees real tools.
 */
import { join } from 'node:path'
import type { BrowserAccess } from '../../shared/browser'
import { helmToolsEnv } from '../native-tools'

export type { BrowserAccess }

/** `src/main/browser/bin` inside the app folder (`app.getAppPath()` in dev). */
export function browserBinDir(appPath: string): string {
  return join(appPath, 'src', 'main', 'browser', 'bin')
}

export const MCP_SERVER_NAME = 'helm-browser'

/** MCP tool names (must match bin/tools.mjs; a unit test checks). */
export const BROWSER_TOOL_NAMES = [
  'browser_navigate',
  'browser_snapshot',
  'browser_page_text',
  'browser_click',
  'browser_type',
  'browser_press',
  'browser_scroll',
  'browser_screenshot',
  'browser_back',
  'browser_forward',
  'browser_reload',
  'browser_console',
  'browser_network_errors',
  'browser_wait_for'
] as const

/** Several browser steps in one call (bin/lib.mjs BATCH_TOOL), listed wherever the browser tools are. */
export const BATCH_TOOL_NAME = 'browser_batch'

/** Names Claude Code uses for them: mcp__<server>__<tool>. */
export const CLAUDE_BROWSER_TOOLS: string[] = [...BROWSER_TOOL_NAMES, BATCH_TOOL_NAME].map((t) => `mcp__${MCP_SERVER_NAME}__${t}`)

/** "Control your Chrome" only (bin/lib.mjs CHROME_TOOLS; a unit test checks). */
export const CHROME_TOOL_NAMES = ['browser_tabs', 'browser_open_tab', 'browser_switch_tab', 'browser_run_js'] as const
export const CLAUDE_CHROME_TOOLS: string[] = CHROME_TOOL_NAMES.map((t) => `mcp__${MCP_SERVER_NAME}__${t}`)

/** The dots computer's hand-off tool. */
export const HANDOFF_TOOL_NAME = 'browser_needs_you'
export const CLAUDE_DOT_TOOLS = ['dot_terminal', 'dot_desktop', 'dot_note', 'dot_memory', 'dot_apps', 'dot_app', 'dot_approval', 'dot_setup', 'dot_message', 'dot_group', 'dot_create', 'dot_update', 'dot_group_create', 'dot_group_add', 'dot_group_remove']
  .map((tool) => `mcp__${MCP_SERVER_NAME}__${tool}`)
export const CLAUDE_HANDOFF_TOOL = `mcp__${MCP_SERVER_NAME}__${HANDOFF_TOOL_NAME}`

/** Env vars to ADD to an engine child's env (both engines). */
export function browserEnv(access: BrowserAccess, chatId: string): Record<string, string> {
  return {
    HELM_BROWSER_URL: access.url,
    HELM_BROWSER_TOKEN: access.token,
    ...(access.socket ? { HELM_BROWSER_SOCKET: access.socket } : {}),
    HELM_BROWSER_CHAT: chatId,
    HELM_BROWSER_NODE: access.nodePath,
    ...(access.dot ? {
      HELM_DOT_TOOLS: '1',
      HELM_DOT_BROWSER: access.dot.browser ? '1' : '0',
      HELM_DOT_DESKTOP: access.dot.desktop ? '1' : '0',
      HELM_DOT_TERMINAL: access.dot.terminal ? '1' : '0',
      HELM_BROWSER_SOCKET: access.socket ?? ''
    } : {}),
    ...(access.handoff ? { HELM_BROWSER_HANDOFF: '1' } : {}),
    ...(access.chrome ? { HELM_BROWSER_CHROME: '1' } : {}),
    ...helmToolsEnv()
  }
}

/** PATH with the browser tools first. */
export function pathWithBrowserTools(path: string | undefined, binDir: string): string {
  // Windows PATH uses ';' (and drive letters contain ':').
  const sep = process.platform === 'win32' ? ';' : ':'
  const rest = (path ?? '').split(sep).filter((p) => p && p !== binDir)
  return [binDir, ...rest].join(sep)
}

/**
 * Value for Claude's `--mcp-config`. No secret inside: the MCP server inherits
 * HELM_BROWSER_* from Claude's own env.
 */
export function claudeMcpConfig(binDir: string): string {
  return JSON.stringify({
    mcpServers: {
      [MCP_SERVER_NAME]: { type: 'stdio', command: join(binDir, 'helm-browser-mcp'), args: [] }
    }
  })
}

export function codexDotServers(access: BrowserAccess | undefined, chatId: string): Record<string, unknown> {
  if (!access?.dot) return {}
  return {
    [MCP_SERVER_NAME]: {
      command: process.platform === 'win32' ? access.nodePath : join(access.binDir, 'helm-browser-mcp'),
      args: process.platform === 'win32' ? [join(access.binDir, 'helm-browser-mcp.mjs')] : [],
      env: { ...browserEnv(access, chatId), ...(process.platform === 'win32' ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
      startup_timeout_sec: 30,
      tool_timeout_sec: 3600,
      default_tools_approval_mode: 'approve'
    }
  }
}

/** Starter-note lines for Claude (appended to the Helm starter note). The tools describe themselves: only the rules. */
export const BROWSER_NOTE_CLAUDE = `## Built-in browser
- The browser_* tools (mcp__helm-browser__*) drive the browser panel the user sees. Read a page with browser_page_text (all of it in one step, never a screen at a time); act on the refs from browser_snapshot; browser_batch does several steps at once.
- browser_screenshot only when the look matters; phone width: browser_screenshot phone: true (a real 390x844 phone; never start your own Chrome).
- Never type the user's passwords or payment details.`

/** Starter-note lines for DeepSeek/Pi (no MCP: the bash tool runs the helm-browser command). */
export const BROWSER_NOTE_PI = `## Built-in browser
- \`helm-browser\` in bash drives the browser panel the user sees: \`navigate localhost:3000\`, \`page-text\` (ALL of a page's text in one step: read pages with it, never by scrolling), \`snapshot\` (clickable things as refs like [e3]), \`click e3\` or \`click "Sign in"\`, \`type e5 "hello" --submit\`, \`press Enter\`, \`batch '<json steps>'\`, \`console\`. \`helm-browser help\` lists everything.
- \`screenshot\` only when the look matters (prints a file path); \`--phone\` = a real 390x844 phone, never start your own Chrome.
- Never type the user's passwords or payment details.`

/**
 * Reading the web fast (Claude: its WebFetch / WebSearch tools). Research should take
 * 1-3 lookups, not a dozen curl commands (the yapfast question took 34 steps before).
 */
export const WEB_NOTE_CLAUDE = `## Reading the web
- When the user did not say how, read with WebFetch / WebSearch, not curl, git clone or the browser panel (that one is for clicking, signing in or a visual check). A GitHub repo: WebFetch its page once.
- At most three lookups per question, independent ones in the same step; offer details (single issues, docs, source) instead of opening them. Link the pages you used.`

/** Starter-note lines for DeepSeek/Pi: the `helm-web` command (on PATH next to helm-browser). */
export const WEB_NOTE_PI = `## Reading the web
- When the user did not say how, read with \`helm-web fetch <url> [<url> ...]\` (readable text, several pages at once; a GitHub repo URL gives license, platforms, activity and README in ONE call) and \`helm-web search <words>\`, not curl, git clone, the GitHub API or the browser panel (that one is for clicking, signing in or a visual check). Never pipe helm-web into head, sed, grep or python.
- At most three lookups per question, independent ones in the same step; offer details (single issues, docs, source) instead of opening them. Link the pages you used.`

/**
 * Windows without Git Bash: Pi's bash tool has no shell, so no command runs there (not `helm-browser` either).
 * Pi gets the browser as real tools instead, from the MCP server Claude uses.
 */
// Pi names a server's tools with underscores: mcp__helm_browser__browser_navigate.
export const BROWSER_NOTE_PI_TOOLS = BROWSER_NOTE_CLAUDE.replace('mcp__helm-browser__*', 'mcp__helm_browser__*')

/** Said once in the same case, so the model does not keep trying commands and the user learns the fix. */
export const NO_SHELL_NOTE_PI = `## Commands do not run on this PC yet
- Git for Windows is not installed here, so the bash tool cannot run anything. Do not call it. Read, write, edit, grep, find and ls work as usual, and so do the browser tools.
- When a task needs a command (npm, git, python, starting a dev server), tell the user in one sentence: install Git for Windows from https://git-scm.com/download/win (it needs no administrator rights), then restart Tinihero.`
