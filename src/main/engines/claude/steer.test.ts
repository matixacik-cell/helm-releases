/**
 * Steering a running Claude turn and sending images. The CLI behaviour these
 * tests replay was verified live on claude 2.1.319 (haiku):
 * - an image content block is seen by the model ("What color?" -> "Red.");
 * - a user line written mid-turn is read at the next API call: ONE result;
 * - a user line written after the last call started runs as a second turn
 *   (its own system/init + result);
 * - after an interrupt, an unread queued line still runs as a new turn.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createClaudeEngine } from './index'
import { userContent } from './chat'
import { EventLog, FakeChild, fakeSpawner } from './test-helpers'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-claude-steer-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const L = {
  init: JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1', model: 'claude-haiku-5-5' }),
  callStart: (id: string) => JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { id, usage: {} } }, parent_tool_use_id: null }),
  tool: JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 1' } }] }, parent_tool_use_id: null }),
  toolResult: JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '', is_error: false }] }, tool_use_result: { stdout: '', stderr: '' }, parent_tool_use_id: null }),
  text: (id: string, text: string) => JSON.stringify({ type: 'assistant', message: { id, content: [{ type: 'text', text }] }, parent_tool_use_id: null }),
  result: (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: 's1', usage: {}, modelUsage: {} })
}

function setup() {
  const child = new FakeChild({ chunkBytes: 4096 })
  const spawner = fakeSpawner([child, new FakeChild()])
  const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: { HOME: '/Users/t' }, interruptTimeoutMs: 200, stopGraceMs: 10, exitFlushMs: 10 })
  const log = new EventLog()
  return { child, spawner, log, start: () => engine.startChat({ chatId: 'c1', projectDir: dir, access: 'full' }, log.emit) }
}

const tick = () => new Promise((r) => setTimeout(r, 15))
const userLines = (c: FakeChild) => c.written.filter((w) => w.type === 'user')

describe('Claude steer', () => {
  it('a mid-turn steer is written to stdin, reported when the next API call starts, and the turn ends once', async () => {
    const { child, log, start } = setup()
    const chat = await start()
    const done = chat.send({ text: 'run sleep' })
    await tick()
    await child.play([L.init, L.callStart('m1'), L.tool])
    expect(await chat.steer!({ text: 'also say BANANA' }, 'st1')).toBe(true)
    expect(userLines(child)).toHaveLength(2)
    expect((userLines(child)[1]!.message as { content: string }).content).toBe('also say BANANA')
    expect(log.of('steered')).toHaveLength(0)
    await child.play([L.toolResult, L.callStart('m2')])
    await tick()
    expect(log.of('steered')).toEqual([{ type: 'steered', chatId: 'c1', steerId: 'st1' }])
    await child.play([L.text('m2', 'done\n\nBANANA'), L.result('done\n\nBANANA')])
    await done
    expect(log.of('turn-done')).toEqual([{ type: 'turn-done', chatId: 'c1', reason: 'complete' }])
  })

  it('a steer that came too late keeps the turn open through the follow-on turn', async () => {
    const { child, log, start } = setup()
    const chat = await start()
    let finished = false
    const done = chat.send({ text: 'write a paragraph' }).then(() => (finished = true))
    await tick()
    await child.play([L.init, L.callStart('m1')])
    expect(await chat.steer!({ text: 'end with BANANA' }, 'st2')).toBe(true)
    await child.play([L.text('m1', 'Bread is old.'), L.result('Bread is old.')])
    await tick()
    expect(finished).toBe(false)
    expect(log.of('turn-done')).toHaveLength(0)
    await child.play([L.init])
    await tick()
    expect(log.of('steered').map((e) => e.steerId)).toEqual(['st2'])
    await child.play([L.callStart('m3'), L.text('m3', 'Bread is old. BANANA'), L.result('Bread is old. BANANA')])
    await done
    expect(log.of('turn-done')).toHaveLength(1)
    expect(log.of('message-done').map((e) => e.text)).toEqual(['Bread is old.', 'Bread is old. BANANA'])
  })

  it('Stop with an unread steer stops the process (an interrupt would run the steer as a new turn)', async () => {
    const { child, log, start } = setup()
    const chat = await start()
    const done = chat.send({ text: 'run sleep' })
    await tick()
    await child.play([L.init, L.callStart('m1'), L.tool])
    await chat.steer!({ text: 'also this' }, 'st3')
    await chat.cancel()
    await done
    expect(log.of('turn-done')).toEqual([{ type: 'turn-done', chatId: 'c1', reason: 'cancelled' }])
    expect(child.written.some((w) => w.type === 'control_request')).toBe(false)
    await tick()
    expect(child.stdinClosed).toBe(true)
    expect(log.of('steered')).toHaveLength(0)
  })

  it('steer returns false when no turn is running', async () => {
    const { start } = setup()
    const chat = await start()
    expect(await chat.steer!({ text: 'hello' }, 'x')).toBe(false)
  })
})

describe('Claude images', () => {
  it('sends a pasted image as an image block (plus its path) and other files by path', () => {
    const png = join(dir, 'shot.png')
    writeFileSync(png, Buffer.from('89504e470d0a1a0a', 'hex'))
    const content = userContent({ text: 'what is this?', attachments: [png, '/tmp/notes.txt'] })
    expect(Array.isArray(content)).toBe(true)
    const blocks = content as { type: string; text?: string; source?: { media_type: string; data: string } }[]
    expect(blocks[0]!.type).toBe('text')
    expect(blocks[0]!.text).toContain('what is this?')
    expect(blocks[0]!.text).toContain(png)
    expect(blocks[0]!.text).toContain('- /tmp/notes.txt')
    expect(blocks[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64') } })
  })

  it('a missing image falls back to its path for the Read tool', () => {
    expect(userContent({ text: 'look', attachments: ['/nope/gone.png'] })).toBe('look\n\nAttached files (read them with the Read tool):\n- /nope/gone.png')
  })
})

describe('a message sent while a question waits (Claude Code style)', () => {
  it('the steer goes in first, then the waiting question is denied with a reason that points at it', async () => {
    const child = new FakeChild({ chunkBytes: 4096 })
    const spawner = fakeSpawner([child, new FakeChild()])
    const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: { HOME: '/Users/t' }, interruptTimeoutMs: 200, stopGraceMs: 10, exitFlushMs: 10 })
    const log = new EventLog()
    const chat = await engine.startChat({ chatId: 'c1', projectDir: dir, access: 'ask' }, log.emit)
    void chat.send({ text: 'run it' })
    await tick()
    await child.play([L.init, L.callStart('m1'), L.tool, JSON.stringify({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'sleep 1' }, tool_use_id: 'toolu_1' } })])
    expect(log.of('approval-request')).toHaveLength(1)
    expect(await chat.steer!({ text: 'no, use npm test instead' }, 'st9')).toBe(true)
    expect(await chat.denyPending!('READ THE NEXT MESSAGE')).toBe(1)
    const order = child.written.filter((w) => w.type === 'user' || w.type === 'control_response').map((w) => w.type)
    expect(order.slice(-2)).toEqual(['user', 'control_response'])
    const reply = child.written.find((m) => m.type === 'control_response') as { response: Record<string, unknown> }
    expect(reply.response).toMatchObject({ request_id: 'perm-1', response: { behavior: 'deny', message: 'READ THE NEXT MESSAGE' } })
    expect(log.of('approval-done')).toMatchObject([{ requestId: 'perm-1', allowed: false }])
    expect(await chat.denyPending!('again')).toBe(0)
    await chat.dispose()
  })
})
