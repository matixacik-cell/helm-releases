import { expect, it } from 'vitest'
import { liveChoice, liveFastModel } from './live-model'

it('keeps the provider, uses the fastest listed option and leaves the picker alone', () => {
  expect(liveFastModel('claude', 'opus')).toBe('haiku')
  expect(liveChoice('cli', liveFastModel('cli', 'chatgpt/gpt-6.2-astra'))).toEqual({ model: 'chatgpt/gpt-6-luna', effort: 'low', liveMode: 'fast' })
  const list = ['chatgpt/luna', 'gemini/pro', 'gemini/flash'].map(id => ({ id, hint: '' }))
  expect(liveFastModel('cli', 'gemini/pro', list)).toBe('gemini/flash')
  expect(list.map(m => m.id)).toEqual(['chatgpt/luna', 'gemini/pro', 'gemini/flash'])
  expect(liveFastModel('deepseek', 'own/custom', [])).toBe('own/custom')
})

it('never moves someone from a free OpenRouter model to one that bills', () => {
  const list = ['openrouter/zz/flash', 'openrouter/zz/big:free', 'openrouter/zz/mini:free'].map(id => ({ id, hint: '' }))
  expect(liveFastModel('deepseek', 'openrouter/zz/big:free', list)).toBe('openrouter/zz/mini:free')
  expect(liveFastModel('deepseek', 'openrouter/openrouter/free', list.slice(0, 1))).toBe('openrouter/openrouter/free')
  expect(liveFastModel('deepseek', 'openrouter/zz/pro', list)).toBe('openrouter/zz/flash')
})
