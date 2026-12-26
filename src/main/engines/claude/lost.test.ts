/**
 * The saved conversation is gone: `--resume` answered "No conversation found with
 * session ID" and the chat was a dead end. The same turn now goes on in a new conversation that hears the visible chat.
 * The failing line is what the real 2.1.357 prints. Fake children, no real `claude`.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { StartChatOptions } from '@shared/engine'
import { createClaudeEngine } from './index'
import { EventLog, FakeChild, fakeSpawner, loadSegments } from './test-helpers'

const DEAD = '6c182f76-0000-4000-8000-000000000000'
const CONTEXT = '- User: My cat is called Biscuit\n- Claude: Noted.'
const GONE = JSON.stringify({
  type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: DEAD, usage: {}, modelUsage: {},
  errors: [`No conversation found with session ID: ${DEAD}`], startup_failure_reason: 'resume_target_not_found'
})
let projectDir: string
beforeEach(() => { projectDir = mkdtempSync(join(tmpdir(), 'helm-claude-lost-')) })
afterEach(() => rmSync(projectDir, { recursive: true, force: true }))

const answers = () => new FakeChild({ segments: loadSegments('07-plain-lean-default-model.jsonl') })
/** A Claude that cannot find the conversation: it says so when it gets the message, and quits. */
function lost(o: { stderrOnly?: boolean } = {}) {
  const child = new FakeChild()
  const write = child.stdin.write.bind(child.stdin)
  child.stdin.write = ((chunk: string, ...rest: []) => {
    const ok = write(chunk, ...rest)
    child.stderr.write(`No conversation found with session ID: ${DEAD}\n`)
    void (o.stderrOnly ? Promise.resolve() : child.play([GONE])).then(() => child.exit(1, null))
    return ok
  }) as typeof child.stdin.write
  return child
}

async function setup(children: FakeChild[], extra: Partial<StartChatOptions> = {}) {
  const spawner = fakeSpawner(children)
  const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: {}, stopGraceMs: 20, exitFlushMs: 20, interruptTimeoutMs: 50 })
  const log = new EventLog()
  const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'full', resumeSessionId: DEAD, ...extra }, log.emit)
  return { chat, log, calls: spawner.calls }
}
const said = (child: FakeChild) => child.written.filter((m) => m.type === 'user').map((m) => (m.message as { content: string }).content)

describe('Claude: the saved conversation is gone', () => {
  it.each([{ stderrOnly: false }, { stderrOnly: true }])('the same turn goes on in a new one that hears the visible chat (%o)', async (how) => {
    const fresh = answers()
    const { chat, log, calls } = await setup([lost(how), fresh])
    await chat.send({ text: 'What is my cat called?', subscriptionContext: CONTEXT })
    expect(calls[0]!.args).toContain(DEAD)
    expect(calls[1]!.args).not.toContain('--resume')
    expect(said(fresh)).toHaveLength(1)
    expect(said(fresh)[0]).toContain(CONTEXT)
    expect(said(fresh)[0]!.endsWith('What is my cat called?')).toBe(true)
    expect(log.of('error')).toEqual([])
    expect(log.of('message-done')).not.toEqual([])
    expect(log.of('turn-done').map((e) => e.reason)).toEqual(['complete'])
    // The dead id is never reported, so nobody stores it again.
    const sessions = log.of('session')
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({ replacesContext: true, reloaded: true })
    expect(sessions[0]!.sessionId).not.toBe(DEAD)
    expect(chat.sessionId).toBe(sessions[0]!.sessionId)
  })

  it('the next start resumes the new conversation and does not tell the chat again', async () => {
    const fresh = answers()
    const next = answers()
    const { chat, calls } = await setup([lost(), fresh, next])
    await chat.send({ text: 'one', subscriptionContext: CONTEXT })
    const id = chat.sessionId!
    fresh.exit(0, null)
    await new Promise((r) => setTimeout(r, 40))
    await chat.send({ text: 'two', subscriptionContext: CONTEXT })
    expect(calls[2]!.args[calls[2]!.args.indexOf('--resume') + 1]).toBe(id)
    expect(said(next)).toEqual(['two'])
  })

  it('Claude says so before the message is there: the message starts the new one', async () => {
    const child = new FakeChild()
    const fresh = answers()
    const { chat, log, calls } = await setup([child, fresh])
    chat.warm!()
    while (!calls.length) await new Promise((r) => setTimeout(r, 2))
    await new Promise((r) => setTimeout(r, 10)) // started and listened to
    await child.play([GONE])
    child.exit(1, null)
    await new Promise((r) => setTimeout(r, 40))
    await chat.send({ text: 'What is my cat called?', subscriptionContext: CONTEXT })
    expect(said(child)).toEqual([])
    expect(calls[1]!.args).not.toContain('--resume')
    expect(said(fresh)[0]).toContain(CONTEXT)
    expect(log.of('error')).toEqual([])
    expect(log.of('session')[0]).toMatchObject({ replacesContext: true, reloaded: true })
  })

  it('Stop while the new one starts ends the turn as stopped', async () => {
    const { chat, log } = await setup([lost(), new FakeChild()])
    const turn = chat.send({ text: 'hi', subscriptionContext: CONTEXT })
    await new Promise((r) => setTimeout(r, 5))
    await chat.cancel()
    await turn
    expect(log.of('turn-done').map((e) => e.reason)).toEqual(['cancelled'])
    expect(log.of('error')).toEqual([])
  })

  it('nothing to tell: it still answers, and says it starts fresh', async () => {
    const fresh = answers()
    const { chat, log } = await setup([lost(), fresh])
    await chat.send({ text: 'hi' })
    expect(said(fresh)).toEqual(['hi'])
    expect(log.of('session')[0]).toMatchObject({ reloaded: false })
    expect(log.of('error')).toEqual([])
  })

  it('a dot keeps its memory and a chat its notes', async () => {
    const fresh = answers()
    const { chat } = await setup([lost(), fresh], { memory: { url: 'http://127.0.0.1:1', headers: {}, runDir: projectDir, begin: async () => 'NOTES: likes tea' } })
    await chat.send({ text: 'hi', subscriptionContext: CONTEXT })
    expect(said(fresh)[0]!.startsWith('NOTES: likes tea')).toBe(true)
  })

  it('a cut (edit and resend) of a lost conversation starts new too', async () => {
    const { chat, log, calls } = await setup([lost(), answers()], { resumeAt: { after: 'some-uuid' } })
    await chat.send({ text: 'hi', subscriptionContext: CONTEXT })
    expect(calls[1]!.args.join(' ')).not.toMatch(/--resume|--fork-session/)
    expect(log.of('error')).toEqual([])
  })

  it('a message steered in meanwhile goes along', async () => {
    const child = new FakeChild()
    const fresh = answers()
    const { chat } = await setup([child, fresh])
    const turn = chat.send({ text: 'one', subscriptionContext: CONTEXT })
    while (!said(child).length) await new Promise((r) => setTimeout(r, 2))
    expect(await chat.steer!({ text: 'and two' }, 's1')).toBe(true)
    await child.play([GONE])
    child.exit(1, null)
    await fresh.drained()
    while (said(fresh).length < 2) await new Promise((r) => setTimeout(r, 2))
    expect(said(fresh)[1]).toBe('and two')
    await chat.dispose()
    await turn
  })

  it('Compress says so plainly, and the next message reloads the chat', async () => {
    const fresh = answers()
    const { chat, log } = await setup([lost(), fresh])
    await chat.compact()
    expect(log.of('error').map((e) => e.message)).toEqual([expect.stringMatching(/^Nothing to compress/)])
    await chat.send({ text: 'hi', subscriptionContext: CONTEXT })
    expect(said(fresh)[0]).toContain(CONTEXT)
    expect(log.of('turn-done').map((e) => e.reason)).toEqual(['complete', 'complete'])
  })

  it('any other error still shows, with no second try', async () => {
    const child = new FakeChild({ segments: [{ trigger: 'user', lines: [JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: DEAD, errors: ['API Error: 500'] })] }] })
    const { chat, log, calls } = await setup([child])
    await chat.send({ text: 'hi', subscriptionContext: CONTEXT })
    expect(calls).toHaveLength(1)
    expect(log.of('error').map((e) => e.message)).toEqual(['API Error: 500'])
    await chat.dispose()
  })
})
