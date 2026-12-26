/**
 * A Claude-like Dot turn on the real Claude engine (recorded CLI capture, fake child): the dot's memory goes in front
 * of the user's words; the system prompt (and so Claude's prompt cache and the running process) never changes with it.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createClaudeEngine } from './index'
import { EventLog, FakeChild, fakeSpawner, loadSegments } from './test-helpers'

let projectDir: string
beforeEach(() => { projectDir = mkdtempSync(join(tmpdir(), 'helm-claude-dot-memory-')) })
afterEach(() => rmSync(projectDir, { recursive: true, force: true }))

describe('Claude Dot memory', () => {
  it('sends the memory block with the message, never in --append-system-prompt', async () => {
    const child = new FakeChild({ segments: loadSegments('07-plain-lean-default-model.jsonl') })
    const spawner = fakeSpawner([child])
    const engine = createClaudeEngine({ spawn: spawner.spawn, claudePath: '/fake/claude', sourceEnv: { HOME: '/Users/test', USER: 'test', PATH: '/usr/bin' }, interruptTimeoutMs: 200, stopGraceMs: 20, exitFlushMs: 20 })
    const asked: string[] = []
    const memory = (message: string) => {
      asked.push(message)
      return { core: 'About your owner (shared by all their Heroes):\n- Name: Morgan\n- Time zone: America/Toronto', lines: [{ id: 'x:1', text: 'Dentist is Dr. Lee.' }] }
    }
    const log = new EventLog()
    const chat = await engine.startChat({ chatId: 'dot_scout', projectDir, access: 'full', instructions: 'You are Scout, Morgan’s Hero.', dot: { id: 'scout', memory } }, log.emit)
    await chat.send({ text: 'When is my dentist?' })
    const { args } = spawner.calls[0]!
    const system = args[args.indexOf('--append-system-prompt') + 1]!
    expect(system).toContain('Morgan’s Hero')
    expect(system).not.toContain('Dr. Lee')
    expect(asked).toEqual(['When is my dentist?'])
    const content = (child.written[0]!.message as { content: string }).content
    expect(content).toBe('[Hero memory]\nAbout your owner (shared by all their Heroes):\n- Name: Morgan\n- Time zone: America/Toronto\nRelevant memory:\n- Dentist is Dr. Lee.\n[/Hero memory]\n\nWhen is my dentist?')
    expect(log.of('turn-done')).toHaveLength(1)
    await chat.dispose()
  })
})
