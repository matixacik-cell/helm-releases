/**
 * Replays real Claude CLI captures (see __fixtures__) through the Claude engine
 * with a fake child process. No real `claude` runs here.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatBusyError, type EngineEvent, type StartChatOptions } from '@shared/engine'
import { randomUUID } from 'node:crypto'
import { LiveTrace, measureHandover } from '../../computer/live/timing'
import { STARTER_NOTE } from '@shared/starter-note'
import { FOLDER_PERMISSION_NOTE } from '@shared/waits'
import { createClaudeEngine } from './index'
import { CHECKS_NOTE_PI } from '../pi/checks-note'
import { EventLog, FakeChild, FIXTURES, fakeSpawner, loadSegments, type FakeChildOptions } from './test-helpers'

let projectDir: string

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'helm-claude-test-'))
})
afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true })
})

function setup(fixture: string | undefined, childOpts: FakeChildOptions = {}, extra: Partial<StartChatOptions> = {}) {
  const child = new FakeChild({ ...(fixture ? { segments: loadSegments(fixture) } : {}), ...childOpts })
  const spawner = fakeSpawner([child])
  const engine = createClaudeEngine({
    spawn: spawner.spawn,
    claudePath: '/fake/claude',
    sourceEnv: {
      HOME: '/Users/test',
      USER: 'test',
      ANTHROPIC_API_KEY: 'sk-should-never-pass',
      ANTHROPIC_AUTH_TOKEN: 'never',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 'parent-session',
      PATH: '/somewhere/else'
    },
    interruptTimeoutMs: 200,
    stopGraceMs: 20,
    exitFlushMs: 20
  })
  const log = new EventLog()
  const start = (opts: Partial<StartChatOptions> = {}) =>
    engine.startChat({ chatId: 'c1', projectDir, access: 'full', ...extra, ...opts }, log.emit)
  return { child, spawner, engine, log, start }
}

const types = (events: EngineEvent[]) => events.map((e) => e.type)
const turnDones = (log: EventLog) => log.of('turn-done')
const joinedDeltas = (log: EventLog, messageId: string) =>
  log
    .of('text-delta')
    .filter((e) => e.messageId === messageId)
    .map((e) => e.text)
    .join('')

describe('Claude engine: launch', () => {
  it('spawns the lean, clean, full-access command line with the starter context', async () => {
    writeFileSync(join(projectDir, 'CLAUDE.md'), '# Demo project\nUse pnpm.')
    const { spawner, start, child } = setup('07-plain-lean-default-model.jsonl')
    const chat = await start({ model: 'haiku' })
    expect(spawner.calls).toHaveLength(0) // nothing starts before the first message
    await chat.send({ text: 'hi' })

    expect(spawner.calls).toHaveLength(1)
    const call = spawner.calls[0]!
    expect(call.command).toBe('/fake/claude')
    expect(call.cwd).toBe(projectDir)
    const a = call.args
    expect(a.slice(0, 7)).toEqual([
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages'
    ])
    expect(a.join(' ')).toContain('--permission-mode bypassPermissions')
    expect(a[a.indexOf('--setting-sources') + 1]).toBe('')
    expect(a).toContain('--strict-mcp-config')
    expect(a[a.indexOf('--mcp-config') + 1]).toBe('{"mcpServers":{}}')
    expect(a).toContain('--disable-slash-commands')
    expect(a[a.indexOf('--tools') + 1]).toBe('Read,Write,Edit,Bash,Grep,Glob,WebFetch,WebSearch,Agent,Task,ExitPlanMode,ToolSearch')
    expect(a.join(' ')).toContain('--permission-mode bypassPermissions --permission-prompt-tool stdio')
    expect(a[a.indexOf('--model') + 1]).toBe('haiku')
    expect(a).not.toContain('--resume')
    const prompt = a[a.indexOf('--append-system-prompt') + 1]!
    expect(prompt.startsWith(STARTER_NOTE)).toBe(true)
    expect(prompt).toContain('Use pnpm.')
    // The macOS folder box: a step that waits on it used to come back as a bare "did not complete within its 120s timeout".
    expect(prompt.includes(FOLDER_PERMISSION_NOTE)).toBe(process.platform === 'darwin')

    // Clean env: allowlist only, never an API key or a parent session's vars.
    expect(call.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(call.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(call.env.CLAUDECODE).toBeUndefined()
    expect(call.env.CLAUDE_CODE_SESSION_ID).toBeUndefined()
    expect(call.env.HOME).toBe('/Users/test')
    expect(call.env.PATH?.startsWith('/opt/homebrew/bin:')).toBe(true)
    expect(call.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe('1')
    expect(call.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1')
    expect(call.env.CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS).toBe('1')

    // The user message went in as one stream-json line.
    expect(child.written[0]).toEqual({ type: 'user', message: { role: 'user', content: 'hi' } })
  })

  it('"Ask for approval" uses the manual permission mode with prompts sent to Tinihero over stdio', async () => {
    const { spawner, start } = setup('07-plain-lean-default-model.jsonl')
    const chat = await start({ access: 'ask' })
    await chat.send({ text: 'hi' })
    const args = spawner.calls[0]!.args.join(' ')
    expect(args).toContain('--permission-mode manual --permission-prompt-tool stdio')
    expect(args).not.toContain('bypassPermissions')
    expect(args).not.toContain('--permission-prompts none')
  })

  it('built-in browser: MCP config, env, PATH and starter-note lines; ask mode pre-allows browser tools', async () => {
    const { spawner, start } = setup('07-plain-lean-default-model.jsonl')
    const browser = { url: 'http://127.0.0.1:4321', token: 'secret-browser-token', binDir: '/helm/bin', nodePath: '/helm/node' }
    const chat = await start({ access: 'ask', browser })
    await chat.send({ text: 'hi' })
    const call = spawner.calls[0]!
    const mcp = call.args[call.args.indexOf('--mcp-config') + 1]!
    expect(JSON.parse(mcp)).toEqual({ mcpServers: { 'helm-browser': { type: 'stdio', command: '/helm/bin/helm-browser-mcp', args: [], alwaysLoad: true } } })
    expect(mcp).not.toContain('secret-browser-token')
    expect(call.args[call.args.indexOf('--allowedTools') + 1]).toContain('mcp__helm-browser__browser_navigate')
    expect(call.args[call.args.indexOf('--append-system-prompt') + 1]).toContain('## Built-in browser')
    expect(call.env).toMatchObject({
      HELM_BROWSER_URL: 'http://127.0.0.1:4321',
      HELM_BROWSER_TOKEN: 'secret-browser-token',
      HELM_BROWSER_CHAT: 'c1',
      HELM_BROWSER_NODE: '/helm/node'
    })
    expect(call.env.PATH?.startsWith('/helm/bin:/opt/homebrew/bin:')).toBe(true)
  })

  it('starts a Dot with its own tools and brief, with local built-ins off', async () => {
    const { spawner, start } = setup('07-plain-lean-default-model.jsonl')
    const browser = { url: 'http://127.0.0.1:12', token: 'bound-token', binDir: '/helm/bin', nodePath: '/helm/node',
      dot: { browser: true, terminal: true }, handoff: true }
    const chat = await start({ browser, dot: { id: 'beacon' }, instructions: 'You are Beacon, Morgan’s Dot.' })
    await chat.send({ text: 'What can you do?' })
    const { args, env } = spawner.calls[0]!
    expect(args[args.indexOf('--tools') + 1]).toBe('ToolSearch')
    expect(args[args.indexOf('--append-system-prompt') + 1]).toContain('Morgan’s Dot')
    expect(env).toMatchObject({ HELM_DOT_TOOLS: '1', HELM_DOT_TERMINAL: '1', HELM_BROWSER_HANDOFF: '1' })
  })

  it('starts a Live handover at medium effort and restores the typed effort on the same connection', async () => {
    const fixtures = loadSegments('07-plain-lean-default-model.jsonl')
    const { spawner, start, child } = setup(undefined, { segments: [...fixtures, ...fixtures] })
    const chat = await start({ model: 'opus', effort: 'high' })
    const phases: string[] = []
    const spoken = { text: 'Write a short report for the meeting.' }
    measureHandover(spoken, new LiveTrace(randomUUID(), 'opus', line => phases.push(line.split(' ')[3]!)))
    await chat.send(spoken)
    const args = spawner.calls[0]!.args
    expect(args[args.indexOf('--effort') + 1]).toBe('medium')
    expect(args[args.indexOf('--append-system-prompt') + 1]).toMatch(/This chat's effort level is (High|Extra high|Max)\./)
    expect(phases).toEqual(['chat_process_ready', 'chat_message_sent'])

    const typed = chat.send({ text: 'Add a paragraph about staffing.' })
    await vi.waitFor(() => expect(child.written).toHaveLength(2))
    const request = child.written[1]!
    expect(request.request).toEqual({ subtype: 'apply_flag_settings', settings: { effortLevel: 'high' } })
    await child.play([JSON.stringify({ type: 'control_response', response: {
      subtype: 'success', request_id: request.request_id
    } })])
    await typed
    expect(spawner.calls).toHaveLength(1)
    expect(child.written.map(line => line.type)).toEqual(['user', 'control_request', 'user'])
    await chat.dispose()
  })

  it('warms a Live handover at medium without writing a message or reloading tools', async () => {
    const { spawner, start, child } = setup('07-plain-lean-default-model.jsonl')
    const chat = await start({ model: 'opus', effort: 'high' })
    chat.warm?.(true)
    await vi.waitFor(() => expect(spawner.calls).toHaveLength(1))
    const args = spawner.calls[0]!.args
    expect(args[args.indexOf('--effort') + 1]).toBe('medium')
    expect(child.written).toHaveLength(0)
    const message = { text: 'Draw a diagram in the canvas.' }
    measureHandover(message, new LiveTrace(randomUUID(), 'opus', () => {}))
    await chat.send(message)
    expect(child.written.map(line => line.type)).toEqual(['user'])
    expect(spawner.calls).toHaveLength(1)
    await chat.dispose()
  })

  it('lists attachments for Claude to read', async () => {
    const { start, child } = setup('07-plain-lean-default-model.jsonl')
    const chat = await start()
    const missing = join(projectDir, 'a.png')
    await chat.send({ text: 'look', attachments: [missing] })
    const content = (child.written[0]!.message as { content: string }).content
    expect(content).toContain('look')
    expect(content).toContain(`- ${missing}`)
  })
})

describe('Claude engine: fixture replays', () => {
  it('plain answer (no partial messages): session, text, usage, one turn-done', async () => {
    const { start, log } = setup('07-plain-lean-default-model.jsonl')
    const chat = await start()
    await chat.send({ text: 'hi' })

    expect(types(log.events)).toEqual(['session', 'text-delta', 'message-done', 'usage', 'turn-mark', 'turn-done'])
    expect(log.of('session')[0]!.sessionId).toBe('00000000-0000-4000-8000-000000000076')
    expect(chat.sessionId).toBe('00000000-0000-4000-8000-000000000076')
    const done = log.of('message-done')[0]!
    expect(done.text).toBe("Hi! I'm in your `helm/scratch/site` worktree. What would you like to work on?")
    expect(joinedDeltas(log, done.messageId)).toBe(done.text)
    expect(log.of('usage')[0]).toMatchObject({ usedTokens: 6782, limitTokens: 1_000_000 })
    expect(turnDones(log)).toEqual([{ type: 'turn-done', chatId: 'c1', reason: 'complete' }])
    expect(log.of('error')).toHaveLength(0)
  })

  it('tools + follow-up on the same process: streamed text, friendly tool rows, last-call usage', async () => {
    const { start, log, spawner } = setup('02-tools-and-followup-streaminput.jsonl', { chunkBytes: 13 })
    const chat = await start()
    await chat.send({ text: 'Read index.html, then run ls with the Bash tool.' })

    const starts = log.of('tool-start')
    expect(starts.map((t) => [t.kind, t.title])).toEqual([
      ['read', 'Read index.html'],
      ['bash', 'Looked through the folder']
    ])
    expect(starts[0]!.detail).toMatch(/\/Projects\/site\/index\.html$/)
    expect(starts[1]!.detail).toBe('ls') // the exact command (expanded row + tooltip)
    const ends = log.of('tool-end')
    expect(ends.map((t) => t.id)).toEqual(starts.map((t) => t.id))
    expect(ends.every((t) => t.ok)).toBe(true)
    expect(ends[0]!.summary).toMatch(/^\d+ lines?$/)
    expect(ends[1]!.summary).toBe('index.html')

    const answer = log.of('message-done')
    expect(answer).toHaveLength(1)
    expect(answer[0]!.text).toBe(
      'I read `index.html` (a tiny "Helm probe" HTML page), and `ls` shows it is the only file in the directory.'
    )
    expect(joinedDeltas(log, answer[0]!.messageId)).toBe(answer[0]!.text)
    // Meter = the LAST API call of the turn (not the summed result.usage).
    expect(log.of('usage').at(-1)).toMatchObject({ usedTokens: 7869, limitTokens: 1_000_000 })
    expect(turnDones(log).map((e) => e.reason)).toEqual(['complete'])
    // Every tool-start comes before its tool-end, and turn-done is last.
    expect(log.events.at(-1)!.type).toBe('turn-done')

    log.clear()
    await chat.send({ text: 'What was the h1 text?' })
    expect(log.of('message-done').map((m) => m.text)).toEqual(['"Hello from the Helm probe page"'])
    expect(log.of('usage').at(-1)!.usedTokens).toBe(7933)
    expect(log.of('session')).toHaveLength(0) // same session: announced once
    expect(turnDones(log).map((e) => e.reason)).toEqual(['complete'])
    expect(spawner.calls).toHaveLength(1) // follow-up reused the long-lived process
  })

  it('interrupt while streaming: control_request, cancelled turn, process stays usable', async () => {
    const { start, log, child, spawner } = setup('03-interrupt-control-request.jsonl')
    const chat = await start()
    const sending = chat.send({ text: 'Run sleep 30 && echo finished' })
    await log.waitFor((e) => e.type === 'tool-end')
    await new Promise((r) => setTimeout(r, 5))
    await child.drained()

    await chat.cancel()
    await sending
    const interrupt = child.written.find((m) => m.type === 'control_request')!
    expect(interrupt.request).toEqual({ subtype: 'interrupt' })
    expect(typeof interrupt.request_id).toBe('string')
    // The blocked sleep command shows as a failed step with Claude's reason.
    expect(log.of('tool-start')[0]!.title).toBe('Waited a moment')
    expect(log.of('tool-end')[0]).toMatchObject({ ok: false })
    expect(log.of('tool-end')[0]!.summary).toMatch(/^Blocked: sleep 30/)
    expect(log.of('error')).toHaveLength(0)
    expect(turnDones(log).map((e) => e.reason)).toEqual(['cancelled'])

    log.clear()
    await chat.send({ text: 'Reply with just the word OK.' })
    expect(log.of('message-done').map((m) => m.text)).toEqual(['OK'])
    expect(turnDones(log).map((e) => e.reason)).toEqual(['complete'])
    expect(spawner.calls).toHaveLength(1)
    expect(child.signals).toEqual([])
  })

  it('interrupt during a running tool: the tool ends as "Stopped", turn cancelled', async () => {
    const segments = loadSegments('04-interrupt-during-tool-then-sigint.jsonl').slice(0, 2)
    const child = new FakeChild({ segments })
    const spawner = fakeSpawner([child])
    const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: {} })
    const log = new EventLog()
    const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'full' }, log.emit)
    const sending = chat.send({ text: 'run the python sleep' })
    await log.waitFor((e) => e.type === 'tool-start')
    await child.drained()
    expect(log.of('tool-start')[0]).toMatchObject({ kind: 'bash' })
    expect(log.of('tool-start')[0]!.title).toBe('Ran a quick Python script')

    await chat.cancel()
    await sending
    expect(log.of('tool-end')).toEqual([{ type: 'tool-end', chatId: 'c1', id: log.of('tool-start')[0]!.id, ok: false, summary: 'Stopped' }])
    expect(turnDones(log).map((e) => e.reason)).toEqual(['cancelled'])
    expect(log.of('error')).toHaveLength(0)
    await chat.dispose()
  })

  it('resume: passes --resume <id>, same session, Glob/Grep/Write/Edit rows', async () => {
    const sid = '00000000-0000-4000-8000-000000000001'
    const { start, log, spawner } = setup('08-resume-longlived-write-edit-grep-glob.jsonl')
    const chat = await start({ resumeSessionId: sid })
    expect(chat.sessionId).toBe(sid)
    await chat.send({ text: 'Use Glob, Grep, Write, Edit' })

    const args = spawner.calls[0]!.args
    expect(args[args.indexOf('--resume') + 1]).toBe(sid)
    expect(log.of('session')).toEqual([{ type: 'session', chatId: 'c1', sessionId: sid }])
    expect(log.of('tool-start').map((t) => [t.kind, t.title])).toEqual([
      ['search', 'Found files matching "*.html"'],
      ['search', 'Searched for "h1"'],
      ['write', 'Wrote notes.txt'],
      ['edit', 'Edited notes.txt']
    ])
    expect(log.of('tool-end').map((t) => [t.ok, t.summary])).toEqual([
      [true, '1 file'],
      [true, '1 matching line'],
      [true, 'Created'],
      [true, '+1 -1']
    ])
    expect(log.of('message-done').map((m) => m.text)).toEqual(['done'])
    expect(log.of('usage').at(-1)!.usedTokens).toBe(9004)
    expect(turnDones(log).map((e) => e.reason)).toEqual(['complete'])
  })

  it('per-turn resume capture (05) maps the same way', async () => {
    const { start, log } = setup('05-resume-per-turn.jsonl')
    const chat = await start({ resumeSessionId: '00000000-0000-4000-8000-000000000001' })
    await chat.send({ text: 'which file?' })
    expect(log.of('message-done').map((m) => m.text)).toEqual(['index.html'])
    expect(turnDones(log).map((e) => e.reason)).toEqual(['complete'])
  })

  it('bad model: an error event with Claude\'s message, turn-done error, no fake reply', async () => {
    const { start, log } = setup('06-error-bad-model.jsonl')
    const chat = await start({ model: 'nonexistent-model-xyz' })
    await chat.send({ text: 'hi' })
    expect(log.of('text-delta')).toHaveLength(0)
    expect(log.of('message-done')).toHaveLength(0)
    const errors = log.of('error')
    expect(errors).toHaveLength(1)
    expect(errors[0]!.message).toMatch(/^There's an issue with the selected model \(nonexistent-model-xyz\)/)
    expect(errors[0]!.fatal).toBeUndefined()
    expect(turnDones(log).map((e) => e.reason)).toEqual(['error'])
    expect(log.events.at(-1)!.type).toBe('turn-done')
  })
})

describe('Claude engine: process lifecycle', () => {
  it('a second send while a turn runs throws ChatBusyError', async () => {
    const { start, log } = setup('07-plain-lean-default-model.jsonl')
    const chat = await start()
    const first = chat.send({ text: 'hi' })
    await expect(chat.send({ text: 'again' })).rejects.toBeInstanceOf(ChatBusyError)
    await first
    expect(turnDones(log)).toHaveLength(1)
  })

  it('child exits mid-turn: open text is closed, then error + one turn-done', async () => {
    const segs = loadSegments('02-tools-and-followup-streaminput.jsonl')
    // First turn only up to the middle of the final answer's text stream.
    const lines = segs[0]!.lines
    const cut = lines.findIndex((l) => l.includes('"text_delta"')) + 2
    const child = new FakeChild()
    const spawner = fakeSpawner([child])
    const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: {}, exitFlushMs: 20 })
    const log = new EventLog()
    const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'full' }, log.emit)
    const sending = chat.send({ text: 'go' })
    await child.play(lines.slice(0, cut))
    child.stderr.write('Error: something broke badly\n')
    child.exit(1, null)
    await sending

    const deltas = log.of('text-delta')
    expect(deltas.length).toBeGreaterThan(0)
    const done = log.of('message-done')
    expect(done).toHaveLength(1)
    expect(done[0]!.text).toBe(deltas.map((d) => d.text).join(''))
    expect(log.of('error')).toEqual([
      { type: 'error', chatId: 'c1', message: 'Claude stopped unexpectedly (exit code 1): Error: something broke badly' }
    ])
    expect(turnDones(log).map((e) => e.reason)).toEqual(['error'])
  })

  it('a turn whose result is still in the pipe when the process exits completes normally', async () => {
    const child = new FakeChild()
    const spawner = fakeSpawner([child])
    const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: {}, exitFlushMs: 200 })
    const log = new EventLog()
    const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'full' }, log.emit)
    const sending = chat.send({ text: 'hi' })
    await new Promise((r) => setTimeout(r, 5))
    const lines = loadSegments('07-plain-lean-default-model.jsonl')[0]!.lines
    child.emit('exit', 0, null) // exit is seen first...
    child.exited = true
    child.stdout.write(lines.join('\n') + '\n') // ...then the buffered stdout drains
    child.stdout.end()
    await sending
    expect(turnDones(log).map((e) => e.reason)).toEqual(['complete'])
    expect(log.of('error')).toHaveLength(0)
  })

  it('after the process died between turns, the next send restarts it with --resume', async () => {
    const first = new FakeChild({ segments: loadSegments('07-plain-lean-default-model.jsonl') })
    const second = new FakeChild({ segments: loadSegments('05-resume-per-turn.jsonl') })
    const spawner = fakeSpawner([first, second])
    const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: {}, exitFlushMs: 5 })
    const log = new EventLog()
    const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'full' }, log.emit)
    await chat.send({ text: 'hi' })
    first.exit(0, null)
    await new Promise((r) => setTimeout(r, 20))
    await chat.send({ text: 'again' })
    expect(spawner.calls).toHaveLength(2)
    const args = spawner.calls[1]!.args
    expect(args[args.indexOf('--resume') + 1]).toBe('00000000-0000-4000-8000-000000000076')
    expect(turnDones(log).map((e) => e.reason)).toEqual(['complete', 'complete'])
  })

  it('cancel with no answer from the CLI: process is stopped, turn still ends cancelled', async () => {
    const segments = loadSegments('03-interrupt-control-request.jsonl').slice(0, 1)
    const { start, log, child } = setup(undefined, { segments, ignoreInterrupt: true })
    const chat = await start()
    const sending = chat.send({ text: 'go' })
    await log.waitFor((e) => e.type === 'tool-end')
    await chat.cancel()
    await sending
    expect(turnDones(log).map((e) => e.reason)).toEqual(['cancelled'])
    expect(child.stdinClosed).toBe(true)
  })

  it('dispose closes stdin, then SIGTERM, then SIGKILL if the CLI will not exit', async () => {
    const { start, child } = setup('07-plain-lean-default-model.jsonl', { ignoreStdinClose: true, ignoreSigterm: true })
    const chat = await start()
    await chat.send({ text: 'hi' })
    await chat.dispose()
    expect(child.stdinClosed).toBe(true)
    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL'])
    expect(child.exited).toBe(true)
  })

  it('dispose mid-turn ends the turn (cancelled) and frees the process', async () => {
    const segments = loadSegments('03-interrupt-control-request.jsonl').slice(0, 1)
    const { start, log, child } = setup(undefined, { segments })
    const chat = await start()
    const sending = chat.send({ text: 'go' })
    await log.waitFor((e) => e.type === 'tool-start')
    await chat.dispose()
    await sending
    expect(turnDones(log).map((e) => e.reason)).toEqual(['cancelled'])
    expect(child.exited).toBe(true)
    // A disposed chat refuses new messages politely.
    log.clear()
    await chat.send({ text: 'more' })
    expect(log.of('error')[0]).toMatchObject({ fatal: true })
    expect(turnDones(log).map((e) => e.reason)).toEqual(['error'])
  })

  it('claude missing (spawn error): error + turn-done', async () => {
    const child = new FakeChild()
    const spawner = fakeSpawner([child])
    // programWaitMs 0: no second look (missing.test.ts covers looking again while an update swaps it).
    const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/nope/claude', sourceEnv: {}, exitFlushMs: 5, programWaitMs: 0 })
    const log = new EventLog()
    const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'full' }, log.emit)
    const sending = chat.send({ text: 'hi' })
    await new Promise((r) => setTimeout(r, 5))
    const err = Object.assign(new Error('spawn /nope/claude ENOENT'), { code: 'ENOENT' })
    child.emit('error', err)
    child.stdout.end()
    await sending
    expect(log.of('error')[0]!.message).toBe('Could not find Claude Code at /nope/claude.')
    expect(turnDones(log).map((e) => e.reason)).toEqual(['error'])
  })

  it('missing project folder: fatal error, nothing spawned', async () => {
    const { start, log, spawner } = setup(undefined)
    const chat = await start({ projectDir: join(projectDir, 'does-not-exist') })
    await chat.send({ text: 'hi' })
    expect(spawner.calls).toHaveLength(0)
    expect(log.of('error')[0]).toMatchObject({ fatal: true })
    expect(turnDones(log).map((e) => e.reason)).toEqual(['error'])
  })

  describe('"Ask for approval" approvals (real 2.1.319 control_request shape)', () => {
    const real = JSON.parse(readFileSync(join(FIXTURES, '09-can-use-tool-allow.json'), 'utf8')) as {
      request: { request_id: string; request: { input: Record<string, unknown>; tool_use_id: string } }
      response: unknown
    }
    async function askTurn(access: 'ask' | 'full' = 'ask', plan = false) {
      const child = new FakeChild()
      const spawner = fakeSpawner([child])
      const engine = createClaudeEngine({
        spawn: spawner.spawn,
        claudePath: '/fake/claude',
        sourceEnv: {},
        interruptTimeoutMs: 50,
        stopGraceMs: 10,
        exitFlushMs: 10
      })
      const log = new EventLog()
      const chat = await engine.startChat({ chatId: 'c1', projectDir, access }, log.emit)
      const sending = chat.send({ text: 'write it', ...(plan ? { plan } : {}) })
      await new Promise((r) => setTimeout(r, 5))
      await child.play([JSON.stringify(real.request)])
      return { child, log, chat, sending }
    }

    it('shows the request as an approval card and Allow sends the verified allow reply', async () => {
      const { child, log, chat, sending } = await askTurn()
      expect(log.of('approval-request')[0]).toEqual({
        type: 'approval-request',
        chatId: 'c1',
        requestId: real.request.request_id,
        kind: 'write',
        title: 'Create or overwrite hello.txt',
        detail: 'hi',
        toolId: real.request.request.tool_use_id
      })
      await chat.respond(real.request.request_id, true)
      // Exactly what the live CLI accepted (and then wrote the file).
      expect(child.written.find((m) => m.type === 'control_response')).toEqual(real.response)
      expect(log.of('approval-done')[0]).toMatchObject({ requestId: real.request.request_id, allowed: true })
      await chat.respond(real.request.request_id, true) // answered already: ignored
      expect(child.written.filter((m) => m.type === 'control_response')).toHaveLength(1)
      await child.play(loadSegments('07-plain-lean-default-model.jsonl')[0]!.lines)
      await sending
    })

    it.each([[false, 'allow'], [true, 'deny']] as const)('Bypass permissions answers by itself, with no card (plan: %s)', async (plan, behavior) => {
      const { child, log, sending } = await askTurn('full', plan)
      expect(log.of('approval-request')).toEqual([])
      expect(child.written.find((m) => m.type === 'control_response')).toMatchObject({ response: { request_id: real.request.request_id, response: { behavior } } })
      await child.play(loadSegments('07-plain-lean-default-model.jsonl')[0]!.lines)
      await sending
    })

    it('Deny sends behavior "deny" with a message', async () => {
      const { child, log, chat, sending } = await askTurn()
      await chat.respond(real.request.request_id, false)
      const reply = child.written.find((m) => m.type === 'control_response') as { response: { response: Record<string, unknown> } }
      expect(reply.response.response).toMatchObject({ behavior: 'deny' })
      expect(typeof reply.response.response.message).toBe('string')
      expect(log.of('approval-done')[0]).toMatchObject({ allowed: false })
      await child.play(loadSegments('07-plain-lean-default-model.jsonl')[0]!.lines)
      await sending
    })

    it('Stop denies the open request before interrupting', async () => {
      const { child, log, chat, sending } = await askTurn()
      const cancelling = chat.cancel()
      const kinds = child.written.map((m) => (m.type === 'control_request' ? 'interrupt' : m.type))
      expect(kinds.slice(-2)).toEqual(['control_response', 'interrupt'])
      expect(log.of('approval-done')[0]).toMatchObject({ allowed: false })
      await cancelling // the fake CLI never answers the interrupt: the timeout path ends the turn
      await sending
      expect(turnDones(log).map((e) => e.reason)).toEqual(['cancelled'])
    })
  })

  describe('reading the built-in skills', () => {
    const dir = '/Apps/My Helm/Resources/skills'
    const starterSkills = { dir, note: "Tinihero's built-in skills.\n- taste: websites." }
    async function asking(input: Record<string, unknown>, tool = 'Read') {
      const child = new FakeChild()
      const spawner = fakeSpawner([child])
      const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: {} })
      const log = new EventLog()
      const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'ask', starterSkills }, log.emit)
      const sending = chat.send({ text: 'read it' })
      await new Promise((r) => setTimeout(r, 5))
      await child.play([JSON.stringify({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: 't1' } })])
      void sending
      return { log, child, spawner }
    }

    it('are allowed with no card, on Ask for approval, and the note is in the system prompt', async () => {
      const { log, child, spawner } = await asking({ file_path: `${dir}/taste/SKILL.md` })
      expect(log.of('approval-request')).toHaveLength(0)
      const reply = child.written.find((m) => m.type === 'control_response') as { response: Record<string, unknown> }
      expect(reply.response).toMatchObject({ request_id: 'perm-1', response: { behavior: 'allow', updatedInput: { file_path: `${dir}/taste/SKILL.md` } } })
      const args = spawner.calls[0]!.args
      expect(args[args.indexOf('--append-system-prompt') + 1]).toContain('- taste: websites')
      expect(args[args.indexOf('--setting-sources') + 1]).toBe('')
      expect(args).toContain('--disable-slash-commands')
    })

    it('Claude never gets the Pi checking guidance (its notes stay as they were)', async () => {
      const spawner = fakeSpawner([new FakeChild()])
      const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: {} })
      const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'full', starterSkills, instructions: 'My own rules.' }, new EventLog().emit)
      void chat.send({ text: 'hi' })
      await new Promise((r) => setTimeout(r, 5))
      const args = spawner.calls[0]!.args
      const prompt = args[args.indexOf('--append-system-prompt') + 1]!
      expect(prompt).toContain('My own rules.')
      expect(prompt).not.toContain(CHECKS_NOTE_PI)
      expect(prompt).not.toContain('Checking your work')
      expect(prompt).not.toContain('2 or 3 rounds')
    })

    it('a file anywhere else still brings up the card', async () => {
      const { log, child } = await asking({ file_path: '/Users/someone/private.md' })
      expect(log.of('approval-request')).toHaveLength(1)
      expect(child.written.find((m) => m.type === 'control_response')).toBeUndefined()
    })

    it('writing in that folder still brings up the card', async () => {
      const { log } = await asking({ file_path: `${dir}/taste/SKILL.md`, content: 'x' }, 'Write')
      expect(log.of('approval-request')).toHaveLength(1)
    })
  })

  it('answers a permission prompt outside a turn with "deny" instead of hanging', async () => {
    const child = new FakeChild()
    const spawner = fakeSpawner([child])
    const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: {} })
    const log = new EventLog()
    const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'ask' }, log.emit)
    const sending = chat.send({ text: 'edit it' })
    await new Promise((r) => setTimeout(r, 5))
    await child.play(loadSegments('07-plain-lean-default-model.jsonl')[0]!.lines)
    await sending
    await child.play([
      JSON.stringify({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Write', input: {} } })
    ])
    expect(log.of('approval-request')).toHaveLength(0)
    const reply = child.written.find((m) => m.type === 'control_response') as { response: Record<string, unknown> }
    expect(reply.response).toMatchObject({ subtype: 'success', request_id: 'perm-1', response: { behavior: 'deny' } })
  })
})
