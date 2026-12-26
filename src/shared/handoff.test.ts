import { describe, expect, it } from 'vitest'
import { aiName, recapNote, RECAP_START, sessionKey } from './handoff'

describe('sessionKey: one owner per program', () => {
  it('Claude and Pi are their brain; each subscription program is its own', () => {
    expect(sessionKey('claude', 'sonnet')).toBe('claude')
    expect(sessionKey('claude', 'opus')).toBe('claude')
    // Every API-key provider shares Pi's session file.
    expect(sessionKey('deepseek', 'openai/gpt-6')).toBe('deepseek')
    expect(sessionKey('deepseek', 'deepseek-v5')).toBe('deepseek')
    expect(sessionKey('cli', 'gemini/gemini-4-carbon')).toBe('cli:gemini')
    expect(sessionKey('cli', 'chatgpt/gpt-6.2-sol')).toBe('cli:chatgpt')
    expect(sessionKey('cli', 'copilot/gpt-6.2-astra')).toBe('cli:copilot')
    // Google AI and ChatGPT are the same brain, never the same conversation.
    expect(sessionKey('cli', 'gemini/gemini-4-carbon')).not.toBe(sessionKey('cli', 'chatgpt/gpt-6.2-sol'))
    expect(sessionKey('cli', 'chatgpt/gpt-6.2-astra')).toBe(sessionKey('cli', 'chatgpt/gpt-6-luna'))
  })

  it('names the AI as the user knows it', () => {
    expect(aiName('claude')).toBe('Claude')
    expect(aiName('cli:chatgpt')).toBe('ChatGPT')
    expect(aiName('cli:gemini')).toBe('Google AI')
    expect(aiName('cli:copilot')).toBe('GitHub Copilot')
    expect(aiName('deepseek')).toBe('another AI')
    expect(aiName(undefined)).toBe('another AI')
  })
})

describe('recapNote', () => {
  it('nothing to tell = no note', () => {
    expect(recapNote([])).toBe('')
    expect(recapNote([{ who: 'user', text: '   ' }])).toBe('')
  })

  it('tells who answered, oldest first, one line each, and what to do next', () => {
    const note = recapNote([
      { who: 'user', text: 'hi, my favourite colour is teal' },
      { who: 'assistant', by: 'claude', text: 'Nice.\n\nTeal is calm.' },
      { who: 'user', text: 'what is it?' },
      { who: 'assistant', by: 'cli:gemini', text: 'Teal.' }
    ])
    expect(note.startsWith(RECAP_START)).toBe(true)
    expect(note).toContain('answered by Claude and Google AI, so you have not seen them')
    expect(note.split('\n').slice(1, 5)).toEqual(['- User: hi, my favourite colour is teal', '- Claude: Nice. Teal is calm.', '- User: what is it?', '- Google AI: Teal.'])
    expect(note.endsWith("Carry on from there and answer the user's new message below. Do not mention this note unless asked.)")).toBe(true)
    // One block the fakes (and a reader) can find the end of: no blank line inside.
    expect(note).not.toContain('\n\n')
  })

  it('is capped: long lines are cut, the newest lines are kept, and it says how many were left out', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ who: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', by: 'claude', text: `message ${i} ${'x'.repeat(i === 39 ? 5000 : 10)}` }))
    const note = recapNote(many)
    expect(note).toContain('message 39')
    expect(note).not.toContain('message 0 ')
    expect(note).toMatch(/\(16 older messages left out\)/)
    const lines = note.split('\n').filter((l) => l.startsWith('- '))
    expect(lines).toHaveLength(24)
    expect(lines.at(-1)!.length).toBeLessThanOrEqual(600 + '- Claude: '.length)
    expect(lines.at(-1)!.endsWith('…')).toBe(true)
    const small = recapNote(many, { totalChars: 200 })
    expect(small.split('\n').filter((l) => l.startsWith('- ')).length).toBeLessThan(5)
    expect(small).toContain('message 39')
  })
})
