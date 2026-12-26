/**
 * Model + effort flags, Helm's instructions, and /compact on both engines
 * (fake child processes; shapes from the real CLIs, verified).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ChatBusyError, type StartChatOptions } from '@shared/engine'
import { ChatManager } from '../chat-manager'
import { createClaudeEngine } from './claude'
import { EventLog, FakeChild, fakeSpawner } from './claude/test-helpers'
import { createPiEngine } from './pi'
import { DEFAULT_STATE, fakeSpawner as fakePiSpawner, type FakePiOptions } from './pi/testing/fake-pi'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-ce-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const j = (o: unknown) => JSON.stringify(o)
const init = (sid: string) => j({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-haiku-5-5' })
const result = (sid: string) => j({ type: 'result', subtype: 'success', is_error: false, session_id: sid, usage: {}, modelUsage: {} })
// The real stream of "/compact" on 2.1.319 (trimmed): status, compact_boundary, two synthetic user lines, result.
const COMPACT_LINES = [
  init('S1'),
  j({ type: 'system', subtype: 'status', status: 'compacting', session_id: 'S1' }),
  j({ type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: 'S1' }),
  j({ type: 'system', subtype: 'compact_boundary', session_id: 'S1', compact_metadata: { trigger: 'manual', pre_tokens: 4037, post_tokens: 729 } }),
  j({ type: 'user', message: { role: 'user', content: 'This session is being continued from a previous conversation...' }, session_id: 'S1' }),
  j({ type: 'user', message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' }, session_id: 'S1' }),
  result('S1')
]
const REPLY_LINES = [
  init('S1'),
  j({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'kiwi' }] }, session_id: 'S1' }),
  result('S1')
]

function claude(children: FakeChild[], env: Record<string, string> = {}) {
  const spawner = fakeSpawner(children)
  const engine = createClaudeEngine({
    spawn: spawner.spawn,
    claudePath: '/fake/claude',
    sourceEnv: { HOME: '/Users/test', USER: 'test', ...env },
    interruptTimeoutMs: 200,
    stopGraceMs: 20,
    exitFlushMs: 20
  })
  const log = new EventLog()
  const start = (opts: Partial<StartChatOptions> = {}) => engine.startChat({ chatId: 'c1', projectDir: dir, access: 'full', ...opts }, log.emit)
  return { spawner, log, start }
}
const arg = (args: string[], flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)

describe('Claude: model, effort, instructions', () => {
  it('passes --model and --effort; the user\'s instructions replace the default; AGENTS.md is the fallback project file', async () => {
    writeFileSync(join(dir, 'AGENTS.md'), '# Agents\nUse pnpm.')
    const { spawner, start } = claude([new FakeChild({ segments: [{ trigger: 'user', lines: REPLY_LINES }] })])
    const chat = await start({ model: 'sonnet', effort: 'xhigh', instructions: 'You are Tinihero. Be brief.' })
    await chat.send({ text: 'hi' })
    const a = spawner.calls[0]!.args
    expect(arg(a, '--model')).toBe('sonnet')
    expect(arg(a, '--effort')).toBe('xhigh')
    const prompt = arg(a, '--append-system-prompt')!
    expect(prompt.startsWith('You are Tinihero. Be brief.')).toBe(true)
    expect(prompt).toContain('Use pnpm.')
    await chat.dispose()
  })

  it('HELM_CLAUDE_MODEL (tests) forces the model whatever the chat picked', async () => {
    const { spawner, start } = claude([new FakeChild({ segments: [{ trigger: 'user', lines: REPLY_LINES }] })], { HELM_CLAUDE_MODEL: 'haiku' })
    const chat = await start({ model: 'opus', effort: 'low' })
    await chat.send({ text: 'hi' })
    expect(arg(spawner.calls[0]!.args, '--model')).toBe('haiku')
    expect(arg(spawner.calls[0]!.args, '--effort')).toBe('low')
    await chat.dispose()
  })
})

describe('Claude: /compact', () => {
  it('no conversation yet: says so, no process started', async () => {
    const { spawner, log, start } = claude([])
    const chat = await start()
    await chat.compact()
    expect(spawner.calls).toHaveLength(0)
    expect(log.of('error')[0]?.message).toMatch(/Nothing to compress yet/)
    expect(log.of('turn-done')).toEqual([{ type: 'turn-done', chatId: 'c1', reason: 'complete' }])
  })

  it('runs ONE process with slash commands on (resume + "/compact"), then the next message is lean again on the same session', async () => {
    const compactChild = new FakeChild({ segments: [{ trigger: 'user', lines: COMPACT_LINES }] })
    const leanChild = new FakeChild({ segments: [{ trigger: 'user', lines: REPLY_LINES }] })
    const { spawner, log, start } = claude([compactChild, leanChild])
    const chat = await start({ resumeSessionId: 'S1', model: 'haiku', effort: 'low' })
    await chat.compact()

    const c = spawner.calls[0]!.args
    expect(c).not.toContain('--disable-slash-commands')
    expect(arg(c, '--resume')).toBe('S1')
    expect(arg(c, '--effort')).toBe('low')
    expect(compactChild.written).toEqual([{ type: 'user', message: { role: 'user', content: '/compact' } }])
    expect(log.of('compacted')).toEqual([{ type: 'compacted', chatId: 'c1', tokensBefore: 4037, tokensAfter: 729 }])
    expect(log.of('usage').at(-1)).toMatchObject({ usedTokens: 729 })
    expect(log.of('text-delta')).toEqual([]) // the synthetic user lines never show as chat text
    expect(log.of('turn-done')).toEqual([{ type: 'turn-done', chatId: 'c1', reason: 'complete' }])
    await new Promise((r) => setTimeout(r, 30))
    expect(compactChild.stdinClosed).toBe(true) // let go right away

    await chat.send({ text: 'which word?' })
    const lean = spawner.calls[1]!.args
    expect(lean).toContain('--disable-slash-commands')
    expect(arg(lean, '--resume')).toBe('S1')
    expect(log.of('message-done').at(-1)?.text).toBe('kiwi')
    await chat.dispose()
  })

  it('compression enables slash commands, omits native agents and keeps the guard and other chat settings', async () => {
    const leanChild = new FakeChild({ segments: [{ trigger: 'user', lines: REPLY_LINES }] })
    const compactChild = new FakeChild({ segments: [{ trigger: 'user', lines: COMPACT_LINES }] })
    const { spawner, start } = claude([leanChild, compactChild])
    const chat = await start({ resumeSessionId: 'S1', model: 'haiku', effort: 'low', guard: { url: 'http://127.0.0.1:1/guard' }, locks: { url: 'http://127.0.0.1:1/locks' } })
    await chat.send({ text: 'hello' })
    await chat.compact()
    const [lean, compress] = spawner.calls.map((c) => c.args) as [string[], string[]]
    const expected = lean.filter((a) => a !== '--disable-slash-commands')
    const tools = expected.indexOf('--tools') + 1
    const prompt = expected.indexOf('--append-system-prompt') + 1
    expect(expected[tools]!.split(',')).toEqual(expect.arrayContaining(['Agent', 'Task']))
    expected[tools] = expected[tools]!.split(',').filter((name) => name !== 'Agent' && name !== 'Task').join(',')
    expected[prompt] = expected[prompt]!.split('\n').filter((line) => !line.startsWith('- Subagents (Agent)')).join('\n')
    expect(compress).toEqual(expected)
    const settings = JSON.parse(arg(compress, '--settings')!) as { hooks: { PreToolUse: { hooks: { url: string }[] }[] }; plansDirectory?: string }
    expect(settings.hooks.PreToolUse.flatMap((h) => h.hooks.map((x) => x.url)).join(' ')).toMatch(/guard.*locks|locks.*guard/)
    await chat.dispose()
  })

  describe('never silence', () => {
    const run = async (lines: string[]) => {
      const { log, start } = claude([new FakeChild({ segments: [{ trigger: 'user', lines }] })])
      const chat = await start({ resumeSessionId: 'S1' })
      await chat.compact()
      await chat.dispose()
      return log
    }
    const said = (text: string) => j({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text }] }, session_id: 'S1' })
    it('the CLI says compaction failed: a plain error, never an AI answer', async () => {
      const log = await run([init('S1'), j({ type: 'system', subtype: 'status', status: 'compacting', session_id: 'S1' }), said('Error during compaction: summarization produced empty response'), j({ type: 'result', subtype: 'success', is_error: false, session_id: 'S1', result: 'Error during compaction: summarization produced empty response', usage: {} })])
      expect(log.of('error')[0]?.message).toBe('Could not compress this chat: summarization produced empty response. Nothing was changed.')
      expect(log.of('message-done')).toEqual([])
      expect(log.of('text-delta')).toEqual([])
      expect(log.of('turn-done')).toEqual([{ type: 'turn-done', chatId: 'c1', reason: 'error' }])
    })
    it('it finishes without a word and without compressing', async () => {
      const log = await run([init('S1'), result('S1')])
      expect(log.of('error')[0]?.message).toBe('Could not compress this chat: Claude finished without doing it. Nothing was changed.')
    })
    it('too small to compress', async () => {
      const log = await run([init('S1'), said('Not enough messages to compact.'), result('S1')])
      expect(log.of('error')[0]?.message).toBe('Nothing to compress yet: the conversation is still small.')
    })
    it('an API error is one message, not two', async () => {
      const log = await run([init('S1'), j({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 'S1', result: 'API Error: Connection error.', usage: {} })])
      expect(log.of('error').map((e) => e.message)).toEqual(['Could not compress this chat: API Error: Connection error. Nothing was changed.'])
    })
  })

  it('a second compact while one runs is refused', async () => {
    const { start } = claude([new FakeChild({ segments: [{ trigger: 'user', lines: COMPACT_LINES }] })])
    const chat = await start({ resumeSessionId: 'S1' })
    const first = chat.compact()
    await expect(chat.compact()).rejects.toBeInstanceOf(ChatBusyError)
    await first
    await chat.dispose()
  })
})

const TOKEN = 'test-token-not-real-0123456789'
function pi(make: (n: number) => FakePiOptions, env: Record<string, string> = {}, timings: { compactTimeoutMs?: number; abortGraceMs?: number } = {}) {
  const spawner = fakePiSpawner(make)
  const project = join(dir, 'project')
  mkdirSync(project, { recursive: true })
  const eng = createPiEngine({
    agentDir: join(dir, 'pi-agent'),
    sessionDir: join(dir, 'pi-sessions'),
    env: { HOME: '/Users/test', USER: 'test', ...env },
    gateToken: TOKEN,
    gateUrl: 'http://127.0.0.1:9/v1',
    spawn: spawner.spawn,
    timings: { requestTimeoutMs: 2000, abortGraceMs: 300, exitGraceMs: 100, ...timings }
  })
  const log = new EventLog()
  const start = (o: Partial<StartChatOptions> = {}) => eng.startChat({ chatId: 'p1', projectDir: project, access: 'full', ...o }, log.emit)
  return { calls: spawner.calls, log, start }
}

describe('DeepSeek (Pi): thinking level, instructions, /compact', () => {
  it('effort becomes --thinking; the default model is never passed; another one is', async () => {
    const a = pi(() => ({}))
    const chat = await a.start({ effort: 'high', model: 'DeepSeek-V4.1-Flash', instructions: 'Mine.' })
    const args = a.calls[0]!.args
    expect(arg(args, '--thinking')).toBe('high')
    expect(args).not.toContain('--model')
    expect(arg(args, '--append-system-prompt')!.startsWith('Mine.')).toBe(true)
    await chat.dispose()
    const b = pi(() => ({}))
    const chat2 = await b.start({ effort: 'turbo' }) // not a level: falls back
    expect(arg(b.calls[0]!.args, '--thinking')).toBe('low')
    await chat2.dispose()
  })

  it('if Pi reports another thinking level than the chosen effort (a resumed session), Tinihero sets it live', async () => {
    const { calls, start } = pi(() => ({ state: { ...DEFAULT_STATE, thinkingLevel: 'low' } }))
    const chat = await start({ effort: 'high', resumeSessionId: '/tmp/helm-fake-pi/fake-session.jsonl' })
    const cmds = calls[0]!.child.commands
    expect(cmds.map((c) => c.type)).toEqual(['get_state', 'set_thinking_level'])
    expect(cmds[1]).toMatchObject({ level: 'high' })
    expect((chat as unknown as { thinkingLevel: string }).thinkingLevel).toBe('high')
    await chat.dispose()
    const same = pi(() => ({ state: { ...DEFAULT_STATE, thinkingLevel: 'high' } }))
    const chat2 = await same.start({ effort: 'high' })
    expect(same.calls[0]!.child.commands.map((c) => c.type)).toEqual(['get_state'])
    await chat2.dispose()
  })

  it('HELM_PI_KEEP_RECENT_TOKENS sets compaction.keepRecentTokens in Tinihero’s own settings.json', async () => {
    const { start } = pi(() => ({}), { HELM_PI_KEEP_RECENT_TOKENS: '200' })
    const chat = await start()
    const settings = JSON.parse(readFileSync(join(dir, 'pi-agent', 'settings.json'), 'utf8'))
    expect(settings.compaction).toEqual({ keepRecentTokens: 200 })
    await chat.dispose()
  })

  it('compact = Pi RPC "compact": compacted + usage + turn-done', async () => {
    const sessionFile = join(dir, 'session.jsonl')
    writeFileSync(sessionFile, '{}\n')
    const { calls, log, start } = pi(() => ({
      state: { ...DEFAULT_STATE, sessionFile },
      onCommand: (cmd) =>
        cmd.type === 'compact'
          ? [j({ type: 'compaction_start', reason: 'manual' }), j({ id: cmd.id, type: 'response', command: 'compact', success: true, data: { summary: 's', tokensBefore: 30_000, estimatedTokensAfter: 4_000 } })]
          : undefined
    }))
    const chat = await start()
    await chat.compact()
    expect(calls[0]!.child.commands.map((c) => c.type)).toEqual(['get_state', 'compact'])
    expect(log.of('compacted')).toEqual([{ type: 'compacted', chatId: 'p1', tokensBefore: 30_000, tokensAfter: 4_000 }])
    expect(log.of('usage').at(-1)).toMatchObject({ usedTokens: 4_000 })
    expect(log.of('turn-done')).toEqual([{ type: 'turn-done', chatId: 'p1', reason: 'complete' }])
    await chat.dispose()
  })

  it('"Nothing to compact" from Pi becomes a plain line, not an error turn', async () => {
    const sessionFile = join(dir, 'session.jsonl')
    writeFileSync(sessionFile, '{}\n')
    const { log, start } = pi(() => ({
      state: { ...DEFAULT_STATE, sessionFile },
      onCommand: (cmd) => (cmd.type === 'compact' ? [j({ id: cmd.id, type: 'response', command: 'compact', success: false, error: 'Nothing to compact (session too small)' })] : undefined)
    }))
    const chat = await start()
    await chat.compact()
    expect(log.of('error')[0]?.message).toBe('Nothing to compress yet: the conversation is still small.')
    expect(log.of('turn-done')[0]?.reason).toBe('complete')
    await chat.dispose()
  })

  describe('a compress that goes wrong leaves the chat usable', () => {
    const session = () => {
      const sessionFile = join(dir, 'session.jsonl')
      writeFileSync(sessionFile, '{}\n')
      return sessionFile
    }
    const answer = (cmd: Record<string, unknown>, error: string) => [j({ id: cmd.id, type: 'response', command: 'compact', success: false, error })]

    it('the summary hangs past the limit: Pi is told to stop (it refuses every message until it ends), one plain line', async () => {
      const sessionFile = session()
      const { calls, log, start } = pi(
        () => ({
          state: { ...DEFAULT_STATE, sessionFile },
          onCommand: (cmd) => (cmd.type === 'compact' ? [] : cmd.type === 'abort' ? [j({ id: cmd.id, type: 'response', command: 'abort', success: true })] : undefined)
        }),
        {},
        { compactTimeoutMs: 30 }
      )
      const chat = await start()
      await chat.compact()
      const child = calls[0]!.child
      expect(child.commands.map((c) => c.type)).toEqual(['get_state', 'compact', 'abort'])
      expect(log.of('error').map((e) => e.message)).toEqual(['Could not compress this chat: DeepSeek took too long. Nothing was changed.'])
      expect(log.of('turn-done')).toEqual([{ type: 'turn-done', chatId: 'p1', reason: 'error' }])
      expect(child.killed).toBe(false)
      await chat.dispose()
    })

    it('Pi does not even answer the stop: it is killed, so the next message gets a fresh one', async () => {
      const sessionFile = session()
      const { calls, log, start } = pi(() => ({ state: { ...DEFAULT_STATE, sessionFile }, onCommand: (cmd) => (cmd.type === 'compact' || cmd.type === 'abort' ? [] : undefined) }), {}, { compactTimeoutMs: 30, abortGraceMs: 30 })
      const chat = await start()
      await chat.compact()
      expect(calls[0]!.child.killed).toBe(true)
      expect(log.of('error').map((e) => e.message)).toEqual(['Could not compress this chat: DeepSeek took too long. Nothing was changed.'])
      expect(log.of('turn-done')).toEqual([{ type: 'turn-done', chatId: 'p1', reason: 'error' }])
      await chat.dispose()
    })

    it('compressed twice in a row: a plain line, not an error turn', async () => {
      const sessionFile = session()
      const { log, start } = pi(() => ({ state: { ...DEFAULT_STATE, sessionFile }, onCommand: (cmd) => (cmd.type === 'compact' ? answer(cmd, 'Already compacted') : undefined) }))
      const chat = await start()
      await chat.compact()
      expect(log.of('error')[0]?.message).toBe('Already compressed: nothing new to shrink yet.')
      expect(log.of('turn-done')[0]?.reason).toBe('complete')
      await chat.dispose()
    })

    it('the model server fails: says so plainly, and that nothing changed', async () => {
      const sessionFile = session()
      const { log, start } = pi(() => ({ state: { ...DEFAULT_STATE, sessionFile }, onCommand: (cmd) => (cmd.type === 'compact' ? answer(cmd, 'Summarization failed: 500: {"message":"boom"}') : undefined) }))
      const chat = await start()
      await chat.compact()
      expect(log.of('error')[0]?.message).toBe("Could not compress this chat: DeepSeek's server had a problem (error 500). Try again in a moment. Nothing was changed.")
      expect(log.of('turn-done')[0]?.reason).toBe('error')
      await chat.dispose()
    })
  })

  it('no session file yet: nothing sent to Pi', async () => {
    const { calls, log, start } = pi(() => ({ state: { ...DEFAULT_STATE, sessionFile: join(dir, 'missing.jsonl') } }))
    const chat = await start()
    await chat.compact()
    expect(calls[0]!.child.commands.map((c) => c.type)).toEqual(['get_state'])
    expect(log.of('error')[0]?.message).toMatch(/Nothing to compress yet/)
    await chat.dispose()
  })
})

describe('ChatManager: model, effort, instructions, compact', () => {
  it('passes effort + the instructions file text to the engine and routes compact', async () => {
    const seen: StartChatOptions[] = []
    let compacted = 0
    const engine = {
      brain: 'claude' as const,
      health: async () => ({ ok: true, checkedAt: 0 }),
      startChat: async (o: StartChatOptions) => {
        seen.push(o)
        return {
          chatId: o.chatId,
          sessionId: undefined,
          send: async () => undefined,
          compact: async () => {
            compacted++
          },
          respond: async () => undefined,
          cancel: async () => undefined,
          dispose: async () => undefined
        }
      }
    }
    const mgr = new ChatManager(() => engine, () => undefined, { instructions: () => 'MY RULES' })
    await mgr.start({ chatId: 'x', brain: 'claude', projectDir: dir, access: 'full', model: 'haiku', effort: 'max' })
    expect(seen[0]).toMatchObject({ model: 'haiku', effort: 'max', instructions: 'MY RULES' })
    await mgr.compact('x')
    expect(compacted).toBe(1)
  })
})
