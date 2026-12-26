/**
 * A DeepSeek-like Dot turn on the real Pi engine (fake child, scripted replies): the memory block rides in front of
 * the words, the system prompt never carries memory, so its bytes stay the same for the gateway's prompt cache.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dotChatId } from '@shared/dots'
import { DotService } from '../../dots/service'
import { createPiEngine } from './index'
import { fakeSpawner } from './testing/fake-pi'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'helm-pi-dot-memory-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const reply = (id: unknown) => [
  JSON.stringify({ id, type: 'response', command: 'prompt', success: true }),
  '{"type":"agent_start"}',
  JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Okay.' }], model: 'DeepSeek-V4.1-Flash', stopReason: 'stop' } }),
  JSON.stringify({ type: 'agent_settled' })
]

describe('DeepSeek Dot memory on Pi', () => {
  it('core once, ranked lines once, re-sent only when memory changes; the system prompt stays byte-identical', async () => {
    const service = new DotService({
      dataDir: join(dir, 'state'), root: () => join(dir, 'dots'), owner: () => 'Morgan',
      push: () => undefined, automations: () => null, connectorNames: async () => [],
      watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' }
    })
    const scout = service.create({ name: 'Scout', look: { color: 'blue', shape: 'circle' } })
    const penny = service.create({ name: 'Penny', look: { color: 'red', shape: 'circle' } })
    service.memoryOf(penny).write({ section: 'about', key: 'Time zone', text: 'America/Toronto' })
    service.memoryOf(scout).write({ section: 'facts', key: 'Dentist', text: 'Dentist is Dr. Lee.' })
    const chatId = dotChatId(scout.id)
    const launch = service.launch(chatId, 'pi')!
    expect(launch.note).not.toContain('Toronto')

    const spawner = fakeSpawner(() => ({ onCommand: (cmd) => (cmd.type === 'prompt' ? reply(cmd.id) : undefined) }))
    const projectDir = join(dir, 'project')
    mkdirSync(projectDir)
    const eng = createPiEngine({
      agentDir: join(dir, 'pi-agent'), sessionDir: join(dir, 'pi-sessions'),
      env: { HOME: '/Users/test', USER: 'test' }, gateToken: 'test-token-not-real', gateUrl: 'http://127.0.0.1:9/v1/',
      spawn: spawner.spawn, timings: { requestTimeoutMs: 2000, abortGraceMs: 300, exitGraceMs: 100 }
    })
    const chat = await eng.startChat({ chatId, projectDir, access: 'full', model: 'DeepSeek-V4.1-Flash', instructions: launch.note, dot: { id: scout.id, memory: launch.memory! } }, () => {})
    await chat.send({ text: 'When is my dentist?' })
    await chat.send({ text: 'Thanks' })
    service.memoryOf(scout).write({ section: 'preferences', key: 'Short replies', text: 'Keep replies short.' }, true)
    await chat.send({ text: 'And my dentist again?' })
    const prompts = spawner.calls[0]!.child.commands.filter((c) => c.type === 'prompt').map((c) => String(c.message))
    expect(prompts[0]).toBe('[Hero memory]\nAbout your owner (shared by all their Heroes):\n- Time zone: America/Toronto\nRelevant memory:\n- Dentist is Dr. Lee.\n[/Hero memory]\n\nWhen is my dentist?')
    expect(prompts[1]).toBe('Thanks')
    expect(prompts[2]).toBe('[Hero memory]\nAbout your owner (shared by all their Heroes):\n- Time zone: America/Toronto\nRules and preferences:\n- Short replies: Keep replies short.\n[/Hero memory]\n\nAnd my dentist again?')
    // A DeepSeek Dot replaces Pi's own prompt (--system-prompt) with its note.
    const system = (n: number) => spawner.calls[n]!.args[spawner.calls[n]!.args.indexOf('--system-prompt') + 1]!
    expect(system(0).startsWith(launch.note)).toBe(true)
    expect(system(0)).not.toContain('Dr. Lee')
    // A new process (restart) hears the memory again from the start.
    await chat.dispose()
    const again = await eng.startChat({ chatId, projectDir, access: 'full', model: 'DeepSeek-V4.1-Flash', instructions: launch.note, dot: { id: scout.id, memory: launch.memory! } }, () => {})
    await again.send({ text: 'hi' })
    expect(system(1)).toBe(system(0))
    expect(String(spawner.calls[1]!.child.commands.find((c) => c.type === 'prompt')!.message)).toContain('Short replies')
    await again.dispose()
  })
})
