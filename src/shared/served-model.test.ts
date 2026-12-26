import { describe, expect, it } from 'vitest'
import { bareModel, effortNote, modelNote, servedDiffers, servedFromModelList, servedNote, servedTitle } from './served-model'

// Asked "hi what llm r u" on the user's own server (model bleeding_edge), the AI said
// "Helm hides the actual model name". The server's replies say "model": "DeepSeek-V4.1-Flash".
describe('which model really answers', () => {
  it('the AI is told plainly what it runs on, never that anything is kept from it', () => {
    const known = modelNote({ provider: 'Our server', model: 'helm-custom/bleeding_edge', servedBy: 'DeepSeek-V4.1-Flash' })
    expect(known).toContain('This chat runs on Our server, model `bleeding_edge`. Its server reports this model as DeepSeek-V4.1-Flash')
    expect(known).toContain('say exactly this, plainly')
    expect(modelNote({ provider: 'Our server (bleeding_edge)', model: 'helm-custom/bleeding_edge' })).toContain('runs on Our server, model `bleeding_edge`')
    const unknown = modelNote({ provider: 'Our server', model: 'helm-custom/bleeding_edge' })
    expect(unknown).toContain('If its server reports another model name for it, Tinihero adds a note saying which.')
    for (const note of [known, unknown, servedNote('helm-custom/bleeding_edge', 'DeepSeek-V4.1-Flash')]) expect(note).not.toMatch(/\bhid(e|es|den|ing)\b/i)
    // Same name: nothing more to say.
    expect(modelNote({ provider: 'OpenAI', model: 'openai/gpt-5.5', servedBy: 'gpt-5.5' })).not.toContain('reports this model as')
  })

  it('the AI is told the effort level by its name on screen, or that there is none to set', () => {
    const note = (level: string | null) => modelNote({ provider: 'Kimi', model: 'moonshotai/kimi-k3.1-pro', effort: { level } })
    expect(note('High')).toContain("This chat's effort level is High.")
    expect(note('High')).toContain('which model or AI you are, or at which effort, say exactly this')
    expect(note(null)).toContain('This model has no effort level to set.')
    expect(effortNote({ level: 'Extra high' })).toContain("This chat's effort level is Extra high.")
    expect(modelNote({ provider: 'Kimi', model: 'x' })).not.toContain('effort')
  })

  it('names', () => {
    expect(bareModel('helm-custom/bleeding_edge')).toBe('bleeding_edge')
    expect(bareModel('openrouter/deepseek/deepseek-v4:free')).toBe('deepseek/deepseek-v4:free')
    expect(bareModel('DeepSeek-V4.1-Flash')).toBe('DeepSeek-V4.1-Flash')
    expect(servedDiffers('DeepSeek-V4.1-Flash', 'helm-custom/bleeding_edge')).toBe(true)
    expect(servedDiffers('bleeding_edge', 'helm-custom/bleeding_edge')).toBe(false)
    expect(servedDiffers('  ', 'x')).toBe(false)
    expect(servedTitle('Our server (bleeding_edge)', 'DeepSeek-V4.1-Flash')).toBe('Our server (bleeding_edge) · DeepSeek-V4.1-Flash')
    expect(servedTitle('Opus', undefined)).toBe('Opus')
  })

  it('GET /v1/models: the real model behind a name when the list says it', () => {
    expect(servedFromModelList({ data: [{ id: 'bleeding_edge', root: 'DeepSeek-V4.1-Flash' }] }, 'bleeding_edge')).toBe('DeepSeek-V4.1-Flash')
    expect(servedFromModelList({ data: [{ id: 'fast', litellm_params: { model: 'openai/gpt-5.5' } }] }, 'fast')).toBe('openai/gpt-5.5')
    // OpenAI's own shape names nothing behind it; another server's root may equal the name.
    expect(servedFromModelList({ data: [{ id: 'bleeding_edge', object: 'model', owned_by: 'me' }] }, 'bleeding_edge')).toBeUndefined()
    expect(servedFromModelList({ data: [{ id: 'x', root: 'x' }] }, 'x')).toBeUndefined()
    expect(servedFromModelList({ error: 'missing API key' }, 'x')).toBeUndefined()
    expect(servedFromModelList(null, 'x')).toBeUndefined()
  })
})
