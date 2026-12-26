import { Server } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeEngine } from '@shared/fake-engine'
import { GUARD_DOWN } from '@shared/waits'
import type { BrainId } from '@shared/engine'
import { ChatManager } from '../chat-manager'
import { ShellGuardServer } from './server'

/** The next listen fails, like a computer that gives out no more local ports. */
const failNextListen = () =>
  vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server) {
    queueMicrotask(() => this.emit('error', new Error('listen EADDRNOTAVAIL')))
    return this
  })

const setup = (brain: BrainId) => {
  const guard = new ShellGuardServer({ workspaceOf: () => '/tmp/x', accessOf: () => 'full', ask: async () => false, platform: 'darwin' })
  const engine = new FakeEngine({ brain, stepMs: 0 })
  const launched = vi.spyOn(engine, 'startChat')
  const chats = new ChatManager(() => engine, () => undefined, { guard: () => guard.access({ node: process.execPath, script: 'hook.mjs' }) })
  return { guard, launched, chats, req: { chatId: 'c1', brain, projectDir: '/tmp/x', access: 'full' as const } }
}

describe('a shell guard that cannot start', () => {
  afterEach(() => void vi.restoreAllMocks())

  it.each(['claude', 'deepseek'] as const)('%s: the brain is not launched, the chat says why, and the next try works', async (brain) => {
    const { guard, launched, chats, req } = setup(brain)
    try {
      failNextListen()
      await expect(guard.start()).rejects.toThrow(GUARD_DOWN)
      failNextListen()
      await expect(chats.start(req)).rejects.toThrow(GUARD_DOWN)
      expect(launched).not.toHaveBeenCalled()
      await expect(chats.send('c1', { text: 'hi' })).rejects.toThrow()

      await chats.start(req)
      expect(launched).toHaveBeenCalledOnce()
      const access = launched.mock.calls[0]![0].guard!
      expect(access.runner?.script).toBe('hook.mjs')
      const claude = brain === 'claude'
      const check = (command: string) => fetch(`${access.url}/${claude ? 'claude' : 'pi'}/c1`, {
        method: 'POST',
        body: JSON.stringify(claude ? { tool_name: 'Bash', tool_input: { command } } : { tool: 'bash', command })
      }).then(r => r.json())
      expect(await check('ls')).toEqual(claude ? {} : { block: false })
      expect(await check('cliclick c:1,1')).toMatchObject(claude ? { hookSpecificOutput: { permissionDecision: 'deny' } } : { block: true })
      await chats.send('c1', { text: 'hi' })
    } finally {
      await chats.disposeAll()
      guard.stop()
    }
  })

  it('a subscription program, which does not use the guard, still starts', async () => {
    const { guard, launched, chats, req } = setup('cli')
    try {
      const start = vi.spyOn(guard, 'start')
      await chats.start(req)
      expect(start).not.toHaveBeenCalled()
      expect(launched.mock.calls[0]![0].guard).toBeUndefined()
    } finally {
      await chats.disposeAll()
      guard.stop()
    }
  })

  it('two chats that start at once share one guard and one address', async () => {
    const { guard } = setup('claude')
    try {
      failNextListen()
      const pending = guard.start()
      expect(guard.start()).toBe(pending)
      await expect(pending).rejects.toThrow(GUARD_DOWN)
      const [a, b] = await Promise.all([guard.start(), guard.start()])
      expect(a).toBe(b)
      expect(a).not.toBe('')
    } finally {
      guard.stop()
    }
  })
})
