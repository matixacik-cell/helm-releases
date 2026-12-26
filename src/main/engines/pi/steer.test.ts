/**
 * Steering a running DeepSeek (Pi) turn: Pi's `steer` RPC command queues the
 * message and delivers it after the current tool calls (its user message_start
 * = "landed"). Stop drops undelivered steers with `clear_queue` first.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { createPiEngine } from './index'
import { fakeSpawner, type FakePiChild } from './testing/fake-pi'

let dir: string
let projectDir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-pi-steer-'))
  projectDir = join(dir, 'project')
  mkdirSync(projectDir)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const J = JSON.stringify
const userStart = (text: string) => J({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }] } })

function setup() {
  let child!: FakePiChild
  const spawner = fakeSpawner(() => ({
    onCommand: (cmd, c) => {
      child = c
      if (cmd.type === 'prompt') return [J({ id: cmd.id, type: 'response', command: 'prompt', success: true }), J({ type: 'agent_start' }), userStart(String(cmd.message))]
      return undefined
    }
  }))
  const eng = createPiEngine({
    agentDir: join(dir, 'pi-agent'),
    sessionDir: join(dir, 'pi-sessions'),
    env: { HOME: '/Users/test', USER: 'test' },
    gateToken: 'test-token-not-real',
    gateUrl: 'http://127.0.0.1:9/v1/',
    spawn: spawner.spawn,
    timings: { requestTimeoutMs: 2000, abortGraceMs: 300, exitGraceMs: 50 }
  })
  const events: EngineEvent[] = []
  return { eng, events, child: () => child, start: () => eng.startChat({ chatId: 'c1', projectDir, access: 'full' }, (e) => events.push(e)) }
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

describe('Pi steer', () => {
  it('sends the steer command and reports it when Pi delivers it', async () => {
    const t = setup()
    const chat = await t.start()
    const done = chat.send({ text: 'run the tests' })
    await tick()
    expect(await chat.steer!({ text: 'also check the footer' }, 'st1')).toBe(true)
    const steerCmd = t.child().commands.find((c) => c.type === 'steer')
    expect(steerCmd).toMatchObject({ type: 'steer', message: 'also check the footer' })
    expect(t.events.filter((e) => e.type === 'steered')).toHaveLength(0)
    // The first user message (the prompt itself) must not count as the steer.
    t.child().emitLines([userStart('also check the footer'), J({ type: 'agent_end' }), J({ type: 'agent_settled' })])
    await done
    expect(t.events.filter((e) => e.type === 'steered')).toEqual([{ type: 'steered', chatId: 'c1', steerId: 'st1' }])
    expect(t.events.filter((e) => e.type === 'turn-done')).toHaveLength(1)
    await chat.dispose()
  })

  it('Stop clears undelivered steers before aborting', async () => {
    const t = setup()
    const chat = await t.start()
    const done = chat.send({ text: 'run the tests' })
    await tick()
    await chat.steer!({ text: 'and this' }, 'st2')
    const cancel = chat.cancel()
    await tick()
    const types = t.child().commands.map((c) => c.type)
    expect(types.indexOf('clear_queue')).toBeGreaterThan(-1)
    expect(types.indexOf('clear_queue')).toBeLessThan(types.indexOf('abort'))
    t.child().emitLines([J({ type: 'agent_end' }), J({ type: 'agent_settled' })])
    await cancel
    await done
    expect(t.events.filter((e) => e.type === 'steered')).toHaveLength(0)
    expect(t.events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'cancelled' })
    await chat.dispose()
  })

  it('returns false between turns', async () => {
    const t = setup()
    const chat = await t.start()
    expect(await chat.steer!({ text: 'x' }, 'x')).toBe(false)
    await chat.dispose()
  })
})
