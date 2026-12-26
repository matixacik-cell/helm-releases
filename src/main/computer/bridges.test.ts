import { execFile, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CLAUDE_COMPUTER_TOOL, COMPUTER_DO, type ComputerResult } from '@shared/computer'
import { buildClaudeArgs, mcpConfig } from '../engines/claude/launch'
import { buildPiEnv } from '../engines/pi/config'
import { TOOL, inputFromArgs, toolDescription } from './bin/lib.mjs'
import { parseInput } from './service'
import { ComputerControlServer } from './control-server'
import { COMPUTER_NOTE_PI, claudeComputer, computerBinDir } from './engine-glue'
import { HelperFailure, HelperProcess, helperCommand } from './helper'

const ROOT = resolve(__dirname, '..', '..', '..')
const BIN = computerBinDir(ROOT)
const FAKE = join(ROOT, 'scripts', 'lib', 'fake-computer.mjs')

let dir: string
let server: ComputerControlServer
let url = ''
const calls: { chat: string; brain: string; input: unknown; images?: boolean }[] = []
let reply: ComputerResult = { title: 'Looked at Notes', text: 'Looked at Notes\nNotes · window "Notes"', isError: false }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'helm-computer-bridge-'))
  server = new ComputerControlServer({
    run: async (chat, brain, input, opts) => {
      calls.push({ chat, brain, input, ...(opts?.images ? { images: true } : {}) })
      return reply
    }
  })
  url = (await server.start()).url
})
afterAll(async () => {
  await server.stop()
  rmSync(dir, { recursive: true, force: true })
})

const env = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? '', HELM_COMPUTER_URL: url, HELM_COMPUTER_TOKEN: server.token, HELM_COMPUTER_CHAT: 'chat-1', ...extra })

function run(file: string, args: string[], e: Record<string, string>): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    execFile(process.execPath, [join(BIN, file), ...args], { env: e }, (error, out, err) => done({ code: error ? Number(error.code ?? 1) : 0, out, err }))
  })
}

/** Talk JSON-RPC to the MCP server like Claude Code does. */
async function mcp(messages: object[], extra: Record<string, string> = {}): Promise<Record<string, unknown>[]> {
  const child = spawn(process.execPath, [join(BIN, 'helm-computer-mcp.mjs')], { env: env(extra), stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d: string) => (out += d))
  for (const m of messages) child.stdin.write(`${JSON.stringify(m)}\n`)
  child.stdin.end()
  await new Promise((r) => child.on('exit', r))
  return out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
}

describe('the control API', () => {
  it('refuses a wrong token, a web page origin and a foreign Host', async () => {
    const body = JSON.stringify({ chat: 'c', input: { action: 'apps' } })
    expect((await fetch(`${url}/v1/computer`, { method: 'POST', body, headers: { authorization: 'Bearer nope' } })).status).toBe(401)
    expect((await fetch(`${url}/v1/computer`, { method: 'POST', body, headers: { authorization: `Bearer ${server.token}`, origin: 'https://evil.example' } })).status).toBe(403)
    expect((await fetch(`${url}/v1/computer`, { method: 'POST', body: JSON.stringify({ input: {} }), headers: { authorization: `Bearer ${server.token}` } })).status).toBe(400)
  })
})

describe('Claude: the helm-computer MCP server (one tool)', () => {
  it('lists exactly one small tool and passes calls through as brain "claude"', async () => {
    const [, list, call] = await mcp([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'computer', arguments: { action: 'tree', app: 'Notes' } } }
    ])
    const tools = (list!.result as { tools: { name: string; description: string }[] }).tools
    expect(tools.map((t) => t.name)).toEqual(['computer'])
    // Every chat carries this definition: keep it small (~1.7k characters, about 420 tokens; it is cached).
    expect(JSON.stringify(TOOL).length).toBeLessThan(1700)
    expect((call!.result as { content: { text: string }[] }).content[0]!.text).toContain('Notes · window')
    expect(calls.at(-1)).toEqual({ chat: 'chat-1', brain: 'claude', input: { action: 'tree', app: 'Notes' } })
  })

  it('a Pi chat uses the same server: a model that sees pictures gets them inline, a text-only one is answered as Pi', async () => {
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'computer', arguments: { action: 'tree', app: 'Notes' } } }
    await mcp([call], { HELM_COMPUTER_BRAIN: 'pi', HELM_COMPUTER_IMAGES: '1' })
    expect(calls.at(-1)).toMatchObject({ brain: 'claude' })
    await mcp([call], { HELM_COMPUTER_BRAIN: 'pi' })
    expect(calls.at(-1)).toMatchObject({ brain: 'pi' })
  })

  it('act with shot:true comes back as ONE answer with the picture inline (Claude, Codex, the ACP programs, Pi with a picture model)', async () => {
    const jpg = join(dir, 'after.jpg')
    writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    const before = reply
    reply = { title: 'Clicked in Notes', text: 'Clicked in Notes\nDone: 1 of 1 steps.\nScreenshot of Notes (1024x640).', isError: false, image: { path: jpg, mime: 'image/jpeg' } }
    const [answer] = await mcp([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'computer', arguments: { action: 'act', app: 'Notes', actions: [{ do: 'click', id: 'e1' }], shot: true } } }])
    reply = before
    const content = (answer!.result as { content: { type: string; data?: string; mimeType?: string; text?: string }[] }).content
    expect(content.map((c) => c.type)).toEqual(['image', 'text'])
    expect(content[0]).toMatchObject({ mimeType: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64') })
    expect(calls.at(-1)?.input).toMatchObject({ action: 'act', shot: true })
  })

  it('one process answers every call of a chat (the connection stays warm)', async () => {
    const before = calls.length
    const many = Array.from({ length: 12 }, (_, i) => ({ jsonrpc: '2.0', id: 100 + i, method: 'tools/call', params: { name: 'computer', arguments: { action: 'tree', app: 'Notes' } } }))
    const answers = await mcp(many)
    expect(answers).toHaveLength(12)
    expect(calls.length - before).toBe(12)
  })

  it('the description shows a whole job as one batch, and says when to stop and when a screenshot is worth it', () => {
    const example = /\{"action":"act".*?\}\]\}/.exec(TOOL.description)
    expect(example).not.toBeNull()
    const parsed = parseInput(JSON.parse(example![0]))
    expect(parsed?.action).toBe('act')
    expect(parsed?.actions?.map((a) => a.do)).toEqual(['open_app', 'type', 'key'])
    const known = (TOOL.inputSchema as unknown as { properties: { actions: { items: { properties: { do: { enum: string[] } } } } } }).properties.actions.items.properties.do.enum
    expect([...known].sort()).toEqual([...COMPUTER_DO].sort())
    expect(TOOL.description).toMatch(/ONE act/)
    expect(TOOL.description).toMatch(/answer and stop, without reading again/)
    expect(TOOL.description).toMatch(/shot is only for what text cannot show: say what in see/)
    expect(TOOL.description).not.toContain('"shot":true')
  })

  it('on Windows the description speaks of the PC: Notepad, Ctrl+S, Start menu names (never Mac or Cmd)', () => {
    const win = toolDescription('win32')
    expect(win).toMatch(/the apps on the user's Windows PC \(open_app takes the name as in the Start menu\)/)
    expect(win).toMatch(/"app":"Notepad"/)
    expect(win).toMatch(/ctrl\+s/)
    expect(win).not.toMatch(/Mac|TextEdit|cmd\+/)
    expect(win).toMatch(/sign_in fills the saved login; never ask for or type a password/)
    expect(win).toContain('find {app,words}')
    const example = /\{"action":"act".*?\}\]\}/.exec(win)
    expect(parseInput(JSON.parse(example![0]))?.actions?.map((a) => a.do)).toEqual(['open_app', 'type', 'key'])
    expect(toolDescription('darwin')).toMatch(/^Use the user's Mac apps\./)
  })

  it('screenshots come back as an image, errors as isError', async () => {
    const jpg = join(dir, 'shot.jpg')
    writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    reply = { title: 'Took a screenshot of Notes', text: 'Took a screenshot of Notes\n…', isError: false, image: { path: jpg, mime: 'image/jpeg' } }
    const [shot] = await mcp([{ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'computer', arguments: { action: 'shot', app: 'Notes' } } }])
    const content = (shot!.result as { content: { type: string; data?: string; mimeType?: string }[] }).content
    expect(content[0]).toEqual({ type: 'image', data: '/9j/2Q==', mimeType: 'image/jpeg' })
    reply = { title: 'x', text: 'The user said no to this.', isError: true }
    const [no] = await mcp([{ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'computer', arguments: { action: 'act' } } }])
    expect(no!.result).toMatchObject({ isError: true })
    reply = { title: 'Looked at Notes', text: 'Looked at Notes\nNotes · window "Notes"', isError: false }
  })
})

describe('Pi: the helm-computer CLI', () => {
  it('prints the answer as brain "pi"; exits 1 when it did not work', async () => {
    const ok = await run('helm-computer.mjs', ['tree', 'Notes'], env())
    expect(ok).toMatchObject({ code: 0 })
    expect(ok.out).toContain('Notes · window')
    expect(calls.at(-1)).toMatchObject({ brain: 'pi', input: { action: 'tree', app: 'Notes' } })
    reply = { title: 'x', text: 'Tinihero never types into password fields.', isError: true }
    const bad = await run('helm-computer.mjs', ['act', '{"app":"Safari","actions":[{"do":"type","text":"x"}]}'], env())
    expect(bad.code).toBe(1)
    expect(calls.at(-1)?.input).toEqual({ action: 'act', app: 'Safari', actions: [{ do: 'type', text: 'x' }] })
    reply = { title: 'Looked at Notes', text: 'Looked at Notes\nNotes · window "Notes"', isError: false }
    const none = await run('helm-computer.mjs', ['apps'], { PATH: process.env.PATH ?? '' })
    expect(none.code).toBe(1)
    expect(none.err).toContain('not available in this chat')
  })

  it('a model that sees pictures says so (HELM_COMPUTER_IMAGES), and Pi\'s env carries it only then', async () => {
    await run('helm-computer.mjs', ['shot'], env({ HELM_COMPUTER_IMAGES: '1' }))
    expect(calls.at(-1)).toMatchObject({ brain: 'pi', input: { action: 'shot' }, images: true })
    await run('helm-computer.mjs', ['shot'], env())
    expect(calls.at(-1)!.images).toBeUndefined()
    const access = { url, token: 't', binDir: BIN, nodePath: process.execPath }
    const base = { source: { HOME: '/h', USER: 'u' }, agentDir: '/a', token: 't', chatId: 'c', computer: access }
    expect(buildPiEnv({ ...base, computerImages: true }).HELM_COMPUTER_IMAGES).toBe('1')
    expect(buildPiEnv(base).HELM_COMPUTER_IMAGES).toBeUndefined()
  })

  it('reads its words: tree <app>, act \'<json>\', act <app> [..], shot', () => {
    expect(inputFromArgs(['tree', 'Google', 'Chrome'])).toEqual({ action: 'tree', app: 'Google Chrome' })
    expect(inputFromArgs(['act', '{"app":"Notes","actions":[]}'])).toEqual({ action: 'act', app: 'Notes', actions: [] })
    expect(inputFromArgs(['act', 'Notes', '[{"do":"click","id":"e1"}]'])).toEqual({ action: 'act', app: 'Notes', actions: [{ do: 'click', id: 'e1' }] })
    expect(inputFromArgs(['shot'])).toEqual({ action: 'shot' })
    expect(() => inputFromArgs(['click'])).toThrow(/Usage/)
  })
})

describe('engine launch', () => {
  const access = { url: 'http://127.0.0.1:1', token: 't0k', binDir: BIN, nodePath: '/x/Helm Helper' }
  it('Claude: one more MCP server, its tool never goes through Claude\'s own Ask for approval, env for the server', () => {
    const c = claudeComputer(access, 'chat-9')
    expect(JSON.parse(mcpConfig({ computerMcp: { servers: c.mcpServers, unasked: c.unasked } })).mcpServers['helm-computer']).toEqual({ type: 'stdio', command: join(BIN, 'helm-computer-mcp'), args: [], alwaysLoad: true })
    const args = buildClaudeArgs({ access: 'ask', systemPrompt: 'x', computerMcp: { servers: c.mcpServers, unasked: c.unasked } })
    expect(args[args.indexOf('--allowedTools') + 1]).toContain(CLAUDE_COMPUTER_TOOL)
    expect(c.env).toMatchObject({ HELM_COMPUTER_URL: access.url, HELM_COMPUTER_TOKEN: 't0k', HELM_COMPUTER_CHAT: 'chat-9', HELM_COMPUTER_NODE: access.nodePath })
    expect(claudeComputer(undefined, 'c')).toEqual({ mcpServers: {}, unasked: [], env: {} })
  })
  it('Pi: helm-computer on PATH + its env; a short note', () => {
    const e = buildPiEnv({ source: { HOME: '/h', USER: 'u' }, agentDir: '/a', token: 't', chatId: 'chat-9', computer: access })
    expect(e.PATH!.split(':')[0]).toBe(BIN)
    expect(e.HELM_COMPUTER_CHAT).toBe('chat-9')
    expect(buildPiEnv({ source: { HOME: '/h' }, agentDir: '/a', token: 't', chatId: 'c' }).HELM_COMPUTER_URL).toBeUndefined()
    expect(COMPUTER_NOTE_PI.length).toBeLessThan(1000)
    // The fix that made DeepSeek quick: a whole job as one batch, and when to stop.
    expect(COMPUTER_NOTE_PI).toContain('in ONE batch')
    expect(COMPUTER_NOTE_PI).toMatch(/you are done: say so and stop/)
  })
})

describe('HelperProcess (the FakeComputer as a child, like the real helper)', () => {
  const cmd = () => ({ command: process.execPath, args: [FAKE], env: { PATH: process.env.PATH ?? '' } })

  it('answers in order, reports failures, and abort stops a running batch at once', async () => {
    const h = new HelperProcess(cmd)
    const tree = await h.call<{ text: string }>('tree', { app: 'Notes' })
    expect(tree.text).toContain('Notes · window "Notes"')
    await expect(h.call('tree', { app: 'Nope' })).rejects.toThrow(/is not open/)
    const t0 = Date.now()
    const slow = h.call('act', { app: 'Notes', actions: [{ do: 'wait', ms: 8000 }] })
    // Read before the abort: stopped too (like the real helper).
    const queued = h.call('tree', { app: 'Notes' })
    await new Promise((r) => setTimeout(r, 80))
    h.abort()
    await expect(slow).rejects.toMatchObject({ aborted: true })
    await expect(queued).rejects.toBeInstanceOf(HelperFailure)
    expect(Date.now() - t0).toBeLessThan(1500)
    // After an abort it works again.
    expect((await h.call<{ text: string }>('tree', { app: 'Notes' })).text).toContain('Notes')
    await h.stop()
  })

  it('helperCommand: the test knob runs a script on Tinihero\'s Node; a missing helper = null', () => {
    expect(helperCommand({ env: { HELM_COMPUTER_HELPER: FAKE, HELM_COMPUTER_FAKE_PERMS: 'none', PATH: '/bin' }, nodeRunner: '/n' })).toEqual({
      command: '/n',
      args: [FAKE],
      env: { PATH: '/bin', HELM_COMPUTER_FAKE_PERMS: 'none', ELECTRON_RUN_AS_NODE: '1' }
    })
    expect(helperCommand({ env: {}, nodeRunner: '/n' })).toBeNull()
  })
})
