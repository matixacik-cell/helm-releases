import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ALL_FAMILIES } from '@shared/model-family'
import { BRAND_PARTS } from './brandMarkColors'
import { BRAND_PATHS, type BrandMark } from './brandMarkPaths'
import { BrandIcon, modelMark } from './BrandIcon'

describe('modelMark', () => {
  it("the model its server says answers wins: the user's own server's bleeding_edge shows DeepSeek", () => {
    expect(modelMark('deepseek', 'helm-custom/bleeding_edge')).toBeNull()
    expect(modelMark('deepseek', 'helm-custom/bleeding_edge', 'DeepSeek-V4.1-Flash')).toBe('deepseek')
    expect(modelMark('deepseek', 'helm-custom/qwen3-coder')).toBe('qwen')
  })

  it('OpenRouter models show their family, then their maker, then OpenRouter', () => {
    expect(modelMark('deepseek', 'openrouter/moonshotai/kimi-k2')).toBe('kimi')
    expect(modelMark('deepseek', 'openrouter/x-ai/grok-4')).toBe('grok')
    expect(modelMark('deepseek', 'openrouter/anthropic/claude-sonnet-5.5')).toBe('claude')
    expect(modelMark('deepseek', 'openrouter/openai/whisper-large')).toBe('openai')
    expect(modelMark('deepseek', 'openrouter/someone/thing')).toBe('openrouter')
  })

  it('every family mark has its drawing', () => {
    for (const f of ALL_FAMILIES) expect(BRAND_PATHS[f.mark]?.length).toBeGreaterThan(0)
  })
})

describe('BrandIcon colors', () => {
  it('only the marks their makers publish in black and white keep the text color', () => {
    // Ollama: its own logo (ollama.com/public/ollama.png) is black and white, and Lobe Icons has no color version.
    expect((Object.keys(BRAND_PATHS) as BrandMark[]).filter((m) => !BRAND_PARTS[m]).sort())
      .toEqual(['anthropic', 'github', 'grok', 'groq', 'moonshot', 'ollama', 'openai', 'xai'])
  })

  it('two icons of one mark never share a gradient, and each points at its own', () => {
    const html = renderToStaticMarkup(createElement('div', null,
      ...(['gemini', 'gemini', 'minimax', 'gemma'] as const).map((mark, key) => createElement(BrandIcon, { mark, key }))))
    const ids = [...html.matchAll(/<linearGradient id="([^"]+)"/g)].map((m) => m[1]!)
    expect(ids).toHaveLength(8)
    expect(new Set(ids).size).toBe(8)
    expect([...html.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]!).sort()).toEqual([...ids].sort())
  })

  it('mono draws one color with no gradient', () => {
    const html = renderToStaticMarkup(createElement(BrandIcon, { mark: 'gemini', mono: true }))
    expect(html).not.toMatch(/Gradient|--color-brand/)
  })
})
