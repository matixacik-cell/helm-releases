import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseCommand, type Command } from '../commands'
import { ControlServer } from '../control-server'
import { BATCH_TOOL_NAME, BROWSER_TOOL_NAMES, CHROME_TOOL_NAMES, CLAUDE_BROWSER_TOOLS, claudeMcpConfig, browserEnv, pathWithBrowserTools } from '../engine-glue'
import { BATCH_TOOL, CHROME_TOOLS, MAX_BATCH, REF, TOOLS, ToolError, batchSteps, callBrowser, connection, formatPageText, parseCli, runBatch, toolCall, toolsFor } from './lib.mjs'

const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('CLI argument parsing', () => {
  it.each([
    [['navigate', 'localhost:3000'], { command: 'navigate', args: { url: 'localhost:3000' } }],
    [['snapshot'], { command: 'snapshot', args: {} }],
    [['snapshot', '--json'], { command: 'snapshot', args: {}, json: true }],
    [['click', 'e12'], { command: 'click', args: { ref: 'e12' } }],
    [['click', 'Sign', 'in'], { command: 'click', args: { element: 'Sign in' } }],
    [['type', 'e5', 'hello', 'world', '--submit'], { command: 'type', args: { ref: 'e5', text: 'hello world', submit: true } }],
    [['type', 'Email', ''], { command: 'type', args: { element: 'Email', text: '', submit: false } }],
    [['press', 'Enter'], { command: 'press', args: { key: 'Enter' } }],
    [['scroll', 'down'], { command: 'scroll', args: { direction: 'down' } }],
    [['scroll', 'down', '400'], { command: 'scroll', args: { direction: 'down', amount: 400 } }],
    [['scroll', 'e9'], { command: 'scroll', args: { ref: 'e9' } }],
    [['screenshot', '/tmp/x.png'], { command: 'screenshot', args: {}, screenshotPath: '/tmp/x.png' }],
    [['screenshot', '--phone', '/tmp/p.png'], { command: 'screenshot', args: { phone: true }, screenshotPath: '/tmp/p.png' }],
    [['back'], { command: 'back', args: {} }],
    [['console', '10'], { command: 'console', args: { limit: 10 } }],
    [['network-errors'], { command: 'network_errors', args: {} }],
    [['wait-for', 'Saved', '--timeout', '2000'], { command: 'wait_for', args: { text: 'Saved', timeout_ms: 2000 } }],
    [['wait-for', '--selector', '#done'], { command: 'wait_for', args: { selector: '#done' } }],
    [['page-text'], { command: 'page_text', args: {} }],
    [['page-text', '40000'], { command: 'page_text', args: { from: 40000 } }],
    [['scroll', 'down', '--shot'], { command: 'scroll', args: { direction: 'down', screenshot: true } }],
    [['batch', '[{"tool":"click","args":{"element":"Search"}}]'], { command: 'batch', args: { steps: [{ tool: 'click', args: { element: 'Search' } }] } }]
  ])('%j', (argv, expected) => {
    expect(parseCli(argv)).toMatchObject(expected)
  })

  it('every parsed command is accepted by the control API validator', () => {
    for (const argv of [['screenshot', '--phone'], ['navigate', 'x.com'], ['click', 'e1'], ['type', 'e1', 'a'], ['press', 'Tab'], ['scroll', 'up'], ['scroll', 'down', '--shot'], ['wait-for', 'x'], ['page-text', '12']]) {
      const p = parseCli(argv)
      if ('help' in p) throw new Error('unexpected help')
      expect(() => parseCommand(p.command, p.args)).not.toThrow()
    }
  })

  it('help and errors', () => {
    expect(parseCli([])).toEqual({ help: true })
    expect(parseCli(['help'])).toEqual({ help: true })
    expect(parseCli(['click', '--help'])).toEqual({ help: true })
    expect(() => parseCli(['fly'])).toThrow(ToolError)
    expect(() => parseCli(['navigate'])).toThrow(/missing url/)
    expect(() => parseCli(['type', 'e1'])).toThrow(/missing text/)
    expect(() => parseCli(['scroll', 'down', 'lots'])).toThrow(/number/)
    expect(() => parseCli(['wait-for'])).toThrow(/give text/)
    expect(() => parseCli(['wait-for', '--selector'])).toThrow(/needs a value/)
    expect(() => parseCli(['page-text', 'more'])).toThrow(/character number/)
    expect(() => parseCli(['batch', 'click Search'])).toThrow(/must be JSON/)
  })
})

describe('MCP tool mapping', () => {
  it('tool names match engine-glue (what the Claude engine allows)', () => {
    expect(TOOLS.map((t) => t.name)).toEqual([...BROWSER_TOOL_NAMES])
    expect(BATCH_TOOL.name).toBe(BATCH_TOOL_NAME)
    expect(CLAUDE_BROWSER_TOOLS).toContain('mcp__helm-browser__browser_batch')
    expect(CLAUDE_BROWSER_TOOLS).toContain('mcp__helm-browser__browser_page_text')
    expect(toolsFor({}).map((t) => t.name)).toEqual([...BROWSER_TOOL_NAMES, BATCH_TOOL_NAME])
    expect(CHROME_TOOLS.map((t) => t.name)).toEqual([...CHROME_TOOL_NAMES])
    // "Control your Chrome": the same tools say "the user's own Chrome", plus its four.
    const chrome = toolsFor({ HELM_BROWSER_CHROME: '1' })
    expect(chrome.map((t) => t.name)).toEqual([...BROWSER_TOOL_NAMES, BATCH_TOOL_NAME, ...CHROME_TOOL_NAMES])
    expect(chrome.find((t) => t.name === 'browser_navigate')?.description).toMatch(/user's own Chrome/)
    expect(toolsFor({}).some((t) => t.name === 'browser_tabs')).toBe(false)
    expect(toolCall('browser_switch_tab', { id: 7 })).toEqual({ command: 'switch_tab', args: { id: 7 } })
    expect(parseCli(['switch-tab', '7'])).toMatchObject({ command: 'switch_tab', args: { id: 7 } })
    expect(parseCli(['run-js', 'document.title'])).toMatchObject({ command: 'run_js', args: { code: 'document.title' } })
  })

  it('lists only the capabilities this Dot was given', () => {
    const local = toolsFor({ HELM_DOT_TOOLS: '1' }).map((tool) => tool.name)
    expect(local).toEqual(['dot_memory', 'dot_note', 'dot_apps', 'dot_app', 'dot_approval', 'dot_message', 'dot_group', 'dot_create', 'dot_update', 'dot_group_create', 'dot_group_add', 'dot_group_remove', 'dot_setup'])
    // Dots talking to each other: the same tool by CLI (Pi) and by MCP (Claude).
    expect(parseCli(['dot-message', '{"to":"CEO","text":"hi"}'])).toMatchObject({ command: 'dot_message', args: { to: 'CEO', text: 'hi' } })
    expect(parseCli(['dot-group', '{"members":["CEO"],"text":"hi"}'])).toMatchObject({ command: 'dot_group', args: { members: ['CEO'] } })
    const vm = toolsFor({ HELM_DOT_TOOLS: '1', HELM_DOT_BROWSER: '1', HELM_DOT_TERMINAL: '1', HELM_BROWSER_HANDOFF: '1' })
    expect(vm.map((tool) => tool.name)).toEqual([...BROWSER_TOOL_NAMES, BATCH_TOOL_NAME, 'browser_needs_you', ...local, 'dot_terminal'])
    // A dot reads pages whole: its tools steer it away from scrolling and pictures (the slow cinema program).
    expect(vm.find((tool) => tool.name === 'browser_navigate')?.description).toMatch(/Heroes computer.*browser_page_text/)
    expect(vm.find((tool) => tool.name === 'browser_scroll')?.description).toMatch(/Never scroll to read/)
    expect(parseCli(['dot-terminal', 'id -un'])).toMatchObject({ command: 'dot_terminal', args: { command: 'id -un' } })
    expect(toolsFor({ HELM_DOT_TOOLS: '1', HELM_DOT_DESKTOP: '1' }).map((tool) => tool.name)).toEqual([...local, 'dot_desktop'])
    expect(parseCli(['dot-desktop', '{"action":"windows"}'])).toMatchObject({ command: 'dot_desktop', args: { action: 'windows' } })
  })

  it('every tool maps to a known control command with a schema', () => {
    for (const t of TOOLS) {
      expect(t.inputSchema).toMatchObject({ type: 'object' })
      expect(() => parseCommand(t.command, t.name === 'browser_navigate' ? { url: 'a.com' } : t.name === 'browser_click' ? { ref: 'e1' } : t.name === 'browser_type' ? { ref: 'e1', text: '' } : t.name === 'browser_press' ? { key: 'Enter' } : t.name === 'browser_scroll' ? { direction: 'down' } : t.name === 'browser_wait_for' ? { text: 'x' } : {})).not.toThrow()
    }
    expect(parseCommand('scroll', { direction: 'down', screenshot: true })).toEqual({ name: 'scroll', direction: 'down', screenshot: true })
    expect(parseCommand('page_text', { from: 40000 })).toEqual({ name: 'page_text', from: 40000 })
    expect(parseCommand('page_text', {})).toEqual({ name: 'page_text' })
  })

  it('a batch: browser steps only, checked before any runs, at most MAX_BATCH', () => {
    const listed = toolsFor({ HELM_DOT_TOOLS: '1', HELM_DOT_BROWSER: '1', HELM_BROWSER_HANDOFF: '1' })
    expect(batchSteps({ steps: [{ tool: 'browser_type', args: { element: 'From', text: 'Oslo' } }, { tool: 'click', args: { element: 'Search' } }, { tool: 'page_text' }] }, listed)).toEqual([
      { tool: 'browser_type', command: 'type', args: { element: 'From', text: 'Oslo' } },
      { tool: 'browser_click', command: 'click', args: { element: 'Search' } },
      { tool: 'browser_page_text', command: 'page_text', args: {} }
    ])
    expect(() => batchSteps({ steps: [] }, listed)).toThrow(/needs steps/)
    expect(() => batchSteps({ steps: [{ tool: 'browser_batch' }] }, listed)).toThrow(/Step 1/)
    expect(() => batchSteps({ steps: [{ tool: 'browser_click', args: { ref: 'e1' } }, { tool: 'browser_needs_you' }] }, listed)).toThrow(/Step 2/)
    expect(() => batchSteps({ steps: [{ tool: 'dot_terminal' }] }, listed)).toThrow(/not a browser step/)
    expect(() => batchSteps({ steps: [{ tool: 'browser_tabs' }] }, listed)).toThrow(/not a browser step/)
    expect(() => batchSteps({ steps: Array.from({ length: MAX_BATCH + 1 }, () => ({ tool: 'browser_snapshot' })) }, listed)).toThrow(/at most/)
  })

  it('a batch stops at the first step that fails', async () => {
    const seen: string[] = []
    const done = await runBatch({ url: 'http://x', token: 't' }, batchSteps([{ tool: 'click', args: { element: 'A' } }, { tool: 'click', args: { element: 'B' } }, { tool: 'snapshot' }], toolsFor({})), async (_c, command, args) => {
      seen.push(`${command}:${JSON.stringify(args)}`)
      if ((args as { element?: string }).element === 'B') throw new ToolError('Nothing clickable called "B".')
      return { ok: 1 }
    })
    expect(seen).toEqual(['click:{"element":"A"}', 'click:{"element":"B"}'])
    expect(done).toEqual([
      { tool: 'browser_click', command: 'click', ok: true, result: { ok: 1 } },
      { tool: 'browser_click', command: 'click', ok: false, error: 'Nothing clickable called "B".' }
    ])
  })

  it('page text says where the next part starts, in the tool form or the command form', () => {
    const whole = { title: 'T', url: 'http://x/', text: 'all of it', from: 0, to: 9, total: 9, next: null }
    expect(formatPageText(whole)).toBe('Page: T\nURL: http://x/\n\nPage text:\nall of it')
    const part = { ...whole, text: 'first part', to: 40000, total: 52000, next: 40000 }
    expect(formatPageText(part)).toMatch(/Page text \(characters 0-40000 of 52000\):[\s\S]*More text follows: browser_page_text with from=40000$/)
    expect(formatPageText(part, true)).toMatch(/More text follows: helm-browser page-text 40000$/)
  })

  it('maps input and fixes a ref passed as element (and vice versa)', () => {
    expect(toolCall('browser_click', { ref: 'e3' })).toEqual({ command: 'click', args: { ref: 'e3' } })
    expect(toolCall('browser_click', { element: 'e3' })).toEqual({ command: 'click', args: { ref: 'e3' } })
    expect(toolCall('browser_click', { ref: 'Sign in' })).toEqual({ command: 'click', args: { element: 'Sign in' } })
    expect(toolCall('browser_type', { ref: 'e1', text: 'hi', submit: true })).toEqual({ command: 'type', args: { ref: 'e1', text: 'hi', submit: true } })
    expect(toolCall('browser_snapshot', undefined)).toEqual({ command: 'snapshot', args: {} })
    expect(() => toolCall('browser_fly', {})).toThrow(ToolError)
    expect(REF.test('e12')).toBe(true)
  })

  it('connection needs the env vars', () => {
    expect(() => connection({})).toThrow(/only works inside a Tinihero chat/)
    expect(connection({ HELM_BROWSER_URL: 'http://127.0.0.1:9/', HELM_BROWSER_TOKEN: 't', HELM_BROWSER_CHAT: 'c1' })).toEqual({
      url: 'http://127.0.0.1:9',
      token: 't',
      chat: 'c1'
    })
  })

  it('callBrowser reports unreachable Tinihero clearly', async () => {
    await expect(callBrowser({ url: 'http://127.0.0.1:9', token: 't' }, 'snapshot')).rejects.toThrow(/Could not reach Tinihero's browser/)
  })
})

describe('engine glue', () => {
  it('builds env, PATH and the MCP config without the token inside', () => {
    const access = { url: 'http://127.0.0.1:5000', token: 'secret-token', binDir: '/app/src/main/browser/bin', nodePath: '/app/Electron' }
    expect(browserEnv(access, 'chat-7')).toEqual({
      HELM_BROWSER_URL: 'http://127.0.0.1:5000',
      HELM_BROWSER_TOKEN: 'secret-token',
      HELM_BROWSER_CHAT: 'chat-7',
      HELM_BROWSER_NODE: '/app/Electron'
    })
    expect(pathWithBrowserTools('/usr/bin:/app/src/main/browser/bin:/bin', access.binDir)).toBe('/app/src/main/browser/bin:/usr/bin:/bin')
    const cfg = claudeMcpConfig(access.binDir)
    expect(cfg).not.toContain('secret-token')
    expect(JSON.parse(cfg)).toEqual({
      mcpServers: { 'helm-browser': { type: 'stdio', command: '/app/src/main/browser/bin/helm-browser-mcp', args: [] } }
    })
  })
})

// ------------------------------------------------------------ real processes against a real ControlServer

const BIN = __dirname
let server: ControlServer
let env: NodeJS.ProcessEnv
const calls: { chatId: string | null; command: Command }[] = []
const handoffs: { chatId: string | null; what: string }[] = []
let polls = 0

beforeAll(async () => {
  server = new ControlServer({
    async run(chatId, command) {
      calls.push({ chatId, command })
      if (command.name === 'snapshot') return { title: 'T', url: 'http://x/', text: 'hi', elements: [], totalElements: 0, textTruncated: false, formatted: 'Page: T\n[e1] button "Go"' }
      if (command.name === 'screenshot') return { pngBase64: PNG_1x1, width: 1, height: 1, url: 'http://x/' }
      if (command.name === 'page_text') return { title: 'T', url: 'http://x/', text: 'Program\nMidnight Lanterns 23:45', from: 0, to: 33, total: 33, next: null }
      if (command.name === 'scroll') return { scrollY: 840, scrollHeight: 4000, viewHeight: 900, atBottom: false, ...(command.screenshot ? { imageBase64: PNG_1x1, mimeType: 'image/png', width: 1, height: 1, url: 'http://x/' } : {}) }
      if (command.name === 'click') throw new (await import('../commands')).BadCommandError('No element "e9" on the page now.')
      return { url: 'http://x/', title: 'T' }
    },
    // The dots computer's hand-off: the card, then polls until the user is done (the second poll says so).
    extra(chatId, name, args) {
      if (name === 'needs_you') {
        handoffs.push({ chatId, what: (args as { what: string }).what })
        return Promise.resolve({ id: 'ask:1', state: 'waiting' })
      }
      if (name === 'needs_you_wait') return Promise.resolve(++polls % 2 ? { state: 'waiting', say: 'Still waiting.' } : { state: 'done', say: 'The user did it. Carry on.' })
      return null
    }
  })
  const info = await server.start()
  env = { PATH: process.env.PATH, HELM_BROWSER_URL: info.url, HELM_BROWSER_TOKEN: info.token, HELM_BROWSER_CHAT: 'chat-42', HELM_BROWSER_NODE: process.execPath }
})
afterAll(async () => {
  await server.stop()
})

function run(cmd: string, args: string[], input?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(join(BIN, cmd), args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

describe('helm-browser CLI process', () => {
  it('snapshot prints readable text and passes the chat id', async () => {
    const r = await run('helm-browser', ['snapshot'])
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('[e1] button "Go"')
    expect(calls.at(-1)).toEqual({ chatId: 'chat-42', command: { name: 'snapshot' } })
  })

  it('navigate prints JSON', async () => {
    const r = await run('helm-browser', ['navigate', 'localhost:3000'])
    expect(JSON.parse(r.stdout)).toEqual({ url: 'http://x/', title: 'T' })
  })

  it('screenshot saves a PNG and prints its path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-cli-'))
    try {
      const file = join(dir, 'shot.png')
      const r = await run('helm-browser', ['screenshot', file])
      expect(r.code).toBe(0)
      expect(JSON.parse(r.stdout)).toMatchObject({ path: file, width: 1, height: 1 })
      expect(readFileSync(file).subarray(1, 4).toString()).toBe('PNG')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('page-text prints the whole page as text; scroll --shot saves the picture', async () => {
    const r = await run('helm-browser', ['page-text'])
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('Page: T\nURL: http://x/\n\nPage text:\nProgram\nMidnight Lanterns 23:45\n')
    expect(calls.at(-1)?.command).toEqual({ name: 'page_text' })
    const s = await run('helm-browser', ['scroll', 'down', '--shot'])
    const out = JSON.parse(s.stdout)
    expect(out).toMatchObject({ scrollY: 840, atBottom: false })
    expect(out.imageBase64).toBeUndefined()
    expect(readFileSync(out.path).subarray(1, 4).toString()).toBe('PNG')
    rmSync(out.path, { force: true })
  })

  it('batch runs the steps in order in one command and stops at the failing one', async () => {
    const r = await run('helm-browser', ['batch', JSON.stringify([{ tool: 'type', args: { element: 'From', text: 'Oslo' } }, { tool: 'click', args: { ref: 'e9' } }, { tool: 'page_text' }])])
    expect(r.code).toBe(1)
    expect(r.stdout).toMatch(/== 1\. browser_type\n[\s\S]*== 2\. browser_click FAILED\nNo element "e9" on the page now\.\n\n\(steps 3-3 did not run\)/)
    expect(calls.slice(-2).map((c) => c.command.name)).toEqual(['type', 'click'])
  })

  it('errors go to stderr with exit code 1', async () => {
    const r = await run('helm-browser', ['click', 'e9'])
    expect(r.code).toBe(1)
    expect(r.stderr).toBe('Error: No element "e9" on the page now.\n')
    const bad = await run('helm-browser', ['fly'])
    expect(bad.code).toBe(1)
    expect(bad.stderr).toMatch(/Unknown command "fly"/)
  })
})

describe('the hand-off (a dot on the dots computer)', () => {
  it('helm-browser needs-you puts the card up, waits through the polls and prints what to do next', async () => {
    const r = await run('helm-browser', ['needs-you', 'Log', 'in', 'to', 'Gmail'])
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('The user did it. Carry on.\n')
    expect(handoffs.at(-1)).toEqual({ chatId: 'chat-42', what: 'Log in to Gmail' })
  })

  it('the MCP server lists browser_needs_you only on the dots computer', async () => {
    const list = (extra: NodeJS.ProcessEnv): Promise<string[]> =>
      new Promise((resolve, reject) => {
        const child = spawn(join(BIN, 'helm-browser-mcp'), [], { env: { ...env, ...extra }, stdio: ['pipe', 'pipe', 'pipe'] })
        let out = ''
        child.stdout.on('data', (c) => (out += c))
        child.on('error', reject)
        child.on('close', () => resolve(JSON.parse(out.trim().split('\n')[0]!).result.tools.map((t: { name: string }) => t.name)))
        child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n')
      })
    expect(await list({})).not.toContain('browser_needs_you')
    expect(await list({ HELM_BROWSER_HANDOFF: '1' })).toEqual([...BROWSER_TOOL_NAMES, BATCH_TOOL_NAME, 'browser_needs_you'])
  })
})

describe('helm-browser-mcp process', () => {
  it('speaks MCP: initialize, tools/list, tools/call (text, image, error)', async () => {
    const msgs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'browser_snapshot', arguments: {} } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'browser_screenshot', arguments: {} } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'browser_click', arguments: { ref: 'e9' } } },
      { jsonrpc: '2.0', id: 6, method: 'nope' },
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'browser_page_text', arguments: {} } },
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'browser_scroll', arguments: { direction: 'down', screenshot: true } } },
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'browser_batch', arguments: { steps: [{ tool: 'browser_page_text' }, { tool: 'browser_screenshot' }] } } }
    ]
    const r = await run('helm-browser-mcp', [], msgs.map((m) => JSON.stringify(m)).join('\n') + '\n')
    const replies = new Map(
      r.stdout
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
        .map((m) => [m.id, m])
    )
    expect(replies.get(1).result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'helm-browser' } })
    expect(replies.get(2).result.tools.map((t: { name: string }) => t.name)).toEqual([...BROWSER_TOOL_NAMES, BATCH_TOOL_NAME])
    expect(replies.get(3).result).toEqual({ content: [{ type: 'text', text: 'Page: T\n[e1] button "Go"' }] })
    expect(replies.get(4).result.content[0]).toEqual({ type: 'image', data: PNG_1x1, mimeType: 'image/png' })
    expect(replies.get(5).result).toEqual({ content: [{ type: 'text', text: 'No element "e9" on the page now.' }], isError: true })
    expect(replies.get(6).error.code).toBe(-32601)
    expect(replies.get(7).result).toEqual({ content: [{ type: 'text', text: 'Page: T\nURL: http://x/\n\nPage text:\nProgram\nMidnight Lanterns 23:45' }] })
    // Scroll + picture in one step: the picture, then where the page is (no image data in the text).
    const scrolled = replies.get(8).result.content
    expect(scrolled[0]).toEqual({ type: 'image', data: PNG_1x1, mimeType: 'image/png' })
    expect(JSON.parse(scrolled[1].text)).toEqual({ scrollY: 840, scrollHeight: 4000, viewHeight: 900, atBottom: false, width: 1, height: 1, url: 'http://x/' })
    // A batch: each step's own content, in order.
    expect(replies.get(9).result.content.map((c: { type: string; text?: string }) => c.type === 'text' ? c.text!.split('\n')[0] : c.type)).toEqual([
      '1. browser_page_text', 'Page: T', '2. browser_screenshot', 'image', 'Screenshot of http://x/ (1x1)'
    ])
  })
})
