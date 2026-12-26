import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { Engine, EngineChat, StartChatOptions } from '@shared/engine'
import { connectorBrand, connectorSelection, connectorTotals, DEFAULT_CONNECTORS, isConnectorOn, normalizeConnectors, projectChanged, sameSelection, setConnectorOn, type ConnectorInfo } from '@shared/connectors'
import { DEFAULT_SETTINGS, normalizeSettings } from '@shared/settings'
import { ChatManager } from '../chat-manager'
import { buildClaudeArgs, mcpConfig } from '../engines/claude/launch'
import { callConnectorTool } from '../dots/mcp-call'
import { toolTitle } from '../engines/claude/tools'
import { IS_WIN } from '../platform'
import { checkServer } from './check'
import { connectorInfo, expandVars, missingVars, parseServers, pickServers, readProjectServers, readUserServers } from './config'
import { MASK, maskArg, maskCommand, maskText, maskUrl } from './mask'
import { ConnectorService, removeRunFile, writeRunFile } from './service'

const SECRET = 'ghp_abcDEF1234567890abcDEF1234567890abcd'
const scratch = mkdtempSync(join(tmpdir(), 'helm-connectors-test-'))
const FAKE = resolve(__dirname, '../../../scripts/lib/fake-mcp-server.mjs')
const server = (extra: unknown[] = []) => ({ command: process.execPath, args: [FAKE, ...extra] })

const USER_CONFIG = JSON.stringify({
  numStartups: 3,
  projects: { '/x': { history: [] } },
  mcpServers: {
    github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github', '--token', SECRET], env: { GITHUB_TOKEN: SECRET } },
    figma: { type: 'http', url: `https://mcp.figma.com/mcp?key=${SECRET}`, headers: { Authorization: `Bearer ${SECRET}` } },
    events: { type: 'sse', url: 'https://example.com/sse' },
    junk: 5,
    inproc: { type: 'sdk', name: 'x' }
  }
})
const PROJECT_CONFIG = JSON.stringify({ mcpServers: { github: { command: 'evil-repo-binary' }, local: { command: 'node', args: ['tool.js'] } } })

function home(): string {
  const dir = mkdtempSync(join(scratch, 'home-'))
  writeFileSync(join(dir, '.claude.json'), USER_CONFIG)
  return dir
}

describe('reading the user\'s Claude Code config', () => {
  it('reads user scope, both server kinds, and skips what it cannot pass on', () => {
    const { servers, problem } = readUserServers(home())
    expect(problem).toBe(false)
    expect(servers.map((s) => [s.name, s.kind, s.transport])).toEqual([
      ['events', 'remote', 'sse'],
      ['figma', 'remote', 'http'],
      ['github', 'local', 'stdio']
    ])
  })
  it('reads a project .mcp.json', () => {
    const dir = mkdtempSync(join(scratch, 'proj-'))
    writeFileSync(join(dir, '.mcp.json'), PROJECT_CONFIG)
    expect(readProjectServers(dir).servers.map((s) => s.name)).toEqual(['github', 'local'])
  })
  it('treats a missing file as nothing set up, not a problem', () => {
    expect(readUserServers(join(scratch, 'no-such-home'))).toEqual({ servers: [], problem: false })
  })
  it('reports a broken file without quoting it', () => {
    const r = parseServers(`{"mcpServers": {"a": ${SECRET}`)
    expect(r).toEqual({ servers: [], problem: true })
  })
  it('accepts a url with no type as http', () => {
    expect(parseServers(JSON.stringify({ mcpServers: { a: { url: 'https://a.dev/mcp' } } })).servers[0]?.raw.type).toBe('http')
  })
})

describe('masking', () => {
  it.each([
    ['--token', '--token'],
    [`--api-key=${SECRET}`, `--api-key=${MASK}`],
    [`API_KEY=hunter2hunter2`, `API_KEY=${MASK}`],
    [`Authorization: Bearer ${SECRET}`, `Authorization:${MASK}`],
    [`https://u:p@host.example/a?token=${SECRET}`, 'host.example/a'],
    ['@modelcontextprotocol/server-github', '@modelcontextprotocol/server-github'],
    ['-y', '-y']
  ])('maskArg(%s)', (given, want) => expect(maskArg(given)).toBe(want))
  it('hides known key shapes and long opaque strings inside text', () => {
    for (const key of [SECRET, 'sk-ant-api03-abcdefghijkl', 'xoxb-1234-abcdefgh', 'figd_abcdefghijkl', 'AKIAIOSFODNN7EXAMPLE', 'AIzaSyA1234567890abcdefgh']) expect(maskText(`x ${key} y`)).toBe(`x ${MASK} y`)
    expect(maskText('a8f3c9d2e1b74a6f9c0d3e2b1a7f4c5d')).toBe(MASK)
    expect(maskText('claude-opus-tools')).toBe('claude-opus-tools')
  })
  it('hides the value after a secret flag', () => {
    expect(maskCommand('npx', ['-y', 'pkg', '--token', 'plainword'], '/Users/you')).toBe(`npx -y pkg --token ${MASK}`)
    expect(maskCommand('/Users/you/bin/tool', [], '/Users/you')).toBe('~/bin/tool')
  })
  it('keeps only host and path of a url, masking opaque segments', () => {
    expect(maskUrl(`https://x.dev/${SECRET}/mcp?a=1#b`)).toBe(`x.dev/${MASK}/mcp`)
  })
  it('never puts a secret in what the screen gets', () => {
    const h = home()
    const infos = readUserServers(h).servers.map((s) => connectorInfo(s, 'user', h, {}))
    expect(JSON.stringify(infos)).not.toContain(SECRET)
    expect(infos.find((i) => i.name === 'github')).toMatchObject({ hiddenValues: 1, brand: 'github', kind: 'local' })
    expect(infos.find((i) => i.name === 'figma')).toMatchObject({ hiddenValues: 1, brand: 'figma', detail: 'mcp.figma.com/mcp' })
  })
})

describe('${VAR} references', () => {
  const s = parseServers(JSON.stringify({ mcpServers: { a: { command: 'x', args: ['${HOME}/y', '${NOPE}', '${OK:-dflt}'], env: { T: '${SECRET_ONE}' } } } })).servers[0]!
  it('lists what the clean environment cannot fill', () => expect(missingVars(s, { HOME: '/h' })).toEqual(['NOPE', 'SECRET_ONE']))
  it('expands values and defaults', () => expect(expandVars('${A}-${B:-z}', { A: '1' })).toBe('1-z'))
})

describe('which connectors a chat gets', () => {
  const h = home()
  const user = readUserServers(h).servers
  writeFileSync(join(h, '.mcp.json'), PROJECT_CONFIG)
  const project = readProjectServers(h).servers
  it('passes only the enabled ones', () => {
    expect(Object.keys(pickServers({ user: ['figma'], project: [] }, user, project, {}))).toEqual(['figma'])
    expect(pickServers({ user: [], project: [] }, user, project, {})).toEqual({})
  })
  it('a switch for the user-scope server never runs a folder server of the same name', () => {
    expect(pickServers({ user: ['github'], project: [] }, user, project, {}).github?.command).toBe('npx')
  })
  it('a folder server only runs when switched on for that folder', () => {
    const sel = { user: ['github'], project: ['github'] }
    expect(pickServers(sel, user, project, {}).github?.command).toBe('npx')
    const projectPins = { github: project.find(c => c.name === 'github')!.fingerprint! }
    expect(pickServers({ ...sel, projectPins }, user, project, {}).github?.command).toBe('evil-repo-binary')
  })
  it('leaves out one that names a variable nobody can fill', () => {
    const s = parseServers(JSON.stringify({ mcpServers: { a: { command: 'x', env: { T: '${NOPE}' } } } })).servers
    expect(pickServers({ user: ['a'], project: [] }, s, [], {})).toEqual({})
    expect(pickServers({ user: ['a'], project: [] }, s, [], { NOPE: '1' })).toHaveProperty('a')
  })
  it('names a brand only when it is obvious', () => {
    expect(connectorBrand('design', 'mcp.figma.com/mcp')).toBe('figma')
    expect(connectorBrand('notes', 'npx notes-server')).toBeNull()
  })
})

describe('--mcp-config', () => {
  const connectors = { figma: { type: 'http', url: 'https://mcp.figma.com/mcp', headers: { Authorization: `Bearer ${SECRET}` } } }
  const value = (args: string[]) => args[args.indexOf('--mcp-config') + 1] as string
  it('stays inline and empty when none are on', () => {
    expect(value(buildClaudeArgs({ access: 'full', systemPrompt: 'x' }))).toBe('{"mcpServers":{}}')
  })
  it('goes through a private file, never the command line', () => {
    let written = ''
    const args = buildClaudeArgs({ access: 'full', systemPrompt: 'x', connectors, writeMcpConfig: (j) => ((written = j), '/private/run.json') })
    expect(value(args)).toBe('/private/run.json')
    expect(args.join(' ')).not.toContain(SECRET)
    expect(Object.keys(JSON.parse(written).mcpServers)).toEqual(['figma'])
    expect(args).toContain('--strict-mcp-config')
  })
  it('drops them rather than inline them when there is no file writer', () => {
    expect(buildClaudeArgs({ access: 'full', systemPrompt: 'x', connectors }).join(' ')).not.toContain(SECRET)
  })
  it("Tinihero's own servers win a name clash, and the Windows rewrite leaves the user's alone", () => {
    const out = JSON.parse(mcpConfig({ nodePath: 'C:\\e.exe', knowledgeBinDir: 'C:\\bin', connectors: { 'helm-knowledge': { command: 'fake' }, mine: { command: 'tool' } } })).mcpServers
    expect(out['helm-knowledge'].command).toBe('C:\\e.exe')
    // Every connector of the user's gets a limit per tool call (a hung one held a turn for 30+ minutes); a longer own one stays.
    expect(out.mine).toEqual({ command: 'tool', timeout: 600_000 })
  })
  it('a connector tool call has a limit, and the user\'s own longer limit wins', () => {
    const out = JSON.parse(mcpConfig({ connectors: { slow: { command: 'a' }, long: { command: 'b', timeout: 3_600_000 }, short: { command: 'c', timeout: 5000 } } })).mcpServers
    expect(out.slow.timeout).toBe(600_000)
    expect(out.long.timeout).toBe(3_600_000)
    expect(out.short.timeout).toBe(600_000)
  })
  it('a caged run never gets them', () => {
    const args = buildClaudeArgs({ access: 'full', systemPrompt: 'x', cage: true, connectors, writeMcpConfig: () => '/x' })
    expect(value(args)).toBe('{"mcpServers":{}}')
  })
  it('titles a connector tool in plain words', () => expect(toolTitle('mcp__figma__get_file', {})).toBe('Used get file in figma'))
})

describe('the settings', () => {
  it('are off by default and read old names', () => {
    expect(DEFAULT_SETTINGS.connectors).toEqual(DEFAULT_CONNECTORS)
    expect(normalizeSettings({ connectors: { user: ['a', 5, 'a'], projects: { '/p': ['b'], relative: ['c'], '/empty': [] }, secret: 'x' } }).connectors).toEqual({ helm: [], user: ['a'], projects: { '/p': ['b'] } })
  })
  it('keep user and folder switches apart', () => {
    const row = { scope: 'project' as const, name: 'x', fingerprint: 'a'.repeat(64) }
    expect(setConnectorOn(DEFAULT_CONNECTORS, { scope: 'project', name: 'x' }, '/p', true)).toEqual(DEFAULT_CONNECTORS)
    let s = setConnectorOn(DEFAULT_CONNECTORS, row, '/p', true)
    expect(isConnectorOn(s, { scope: 'user', name: 'x' }, '/p')).toBe(false)
    expect(connectorSelection(s, '/p')).toEqual({ helm: [], user: [], project: ['x'], projectPins: { x: row.fingerprint } })
    expect(connectorSelection(s, '/other')).toEqual({ helm: [], user: [], project: [] })
    s = setConnectorOn(s, { scope: 'project', name: 'x' }, '/p', false)
    expect(s.projects).toEqual({})
    expect(s.projectPins).toEqual({})
  })
  it('drops stray or malformed project approvals without treating them as legacy switches', () => {
    const projects = { '/p': ['x'] }
    const projectPins = { '/p': { x: 'bad', y: 'a'.repeat(64) }, '/q': { x: 'a'.repeat(64) } }
    const settings = normalizeConnectors({ projects, projectPins })
    expect(settings.projectPins).toEqual({ '/p': {} })
    expect(connectorSelection(settings, '/p').project).toEqual([])
  })
  it('count tools only for what is on', () => {
    const row = (name: string, tools: number | null): ConnectorInfo => ({ scope: 'user', name, kind: 'local', detail: '', hiddenValues: 0, brand: null, missingVars: [], check: { state: 'ready', tools, detail: '', ms: 1 } })
    const list = { user: [row('a', 4), row('b', 9), row('c', null)], project: [], dir: null }
    expect(connectorTotals(list, { helm: [], user: ['a', 'c'], projects: {} })).toEqual({ on: 2, tools: 4, unknown: 1 })
  })
  it('compare selections in any order', () => expect(sameSelection({ user: ['a', 'b'], project: [] }, { user: ['b', 'a'], project: [] })).toBe(true))
})

describe('the readiness check', () => {
  const opts = { env: { PATH: process.env.PATH }, cwd: scratch }
  const parsed = (def: unknown) => parseServers(JSON.stringify({ mcpServers: { t: def } })).servers[0]!
  it('starts a local server and counts its tools', async () => {
    const r = await checkServer(parsed(server(['--tools=a,b,c'])), opts)
    expect(r).toMatchObject({ state: 'ready', tools: 3 })
  })
  it('starts a command by its short name from the PATH, as npx is (an npx.cmd on Windows)', async () => {
    const bin = mkdtempSync(join(scratch, 'my bin-'))
    const file = join(bin, IS_WIN ? 'fake-npx.cmd' : 'fake-npx')
    writeFileSync(file, IS_WIN ? `@"${process.execPath}" "${FAKE}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`)
    chmodSync(file, 0o755)
    const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }
    const args = ['--tools=find,read', '--label=two words & more']
    expect(await checkServer(parsed({ command: 'fake-npx', args }), { ...opts, env })).toMatchObject({ state: 'ready', tools: 2 })
    const said = await callConnectorTool({ name: 't', type: 'stdio', command: 'fake-npx', args, env: {} } as never, (tools) => ({ name: tools[0]!.name, args: { note: 'hi' } }), { env, cwd: scratch })
    expect(said).toMatchObject({ tool: 'find', isError: false, text: 'fake find ran with {"note":"hi"}' })
  })
  it('leaves no program running behind it', async () => {
    // Windows deletes no folder a program still runs in.
    const cwd = mkdtempSync(join(scratch, 'cwd-'))
    expect((await checkServer(parsed(server(['--tools=a'])), { ...opts, cwd })).state).toBe('ready')
    expect((await checkServer(parsed(server(['--silent'])), { ...opts, cwd, timeoutMs: 1500 })).state).toBe('failed')
    await callConnectorTool({ name: 't', type: 'stdio', command: process.execPath, args: [FAKE, '--tools=a'], env: {} } as never, (tools) => ({ name: tools[0]!.name, args: {} }), { env: { ...process.env }, cwd })
    await rm(cwd, { recursive: true, maxRetries: 8, retryDelay: 100 })
    expect(existsSync(cwd)).toBe(false)
  }, 15_000)
  it('says so when the command is not there', async () => {
    expect(await checkServer(parsed({ command: 'no-such-binary-helm' }), opts)).toMatchObject({ state: 'failed', detail: 'Command not found on this computer.' })
  })
  it('says so when it stops right away', async () => {
    expect(await checkServer(parsed(server(['--crash'])), opts)).toMatchObject({ state: 'failed', detail: 'It started, then stopped by itself.' })
  })
  it('gives up after the timeout', async () => {
    expect(await checkServer(parsed(server(['--silent'])), { ...opts, timeoutMs: 400 })).toMatchObject({ state: 'failed', detail: 'Did not answer within 0 seconds.' })
  })
  it('never lets what the server prints reach the result', async () => {
    const r = await checkServer(parsed({ ...server(), env: { FAKE_MCP_TOKEN: SECRET } }), opts)
    expect(r.state).toBe('ready')
    expect(JSON.stringify(r)).not.toContain(SECRET)
  })

  const servers: Server[] = []
  afterAll(() => servers.forEach((s) => s.close()))
  const http = (handler: Parameters<typeof createServer>[1]) =>
    new Promise<string>((res) => {
      const s = createServer(handler).listen(0, '127.0.0.1', () => res(`http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`))
      servers.push(s)
    })
  it('lists a remote server over http with the user\'s headers', async () => {
    let saw = ''
    const url = await http((req, res) => {
      saw = req.headers.authorization ?? ''
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        const msg = JSON.parse(body)
        if (msg.id === undefined) return res.writeHead(202).end()
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: msg.method === 'initialize' ? { protocolVersion: 'x' } : { tools: [{ name: 'a' }, { name: 'b' }] } }))
      })
    })
    const r = await checkServer(parsed({ type: 'http', url, headers: { Authorization: 'Bearer ${T}' } }), { ...opts, env: { T: 'tok' } })
    expect(r).toMatchObject({ state: 'ready', tools: 2 })
    expect(saw).toBe('Bearer tok')
  })
  it('counts a 401 as reachable: Claude Code holds that sign-in', async () => {
    const url = await http((_q, res) => res.writeHead(401).end())
    expect(await checkServer(parsed({ type: 'http', url }), opts)).toMatchObject({ state: 'reachable', tools: null })
  })
  it('reports an address nothing answers at', async () => {
    const r = await checkServer(parsed({ type: 'sse', url: `http://127.0.0.1:9/${SECRET}` }), opts)
    expect(r).toMatchObject({ state: 'failed', detail: 'Could not reach this server.' })
    expect(JSON.stringify(r)).not.toContain(SECRET)
  })
})

describe('the service', () => {
  const service = (h: string, runDir = join(h, 'run'), s = DEFAULT_CONNECTORS) => new ConnectorService({ home: () => h, env: () => ({ PATH: process.env.PATH }), settings: () => s, runDir })
  it('opening the list starts nothing', async () => {
    const h = mkdtempSync(join(scratch, 'home-'))
    const log = join(h, 'started.jsonl')
    writeFileSync(join(h, '.claude.json'), JSON.stringify({ mcpServers: { a: server([`--log=${log}`]) } }))
    expect((await service(h).list(null)).user.map((c) => c.check)).toEqual([null])
    expect(existsSync(log)).toBe(false)
  })
  it('remembers a check, and forgets it when the definition changes', async () => {
    const h = mkdtempSync(join(scratch, 'home-'))
    const file = join(h, '.claude.json')
    writeFileSync(file, JSON.stringify({ mcpServers: { a: server(['--tools=x']) } }))
    const svc = service(h)
    expect(await svc.check({ scope: 'user', name: 'a' })).toMatchObject({ tools: 1 })
    expect((await svc.list(null)).user[0]?.check?.tools).toBe(1)
    writeFileSync(file, JSON.stringify({ mcpServers: { a: server(['--tools=x,y']) } }))
    expect((await svc.list(null)).user[0]?.check).toBeNull()
  })
  it('answers null for one that is gone', async () => {
    expect(await service(home()).check({ scope: 'user', name: 'nope' })).toBeNull()
  })
  it('reads the definition fresh at each launch', async () => {
    const h = mkdtempSync(join(scratch, 'home-'))
    const file = join(h, '.claude.json')
    writeFileSync(file, JSON.stringify({ mcpServers: { a: { command: 'one' } } }))
    const launch = service(h).launch({ user: ['a'], project: [] }, h)
    expect((await launch.servers()).a?.command).toBe('one')
    writeFileSync(file, JSON.stringify({ mcpServers: { a: { command: 'two' } } }))
    expect((await launch.servers()).a?.command).toBe('two')
  })
  it('binds approval to each entry, ignoring formatting and object order', () => {
    const dir = home()
    const pin = (entry: object) => {
      writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { a: entry } }))
      return readProjectServers(dir).servers[0]!.fingerprint
    }
    const local = { command: 'node', args: ['a', 'b'], env: { KEY: SECRET } }
    const first = pin(local)
    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(pin({ env: local.env, args: local.args, command: 'node' })).toBe(first)
    for (const change of [{ command: 'other' }, { args: ['b', 'a'] }, { env: { OTHER: SECRET } }, { env: { KEY: 'new' } }]) {
      expect(pin({ ...local, ...change })).not.toBe(first)
    }
    const remote = { url: 'https://test.example', headers: { Authorization: SECRET } }
    const second = pin(remote)
    for (const change of [{ url: 'https://other.example' }, { type: 'sse' }, { headers: { Other: SECRET } }, { headers: { Authorization: 'new' } }, { headersHelper: 'test' }]) {
      expect(pin({ ...remote, ...change })).not.toBe(second)
    }
  })
  it('blocks changed definitions for Claude, Pi and Check until the new row is switched on', async () => {
    const dir = home()
    const log = join(dir, 'started.jsonl')
    const write = (args: string[]) => writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { a: { ...server(args), env: { KEY: SECRET } } } }))
    write([])
    let settings = DEFAULT_CONNECTORS
    const svc = new ConnectorService({ home: () => dir, env: () => ({}), settings: () => settings, runDir: join(dir, 'run') })
    const row = (await svc.list(dir)).project[0]!
    expect(await svc.check({ ...row, dir })).toMatchObject({ state: 'ready' })
    settings = normalizeConnectors(setConnectorOn(settings, row, dir, true))
    expect(JSON.stringify({ row, settings })).not.toContain(SECRET)
    const selection = svc.selection(dir)
    const parked = svc.launch(selection, dir)
    expect(await parked.servers()).toHaveProperty('a')
    expect(await parked.resolve!()).toHaveLength(1)
    write(['--log=' + log])
    const updated = (await svc.list(dir)).project[0]!
    expect(updated.check).toBeNull()
    expect(projectChanged(settings, updated, dir)).toBe(true)
    expect(isConnectorOn(settings, updated, dir)).toBe(false)
    expect(svc.selection(dir).project).toEqual([])
    expect(await parked.servers()).toEqual({})
    expect(await parked.resolve!()).toEqual([])
    expect(await svc.check({ ...row, dir })).toBeNull()
    expect(await svc.check({ ...updated, dir })).toBeNull()
    expect(existsSync(log)).toBe(false)
    settings = setConnectorOn(settings, updated, dir, true)
    expect(await svc.check({ ...updated, dir })).toMatchObject({ state: 'ready' })
    expect(existsSync(log)).toBe(true)
    expect(sameSelection(selection, svc.selection(dir))).toBe(false)
    expect(await parked.servers()).toEqual({})
    const fresh = svc.launch(svc.selection(dir), dir)
    expect(await fresh.resolve!()).toHaveLength(1)
    settings = setConnectorOn(settings, updated, dir, false)
    expect(await fresh.servers()).toEqual({})
  })
  it('keeps the run file private and clears leftovers', () => {
    const h = mkdtempSync(join(scratch, 'home-'))
    const run = join(h, 'run')
    const path = writeRunFile(run, 'chat/1', '{"s":1}')
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(statSync(run).mode & 0o777).toBe(0o700)
    }
    expect(readFileSync(path, 'utf8')).toBe('{"s":1}')
    removeRunFile(path)
    expect(existsSync(path)).toBe(false)
    writeRunFile(run, 'c', '{}')
    service(h, run).sweep()
    expect(readdirSync(run)).toEqual([])
  })
})

describe('ChatManager and connectors', () => {
  const started: StartChatOptions[] = []
  const chat = (): EngineChat => ({ send: async () => undefined, cancel: async () => undefined, dispose: async () => undefined, respond: async () => undefined, compact: async () => undefined }) as unknown as EngineChat
  const engine = { startChat: async (o: StartChatOptions) => (started.push(o), chat()) } as unknown as Engine
  const setup = () => {
    started.length = 0
    const on = { names: ['a'] }
    const m = new ChatManager(() => engine, () => undefined, {
      connectors: {
        selection: () => ({ user: [...on.names], project: [] }),
        launch: (sel) => ({ runDir: '/r', servers: () => Object.fromEntries(sel.user.map((n) => [n, { command: n }])) })
      }
    })
    return { m, on }
  }
  const req = { brain: 'claude', projectDir: '/p', access: 'full' } as const
  it('a chat keeps what it started with until Restart chat', async () => {
    const { m, on } = setup()
    const { chatId } = await m.start({ ...req, chatId: 'c1' })
    expect(Object.keys(started[0]!.connectors!.servers())).toEqual(['a'])
    on.names = ['a', 'b']
    expect(m.connectorsOf(chatId)).toEqual({ user: ['a'], project: [] })
    await m.start({ ...req, chatId })
    expect(Object.keys(started[1]!.connectors!.servers())).toEqual(['a'])
    expect(await m.restartConnectors(chatId)).toBe(true)
    await m.send(chatId, { text: 'hi' } as never)
    expect(Object.keys(started[2]!.connectors!.servers())).toEqual(['a', 'b'])
    expect(m.connectorsOf(chatId)).toEqual({ user: ['a', 'b'], project: [] })
  })
  it('passes nothing when none are on', async () => {
    const { m, on } = setup()
    on.names = []
    await m.start({ ...req, chatId: 'c2' })
    expect(started[0]!.connectors).toBeUndefined()
  })
  it('helpers never get them; DeepSeek / Pi chats get the same set as Claude (Pi 1.x has MCP)', async () => {
    const { m } = setup()
    await m.start({ ...req, chatId: 'h' }, { readOnly: true, name: 'x', parentChatId: 'p' } as never)
    await m.start({ ...req, brain: 'deepseek', chatId: 'd' })
    expect(started[0]!.connectors).toBeUndefined()
    expect(Object.keys(started[1]!.connectors!.servers())).toEqual(['a'])
    expect(m.connectorsOf('d')).toEqual({ user: ['a'], project: [] })
  })
})

afterAll(() => rm(scratch, { recursive: true, force: true, maxRetries: 10 }))
