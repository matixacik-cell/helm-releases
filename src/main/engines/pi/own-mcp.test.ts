/**
 * A Windows PC without Git Bash: Pi's bash tool has no shell, so the browser and computer use
 * reach Pi as MCP tools instead of `helm-browser` / `helm-computer` commands.
 */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BROWSER_NOTE_PI_TOOLS, NO_SHELL_NOTE_PI } from '../../browser/engine-glue'
import { COMPUTER_NOTE_PI_MAC, COMPUTER_NOTE_PI_TOOL, COMPUTER_NOTE_PI_TOOL_CHROME, COMPUTER_NOTE_PI_WINDOWS } from '../../computer/engine-glue'
import { APPROVAL_EXTENSION_SOURCE } from './approval'
import { buildPiArgs } from './config'
import { isPrivateEnvName, piOwnMcpServers, withHiddenEnv } from './mcp'

const tool = (env: Record<string, string>) => ({ binDir: '/bin-dir', nodePath: '/helm/electron', env })

describe("Tinihero's own tools as MCP servers for Pi", () => {
  it('runs each server on Tinihero\'s Electron, declared directly, with its own variables', () => {
    const s = piOwnMcpServers({ 'helm-browser': tool({ HELM_BROWSER_URL: 'http://127.0.0.1:1', HELM_BROWSER_TOKEN: 'a$b' }), 'helm-computer': tool({ HELM_COMPUTER_TOKEN: '!x' }) })
    expect(Object.keys(s)).toEqual(['helm-browser', 'helm-computer'])
    expect(s['helm-browser']).toEqual({
      command: '/helm/electron',
      args: [join('/bin-dir', 'helm-browser-mcp.mjs')],
      // Pi reads `$` and a leading `!` in a value as its own syntax: both are escaped.
      env: { HELM_BROWSER_URL: 'http://127.0.0.1:1', HELM_BROWSER_TOKEN: 'a$$b', ELECTRON_RUN_AS_NODE: '1' },
      exposure: 'direct'
    })
    expect((s['helm-computer'] as { env: Record<string, string> }).env.HELM_COMPUTER_TOKEN).toBe('$!x')
  })

  it('only the tools this chat has', () => {
    expect(piOwnMcpServers({})).toEqual({})
    expect(Object.keys(piOwnMcpServers({ 'helm-computer': tool({}) }))).toEqual(['helm-computer'])
  })

  it('keeps its variables when everything private in Pi\'s environment is blanked for servers', () => {
    const own = piOwnMcpServers({ 'helm-browser': tool({ HELM_BROWSER_TOKEN: 't' }) })
    const hidden = withHiddenEnv(own, ['HELM_BROWSER_TOKEN', 'HELM_GUARD_URL', 'GEMINI_API_KEY'].filter(isPrivateEnvName))
    expect((hidden['helm-browser'] as { env: Record<string, string> }).env).toMatchObject({ HELM_BROWSER_TOKEN: 't', HELM_GUARD_URL: '', GEMINI_API_KEY: '' })
  })

  it('names every MCP tool in --tools, or Pi would not declare the direct ones', () => {
    const base = { sessionDir: '/s', access: 'full' as const, systemPrompt: '', mcpExtension: '/agent/extensions/helm-mcp.js' }
    expect(buildPiArgs({ ...base, ownMcp: true }).at(buildPiArgs(base).indexOf('--tools') + 1)).toBe(
      'read,bash,edit,write,grep,find,ls,tool_search,mcp__*,list_mcp_resources,list_mcp_resource_templates,read_mcp_resource'
    )
    expect(buildPiArgs(base).join(' ')).not.toContain('mcp__*')
    expect(buildPiArgs({ ...base, ownMcp: true, plan: true }).join(' ')).not.toContain('mcp__*')
  })

  it('with no connector there is nothing to look up: no tool search', () => {
    const args = buildPiArgs({ sessionDir: '/s', access: 'full', systemPrompt: '', mcpExtension: '/agent/extensions/helm-mcp.js', ownMcp: true, noToolSearch: true })
    expect(args.join(' ')).not.toMatch(/tool.search/)
    expect(args[args.indexOf('--tools') + 1]).toContain('mcp__*')
    expect(args).toContain('builtin:mcp')
  })

  it('"Ask for approval" lets Tinihero\'s own tools through only when Tinihero registered them', () => {
    expect(APPROVAL_EXTENSION_SOURCE).toContain('process.env.HELM_OWN_MCP === "1"')
    const own = /^mcp__helm[-_](?:browser|computer|memory|chats)__/
    expect(APPROVAL_EXTENSION_SOURCE).toContain(own.source)
    // Pi names a server's tools with underscores.
    expect(own.test('mcp__helm_browser__browser_click')).toBe(true)
    expect(own.test('mcp__helm_computer__computer')).toBe(true)
    expect(own.test('mcp__helm_memory__propose_memory')).toBe(true)
    expect(own.test('mcp__helm_chats__search_chats')).toBe(true)
    expect(own.test('mcp__helm_browser_2__x')).toBe(false)
    expect(own.test('mcp__figma__get_file')).toBe(false)
  })
})

describe('what the model is told', () => {
  it('without a shell: the tools, and how the user gets commands back', () => {
    expect(BROWSER_NOTE_PI_TOOLS).toContain('mcp__helm_browser__*')
    expect(BROWSER_NOTE_PI_TOOLS).not.toContain('helm-browser navigate')
    expect(NO_SHELL_NOTE_PI).toContain('https://git-scm.com/download/win')
    expect(COMPUTER_NOTE_PI_TOOL).toContain('mcp__helm_computer__computer')
  })
  it('the computer tool needs no look-up, and the user\'s own Chrome is one of its apps', () => {
    expect(COMPUTER_NOTE_PI_TOOL).toContain('is loaded: call it directly')
    expect(COMPUTER_NOTE_PI_TOOL).toMatch(/own Chrome or \w+ is one of them: a site, a new tab or a paint page there is this tool's job from start to end\. A whole job in ONE call/)
    // Naming the browser command here sent DeepSeek to its help first (2 of 5 follow-ups, measured).
    expect(COMPUTER_NOTE_PI_TOOL).not.toContain('helm-browser')
    // "Control your Chrome" on: helm-browser is the user's Chrome, so the note says nothing about Chrome.
    expect(COMPUTER_NOTE_PI_TOOL_CHROME).toMatch(/controls the apps on this (Mac|PC)\. A whole job in ONE call/)
    expect(COMPUTER_NOTE_PI_TOOL_CHROME).not.toContain('Chrome or')
  })
  it('Windows gets Windows words for computer use', () => {
    expect(COMPUTER_NOTE_PI_WINDOWS).toContain('## Windows apps')
    expect(COMPUTER_NOTE_PI_WINDOWS).toContain('ctrl+s')
    expect(COMPUTER_NOTE_PI_WINDOWS).not.toMatch(/TextEdit|cmd\+s|Finder|Mac/)
    expect(COMPUTER_NOTE_PI_MAC).toContain('cmd+s')
  })
})
