import { describe, expect, it, vi } from 'vitest'
import { generateChatTitle } from './chat-title'
import { ClaudeEngine } from './engines/claude'
import { runWithInput } from './platform'

vi.mock('./platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('./platform')>(),
  runWithInput: vi.fn(async () => 'Town Hall Plans')
}))

describe('title engine routing', () => {
  it('uses the exact selected model for title generation', async () => {
    const ask = vi.fn().mockResolvedValue('Town Hall Plans')
    const prompt = 'Name the chat'
    await expect(generateChatTitle({ brain: 'cli', model: 'chatgpt/gpt-6.2-sol', prompt }, '/scratch', ask)).resolves.toBe('Town Hall Plans')
    expect(ask).toHaveBeenLastCalledWith('cli', { prompt, cwd: '/scratch', model: 'chatgpt/gpt-6.2-sol', purpose: 'title', timeoutMs: 20_000 })
    await generateChatTitle({ brain: 'deepseek', model: 'deepseek/deepseek-chat', prompt }, '/scratch', ask)
    expect(ask).toHaveBeenLastCalledWith('deepseek', { prompt, cwd: '/scratch', model: 'deepseek/deepseek-chat', purpose: 'title', timeoutMs: 20_000 })
    await generateChatTitle({ brain: 'cli', model: 'gemini/gemini-4-neon', prompt }, '/scratch', ask)
    expect(ask).toHaveBeenLastCalledWith('cli', { prompt, cwd: '/scratch', model: 'gemini/gemini-4-neon', purpose: 'title', timeoutMs: 20_000 })
  })

  it('runs Claude -p on the selected model with both Anthropic key sources stripped', async () => {
    const engine = new ClaudeEngine({
      sourceEnv: { ANTHROPIC_API_KEY: 'ambient-key', ANTHROPIC_AUTH_TOKEN: 'ambient-token' },
      runtime: () => ({ launcher: { path: '/fake/claude', kind: 'exe' }, nodePath: '/fake/node', apiKey: 'configured-key' })
    })
    const prompt = 'Name the chat'
    await expect(generateChatTitle({ brain: 'claude', model: 'opus', prompt }, '/scratch', (_brain, req) => engine.oneShot(req))).resolves.toBe('Town Hall Plans')
    expect(runWithInput).toHaveBeenCalledWith('/fake/claude', expect.arrayContaining(['-p', '--model', 'opus', '--no-session-persistence']), expect.objectContaining({ input: prompt }))
    const env = vi.mocked(runWithInput).mock.lastCall?.[2].env
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
  })
})
