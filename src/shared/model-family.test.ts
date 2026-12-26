import { describe, expect, it } from 'vitest'
import { ALL_FAMILIES, familyOf } from './model-family'
import { modelFamily } from './token-activity'

//
describe('model families from names', () => {
  it.each([
    ['DeepSeek-V4.1-Flash', 'DeepSeek'],
    ['deepseek/deepseek-v4:free', 'DeepSeek'],
    ['deepseek-r1-distill-qwen-32b', 'DeepSeek'],
    ['Qwen/Qwen3-Coder-480B-A35B', 'Qwen'],
    ['accounts/fireworks/models/qwen3-coder', 'Qwen'],
    ['qwq-32b', 'Qwen'],
    ['mistralai/mistral-large-2411', 'Mistral'],
    ['mixtral-8x22b', 'Mistral'],
    ['codestral-2508', 'Mistral'],
    ['devstral-medium', 'Mistral'],
    ['meta-llama/Llama-4-Maverick-17B', 'Llama'],
    ['llama3.3:70b', 'Llama'],
    ['nvidia/llama-3.1-nemotron-70b-instruct', 'Nemotron'],
    ['moonshotai/kimi-k2-instruct', 'Kimi'],
    ['moonshot-v1-128k', 'Kimi'],
    ['z-ai/glm-4.6', 'GLM'],
    ['chatglm3-6b', 'GLM'],
    ['MiniMax-M2', 'MiniMax'],
    ['google/gemma-3-27b-it', 'Gemma'],
    ['gemini-3-pro', 'Gemini'],
    ['microsoft/phi-4', 'Phi'],
    ['phi3:mini', 'Phi'],
    ['cohere/command-a-03-2025', 'Cohere'],
    ['command-r-plus', 'Cohere'],
    ['x-ai/grok-4', 'Grok'],
    ['openai/gpt-oss-120b', 'OpenAI'],
    ['gpt-5.5', 'OpenAI'],
    ['o3', 'OpenAI'],
    ['claude-opus-5-5', 'Claude'],
    ['anthropic/claude-sonnet-5.5', 'Claude']
  ])('%s -> %s', (name, family) => {
    expect(familyOf(name)?.name).toBe(family)
    expect(modelFamily(name)).toBe(family)
  })

  it('names that say nothing have no family (the server glyph stays)', () => {
    for (const name of ['bleeding_edge', 'helm-custom/bleeding_edge', 'my-model', 'delphi-7', 'ollama/custom', '', undefined]) expect(familyOf(name)).toBeNull()
    expect(modelFamily('bleeding_edge')).toBe('Other')
  })

  it('every family has its own mark', () => {
    expect(new Set(ALL_FAMILIES.map((f) => f.mark)).size).toBe(ALL_FAMILIES.length)
  })
})
