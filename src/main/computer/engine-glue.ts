/**
 * What the engines need to give their AI the `computer` tool. Electron-free, same
 * pattern as the browser / helpers / knowledge:
 *
 *   HELM_COMPUTER_URL    http://127.0.0.1:<port>
 *   HELM_COMPUTER_TOKEN  random per launch (never log it)
 *   HELM_COMPUTER_CHAT   the Helm chat id
 *   HELM_COMPUTER_NODE   a Node runtime for the tools (Helm's NODE_RUNNER)
 * plus `<binDir>` on PATH so `helm-computer` is a plain command (Pi's bash).
 * Claude gets the `helm-computer` MCP server (one tool, `computer`).
 *
 * Each engine calls ONE function here (claudeComputer / piComputerEnv / codexComputerServers /
 * acpComputerServers), so the launch code only gains one line per engine.
 */
import { localSocketEnv } from '../local-socket'
import { join } from 'node:path'
import { CLAUDE_COMPUTER_TOOL, COMPUTER_MCP_SERVER, type ComputerAccess } from '@shared/computer'

export function computerBinDir(appPath: string): string {
  return join(appPath, 'src', 'main', 'computer', 'bin')
}

/** `images`: a Pi model that sees pictures (HELM_COMPUTER_IMAGES=1: screenshots come back as pictures, not text). */
export function computerEnv(access: ComputerAccess, chatId: string, images = false): Record<string, string> {
  return {
    HELM_COMPUTER_URL: access.url,
    HELM_COMPUTER_TOKEN: access.token,
    ...localSocketEnv('computer'),
    HELM_COMPUTER_CHAT: chatId,
    HELM_COMPUTER_NODE: access.nodePath,
    ...(images ? { HELM_COMPUTER_IMAGES: '1' } : {})
  }
}

/** PATH with `helm-computer` in it (first). */
export function pathWithComputerTools(path: string | undefined, binDir: string): string {
  const sep = process.platform === 'win32' ? ';' : ':'
  const rest = (path ?? '').split(sep).filter((p) => p && p !== binDir)
  return [binDir, ...rest].join(sep)
}

/** How another program starts Helm's helm-computer MCP server. */
export interface ComputerMcpLaunch {
  command: string
  args: string[]
  env: Record<string, string>
}

/**
 * helm-computer as a server a subscription program starts itself (Codex, Antigravity CLI, Copilot CLI).
 * The env goes on the server: those programs never hand their own environment to it.
 * - Mac: the sh wrapper (it sets ELECTRON_RUN_AS_NODE itself).
 * - Windows, `via: 'node'` (Codex): Helm's Electron runs the .mjs, ELECTRON_RUN_AS_NODE in the env.
 * - Windows, `via: 'wrapper'` (ACP programs): the .cmd wrapper, because an ACP program may drop
 *   ELECTRON_RUN_AS_NODE from a server's env (Gemini CLI did: its "dangerous variable" list),
 *   and Helm's Electron would then open as an app.
 */
export function computerMcpLaunch(access: ComputerAccess, chatId: string, via: 'node' | 'wrapper', platform: NodeJS.Platform = process.platform): ComputerMcpLaunch {
  const env = computerEnv(access, chatId)
  if (platform !== 'win32') return { command: join(access.binDir, 'helm-computer-mcp'), args: [], env }
  if (via === 'wrapper') return { command: join(access.binDir, 'helm-computer-mcp.cmd'), args: [], env }
  return { command: access.nodePath, args: [join(access.binDir, 'helm-computer-mcp.mjs')], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } }
}

/** One ACP `mcpServers` entry (stdio: name, command, args, env as name/value pairs). */
export interface AcpMcpServer {
  name: string
  command: string
  args: string[]
  env: { name: string; value: string }[]
}

/** Antigravity CLI / Copilot CLI (session/new and session/load): Helm's helm-computer server, or none. */
export function acpComputerServers(access: ComputerAccess | undefined, chatId: string, platform: NodeJS.Platform = process.platform): AcpMcpServer[] {
  if (!access) return []
  const l = computerMcpLaunch(access, chatId, 'wrapper', platform)
  return [{ name: COMPUTER_MCP_SERVER, command: l.command, args: l.args, env: Object.entries(l.env).map(([name, value]) => ({ name, value })) }]
}

/**
 * Codex (ChatGPT): the thread's `config.mcp_servers` entry (proved on Codex 0.173: the server
 * starts with the thread, `mcpServerStatus/list` shows it connected with its one tool).
 * - `tool_timeout_sec`: an approval card may wait a long time; Codex's default is 60 s.
 * - `default_tools_approval_mode: 'approve'`: Codex never asks for this tool; ComputerService asks
 *   the user itself (Settings, Ask for approval, the safety rules) and refuses acting in plan mode.
 *   ('prompt' was tried on the real Codex 0.173: with access `full`, approval policy "never", Codex
 *   refused every call with "required approval, which is disabled".)
 */
export function codexComputerServers(access: ComputerAccess | undefined, chatId: string, platform: NodeJS.Platform = process.platform): Record<string, unknown> {
  if (!access) return {}
  const l = computerMcpLaunch(access, chatId, 'node', platform)
  return {
    [COMPUTER_MCP_SERVER]: { command: l.command, args: l.args, env: l.env, startup_timeout_sec: 30, tool_timeout_sec: 3600, default_tools_approval_mode: 'approve' }
  }
}

/** Claude: its MCP server entry, the tool that never goes through Claude's own "Ask for approval" (Helm asks itself), and its env. */
export function claudeComputer(access: ComputerAccess | undefined, chatId: string): { mcpServers: Record<string, unknown>; unasked: string[]; env: Record<string, string> } {
  if (!access) return { mcpServers: {}, unasked: [], env: {} }
  return {
    mcpServers: { [COMPUTER_MCP_SERVER]: { type: 'stdio', command: join(access.binDir, 'helm-computer-mcp'), args: [] } },
    unasked: [CLAUDE_COMPUTER_TOOL],
    env: computerEnv(access, chatId)
  }
}

/** Pi: env vars + PATH for `helm-computer` (added to Pi's env). */
export function piComputerEnv(env: Record<string, string>, access: ComputerAccess | undefined, chatId: string, images = false): void {
  if (!access) return
  Object.assign(env, computerEnv(access, chatId, images))
  env.PATH = pathWithComputerTools(env.PATH, access.binDir)
}

/**
 * The few starter-note lines Pi needs (Claude reads the tool's own description instead). Tuned on real
 * DeepSeek runs: it read, acted one step per turn and went
 * checking its work in other apps, so the note shows a whole job as one batch and says when to stop.
 */
export const COMPUTER_NOTE_PI_MAC = `## Mac apps
- \`helm-computer tree Notes\` reads an app once as a short list of elements with ids (e12). \`helm-computer apps\` lists open apps; skip it when you know the app.
- Do the whole job in ONE batch, up to 20 actions: \`helm-computer act '{"app":"TextEdit","actions":[{"do":"open_app","app":"TextEdit"},{"do":"click","id":"e12"},{"do":"type","text":"A line"},{"do":"key","keys":"cmd+s"}]}'\` (\`helm-computer help\` lists the actions).
- Its reply says what changed (New, Changed, Gone, "Now in"). Read that instead of the tree; read the tree again only for the ids of something new.
- When the reply shows it worked, you are done: say so and stop. Do not check again in Finder or another app, and do not use helm-plan for a short job.
- A password field: \`helm-computer sign_in Chrome\` signs in with the user's saved login. Never ask for a password, never type one or a card number.`

/** The same lines for a Windows PC: Windows apps and Ctrl instead of Cmd. */
export const COMPUTER_NOTE_PI_WINDOWS = COMPUTER_NOTE_PI_MAC.replace('## Mac apps', '## Windows apps')
  .replace('tree Notes', 'tree Notepad')
  .replace(/TextEdit/g, 'Notepad')
  .replace('cmd+s', 'ctrl+s')
  .replace('in Finder', 'in File Explorer')

export const COMPUTER_NOTE_PI = process.platform === 'win32' ? COMPUTER_NOTE_PI_WINDOWS : COMPUTER_NOTE_PI_MAC

/**
 * Windows without Git Bash: Pi's bash tool has no shell there, so helm-computer cannot run. Pi gets the
 * same MCP server Claude uses instead (one tool, computer, which describes itself).
 */
export const COMPUTER_NOTE_PI_TOOL_WINDOWS = `## Windows apps
- The computer tool (mcp__helm_computer__computer) is loaded: call it directly, there is nothing to look up first. It reads and controls the apps on this PC. The user's own Chrome or Edge is one of them: a site, a new tab or a paint page there is this tool's job from start to end. A whole job in ONE call with several actions; when its reply shows the job worked, say so and stop.
- A password field: {"action":"sign_in","app":"Chrome"} signs in with the user's saved login. Never ask for a password, never type one or a card number.`

/** Every Pi chat on a Mac uses the computer tool too (the cage keeps \`helm-computer\` in bash: COMPUTER_NOTE_PI). */
export const COMPUTER_NOTE_PI_TOOL_MAC = COMPUTER_NOTE_PI_TOOL_WINDOWS.replace('## Windows apps', '## Mac apps').replace('the apps on this PC', 'the apps on this Mac').replace('Chrome or Edge', 'Chrome or Safari')

export const COMPUTER_NOTE_PI_TOOL = process.platform === 'win32' ? COMPUTER_NOTE_PI_TOOL_WINDOWS : COMPUTER_NOTE_PI_TOOL_MAC

/** "Control your Chrome" is on: helm-browser drives the user's own Chrome, so nothing here may send Chrome elsewhere. */
export const COMPUTER_NOTE_PI_TOOL_CHROME = COMPUTER_NOTE_PI_TOOL.replace(/ The user's own Chrome or \w+ is one of them: .*? from start to end\./, '')
