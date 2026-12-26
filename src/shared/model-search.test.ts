import { describe, expect, it } from 'vitest'
import { matchModel, searchModels } from './model-search'

describe('model search', () => {
  it('forgives spaces, dashes and word order', () => {
    const glm = 'Z.ai: GLM 5.4 z-ai/glm-5.4'
    for (const q of ['glm5.4', 'GLM 5.4', 'glm-5.4', '5.4 glm', 'zai glm', 'z.ai', 'z-ai/glm']) expect(matchModel(q, glm), q).toBeGreaterThan(0)
    expect(matchModel('deep seek v4', 'DeepSeek: DeepSeek V4 Pro')).toBeGreaterThan(0)
    for (const q of ['', '  ', '-', 'glm 6', 'claude']) expect(matchModel(q, glm), q).toBe(0)
  })

  it('puts a word that starts with the search before one that only holds it, else keeps the order', () => {
    expect(searchModels('mini', ['Gemini 4', 'GPT-6 mini', 'MiniMax M4', 'Kimi'], (x) => x)).toEqual(['GPT-6 mini', 'MiniMax M4', 'Gemini 4'])
  })
})
