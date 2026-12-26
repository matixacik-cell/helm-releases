/**
 * Claude Code updating itself: its auto-update swapped /opt/homebrew/bin/claude
 * while a dot's turn was starting and Helm said "Claude Code is not installed on this computer". A turn now
 * looks again, quietly, for a few seconds: Claude found afresh on every look, or its file gone at spawn.
 * Fake runtime + fake children, no real `claude`.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Launcher } from '../../platform'
import type { ClaudeRuntime } from './chat'
import { MSG_CLAUDE_MISSING } from './chat'
import { createClaudeEngine } from './index'
import { EventLog, FakeChild, loadSegments } from './test-helpers'
import type { ChildLike, SpawnFn } from './process'

let projectDir: string
beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'helm-claude-missing-'))
})
afterEach(() => rmSync(projectDir, { recursive: true, force: true }))

const CLAUDE: Launcher = { kind: 'exe', path: '/opt/homebrew/bin/claude' }
const turnOf = () => new FakeChild({ segments: loadSegments('07-plain-lean-default-model.jsonl') })

/** Claude Code is "there" from look number `from` on (0 = always). */
function setup(o: { from?: number; children: FakeChild[]; spawnMissing?: number; programWaitMs?: number }) {
  let looks = 0
  const runtime = (): ClaudeRuntime => ({ launcher: looks++ >= (o.from ?? 0) ? CLAUDE : null, nodePath: '/helm/node' })
  const calls: string[] = []
  const queue = [...o.children]
  const spawn: SpawnFn = (command) => {
    calls.push(command)
    const child = queue.shift()
    if (!child) throw new Error('no more fake children')
    // The real spawn: "no such file" arrives as an 'error' event right after, stdout ends.
    if (calls.length <= (o.spawnMissing ?? 0))
      setTimeout(() => {
        child.emit('error', Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' }))
        child.stdout.end()
      }, 5)
    return child as ChildLike
  }
  const engine = createClaudeEngine({ spawn, claudePath: '/never/used', sourceEnv: {}, exitFlushMs: 5, runtime, ...(o.programWaitMs !== undefined ? { programWaitMs: o.programWaitMs } : {}) })
  const log = new EventLog()
  return { engine, log, calls, looks: () => looks, start: () => engine.startChat({ chatId: 'c1', projectDir, access: 'full' }, log.emit) }
}

describe('Claude Code missing for a moment (an update swapping it)', () => {
  it('not found on the first looks, then there: the turn runs, no error', async () => {
    const s = setup({ from: 2, children: [turnOf()] })
    const chat = await s.start()
    await chat.send({ text: 'hi' })
    expect(s.looks()).toBe(3)
    expect(s.calls).toEqual(['/opt/homebrew/bin/claude'])
    expect(s.log.of('error')).toEqual([])
    expect(s.log.of('turn-done').map((e) => e.reason)).toEqual(['complete'])
  })

  it('its file gone at spawn (ENOENT), then there: started again, the message resent, no error', async () => {
    const second = turnOf()
    const s = setup({ children: [new FakeChild(), second], spawnMissing: 1 })
    const chat = await s.start()
    await chat.send({ text: 'hi' })
    expect(s.calls).toEqual(['/opt/homebrew/bin/claude', '/opt/homebrew/bin/claude'])
    expect(second.written.filter((m) => m.type === 'user')).toHaveLength(1)
    expect(JSON.stringify(second.written.find((m) => m.type === 'user'))).toContain('hi')
    expect(s.log.of('error')).toEqual([])
    expect(s.log.of('turn-done').map((e) => e.reason)).toEqual(['complete'])
  })

  it('really not installed: the same plain error after looking for a while', async () => {
    const s = setup({ from: Infinity, children: [], programWaitMs: 800 })
    const chat = await s.start()
    const t0 = Date.now()
    await chat.send({ text: 'hi' })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(700)
    expect(s.looks()).toBeGreaterThan(2)
    expect(s.calls).toEqual([])
    expect(s.log.of('error').map((e) => e.message)).toEqual([`Could not start Claude: ${MSG_CLAUDE_MISSING}`])
    expect(s.log.of('turn-done').map((e) => e.reason)).toEqual(['error'])
  })

  it('the user\'s Stop while it looks: the turn ends as stopped, no error', async () => {
    const s = setup({ from: Infinity, children: [] })
    const chat = await s.start()
    const sending = chat.send({ text: 'hi' })
    await new Promise((r) => setTimeout(r, 60))
    await chat.cancel()
    await sending
    expect(s.log.of('error')).toEqual([])
    expect(s.log.of('turn-done').map((e) => e.reason)).toEqual(['cancelled'])
  })

})
