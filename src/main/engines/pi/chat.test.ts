/**
 * The whole engine against a fake Pi child that replays the real fixtures.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ChatBusyError, type EngineEvent, type StartChatOptions } from '@shared/engine'
import { STARTER_NOTE } from '@shared/starter-note'
import { FOLDER_PERMISSION_NOTE, LONG_FILE_NOTE_PI } from '@shared/waits'
import { MSG_NO_KEY, MSG_PI_SLOW, MSG_PI_STOPPED, MSG_UNREACHABLE } from './errors'
import { createPiEngine, type PiEngineOptions } from './index'
import { DEFAULT_STATE, fakeSpawner, loadSegments, type FakePiOptions } from './testing/fake-pi'
import { CHECKS_NOTE_PI } from './checks-note'

const TOKEN = 'test-token-not-real-0123456789'
let dir: string
let projectDir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-pi-test-'))
  projectDir = join(dir, 'project')
  mkdirSync(projectDir)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function engine(make: (n: number) => FakePiOptions, extra: Partial<PiEngineOptions> = {}) {
  const spawner = fakeSpawner(make)
  const eng = createPiEngine({
    agentDir: join(dir, 'pi-agent'),
    sessionDir: join(dir, 'pi-sessions'),
    env: { HOME: '/Users/test', USER: 'test', ANTHROPIC_API_KEY: 'nope', CLAUDECODE: '1' },
    gateToken: TOKEN,
    gateUrl: 'http://127.0.0.1:9/v1/',
    spawn: spawner.spawn,
    timings: { requestTimeoutMs: 2000, abortGraceMs: 300, exitGraceMs: 100 },
    ...extra
  })
  return { eng, calls: spawner.calls }
}

function opts(over: Partial<StartChatOptions> = {}): StartChatOptions {
  return { chatId: 'chat-1', projectDir, access: 'full', ...over }
}

function typesOf(events: EngineEvent[]) {
  return events.map((e) => e.type)
}

function turnDones(events: EngineEvent[]) {
  return events.filter((e) => e.type === 'turn-done')
}

describe('Pi engine (fake child, real fixtures)', () => {
  it('tells the AI about the built-in skills, with Pi’s own skills still off', async () => {
    const { eng, calls } = engine(() => ({}))
    await eng.startChat({ ...opts(), starterSkills: { dir: '/app/skills', note: "Tinihero's built-in skills.\n- taste: websites." } }, () => {})
    const args = calls[0]!.args
    expect(args[args.indexOf('--append-system-prompt') + 1]).toContain('- taste: websites.')
    expect(args).toContain('--no-skills')
  })

  it('is told up front about waits and cuts it cannot see: long files in parts, the macOS folder box (Mac only)', async () => {
    const { eng, calls } = engine(() => ({}))
    await eng.startChat({ ...opts(), instructions: 'My own rules.' }, () => {})
    const prompt = calls[0]!.args[calls[0]!.args.indexOf('--append-system-prompt') + 1]!
    expect(prompt).toContain(LONG_FILE_NOTE_PI)
    expect(prompt.includes(FOLDER_PERMISSION_NOTE)).toBe(process.platform === 'darwin')
    expect(FOLDER_PERMISSION_NOTE).toContain('tell the user to click Allow on it, then run the step again')
  })

  it('always adds the checking guidance before the variable skills note, even with personal instructions (Pi only)', async () => {
    const { eng, calls } = engine(() => ({}))
    await eng.startChat({ ...opts(), instructions: 'My own rules.', starterSkills: { dir: '/app/skills', note: "Tinihero's built-in skills.\n- taste: websites." } }, () => {})
    const prompt = calls[0]!.args[calls[0]!.args.indexOf('--append-system-prompt') + 1]!
    expect(prompt).toContain('My own rules.')
    expect(prompt).toContain(CHECKS_NOTE_PI)
    expect(prompt).toContain('- taste: websites')
    expect(prompt.indexOf(CHECKS_NOTE_PI)).toBeLessThan(prompt.indexOf('- taste: websites'))
    expect(CHECKS_NOTE_PI).toContain('once near the end, at desktop and phone width')
    expect(CHECKS_NOTE_PI).toContain('2 or 3 rounds is usually enough; if something is still truly broken, keep going and say why')
    expect(CHECKS_NOTE_PI).toContain('drop it instead of chasing it')
    expect(CHECKS_NOTE_PI).toContain('`--quick --widths 1440,390`')
    expect(CHECKS_NOTE_PI).toContain('full check (all widths) once at the end')
    expect(CHECKS_NOTE_PI).toContain('`timeout` 300 at most')
    expect(CHECKS_NOTE_PI).toContain("Follow a skill's design rules fully; only its checking steps follow this guidance")
    expect(CHECKS_NOTE_PI.length).toBeLessThan(900)
  })

  it('spawns the absolute pi binary with lean flags, clean env and the starter context', async () => {
    writeFileSync(join(projectDir, 'CLAUDE.md'), '@AGENTS.md\n')
    writeFileSync(join(projectDir, 'AGENTS.md'), '# Demo project\nUse pnpm.\n')
    const { eng, calls } = engine(() => ({}))
    const chat = await eng.startChat(opts(), () => {})
    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.command).toBe('/opt/homebrew/bin/pi')
    expect(call.cwd).toBe(projectDir)
    expect(call.args.slice(0, 2)).toEqual(['--mode', 'rpc'])
    for (const flag of ['--no-context-files', '--no-skills', '--no-prompt-templates', '--no-extensions', '--no-themes']) {
      expect(call.args).toContain(flag)
    }
    expect(call.args[call.args.indexOf('--tools') + 1]).toBe('read,bash,edit,write,grep,find,ls,Agent')
    expect(call.args[call.args.indexOf('--thinking') + 1]).toBe('low')
    expect(call.args[call.args.indexOf('--session-dir') + 1]).toBe(join(dir, 'pi-sessions'))
    const sys = call.args[call.args.indexOf('--append-system-prompt') + 1]!
    expect(sys.startsWith(STARTER_NOTE)).toBe(true)
    expect(sys).toContain('Use pnpm.')
    expect(call.args).not.toContain('--session-id')

    expect(call.env).toMatchObject({
      PI_CODING_AGENT_DIR: join(dir, 'pi-agent'),
      DEEPSEEK_GATE_TOKEN: TOKEN,
      HELM_CHAT_ID: 'chat-1',
      PI_OFFLINE: '1',
      HOME: '/Users/test'
    })
    expect(Object.keys(call.env).some((k) => k.startsWith('ANTHROPIC') || k.startsWith('CLAUDE'))).toBe(false)

    // Helm's own config files, no token on disk, URL from options
    const models = readFileSync(join(dir, 'pi-agent', 'models.json'), 'utf8')
    expect(models).toContain('"apiKey": "$DEEPSEEK_GATE_TOKEN"')
    expect(models).toContain('"X-Session-Id": "$HELM_CHAT_ID"')
    expect(models).toContain('"baseUrl": "http://127.0.0.1:9/v1"')
    expect(models).not.toContain(TOKEN)
    const settings = JSON.parse(readFileSync(join(dir, 'pi-agent', 'settings.json'), 'utf8'))
    expect(settings).toMatchObject({ defaultProvider: 'helm-deepseek', defaultModel: 'DeepSeek-V4.1-Flash' })
    expect(chat.sessionId).toBe(DEFAULT_STATE.sessionFile)
    await chat.dispose()
  })

  it('"Ask for approval" keeps every tool and loads Tinihero\'s approval extension (only then)', async () => {
    const { eng, calls } = engine(() => ({}))
    const chat = await eng.startChat(opts({ access: 'ask' }), () => {})
    const args = calls[0]!.args
    expect(args[args.indexOf('--tools') + 1]).toBe('read,bash,edit,write,grep,find,ls,Agent')
    expect(args).toContain('--no-extensions')
    const exts = (a: string[]) => a.flatMap((x, i) => (a[i - 1] === '--extension' ? [x] : []))
    const ext = join(dir, 'pi-agent', 'extensions', 'helm-approval.js')
    // These extensions load for every chat (same-start: DeepSeek only). The approval extension loads only for "Ask for approval".
    const always = ['helm-shell-limit.js', 'helm-reply-limit.js', 'helm-read-context.js', 'helm-same-start.js', 'helm-text-tools.js', 'helm-subagent.js'].map((f) => join(dir, 'pi-agent', 'extensions', f))
    expect(exts(args)).toEqual([...always, ext])
    const source = readFileSync(ext, 'utf8')
    expect(source).toContain('pi.on("tool_call"')
    expect(source).toContain('ctx.ui.confirm(')
    await chat.dispose()
    const full = engine(() => ({}))
    const fullChat = await full.eng.startChat(opts(), () => {})
    expect(exts(full.calls[0]!.args)).toEqual(always)
    expect(readFileSync(always[1]!, 'utf8')).toContain('pi.on("message_end"')
    await fullChat.dispose()
    const other = engine(() => ({}))
    const otherChat = await other.eng.startChat(opts({ model: 'helm-custom/zz-test' }), () => {})
    expect(exts(other.calls[0]!.args)).toEqual(always.filter((f) => !f.endsWith('helm-same-start.js')))
    await otherChat.dispose()
  })

  it('built-in browser: helm-browser on PATH, HELM_BROWSER_* env, browser starter lines', async () => {
    const { eng, calls } = engine(() => ({}))
    const browser = { url: 'http://127.0.0.1:4321', token: 'browser-secret', binDir: '/helm/bin', nodePath: '/helm/node' }
    const chat = await eng.startChat(opts({ browser }), () => {})
    const call = calls[0]!
    expect(call.env.PATH?.startsWith('/helm/bin:/opt/homebrew/bin')).toBe(true)
    expect(call.env).toMatchObject({ HELM_BROWSER_URL: browser.url, HELM_BROWSER_TOKEN: 'browser-secret', HELM_BROWSER_CHAT: 'chat-1', HELM_BROWSER_NODE: '/helm/node' })
    expect(call.args[call.args.indexOf('--append-system-prompt') + 1]).toContain('`helm-browser` in bash drives the browser panel the user sees: `navigate localhost:3000`')
    await chat.dispose()
  })

  it('computer use: one long-lived MCP tool, not a bash + Node start per step; the cage keeps the command', async () => {
    const computer = { url: 'http://127.0.0.1:4322', token: 'computer-secret', binDir: '/helm/bin', nodePath: '/helm/node' }
    const { eng, calls } = engine(() => ({}))
    const chat = await eng.startChat(opts({ computer }), () => {})
    const call = calls[0]!
    expect(call.args[call.args.indexOf('--tools') + 1]).toContain('mcp__*')
    const file = call.env.HELM_MCP_FILE!
    const servers = JSON.parse(readFileSync(file, 'utf8')).servers as Record<string, { command: string; args: string[]; env: Record<string, string>; exposure: string }>
    expect(servers['helm-computer']).toMatchObject({ command: '/helm/node', args: [join('/helm/bin', 'helm-computer-mcp.mjs')], exposure: 'direct' })
    expect(servers['helm-computer']!.env).toMatchObject({ HELM_COMPUTER_CHAT: 'chat-1', HELM_COMPUTER_BRAIN: 'pi', ELECTRON_RUN_AS_NODE: '1' })
    expect(call.env.HELM_OWN_MCP).toBe('1')
    const sys = call.args[call.args.indexOf('--append-system-prompt') + 1]!
    expect(sys).toContain('mcp__helm_computer__computer')
    expect(sys).not.toContain("helm-computer act '")
    await chat.dispose()
    const caged = engine(() => ({}))
    const cagedChat = await caged.eng.startChat(opts({ computer, guard: { url: 'http://127.0.0.1:4323', cage: true } }), () => {})
    expect(caged.calls[0]!.env.HELM_MCP_FILE).toBeUndefined()
    expect(caged.calls[0]!.args[caged.calls[0]!.args.indexOf('--append-system-prompt') + 1]).toContain("helm-computer act '")
    await cagedChat.dispose()
  })

  describe('"Ask for approval" approvals over the extension UI protocol', () => {
    const confirmLine = (id: string, payload: object) =>
      JSON.stringify({ type: 'extension_ui_request', id, method: 'confirm', title: 'Tinihero approval', message: JSON.stringify(payload) })
    const settled = JSON.stringify({ type: 'agent_settled' })

    function askEngine(extraLines: string[] = []) {
      return engine(() => ({
        onCommand: (cmd) => {
          if (cmd.type === 'prompt') {
            return [
              JSON.stringify({ id: cmd.id, type: 'response', command: 'prompt', success: true }),
              ...extraLines,
              confirmLine('ui-1', { helm: 'approval', toolCallId: 'call_1', toolName: 'bash', command: 'rm -rf build' })
            ]
          }
          if (cmd.type === 'extension_ui_response') return [settled]
          return undefined
        }
      }))
    }

    it('confirm -> approval card; Allow answers confirmed:true', async () => {
      const { eng, calls } = askEngine()
      const events: EngineEvent[] = []
      const chat = await eng.startChat(opts({ access: 'ask' }), (e) => events.push(e))
      const turn = chat.send({ text: 'clean up' })
      for (let i = 0; i < 200 && !events.some((e) => e.type === 'approval-request'); i++) await new Promise((r) => setTimeout(r, 5))
      expect(events.find((e) => e.type === 'approval-request')).toEqual({
        type: 'approval-request',
        chatId: 'chat-1',
        requestId: 'ui-1',
        kind: 'bash',
        title: 'Run rm -rf build',
        detail: 'rm -rf build',
        toolId: 'call_1'
      })
      await chat.respond('ui-1', true)
      await turn
      expect(calls[0]!.child.commands.find((c) => c.type === 'extension_ui_response')).toEqual({ type: 'extension_ui_response', id: 'ui-1', confirmed: true })
      expect(events.find((e) => e.type === 'approval-done')).toMatchObject({ requestId: 'ui-1', allowed: true })
      expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'complete' }])
      await chat.dispose()
    })

    it('Deny answers confirmed:false; other dialogs are dismissed at once', async () => {
      const other = JSON.stringify({ type: 'extension_ui_request', id: 'ui-x', method: 'select', title: 'Pick', options: ['a'] })
      const { eng, calls } = askEngine([other])
      const events: EngineEvent[] = []
      const chat = await eng.startChat(opts({ access: 'ask' }), (e) => events.push(e))
      const turn = chat.send({ text: 'clean up' })
      for (let i = 0; i < 200 && !events.some((e) => e.type === 'approval-request'); i++) await new Promise((r) => setTimeout(r, 5))
      await chat.respond('ui-1', false)
      await turn
      const answers = calls[0]!.child.commands.filter((c) => c.type === 'extension_ui_response')
      expect(answers).toEqual([
        { type: 'extension_ui_response', id: 'ui-x', cancelled: true },
        { type: 'extension_ui_response', id: 'ui-1', confirmed: false }
      ])
      expect(events.filter((e) => e.type === 'approval-request')).toHaveLength(1)
      await chat.dispose()
    })

    it('Stop denies the open request', async () => {
      const { eng, calls } = engine(() => ({
        onCommand: (cmd) => {
          if (cmd.type === 'prompt') {
            return [
              JSON.stringify({ id: cmd.id, type: 'response', command: 'prompt', success: true }),
              confirmLine('ui-2', { helm: 'approval', toolName: 'write', path: '/p/a.txt' })
            ]
          }
          if (cmd.type === 'abort') return [JSON.stringify({ id: cmd.id, type: 'response', command: 'abort', success: true }), settled]
          return undefined
        }
      }))
      const events: EngineEvent[] = []
      const chat = await eng.startChat(opts({ access: 'ask' }), (e) => events.push(e))
      const turn = chat.send({ text: 'write' })
      for (let i = 0; i < 200 && !events.some((e) => e.type === 'approval-request'); i++) await new Promise((r) => setTimeout(r, 5))
      expect(events.find((e) => e.type === 'approval-request')).toMatchObject({ kind: 'write', title: 'Create or overwrite a.txt' })
      await chat.cancel()
      await turn
      expect(calls[0]!.child.commands.find((c) => c.type === 'extension_ui_response')).toEqual({ type: 'extension_ui_response', id: 'ui-2', confirmed: false })
      expect(events.find((e) => e.type === 'approval-done')).toMatchObject({ allowed: false })
      expect(turnDones(events).map((e) => (e as { reason: string }).reason)).toEqual(['cancelled'])
      await chat.dispose()
    })
  })

  it('plain, tools and follow-up turns over one long-lived process', async () => {
    const segments = loadSegments('01-rpc-plain-tools-followup.jsonl')
    const { eng, calls } = engine(() => ({ segments }))
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))

    await chat.send({ text: 'hi' })
    expect(events[0]).toMatchObject({ type: 'session', chatId: 'chat-1' })
    expect((events[0] as { sessionId: string }).sessionId).toMatch(/\.jsonl$/)
    expect(events.at(-1)).toEqual({ type: 'turn-done', chatId: 'chat-1', reason: 'complete' })
    expect(typesOf(events)).toContain('text-delta')
    expect(typesOf(events)).toContain('message-done')
    expect(typesOf(events)).toContain('usage')

    events.length = 0
    await chat.send({ text: 'Read index.html, then run ls' })
    expect(typesOf(events).filter((t) => t === 'tool-start')).toHaveLength(2)
    expect(typesOf(events).filter((t) => t === 'tool-end')).toHaveLength(2)
    expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'complete' }])
    expect(events.some((e) => e.type === 'session')).toBe(false) // reported once

    events.length = 0
    await chat.send({ text: 'What was the h1?' })
    expect(turnDones(events)).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ reason: 'complete' })

    expect(calls).toHaveLength(1) // one process for all three turns
    const prompts = calls[0]!.child.commands.filter((c) => c.type === 'prompt')
    expect(prompts.map((p) => p.message)).toEqual(['hi', 'Read index.html, then run ls', 'What was the h1?'])
    await chat.dispose()
  })

  it('a second send while a turn runs throws ChatBusyError', async () => {
    const segments = loadSegments('01-rpc-plain-tools-followup.jsonl')
    const { eng } = engine(() => ({ segments }))
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))
    const first = chat.send({ text: 'hi' })
    await expect(chat.send({ text: 'again' })).rejects.toBeInstanceOf(ChatBusyError)
    await first
    expect(turnDones(events)).toHaveLength(1)
    await chat.dispose()
  })

  it('resume by session file path, thinking, abort (process stays alive), then a recovery turn', async () => {
    const segments = loadSegments('02-rpc-resume-thinking-abort.jsonl')
    const sessionFile = join(dir, 'pi-sessions', 'old.jsonl')
    mkdirSync(join(dir, 'pi-sessions'), { recursive: true })
    writeFileSync(sessionFile, '{}\n')
    const { eng, calls } = engine(() => ({ segments }))
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts({ resumeSessionId: sessionFile }), (e) => events.push(e))
    const args = calls[0]!.args
    expect(args[args.indexOf('--session') + 1]).toBe(sessionFile)
    expect(args).not.toContain('--session-id')

    await chat.send({ text: 'Which file did you read earlier?' })
    const done = events.find((e) => e.type === 'message-done') as { text: string }
    expect(done.text).toBe('I read `index.html` earlier. 17 × 23 = 391.')
    expect(events.some((e) => e.type === 'error')).toBe(false)

    events.length = 0
    const running = chat.send({ text: 'Run a long python sleep' })
    // wait until the bash tool started
    await waitFor(() => events.some((e) => e.type === 'tool-start'))
    await chat.cancel()
    await running
    expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'cancelled' }])
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(events.find((e) => e.type === 'tool-end')).toMatchObject({ ok: false, summary: 'Command aborted' })
    const cmds = calls[0]!.child.commands.map((c) => c.type)
    expect(cmds).toContain('abort')

    events.length = 0
    await chat.send({ text: 'Reply with just OK.' })
    expect(events.find((e) => e.type === 'message-done')).toMatchObject({ text: 'OK' })
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'complete' })
    expect(calls).toHaveLength(1)
    await chat.dispose()
  })

  it('errors: unreachable gate -> one plain error + turn-done error', async () => {
    const segments = loadSegments('03-error-unreachable-port.jsonl')
    const { eng } = engine(() => ({ segments }))
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))
    await chat.send({ text: 'hi' })
    expect(events.filter((e) => e.type === 'error')).toEqual([
      { type: 'error', chatId: 'chat-1', message: MSG_UNREACHABLE }
    ])
    expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'error' }])
    await chat.dispose()
  })

  it('a rejected prompt command ends the turn with an error', async () => {
    const { eng } = engine(() => ({
      onCommand: (cmd) =>
        cmd.type === 'prompt'
          ? [JSON.stringify({ id: cmd.id, type: 'response', command: 'prompt', success: false, error: 'Agent is busy' })]
          : undefined
    }))
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))
    await chat.send({ text: 'hi' })
    expect(events.filter((e) => e.type === 'error')).toHaveLength(1)
    expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'error' }])
    await chat.dispose()
  })

  it('child exits mid-turn -> error + exactly one turn-done; next send restarts on the same session', async () => {
    const segments = loadSegments('01-rpc-plain-tools-followup.jsonl')
    const { eng, calls } = engine((n) =>
      n === 0
        ? {
            onCommand: (cmd, child) => {
              if (cmd.type !== 'prompt') return undefined
              child.emitLines([
                JSON.stringify({ id: cmd.id, type: 'response', command: 'prompt', success: true }),
                '{"type":"agent_start"}',
                '{"type":"tool_execution_start","toolCallId":"t1","toolName":"bash","args":{"command":"ls"}}'
              ])
              setTimeout(() => child.exit(1, null), 20)
              return []
            }
          }
        : { segments: segments.slice(1) }
    )
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))
    await chat.send({ text: 'hi' })
    expect(events.filter((e) => e.type === 'error')).toEqual([
      { type: 'error', chatId: 'chat-1', message: MSG_PI_STOPPED }
    ])
    expect(events.find((e) => e.type === 'tool-end')).toMatchObject({ id: 't1', ok: false })
    expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'error' }])

    events.length = 0
    await chat.send({ text: 'hi' })
    expect(calls).toHaveLength(2)
    const args = calls[1]!.args
    expect(args[args.indexOf('--session') + 1]).toBe(DEFAULT_STATE.sessionFile)
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'complete' })
    await chat.dispose()
  })

  // Windows: a healthy Pi took 10 to 22 s to start on a slow machine and Helm killed it at 15.
  describe('a program that is slow to start', () => {
    const lazy = () => rmSync(projectDir, { recursive: true, force: true })
    const make = () => mkdirSync(projectDir)
    const replies = (cmd: Record<string, unknown>) =>
      cmd.type === 'prompt'
        ? [
            JSON.stringify({ id: cmd.id, type: 'response', command: 'prompt', success: true }),
            '{"type":"agent_start"}',
            '{"type":"agent_end","messages":[]}',
            '{"type":"agent_settled"}'
          ]
        : undefined
    const answerState = (cmd: Record<string, unknown>) => [JSON.stringify({ id: cmd.id, type: 'response', command: 'get_state', success: true, data: DEFAULT_STATE })]
    const slow = (ms: number): FakePiOptions => ({
      onCommand: (cmd, child) => {
        if (cmd.type !== 'get_state') return replies(cmd)
        setTimeout(() => child.emitLines(answerState(cmd)), ms)
        return []
      }
    })
    /** Never says it is ready, and is still closing long after it was told to stop (Windows took up to 10 s). */
    const stuck: FakePiOptions = {
      onCommand: (cmd, child) => {
        child.kill = () => { setTimeout(() => child.exit(1, null), 250); return true }
        return cmd.type === 'get_state' ? [] : undefined
      }
    }

    it('waits for it as long as it lives: the message is answered, by that one program', async () => {
      lazy()
      const { eng, calls } = engine(() => slow(300), { timings: { requestTimeoutMs: 60, abortGraceMs: 300, exitGraceMs: 100 } })
      const events: EngineEvent[] = []
      const chat = await eng.startChat(opts(), (e) => events.push(e))
      make()
      await chat.send({ text: 'hi' })
      expect(events.filter((e) => e.type === 'error')).toEqual([])
      expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'complete' }])
      expect(calls).toHaveLength(1)
      await chat.dispose()
    })

    it('opening the chat does not hang on it, and the message joins the start already running', async () => {
      const { eng, calls } = engine(() => slow(300), { timings: { requestTimeoutMs: 60, abortGraceMs: 300, exitGraceMs: 100 } })
      const events: EngineEvent[] = []
      const t0 = Date.now()
      const chat = await eng.startChat(opts(), (e) => events.push(e))
      expect(Date.now() - t0).toBeLessThan(250)
      await chat.send({ text: 'hi' })
      expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'complete' }])
      expect(calls).toHaveLength(1)
      await chat.dispose()
    })

    it('a plan message while a normal start is still running gets its own program', async () => {
      const { eng, calls } = engine((n) => slow(n === 0 ? 300 : 0), { timings: { requestTimeoutMs: 60, abortGraceMs: 300, exitGraceMs: 100 } })
      const events: EngineEvent[] = []
      const chat = await eng.startChat(opts(), (e) => events.push(e))
      await chat.send({ text: 'hi', plan: true })
      expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'complete' }])
      expect(calls).toHaveLength(2)
      await chat.dispose()
    })

    it('one that never gets ready: a plain error, and the next message goes to a fresh program, not to the one closing', async () => {
      lazy()
      const { eng, calls } = engine((n) => (n === 0 ? stuck : slow(0)), { timings: { requestTimeoutMs: 60, startTimeoutMs: 120, abortGraceMs: 300, exitGraceMs: 100 } })
      const events: EngineEvent[] = []
      const chat = await eng.startChat(opts(), (e) => events.push(e))
      make()
      await chat.send({ text: 'hi' })
      expect(events.filter((e) => e.type === 'error')).toEqual([{ type: 'error', chatId: 'chat-1', message: MSG_PI_SLOW }])
      expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'error' }])
      events.length = 0
      expect(calls[0]!.child.exited).toBe(false)
      await chat.send({ text: 'hi again' })
      expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'complete' }])
      expect(calls).toHaveLength(2)
      await chat.dispose()
    })

    it('Stop ends the wait at once', async () => {
      lazy()
      const { eng } = engine(() => stuck, { timings: { requestTimeoutMs: 60, startTimeoutMs: 60_000, abortGraceMs: 100, exitGraceMs: 100 } })
      const events: EngineEvent[] = []
      const chat = await eng.startChat(opts(), (e) => events.push(e))
      make()
      const running = chat.send({ text: 'hi' })
      await new Promise((r) => setTimeout(r, 30))
      await chat.cancel()
      await running
      expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'cancelled' }])
      await chat.dispose()
    })
  })

  // Asked what it was, the AI said "Helm hides the actual model name".
  it('says what it runs on; once its server names the real model, the AI hears it before the user\'s next message, and new chats from the start', async () => {
    const remembered = new Map<string, string>()
    const served = { get: (m: string) => remembered.get(m), set: (m: string, by: string) => void remembered.set(m, by) }
    const reply = (id: unknown) => [
      JSON.stringify({ id, type: 'response', command: 'prompt', success: true }),
      '{"type":"agent_start"}',
      JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Hi.' }], model: 'DeepSeek-V4.1-Flash', responseModel: 'deepseek-v4.1-flash-0601', stopReason: 'stop' } }),
      JSON.stringify({ type: 'agent_settled' })
    ]
    const { eng, calls } = engine(() => ({ onCommand: (cmd) => (cmd.type === 'prompt' ? reply(cmd.id) : undefined) }), {
      providers: { key: () => undefined, custom: () => null, launcher: () => ({ launcher: { kind: 'node' as const, path: '/fake/pi.js' }, nodePath: '/fake/node' }), served }
    })
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))
    await chat.send({ text: 'hi' })
    expect(events.filter((e) => e.type === 'error')).toEqual([])
    const note = calls[0]!.args[calls[0]!.args.indexOf('--append-system-prompt') + 1]!
    expect(note).toContain('This chat runs on DeepSeek, model `DeepSeek-V4.1-Flash`.')
    expect(note).not.toMatch(/\bhid(e|es|den|ing)\b/i)
    expect(events.find((e) => e.type === 'message-done')).toMatchObject({ servedBy: 'deepseek-v4.1-flash-0601' })
    expect(remembered.get('DeepSeek-V4.1-Flash')).toBe('deepseek-v4.1-flash-0601')
    await chat.send({ text: 'what llm are you' })
    await chat.send({ text: 'and now?' })
    const prompts = calls[0]!.child.commands.filter((c) => c.type === 'prompt').map((c) => c.message)
    expect(prompts[0]).toBe('hi')
    expect(prompts[1]).toBe('(Note from Tinihero: the server reports the model `DeepSeek-V4.1-Flash` as deepseek-v4.1-flash-0601. That is the model answering in this chat.)\n\nwhat llm are you')
    expect(prompts[2]).toBe('and now?')
    await chat.dispose()
    const next = await eng.startChat(opts({ chatId: 'chat-2' }), () => {})
    await next.send({ text: 'hi' })
    expect(calls[1]!.args[calls[1]!.args.indexOf('--append-system-prompt') + 1]).toContain('Its server reports this model as deepseek-v4.1-flash-0601')
    await next.dispose()
  })

  it('cancel kills a Pi that never settles (turn-done cancelled)', async () => {
    const { eng } = engine(() => ({
      onCommand: (cmd) => {
        if (cmd.type === 'prompt') {
          return [
            JSON.stringify({ id: cmd.id, type: 'response', command: 'prompt', success: true }),
            '{"type":"agent_start"}'
          ]
        }
        if (cmd.type === 'abort' || cmd.type === 'abort_retry') return [] // ignore
        return undefined
      }
    }))
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))
    const running = chat.send({ text: 'hi' })
    await waitFor(() => (chat as unknown as { turn?: unknown }).turn !== undefined)
    await new Promise((r) => setTimeout(r, 20))
    await chat.cancel()
    await running
    expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'cancelled' }])
    expect(events.some((e) => e.type === 'error')).toBe(false)
    await chat.dispose()
  })

  it('dispose mid-turn ends the turn as cancelled and stops the child (escalates to signals)', async () => {
    const { eng, calls } = engine(() => ({
      stubborn: true,
      onCommand: (cmd) =>
        cmd.type === 'prompt'
          ? [JSON.stringify({ id: cmd.id, type: 'response', command: 'prompt', success: true }), '{"type":"agent_start"}']
          : undefined
    }))
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))
    const running = chat.send({ text: 'hi' })
    await new Promise((r) => setTimeout(r, 30))
    await chat.dispose()
    await running
    expect(turnDones(events)).toEqual([{ type: 'turn-done', chatId: 'chat-1', reason: 'cancelled' }])
    const child = calls[0]!.child
    expect(child.exited).toBe(true)
    expect(child.signals).toContain('SIGTERM')

    events.length = 0
    await chat.send({ text: 'after dispose' })
    expect(events.map((e) => e.type)).toEqual(['error', 'turn-done'])
  })

  it('dispose when idle closes stdin and the child exits without signals', async () => {
    const { eng, calls } = engine(() => ({}))
    const chat = await eng.startChat(opts(), () => {})
    await chat.dispose()
    expect(calls[0]!.child.exited).toBe(true)
    expect(calls[0]!.child.signals).toEqual([])
  })

  it('no token: error + turn-done, nothing spawned', async () => {
    const { eng, calls } = engine(() => ({}), { gateToken: '', env: { HOME: '/x' } })
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))
    await chat.send({ text: 'hi' })
    expect(calls).toHaveLength(0)
    expect(events).toEqual([
      { type: 'error', chatId: 'chat-1', message: MSG_NO_KEY },
      { type: 'turn-done', chatId: 'chat-1', reason: 'error' }
    ])
    await chat.dispose()
  })

  it('missing binary: fatal error + turn-done', async () => {
    const eng = createPiEngine({
      agentDir: join(dir, 'pi-agent'),
      gateToken: TOKEN,
      piBinary: join(dir, 'no-such-pi'),
      timings: { requestTimeoutMs: 2000, abortGraceMs: 300, exitGraceMs: 100 }
    })
    const events: EngineEvent[] = []
    const chat = await eng.startChat(opts(), (e) => events.push(e))
    await chat.send({ text: 'hi' })
    expect(events).toEqual([
      { type: 'error', chatId: 'chat-1', message: expect.stringContaining('(Pi) is missing'), fatal: true },
      { type: 'turn-done', chatId: 'chat-1', reason: 'error' }
    ])
    await chat.dispose()
  })

  it('image attachments go as base64 images, other files as paths', async () => {
    const png = join(projectDir, 'shot.png')
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const txt = join(projectDir, 'notes.txt')
    writeFileSync(txt, 'x')
    const segments = loadSegments('01-rpc-plain-tools-followup.jsonl').slice(1, 2)
    const { eng, calls } = engine(() => ({ segments }))
    const chat = await eng.startChat(opts(), () => {})
    await chat.send({ text: 'look', attachments: [png, txt] })
    const prompt = calls[0]!.child.commands.find((c) => c.type === 'prompt')!
    expect(prompt.images).toEqual([{ type: 'image', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'), mimeType: 'image/png' }])
    expect(prompt.message).toContain(txt)
    expect(prompt.message).not.toContain(png)
    await chat.dispose()
  })
})

async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('waitFor timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}
