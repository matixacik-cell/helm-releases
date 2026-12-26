/**
 * Computer use on the subscription brains (ChatGPT via Codex, Google AI via Gemini CLI, Copilot):
 * the chat hands its program Helm's REAL helm-computer MCP server, the fake program starts it the
 * way the real one does and calls `computer`, and the call reaches Helm's computer API (here a tiny
 * stand-in HTTP server that records it). No network, no account, nothing on this Mac is touched.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { EngineEvent, StartChatOptions } from '@shared/engine'
import type { ComputerAccess } from '@shared/computer'
import { ACP_DEFS } from '../../subscriptions/acp'
import { acpComputerServers, codexComputerServers, computerMcpLaunch } from '../../computer/engine-glue'
import { AcpChat } from './acp-chat'
import { CodexChat } from './codex-chat'

const ROOT = resolve(__dirname, '../../../..')
const LIB = join(ROOT, 'scripts', 'lib')
const BIN = join(ROOT, 'src', 'main', 'computer', 'bin')

let dir: string
let logFile: string
let server: Server
let url = ''
const got: { chat: string; brain: string; input: Record<string, unknown>; auth: string | undefined }[] = []

beforeAll(async () => {
  // Helm's computer API, as main serves it (POST /v1/computer): one scripted answer per action.
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const b = JSON.parse(body) as { chat: string; brain: string; input: Record<string, unknown> }
      got.push({ ...b, auth: req.headers.authorization })
      const text = b.input.action === 'apps' ? 'Checked the open apps\n3 apps open: Finder, TextEdit, Notes' : 'Opened TextEdit and typed\nNow in TextEdit: Untitled'
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true, result: { text, title: text.split('\n')[0], isError: false } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

const access = (): ComputerAccess => ({ url, token: 'tok-test', binDir: BIN, nodePath: process.execPath })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-sub-computer-'))
  logFile = join(dir, 'calls.jsonl')
  got.length = 0
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const calls = () =>
  readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, any>)

const computerSteps = (events: EngineEvent[]) => {
  const ends = new Map(events.filter((e) => e.type === 'tool-end').map((e) => [(e as { id: string }).id, e as Extract<EngineEvent, { type: 'tool-end' }>]))
  return events
    .filter((e): e is Extract<EngineEvent, { type: 'tool-start' }> => e.type === 'tool-start' && e.kind === 'computer')
    .map((s) => ({ start: s.title, tool: s.tool, ok: ends.get(s.id)?.ok, title: ends.get(s.id)?.title, summary: ends.get(s.id)?.summary }))
}

// ------------------------------------------------------------------ the launch shapes

describe('computerMcpLaunch', () => {
  const a: ComputerAccess = { url: 'http://127.0.0.1:1', token: 't', binDir: '/app/bin', nodePath: '/app/Helm Helper' }
  it('Mac: the sh wrapper (it sets ELECTRON_RUN_AS_NODE itself), env on the server', () => {
    for (const via of ['node', 'wrapper'] as const) {
      const l = computerMcpLaunch(a, 'c9', via, 'darwin')
      expect(l.command).toBe('/app/bin/helm-computer-mcp')
      expect(l.args).toEqual([])
      expect(l.env).toMatchObject({ HELM_COMPUTER_URL: 'http://127.0.0.1:1', HELM_COMPUTER_TOKEN: 't', HELM_COMPUTER_CHAT: 'c9', HELM_COMPUTER_NODE: '/app/Helm Helper' })
    }
  })
  it("Windows: Codex runs the .mjs on Tinihero's Electron; ACP programs get the .cmd (Gemini drops ELECTRON_RUN_AS_NODE)", () => {
    const codex = computerMcpLaunch(a, 'c9', 'node', 'win32')
    expect(codex.command).toBe('/app/Helm Helper')
    expect(codex.args[0]).toMatch(/helm-computer-mcp\.mjs$/)
    expect(codex.env.ELECTRON_RUN_AS_NODE).toBe('1')
    const acp = acpComputerServers(a, 'c9', 'win32')[0]!
    expect(acp.command).toMatch(/helm-computer-mcp\.cmd$/)
    expect(acp.env.map((e) => e.name)).not.toContain('ELECTRON_RUN_AS_NODE')
    expect(readFileSync(join(BIN, 'helm-computer-mcp.cmd'), 'utf8')).toContain('set ELECTRON_RUN_AS_NODE=1')
  })
  it('Codex: approval mode "approve" (Tinihero asks itself) and a long tool timeout for waiting cards', () => {
    expect(codexComputerServers(a, 'c9', 'darwin')['helm-computer']).toMatchObject({ default_tools_approval_mode: 'approve', tool_timeout_sec: 3600 })
    expect(codexComputerServers(undefined, 'c9')).toEqual({})
    expect(acpComputerServers(undefined, 'c9')).toEqual([])
  })
})

// ------------------------------------------------------------------ ChatGPT (Codex)

function codex(extra: Partial<StartChatOptions> = {}) {
  const codexHome = join(dir, '.codex')
  mkdirSync(codexHome, { recursive: true })
  writeFileSync(join(codexHome, 'fake-auth.json'), JSON.stringify({ email: 'amy@example.com', plan: 'plus' }))
  const events: EngineEvent[] = []
  const launch = () => ({
    program: { launcher: { kind: 'node' as const, path: join(LIB, 'fake-codex.mjs') }, helmOwned: false },
    env: { HOME: dir, CODEX_HOME: codexHome, PATH: process.env.PATH ?? '', HELM_FAKE_CODEX_LOG: logFile },
    nodeRunner: process.execPath
  })
  const c = new CodexChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'chatgpt/gpt-6.1-sol', ...extra }, (e) => events.push(e), { launch })
  return { c, events }
}

describe('ChatGPT (Codex) chats', () => {
  it('get the helm-computer server on the thread; a call reaches Tinihero as a computer step', async () => {
    const { c, events } = codex({ computer: access() })
    await c.send({ text: 'which apps are open?' })
    await c.dispose()
    const start = calls().find((x) => x.method === 'thread/start')!.params
    const srv = start.config.mcp_servers['helm-computer']
    expect(srv.command).toBe(join(BIN, 'helm-computer-mcp'))
    expect(Object.keys(srv.env).sort()).toEqual(['HELM_COMPUTER_CHAT', 'HELM_COMPUTER_NODE', 'HELM_COMPUTER_TOKEN', 'HELM_COMPUTER_URL'])
    expect(start.developerInstructions).toContain('- Computer use (the computer tool of the helm-computer server)')
    expect(start.developerInstructions).not.toContain('subscription yet')
    expect(got).toEqual([{ chat: 'c1', brain: 'claude', input: { action: 'apps' }, auth: 'Bearer tok-test' }])
    expect(computerSteps(events)).toEqual([{ start: 'Checked the open apps', tool: 'mcp__helm-computer__computer', ok: true, title: 'Checked the open apps', summary: '3 apps open: Finder, TextEdit, Notes' }])
    // Codex never asked Helm first: ComputerService asks the user itself.
    expect(calls().some((x) => 'elicitationAnswer' in x)).toBe(false)
  })

  it('a resumed thread gets the server again; the effort override stays next to it', async () => {
    const { c } = codex({ computer: access(), resumeSessionId: 'thr_old', effort: 'high' })
    await c.send({ text: 'which apps are open?' })
    await c.dispose()
    const resume = calls().find((x) => x.method === 'thread/resume')!.params
    expect(resume.config).toMatchObject({ model_reasoning_effort: 'high', mcp_servers: { 'helm-computer': { default_tools_approval_mode: 'approve' } } })
    expect(resume.developerInstructions).toContain("This chat's effort level is High.")
    expect(got.length).toBe(1)
  })

  it('off (Settings) or a chat that only reads: no server, and the AI is told why', async () => {
    const off = codex({ computerOff: 'switched off: the user turns it on in Settings > Computer use, then starts a new chat' })
    await off.c.send({ text: 'which apps are open?' })
    await off.c.dispose()
    const start = calls().find((x) => x.method === 'thread/start')!.params
    expect(start.config?.mcp_servers).toBeUndefined()
    expect(start.developerInstructions).toContain('- Computer use (desktop apps, the screen): off, switched off: the user turns it on in Settings > Computer use')
    expect(off.events.find((e) => e.type === 'message-done')).toMatchObject({ text: 'I do not have a computer tool in this chat.' })
    rmSync(logFile, { force: true })
    const reader = codex({ computer: access(), reader: { name: 'Repo Wiki: Overview' } })
    await reader.c.send({ text: 'which apps are open?' })
    await reader.c.dispose()
    expect(calls().find((x) => x.method === 'thread/start')!.params.config?.mcp_servers).toBeUndefined()
    expect(got).toEqual([])
  })

  it('an elicitation for the computer server: yes, but no in plan mode; other servers: no', async () => {
    const { c } = codex({ computer: access() })
    const req = (c as unknown as { onRequest(m: string, p: Record<string, unknown>, id: number): Promise<unknown> }).onRequest.bind(c)
    expect(await req('mcpServer/elicitation/request', { serverName: 'helm-computer' }, 1)).toMatchObject({ action: 'accept' })
    expect(await req('mcpServer/elicitation/request', { serverName: 'someone-else' }, 2)).toMatchObject({ action: 'decline' })
    ;(c as unknown as { turn: unknown }).turn = { plan: true, done: () => undefined }
    expect(await req('mcpServer/elicitation/request', { serverName: 'helm-computer' }, 3)).toMatchObject({ action: 'decline' })
    await c.dispose()
  })
})

// ------------------------------------------------------------------ Google AI (Antigravity CLI) and Copilot (ACP)

function acp(vendor: 'gemini' | 'copilot', extra: Partial<StartChatOptions> = {}) {
  const d = vendor === 'gemini' ? join(dir, '.gemini', 'antigravity-cli') : join(dir, '.copilot')
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'fake-auth.json'), '{}')
  const events: EngineEvent[] = []
  const launch = () => ({
    def: ACP_DEFS[vendor],
    program: { launcher: { kind: 'node' as const, path: join(LIB, vendor === 'gemini' ? 'fake-agy.mjs' : 'fake-copilot.mjs') }, helmOwned: false },
    env: { HOME: dir, PATH: process.env.PATH ?? '', HELM_FAKE_ACP_LOG: logFile },
    nodeRunner: process.execPath
  })
  const model = vendor === 'gemini' ? 'gemini/gemini-4-carbon' : 'copilot/gpt-6-astra'
  const c = new AcpChat({ chatId: 'c1', projectDir: dir, access: 'full', model, ...extra }, (e) => events.push(e), launch)
  return { c, events }
}

describe.each(['gemini', 'copilot'] as const)('%s chats (ACP)', (vendor) => {
  it('session/new carries the helm-computer server; Bypass permissions: the call reaches Tinihero as a computer step', async () => {
    const { c, events } = acp(vendor, { computer: access() })
    await c.send({ text: 'which apps are open?' })
    await c.dispose()
    const s = calls().find((x) => x.method === 'session/new')!.params
    expect(s.mcpServers).toHaveLength(1)
    expect(s.mcpServers[0]).toMatchObject({ name: 'helm-computer', command: join(BIN, 'helm-computer-mcp'), args: [] })
    expect(s.mcpServers[0].env.map((e: { name: string }) => e.name).sort()).toEqual(['HELM_COMPUTER_CHAT', 'HELM_COMPUTER_NODE', 'HELM_COMPUTER_TOKEN', 'HELM_COMPUTER_URL'])
    const first = calls().find((x) => x.method === 'session/prompt')!.params.prompt[0].text as string
    expect(first).toContain('- Computer use (the computer tool of the helm-computer server)')
    expect(first).not.toContain('subscription yet')
    expect(got).toMatchObject([{ chat: 'c1', brain: 'claude', input: { action: 'apps' } }])
    expect(computerSteps(events)).toEqual([{ start: 'Checked the open apps', tool: 'mcp__helm-computer__computer', ok: true, title: 'Checked the open apps', summary: '3 apps open: Finder, TextEdit, Notes' }])
  })

  it('Ask for approval: the program\'s own permission for the computer tool is answered Allow (Tinihero asks per app itself), no second card', async () => {
    const { c, events } = acp(vendor, { computer: access(), access: 'ask' })
    await c.send({ text: 'write in textedit please' })
    await c.dispose()
    expect(events.some((e) => e.type === 'approval-request')).toBe(false)
    const perm = calls().find((x) => x.computer && x.permissionAnswer)
    expect(perm?.permissionAnswer).toMatchObject({ outcome: { outcome: 'selected', optionId: 'proceed_once' } })
    expect(got).toMatchObject([{ input: { action: 'act', app: 'TextEdit' } }])
    expect(computerSteps(events)[0]).toMatchObject({ ok: true, title: 'Opened TextEdit and typed', summary: 'Now in TextEdit: Untitled' })
  })

  it('plan mode: the computer permission is answered No; nothing reaches Tinihero', async () => {
    const { c, events } = acp(vendor, { computer: access(), access: 'ask' })
    await c.send({ text: 'write in textedit please', plan: true })
    await c.dispose()
    expect(got).toEqual([])
    expect(computerSteps(events)[0]).toMatchObject({ ok: false })
  })

  it('a resumed session (session/load) gets the server again; a chat that only reads and an off chat get none', async () => {
    const r = acp(vendor, { computer: access(), resumeSessionId: 'sess-1' })
    await r.c.send({ text: 'which apps are open?' })
    await r.c.dispose()
    expect(calls().find((x) => x.method === 'session/load')!.params.mcpServers[0]).toMatchObject({ name: 'helm-computer' })
    expect(got.length).toBe(1)
    rmSync(logFile, { force: true })
    const h = acp(vendor, { computer: access(), reader: { name: 'Repo Wiki: Overview' }, computerOff: 'this chat only reads' })
    await h.c.send({ text: 'which apps are open?' })
    await h.c.dispose()
    const s = calls().find((x) => x.method === 'session/new')!.params
    expect(s.mcpServers).toEqual([])
    expect(calls().find((x) => x.method === 'session/prompt')!.params.prompt[0].text).toContain('off, this chat only reads')
    expect(got.length).toBe(1)
  })
})
