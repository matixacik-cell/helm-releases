/**
 * The first note of every chat on both brains: listen to the user, then a short guide to the tools
 * this chat REALLY has right now (built from the same switches that give the brain its tools, so it is
 * never stale). Root cause it fixes: every other note is a per-tool "how to" written as a default
 * ("read the web with these, not the browser panel"), nothing said what each tool is for or that the
 * user's own choice wins, and a tool that was off was simply missing, so the brain guessed and swapped
 * in whatever it had (computer use asked, the browser used). Keep it lean: every chat carries it.
 */

export interface ToolGuideInput {
  brain: 'claude' | 'pi' | 'codex'
  /** Terminal commands (false: a chat that only reads, or a Windows PC without Git Bash). */
  shell: boolean
  /** Why commands do not run here (Pi on Windows without Git Bash), said instead of the Terminal line. */
  shellOff?: string
  /** Can it change files (false: it only reads). */
  edit: boolean
  /** Quick web reading (Claude: WebFetch/WebSearch; Pi: helm-web, which ships with the browser). */
  web: boolean
  browser: boolean
  /** "Control your Chrome" is on: the browser tools drive the user's own Chrome (src/main/chrome). */
  chrome?: boolean
  /** Pi on Windows without Git Bash: the browser and computer arrive as MCP tools, not commands. */
  piTools?: boolean
  /** Pi: computer use is the MCP tool (every chat but the cage), not the `helm-computer` command. */
  piComputerTool?: boolean
  computer: boolean
  overlays?: boolean
  /** Why computer use is not in this chat (Settings off, not on this computer, a chat that only reads). */
  computerOff?: string
  subagents?: boolean
  sites?: boolean
  knowledge?: boolean
  automation?: boolean
  skills?: boolean
  connectors?: boolean
}

export const LISTEN_NOTE = `## Listen first
- Use the tool, app, file, folder, site or method the user names. The tools below are defaults.
- If their choice is off or fails, explain in one line how to enable it and stop. Never substitute without asking.
- If unclear, take the literal reading or ask one question.`

export function toolGuideNote(t: ToolGuideInput): string {
  const c = t.brain === 'claude'
  const x = t.brain === 'codex'
  const lines: string[] = []
  lines.push(t.edit ? `- Files: read and edit (${c ? 'Read, Edit, Write' : x ? 'apply_patch' : 'read, edit, write'}).` : '- Files: read only in this chat.')
  if (t.shell) lines.push(`- Terminal (${c ? 'Bash' : x ? 'shell' : 'bash'}).`)
  else if (t.shellOff) lines.push(`- Terminal: off, ${t.shellOff}.`)
  if (t.web) lines.push(`- Web reading (${c ? 'WebFetch, WebSearch' : x ? 'web_search' : 'helm-web'}): search and read, no clicks or UI.`)
  const browserName = c ? 'mcp__helm-browser__*' : t.piTools ? 'mcp__helm_browser__*' : 'helm-browser'
  lines.push(
    t.browser && t.chrome
      ? `- The user's Chrome (${browserName}): their own Chrome, signed in as them, in your own tab of Chrome's "Tinihero" group (tabs / switch_tab reach their other tabs, run_js runs page JavaScript; each tab you control shows a Stop button). Not desktop apps.`
      : t.browser
        ? `- Built-in browser (${browserName}): websites and local dev servers, in the browser panel. Not desktop apps.`
        : '- Built-in browser: off.'
  )
  // Codex / Antigravity CLI / Copilot CLI: the `computer` tool of the helm-computer MCP server (each names MCP tools its own way).
  const computerName = c ? 'mcp__helm-computer__computer' : t.piTools || t.piComputerTool ? 'mcp__helm_computer__computer' : x ? 'the computer tool of the helm-computer server' : 'helm-computer'
  if (t.computer) {
    // DeepSeek read "browser" as Helm's own and asked helm-browser for help first; its computer tool drives the user's.
    const own = c || x || t.chrome || !(t.piTools || t.piComputerTool)
    const act = own ? 'Batch with act. Draw only in a paint app or page (browser: jspaint.app; opening it gives the canvas ID).'
      : "Batch with act, across apps too. Draw only in a paint app or page (jspaint.app in the user's browser: type it in the address bar). One act with app opens it and draws, without area: it waits for the page and finds the canvas."
    lines.push(`- Computer use (${computerName}): desktop apps. "Open Roblox / Notes / Discord" = that app (open_app), not its website. Never inspect or control apps via shell, AppleScript or cliclick. ${act} Fill photo/file forms in one pass using the best reading. Leave unsubmitted and list only uncertain fields.`)
    if (t.overlays) {
      const look = !c && !x && !t.piComputerTool && !t.piTools ? `helm-computer overlay '{"overlay":{"op":"look"}}'` : '{"action":"overlay","overlay":{"op":"look"}}'
      lines.push(`- For requested screen annotations, ${look} gets IDs. Use show/update/clear by set ID.`)
    }
  } else {
    lines.push(`- Computer use (desktop apps, the screen): off, ${t.computerOff ?? 'not in this chat'}. Asked for it or a desktop app: say so, never use the browser instead.`)
  }
  if (t.sites) lines.push(`- Sites (${c ? 'site_start' : 'helm-sites'}): run a website's dev server.`)
  if (t.subagents) lines.push(t.brain === 'pi' ? '- Subagents (Agent): hand a separate piece of work to a second copy of you.' : '- Subagents (Agent): delegate work to Claude’s built-in agents.')
  if (t.knowledge) lines.push('- Knowledge (knowledge_search): the knowledge bases attached here.')
  if (t.automation) lines.push('- Automations (propose_automation): run something on a schedule.')
  if (t.skills) lines.push("- Skills: the built-in ones, listed below.")
  // Pi loads a connector's tools through tool_search, and the model once searched for the computer tool it already had.
  if (t.connectors) lines.push(t.brain === 'pi'
    ? "- Connectors (other mcp__* tools): the user's own services, loaded with tool_search; use one when they name it. Every tool named above is already loaded: call it directly, never search for it."
    : "- Connectors (other mcp__* tools): the user's own services; use one when they name it.")
  return `${LISTEN_NOTE}\n\n## Your tools in this chat\n${lines.join('\n')}`
}
