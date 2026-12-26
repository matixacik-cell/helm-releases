/**
 * Plan mode, turn marks and "start from a cut session" on both engines, with fake
 * child processes. The Claude lines follow the real 2.1.319 plan-mode run
 * recorded for this feature (set_permission_mode -> ExitPlanMode arrives as a
 * can_use_tool request carrying the plan).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineEvent, StartChatOptions } from '@shared/engine'
import { PLAN_INSTRUCTION, PLAN_SHOWN_MESSAGE } from '@shared/plan'
import { createClaudeEngine } from './claude/index'
import { EventLog, FakeChild, fakeSpawner as claudeSpawner, type Segment } from './claude/test-helpers'
import { createPiEngine } from './pi/index'
import { DEFAULT_STATE, fakeSpawner as piSpawner, type FakePiOptions } from './pi/testing/fake-pi'

// Only backstops: a busy Mac may answer late, an idle one answers in milliseconds.
vi.setConfig({ testTimeout: 30_000 })
const soon = { timeout: 10_000, interval: 5 }

let dir: string
let projectDir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-feat-b-'))
  projectDir = join(dir, 'project')
  mkdirSync(projectDir)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const j = (o: unknown) => JSON.stringify(o)
const SID = 'b78d6cda-1a07-4a2e-ae12-9bee84cc416f'
const init = (sid = SID, mode = 'plan') => j({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-haiku-5-5', permissionMode: mode })
const result = (sid = SID) =>
  j({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: sid, terminal_reason: 'completed', usage: {}, modelUsage: {} })
const assistantText = (text: string, uuid: string, id = 'msg_2') =>
  j({ type: 'assistant', uuid, session_id: SID, parent_tool_use_id: null, message: { id, role: 'assistant', content: [{ type: 'text', text }] } })
const PLAN_MD = '# Plan: add hello.txt\n\n## Goal\nAdd hello.txt containing hi.\n\n## Files\n- hello.txt (new)\n\n## Steps\n1. Write it.\n\n## Risks\nNone.\n\n## How we\'ll check it\nRead it back.'

function claude(segments: Segment[], extra: Partial<StartChatOptions> = {}) {
  const child = new FakeChild({ segments })
  const next = new FakeChild()
  const spawner = claudeSpawner([child, next])
  const engine = createClaudeEngine({
    spawn: spawner.spawn,
    claudePath: '/fake/claude',
    sourceEnv: { HOME: '/Users/test', USER: 'test' },
    interruptTimeoutMs: 200,
    stopGraceMs: 20,
    exitFlushMs: 20
  })
  const log = new EventLog()
  const start = () => engine.startChat({ chatId: 'c1', projectDir, access: 'full', ...extra }, log.emit)
  return { child, next, spawner, log, start }
}

describe('Claude: plan mode', () => {
  it('omits subagents while planning and resumes with native agents after approval', async () => {
    const { child, next, spawner, log, start } = claude([
      { trigger: 'control_request', lines: [j({ type: 'control_response', response: { subtype: 'success', request_id: 'x', response: { mode: 'plan' } } })] },
      {
        trigger: 'user',
        lines: [
          init(),
          j({ type: 'assistant', uuid: 'u-a1', session_id: SID, parent_tool_use_id: null, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_exit', name: 'ExitPlanMode', input: {} }] } }),
          j({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', tool_use_id: 'toolu_exit', input: { plan: PLAN_MD } } })
        ]
      },
      { trigger: 'control_request', lines: [] }
    ])
    const chat = await start()
    const turn = chat.send({ text: 'Add hello.txt', plan: true })
    await log.waitFor((e) => e.type === 'plan')
    // Helm answered the CLI: deny, with the "wait for the user" message.
    const deny = child.written.find((w) => w.type === 'control_response') as { response: { request_id: string; response: { behavior: string; message: string } } }
    expect(deny.response.request_id).toBe('perm-1')
    expect(deny.response.response).toEqual({ behavior: 'deny', message: PLAN_SHOWN_MESSAGE })
    await child.play([
      j({ type: 'user', uuid: 'u-a2', session_id: SID, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_exit', is_error: true, content: PLAN_SHOWN_MESSAGE }] } }),
      assistantText("I've written the plan and I'm waiting for your answer.", 'u-a3'),
      result()
    ])
    await turn

    // The mode switch went out BEFORE the message, and the message carries the plan instruction.
    const order = child.written.map((w) => (w.type === 'control_request' ? `mode:${(w.request as { mode?: string }).mode}` : w.type))
    expect(order.slice(0, 2)).toEqual(['mode:plan', 'user'])
    const content = ((child.written[1] as { message: { content: string } }).message.content)
    expect(content.startsWith(PLAN_INSTRUCTION)).toBe(true)
    expect(content.endsWith('Add hello.txt')).toBe(true)

    expect(log.of('plan')).toEqual([{ type: 'plan', chatId: 'c1', text: PLAN_MD }])
    expect(log.of('tool-start')).toEqual([]) // no "ExitPlanMode" tool row
    expect(log.of('approval-request')).toEqual([]) // not an approval card either
    expect(log.of('turn-mark')).toEqual([{ type: 'turn-mark', chatId: 'c1', mark: { after: 'u-a3' } }])
    const types = log.events.map((e) => e.type)
    expect(types.indexOf('turn-mark')).toBe(types.indexOf('turn-done') - 1)

    // Approve = a normal message: back to the chat's own mode first.
    log.clear()
    const build = chat.send({ text: 'Build it.' })
    await vi.waitFor(() => expect(next.written).toHaveLength(1), soon)
    await next.play([init(SID, 'bypassPermissions'), assistantText('Built it.', 'u-b9', 'msg_3'), result()])
    await build
    const [planArgs, buildArgs] = spawner.calls.map(({ args }) => args)
    expect(planArgs![planArgs!.indexOf('--tools') + 1]).not.toContain('Agent')
    expect(buildArgs![buildArgs!.indexOf('--tools') + 1]).toContain('Agent')
    expect(buildArgs![buildArgs!.indexOf('--resume') + 1]).toBe(SID)
    const last = next.written.at(-1) as { message: { content: string } }
    expect(last.message.content).toBe('Build it.')
    expect(log.of('plan')).toEqual([])
    expect(log.of('turn-mark')[0]!.mark).toEqual({ after: 'u-b9' })
    await chat.dispose()
  })

  it('a plan turn without ExitPlanMode: its answer becomes the plan (and replaces that text message)', async () => {
    const { log, start } = claude([
      { trigger: 'control_request', lines: [] },
      { trigger: 'user', lines: [init(), assistantText(PLAN_MD, 'u-x'), result()] }
    ])
    const chat = await start()
    await chat.send({ text: 'plan it', plan: true })
    const done = log.of('message-done')[0]!
    expect(log.of('plan')).toEqual([{ type: 'plan', chatId: 'c1', text: PLAN_MD, messageId: done.messageId }])
    await chat.dispose()
  })

  it('plan files go into .git/helm-plans when the folder is a git repo (never ~/.claude/plans)', async () => {
    mkdirSync(join(projectDir, '.git'))
    const { spawner, start } = claude([{ trigger: 'user', lines: [init(SID, 'bypassPermissions'), result()] }])
    const chat = await start()
    await chat.send({ text: 'hi' })
    const a = spawner.calls[0]!.args
    expect(JSON.parse(a[a.indexOf('--settings') + 1]!)).toEqual({ plansDirectory: '.git/helm-plans' })
    expect(a[a.indexOf('--tools') + 1]).toContain('ExitPlanMode')
    expect(a.join(' ')).toContain('--permission-prompt-tool stdio')
    await chat.dispose()
  })
})

describe('Claude: start from a cut session', () => {
  it('--resume <old> --resume-session-at <uuid> --fork-session, then the new session is resumed normally', async () => {
    const NEW = 'dcdae032-4b14-4afa-aab8-a3886529f9b5'
    const { spawner, log, start, child } = claude([{ trigger: 'user', lines: [init(NEW, 'bypassPermissions'), assistantText('APPLE', 'u-n1'), result(NEW)] }], {
      resumeSessionId: SID,
      resumeAt: { after: '356c79d7-a6e9-4d94-9701-c02698f071d1' }
    })
    const chat = await start()
    await chat.send({ text: 'Which words did I ask you to remember?' })
    const a = spawner.calls[0]!.args
    expect(a.slice(a.indexOf('--resume'))).toEqual(['--resume', SID, '--resume-session-at', '356c79d7-a6e9-4d94-9701-c02698f071d1', '--fork-session'])
    expect(log.of('session').map((e) => e.sessionId)).toEqual([NEW])
    // The process dies; the next send resumes the NEW session, no cut any more.
    child.exit(1, null)
    await new Promise((r) => setTimeout(r, 40))
    const next = chat.send({ text: 'again' })
    await vi.waitFor(() => expect(spawner.calls).toHaveLength(2), soon)
    const b = spawner.calls[1]!.args
    expect(b.slice(b.indexOf('--resume'))).toEqual(['--resume', NEW])
    await chat.dispose()
    await next
  })

  it('a cut start that dies before saying anything is tried once more, then the turn goes on', async () => {
    const NEW = 'fork-2'
    const dead = new FakeChild({ segments: [] })
    const good = new FakeChild({ segments: [{ trigger: 'user', lines: [init(NEW, 'bypassPermissions'), assistantText('APPLE', 'u-n1'), result(NEW)] }] })
    const spawner = claudeSpawner([dead, good])
    const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: { HOME: '/Users/test', USER: 'test' }, interruptTimeoutMs: 200, stopGraceMs: 20, exitFlushMs: 20 })
    const log = new EventLog()
    const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'full', resumeSessionId: SID, resumeAt: { after: 'u-1' } }, log.emit)
    const turn = chat.send({ text: 'Which word?' })
    await vi.waitFor(() => expect(dead.written.some((w) => w.type === 'user')).toBe(true), soon)
    dead.exit(1, null)
    await turn
    expect(spawner.calls).toHaveLength(2)
    for (const c of spawner.calls) expect(c.args.join(' ')).toContain(`--resume ${SID} --resume-session-at u-1 --fork-session`)
    expect(good.written.at(-1)).toMatchObject({ type: 'user', message: { content: 'Which word?' } })
    expect(log.of('error')).toEqual([])
    expect(log.of('turn-done')).toEqual([{ type: 'turn-done', chatId: 'c1', reason: 'complete' }])
    await chat.dispose()
  })

  it('a cut that keeps nothing starts a fresh session', async () => {
    const { spawner, start } = claude([{ trigger: 'user', lines: [init('fresh', 'bypassPermissions'), result('fresh')] }], { resumeSessionId: SID, resumeAt: {} })
    const chat = await start()
    await chat.send({ text: 'hi' })
    expect(spawner.calls[0]!.args).not.toContain('--resume')
    await chat.dispose()
  })
})

// ---------------------------------------------------------------- Pi

const TOKEN = 'test-token-not-real-0123456789'
function pi(make: (n: number) => FakePiOptions) {
  const spawner = piSpawner(make)
  const eng = createPiEngine({
    agentDir: join(dir, 'pi-agent'),
    sessionDir: join(dir, 'pi-sessions'),
    env: { HOME: '/Users/test', USER: 'test' },
    gateToken: TOKEN,
    gateUrl: 'http://127.0.0.1:9/v1/',
    spawn: spawner.spawn,
    timings: { requestTimeoutMs: 10_000, abortGraceMs: 300, exitGraceMs: 50 }
  })
  return { eng, calls: spawner.calls }
}

/** A tiny scripted Pi turn: answer `text`, then settle. */
function piTurn(cmd: Record<string, unknown>, text: string): string[] {
  return [
    j({ id: cmd.id, type: 'response', command: 'prompt', success: true }),
    j({ type: 'agent_start' }),
    j({ type: 'message_start', message: { role: 'assistant', content: [] } }),
    j({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } }),
    j({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', usage: { totalTokens: 10 } } }),
    j({ type: 'agent_end' }),
    j({ type: 'agent_settled' })
  ]
}

describe('Pi: plan mode and turn marks', () => {
  it('restarts Pi with read-only tools for a plan turn, sends the plan instruction, emits plan + turn-mark, and back for the next turn', async () => {
    const forkMessages = [{ entryId: 'e-user-1', text: 'x' }]
    const { eng, calls } = pi(() => ({
      onCommand: (cmd) => {
        if (cmd.type === 'prompt') return piTurn(cmd, String(cmd.message).startsWith(PLAN_INSTRUCTION) ? PLAN_MD : 'Built.')
        if (cmd.type === 'get_fork_messages') {
          forkMessages.push({ entryId: `e-user-${forkMessages.length + 1}`, text: 'y' })
          return [j({ id: cmd.id, type: 'response', command: 'get_fork_messages', success: true, data: { messages: forkMessages.slice(0, -1) } })]
        }
        return undefined
      }
    }))
    const events: EngineEvent[] = []
    const chat = await eng.startChat({ chatId: 'chat-1', projectDir, access: 'full' }, (e) => events.push(e))
    expect(calls).toHaveLength(1)
    await chat.send({ text: 'add a header', plan: true })
    expect(calls).toHaveLength(2) // restarted for plan mode
    const planArgs = calls[1]!.args
    expect(planArgs[planArgs.indexOf('--tools') + 1]).toBe('read,grep,find,ls')
    expect(planArgs[planArgs.indexOf('--session') + 1]).toBe(DEFAULT_STATE.sessionFile)
    const prompt = calls[1]!.child.commands.find((c) => c.type === 'prompt')!
    expect(String(prompt.message)).toBe(`${PLAN_INSTRUCTION}\n\nadd a header`)
    const plan = events.find((e) => e.type === 'plan')
    const done = events.find((e) => e.type === 'message-done')
    expect(plan).toEqual({ type: 'plan', chatId: 'chat-1', text: PLAN_MD, messageId: (done as { messageId: string }).messageId })
    expect(events.filter((e) => e.type === 'turn-mark')).toEqual([{ type: 'turn-mark', chatId: 'chat-1', mark: { before: 'e-user-1' } }])
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'complete' })

    events.length = 0
    await chat.send({ text: 'Build it.' })
    expect(calls).toHaveLength(3) // full tools again
    const back = calls[2]!.args
    expect(back[back.indexOf('--tools') + 1]).toBe('read,bash,edit,write,grep,find,ls,Agent')
    expect(events.some((e) => e.type === 'plan')).toBe(false)
    expect(events.find((e) => e.type === 'turn-mark')).toMatchObject({ mark: { before: 'e-user-2' } })
    await chat.dispose()
  })
})

describe('Pi: start from a cut session', () => {
  it('--fork <old file>, then the fork command cuts before that user message', async () => {
    const old = join(dir, 'old-session.jsonl')
    writeFileSync(old, '{"type":"session"}\n')
    let state = 0
    const { eng, calls } = pi(() => ({
      onCommand: (cmd) => {
        if (cmd.type === 'get_state') {
          state++
          const file = state === 1 ? '/tmp/copied.jsonl' : '/tmp/cut.jsonl'
          return [j({ id: cmd.id, type: 'response', command: 'get_state', success: true, data: { ...DEFAULT_STATE, sessionFile: file } })]
        }
        if (cmd.type === 'fork') return [j({ id: cmd.id, type: 'response', command: 'fork', success: true, data: { text: 'edited', cancelled: false } })]
        if (cmd.type === 'prompt') return piTurn(cmd, 'APPLE')
        return undefined
      }
    }))
    const events: EngineEvent[] = []
    const chat = await eng.startChat({ chatId: 'chat-1', projectDir, access: 'full', resumeSessionId: old, resumeAt: { before: 'e-user-2' } }, (e) => events.push(e))
    const args = calls[0]!.args
    expect(args[args.indexOf('--fork') + 1]).toBe(old)
    expect(args).not.toContain('--session')
    const cmds = calls[0]!.child.commands.map((c) => c.type)
    expect(cmds.slice(0, 3)).toEqual(['get_state', 'fork', 'get_state'])
    expect(calls[0]!.child.commands[1]).toMatchObject({ type: 'fork', entryId: 'e-user-2' })
    await chat.send({ text: 'Which word?' })
    expect(events.find((e) => e.type === 'session')).toEqual({ type: 'session', chatId: 'chat-1', sessionId: '/tmp/cut.jsonl' })
    await chat.dispose()
  })

  it('a cut that keeps everything is a plain copy (--fork, no fork command)', async () => {
    const old = join(dir, 'old-session.jsonl')
    writeFileSync(old, '{"type":"session"}\n')
    const { eng, calls } = pi(() => ({}))
    const chat = await eng.startChat({ chatId: 'chat-1', projectDir, access: 'full', resumeSessionId: old, resumeAt: {} }, () => {})
    expect(calls[0]!.args[calls[0]!.args.indexOf('--fork') + 1]).toBe(old)
    expect(calls[0]!.child.commands.map((c) => c.type)).toEqual(['get_state'])
    await chat.dispose()
  })
})
