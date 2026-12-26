import { describe, expect, it } from 'vitest'
import { ShellGuardServer } from './server'

describe('shell guard: a dot’s sends wait for his Allow, even on Bypass permissions', () => {
  const make = (answer: boolean | string) => {
    const asked: { title: string; detail?: string }[] = []
    const g = new ShellGuardServer({
      workspaceOf: () => '/w',
      accessOf: () => 'full',
      ask: async (_id, card) => {
        asked.push(card as { title: string; detail?: string })
        return answer
      },
      isDot: (id) => id.startsWith('dot_'),
      platform: 'darwin'
    })
    return { g, asked }
  }

  it('asks before a connector sends an email, and runs it only on Allow', async () => {
    const { g, asked } = make(true)
    const r = await g.decide({ engine: 'claude', chatId: 'dot_1', tool: 'mcp__gmail__send_message', command: '', input: { to: 'jess@x.example', subject: 'Hi', body: 'Hello' } })
    expect(r).toEqual({ allow: true })
    expect(asked[0]?.title).toBe('Send an email to jess@x.example?')
    expect(asked[0]?.detail).toContain('Hello')
    const denied = await make(false).g.decide({ engine: 'claude', chatId: 'dot_1', tool: 'mcp__gmail__send_message', command: '', input: {} })
    expect(denied.allow).toBe(false)
  })

  it('asks every time (never remembered), and never for drafts, pushes or other chats', async () => {
    const { g, asked } = make(true)
    await g.decide({ engine: 'pi', chatId: 'dot_1', tool: 'bash', command: 'gh issue comment 3 --body done', cwd: '/w' })
    await g.decide({ engine: 'pi', chatId: 'dot_1', tool: 'bash', command: 'gh issue comment 3 --body done', cwd: '/w' })
    expect(asked).toHaveLength(2)
    expect((await g.decide({ engine: 'claude', chatId: 'dot_1', tool: 'mcp__gmail__create_draft', command: '', input: {} })).allow).toBe(true)
    expect((await g.decide({ engine: 'pi', chatId: 'dot_1', tool: 'bash', command: 'git push origin main', cwd: '/w' })).allow).toBe(true)
    expect((await g.decide({ engine: 'claude', chatId: 'chat-1', tool: 'mcp__gmail__send_message', command: '', input: {} })).allow).toBe(true)
    expect(asked).toHaveLength(2)
  })
})
