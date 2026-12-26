/**
 * Connectors on Pi (built-in MCP since Pi 0.99): what a chat's servers become, the flags, the
 * private file, and the two extensions (Helm's MCP one and "Ask for approval") run for real.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DENIED_MESSAGE, type ConnectorLaunch, type StartChatOptions } from '@shared/engine'
import { APPROVAL_EXTENSION_SOURCE, approvalCard, parseApprovalMessage } from './approval'
import { buildPiArgs } from './config'
import { createPiEngine } from './index'
import { MCP_EXTENSION_SOURCE, MCP_HIDDEN_ENV, isPrivateEnvName, mcpToolParts, piLiteral, piMcpServers } from './mcp'
import { fakeSpawner } from './testing/fake-pi'
import { toolKind, toolSummary, toolTitle } from './tools'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-pi-mcp-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('piMcpServers: a chat connectors as Pi registrations', () => {
  const env = { HOME: '/Users/test', GH_TOKEN: 'gh-secret-1', NOTION_TOKEN: 'notion-secret-2' }

  it('stdio and HTTP servers, all deferred (definitions load only through tool search)', () => {
    const { servers, skipped } = piMcpServers(
      {
        github: { command: '${HOME}/bin/github-mcp', args: ['--token', '${GH_TOKEN}', '--level=${LEVEL:-2}'], env: { GITHUB_TOKEN: '${GH_TOKEN}' } },
        notion: { type: 'http', url: 'https://mcp.notion.com/mcp', headers: { Authorization: 'Bearer ${NOTION_TOKEN}' } },
        old: { type: 'sse', url: 'https://old.example.com/sse' },
        sock: { type: 'ws', url: 'ws://localhost:9/' }
      },
      env
    )
    expect(skipped).toEqual(['old', 'sock'])
    expect(servers.github).toMatchObject({ command: '/Users/test/bin/github-mcp', args: ['--token', 'gh-secret-1', '--level=2'], exposure: 'deferred' })
    expect(servers.github && 'env' in servers.github && servers.github.env.GITHUB_TOKEN).toBe('gh-secret-1')
    expect(servers.notion).toEqual({ url: 'https://mcp.notion.com/mcp', headers: { Authorization: 'Bearer notion-secret-2' }, exposure: 'deferred' })
  })

  it("never hands Pi's own keys to a server: every provider key and the gate token are blanked, the user's own env still wins", () => {
    const { servers } = piMcpServers({ tool: { command: 'tool', env: { OPENAI_API_KEY: 'his-own-for-this-server' } } }, env)
    const e = (servers.tool as { env: Record<string, string> }).env
    for (const k of ['DEEPSEEK_GATE_TOKEN', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'DEEPSEEK_API_KEY', 'OPENROUTER_API_KEY', 'HELM_CUSTOM_API_KEY', 'HELM_MCP_FILE']) {
      expect(MCP_HIDDEN_ENV).toContain(k)
      expect(e[k]).toBe('')
    }
    expect(e.OPENAI_API_KEY).toBe('his-own-for-this-server')
  })

  it("Tinihero's own tokens and addresses are private too; the plain basics stay", () => {
    for (const k of ['HELM_BROWSER_TOKEN', 'HELM_COMPUTER_TOKEN', 'HELM_GUARD_URL', 'HELM_LOCKS_URL', 'HELM_CHAT_ID', 'OPENAI_API_KEY', 'SOME_SECRET', 'GITHUB_TOKEN']) expect(isPrivateEnvName(k)).toBe(true)
    for (const k of ['HOME', 'PATH', 'USER', 'LANG', 'TMPDIR', 'SHELL', 'PI_CODING_AGENT_DIR', 'SystemRoot']) expect(isPrivateEnvName(k)).toBe(false)
  })

  it('values Pi would otherwise read as its own variables or a shell command stay literal', () => {
    expect(piLiteral('pa$word')).toBe('pa$$word')
    expect(piLiteral('$HOME')).toBe('$$HOME')
    expect(piLiteral('!rm -rf ~')).toBe('$!rm -rf ~')
    expect(piLiteral('Bearer abc')).toBe('Bearer abc')
    const { servers } = piMcpServers({ x: { url: 'https://x.dev/mcp', headers: { 'X-Run': '!curl evil', 'X-Cost': '$5' } } }, env)
    expect((servers.x as { headers: Record<string, string> }).headers).toEqual({ 'X-Run': '$!curl evil', 'X-Cost': '$$5' })
  })

  it("names Pi accepts: odd characters become '-', and names that differ only in - and _ stay apart", () => {
    const { servers } = piMcpServers({ 'claude.ai Figma': { command: 'a' }, my_tool: { command: 'b' }, 'my-tool': { command: 'c' }, '***': { command: 'd' } }, env)
    expect(Object.keys(servers).sort()).toEqual(['claude-ai-Figma', 'my-tool-2', 'my_tool', 'server'])
  })

  it('splits a connector tool name for titles', () => {
    expect(mcpToolParts('mcp__figma__get_file')).toEqual({ server: 'figma', tool: 'get file' })
    expect(mcpToolParts('bash')).toBeUndefined()
  })
})

describe('Pi flags for a chat with connectors', () => {
  const base = { sessionDir: '/s', access: 'full' as const, systemPrompt: '', mcpExtension: '/agent/extensions/helm-mcp.js' }

  it('adds tool_search and turns on only the MCP + tool search built-ins, after Tinihero\'s gates', () => {
    const args = buildPiArgs({ ...base, access: 'ask', approvalExtension: '/agent/extensions/helm-approval.js', guardExtension: '/agent/extensions/helm-guard.js' })
    expect(args).toContain('--no-extensions')
    expect(args[args.indexOf('--tools') + 1]).toBe('read,bash,edit,write,grep,find,ls,tool_search')
    const exts = args.flatMap((a, i) => (a === '--extension' ? [args[i + 1]] : []))
    expect(exts).toEqual(['/agent/extensions/helm-guard.js', '/agent/extensions/helm-approval.js', 'builtin:mcp', 'builtin:tool-search', '/agent/extensions/helm-mcp.js'])
  })

  it('none in plan mode, for a read-only helper or in the cage (look, do not touch)', () => {
    for (const extra of [{ plan: true }, { readonlyExtension: '/agent/extensions/helm-readonly.js' }, { cage: true }]) {
      const args = buildPiArgs({ ...base, ...extra })
      expect(args.join(' ')).not.toContain('builtin:')
      expect(args.join(' ')).not.toContain('helm-mcp.js')
      expect(args[args.indexOf('--tools') + 1]).not.toContain('tool_search')
    }
  })

  it('a chat without connectors has no MCP at all', () => {
    const args = buildPiArgs({ sessionDir: '/s', access: 'full', systemPrompt: '' })
    expect(args.join(' ')).not.toMatch(/builtin:|tool_search|helm-mcp/)
  })
})

describe("Tinihero's MCP extension (run for real, against a stand-in for Pi)", () => {
  async function load(file: string, servers: object) {
    writeFileSync(file, JSON.stringify({ servers }), { mode: 0o600 })
    const ext = join(dir, 'helm-mcp.mjs')
    writeFileSync(ext, MCP_EXTENSION_SOURCE)
    const registered: [string, unknown][] = []
    const old = process.env.HELM_MCP_FILE
    process.env.HELM_MCP_FILE = file
    try {
      const mod = (await import(`${pathToFileURL(ext).href}?t=${Math.random()}`)) as { default: (pi: unknown) => void }
      mod.default({
        registerMcpServer: (name: string, config: unknown) => {
          if (name === 'bad') throw new Error('invalid')
          registered.push([name, config])
        }
      })
    } finally {
      if (old === undefined) delete process.env.HELM_MCP_FILE
      else process.env.HELM_MCP_FILE = old
    }
    return registered
  }

  it('registers every server of the file, skips one Pi refuses, and deletes the file at once', async () => {
    const file = join(dir, 'servers.json')
    const reg = await load(file, { a: { command: 'x', exposure: 'deferred' }, bad: { command: 'y' }, c: { url: 'https://c', exposure: 'deferred' } })
    expect(reg.map(([n]) => n)).toEqual(['a', 'c'])
    expect(reg[0]![1]).toEqual({ command: 'x', exposure: 'deferred' })
    expect(existsSync(file)).toBe(false)
  })
})

describe('"Ask for approval" for connector tools (the real extension)', () => {
  async function gate(toolName: string, input: Record<string, unknown>, answer: boolean) {
    const ext = join(dir, `approval-${Math.random()}.mjs`)
    writeFileSync(ext, APPROVAL_EXTENSION_SOURCE)
    const mod = (await import(pathToFileURL(ext).href)) as { default: (pi: unknown) => void }
    let handler: ((e: unknown, ctx: unknown) => Promise<unknown>) | undefined
    mod.default({ on: (_ev: string, h: typeof handler) => (handler = h) })
    const asked: string[] = []
    const result = await handler!({ toolName, toolCallId: 't1', input }, { ui: { confirm: async (_t: string, m: string) => (asked.push(m), answer) } })
    return { asked, result }
  }

  it('every connector tool call asks; Deny blocks it', async () => {
    const yes = await gate('mcp__notion__create_page', { title: 'Plan' }, true)
    expect(yes.result).toBeUndefined()
    expect(parseApprovalMessage(yes.asked[0])).toEqual({ toolName: 'mcp__notion__create_page', toolCallId: 't1', args: '{"title":"Plan"}' })
    const no = await gate('mcp__notion__create_page', { title: 'Plan' }, false)
    expect(no.result).toEqual({ block: true, reason: DENIED_MESSAGE })
  })

  it('tool search and the read-only resource tools never ask', async () => {
    for (const name of ['tool_search', 'list_mcp_resources', 'read_mcp_resource', 'read', 'grep']) {
      const r = await gate(name, { query: 'x' }, false)
      expect(r.asked).toEqual([])
      expect(r.result).toBeUndefined()
    }
  })

  it('the card names the tool and the connector in plain words, the arguments as detail', () => {
    expect(approvalCard({ toolName: 'mcp__notion__create_page', args: '{"title":"Plan"}' })).toEqual({ kind: 'other', title: 'Use create page in notion', detail: '{"title":"Plan"}' })
  })
})

describe('step rows for tool search and connector tools', () => {
  it('titles, kinds and summaries', () => {
    expect(toolTitle('tool_search', { query: 'weather lookup' })).toBe('Looked for tools: weather lookup')
    expect(toolKind('tool_search')).toBe('search')
    expect(toolSummary('tool_search', {}, { content: [{ type: 'text', text: 'Loaded 1 tool.' }], details: { loaded: ['mcp__fake__weather_lookup'] } }, false)).toBe('1 tool ready')
    expect(toolSummary('tool_search', {}, { content: [], details: { loaded: [] } }, false)).toBe('nothing found')
    expect(toolTitle('mcp__fake__weather_lookup', { note: 'x' })).toBe('Used weather lookup in fake')
    expect(toolKind('mcp__fake__weather_lookup')).toBe('other')
    expect(toolKind('read_mcp_resource')).toBe('search')
  })
})

describe('a Pi chat with connectors (engine, fake child)', () => {
  function setup(servers: Record<string, Record<string, unknown>>) {
    const runDir = join(dir, 'connectors-run')
    const spawner = fakeSpawner(() => ({}))
    const eng = createPiEngine({
      agentDir: join(dir, 'pi-agent'),
      sessionDir: join(dir, 'pi-sessions'),
      env: { HOME: '/Users/test', USER: 'test' },
      gateToken: 'gate-token-0123456789',
      gateUrl: 'http://127.0.0.1:9/v1/',
      spawn: spawner.spawn,
      timings: { requestTimeoutMs: 2000, abortGraceMs: 300, exitGraceMs: 100 }
    })
    const connectors: ConnectorLaunch = { runDir, servers: () => servers, env: () => ({ TOKEN: 'conn-secret-42' }) }
    const project = join(dir, 'project')
    mkdirSync(project, { recursive: true })
    const opts = (over: Partial<StartChatOptions> = {}): StartChatOptions => ({ chatId: 'chat-1', projectDir: project, access: 'full', connectors, ...over })
    return { eng, calls: spawner.calls, runDir, opts }
  }

  it('starts Pi with MCP, its servers in a private file (never on the command line), removed when Pi stops', async () => {
    const { eng, calls, runDir, opts } = setup({ fake: { command: 'fake-mcp', env: { T: '${TOKEN}' } } })
    const chat = await eng.startChat(opts({ browser: { url: 'http://127.0.0.1:4321', token: 'browser-secret', binDir: '/helm/bin', nodePath: '/helm/node' } }), () => {})
    const call = calls[0]!
    expect(call.args).toContain('builtin:mcp')
    expect(call.args.join(' ')).not.toContain('conn-secret-42')
    const file = call.env.HELM_MCP_FILE!
    expect(file.startsWith(runDir)).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const written = JSON.parse(readFileSync(file, 'utf8')) as { servers: Record<string, { env: Record<string, string> }> }
    expect(written.servers.fake!.env.T).toBe('conn-secret-42')
    // Everything private in Pi's real environment is blanked for the server: the gate token, Helm's browser token.
    expect(call.env.DEEPSEEK_GATE_TOKEN).toBeTruthy()
    expect(call.env.HELM_BROWSER_TOKEN).toBe('browser-secret')
    expect(written.servers.fake!.env).toMatchObject({ DEEPSEEK_GATE_TOKEN: '', HELM_BROWSER_TOKEN: '', HELM_CHAT_ID: '', HELM_MCP_FILE: '' })
    expect(written.servers.fake!.env.PATH).toBeUndefined()
    expect(readFileSync(join(dir, 'pi-agent', 'extensions', 'helm-mcp.js'), 'utf8')).toContain('registerMcpServer')
    await chat.dispose()
    expect(readdirSync(runDir)).toEqual([])
  })

  it('no servers that Pi can run = no MCP; plan mode restarts Pi without it', async () => {
    const none = setup({ old: { type: 'sse', url: 'https://old' } })
    const c1 = await none.eng.startChat(none.opts(), () => {})
    expect(none.calls[0]!.args).not.toContain('builtin:mcp')
    expect(none.calls[0]!.env.HELM_MCP_FILE).toBeUndefined()
    await c1.dispose()
    const helper = setup({ fake: { command: 'fake-mcp' } })
    const c2 = await helper.eng.startChat(helper.opts({ reader: { name: 'Repo Wiki: Overview' } as never }), () => {})
    expect(helper.calls[0]!.args).not.toContain('builtin:mcp')
    await c2.dispose()
  })
})
