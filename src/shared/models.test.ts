import { describe, expect, it } from 'vitest'
import * as models from './models'
import { claudeModelArgs, defaultChoice, normalizeChoice, parseEffort, pickerLabel, piThinkingLevel } from './models'
import { PI_MODEL_FACTS } from './pi-model-facts.gen'
import type { BrainSetup } from './providers'

describe('model + effort mapping', () => {
  it('defaults: Claude Opus 5.6 on High, DeepSeek on Low', () => {
    expect(defaultChoice('claude')).toEqual({ model: 'opus', effort: 'high' })
    expect(defaultChoice('deepseek')).toEqual({ model: 'DeepSeek-V4.1-Flash', effort: 'low' })
    expect(pickerLabel('claude', undefined)).toBe('Claude Opus 5.6 · High')
    expect(pickerLabel('deepseek', { effort: 'high' })).toBe('DeepSeek-V4.1-Flash · High')
  })

  it('Claude choices become --model alias + --effort level', () => {
    expect(claudeModelArgs({ model: 'haiku', effort: 'low' })).toEqual(['--model', 'haiku', '--effort', 'low'])
    expect(claudeModelArgs({ model: 'sonnet', effort: 'xhigh' })).toEqual(['--model', 'sonnet', '--effort', 'xhigh'])
    expect(claudeModelArgs({ model: 'opus', effort: 'max' })).toEqual(['--model', 'opus', '--effort', 'max'])
    expect(pickerLabel('claude', { model: 'sonnet', effort: 'xhigh' })).toBe('Claude Sonnet 5.6 · Extra high')
  })

  it('invalid stored values fall back to the defaults', () => {
    expect(claudeModelArgs({ model: 'gpt-9', effort: 'turbo' })).toEqual(['--model', 'opus', '--effort', 'high'])
    // Not a level at all.
    expect(normalizeChoice('deepseek', { model: 'opus', effort: 'turbo' })).toEqual({ model: 'DeepSeek-V4.1-Flash', effort: 'low' })
    expect(normalizeChoice('deepseek', { model: 42 as unknown as string })).toEqual(defaultChoice('deepseek'))
    expect(piThinkingLevel(undefined, 'DeepSeek-V4.1-Flash')).toBe('low')
  })

  it.each([
    ['deepseek/deepseek-flash', ['off', 'low', 'high', 'max'], 'low'],
    ['DeepSeek-V4.1-Flash', ['off', 'low', 'high', 'max'], 'low'],
    ['deepseek/deepseek-v4-pro', ['off', 'high', 'max'], 'high'],
    ['moonshotai/kimi-k3.1-pro', ['low', 'high', 'max'], 'low'],
    ['minimax/MiniMax-M4', ['low', 'medium', 'high', 'xhigh', 'max'], 'low'],
    ['zai/glm-5.4', ['low', 'high', 'max'], 'low'],
    ['qwen/qwen4-max', ['off', 'low', 'high', 'xhigh'], 'low'],
    ['qwen/qwen3.8-flash', ['off', 'low', 'medium', 'xhigh'], 'low'],
    ['openai/gpt-6.2-sol', ['low', 'medium', 'high', 'xhigh', 'max'], 'low']
  ])('%s offers its own thinking levels', (model, levels, start) => {
    expect(models.effortsFor('deepseek', model).map((e) => e.id)).toEqual(levels)
    expect(normalizeChoice('deepseek', { model }).effort).toBe(start)
    for (const effort of levels) expect(piThinkingLevel(effort, model)).toBe(effort)
  })

  it('a level a model does not have becomes the next one up, else down: what Pi would run', () => {
    expect(piThinkingLevel('medium', 'moonshotai/kimi-k3.1-pro')).toBe('high')
    expect(piThinkingLevel('off', 'zai/glm-5.4')).toBe('low')
    expect(piThinkingLevel('max', 'qwen/qwen4-max')).toBe('xhigh')
    expect(pickerLabel('deepseek', { model: 'minimax/MiniMax-M4', effort: 'xhigh' })).toContain('Extra high')
    // A model that does not think has nothing to choose.
    expect(models.effortsFor('deepseek', 'groq/llama-3.3-70b-versatile')).toEqual([])
    expect(piThinkingLevel('high', 'groq/llama-3.3-70b-versatile')).toBe('off')
  })

  it('DeepSeek on the user\'s own server: its real levels, and a level saved while Tinihero sent none counts as Off', () => {
    const own = 'helm-custom/bleeding_edge'
    expect(models.effortsFor('deepseek', own).map((e) => e.label)).toEqual(['Off', 'Low', 'High', 'Max'])
    for (const old of [undefined, '', 'off', 'minimal', 'low', 'medium', 'high', 'max']) {
      const choice = normalizeChoice('deepseek', { model: own, ...(old === undefined ? {} : { effort: old }) })
      expect(choice.effort).toBe('off')
      expect(piThinkingLevel(old, own)).toBe('off')
      expect(models.effortOption('deepseek', old, own).label).toBe('Off')
    }
    // What a pick stores survives a restart, and is sent under DeepSeek's own name.
    for (const [typed, sent, label] of [['off', 'off', 'Off'], ['low', 'low', 'Low'], ['High', 'high', 'High'], ['ma', 'max', 'Max']] as const) {
      const picked = parseEffort('deepseek', typed, own)!
      expect(normalizeChoice('deepseek', normalizeChoice('deepseek', { model: own, effort: picked })).effort).toBe(picked)
      expect(piThinkingLevel(picked, own)).toBe(sent)
      expect(pickerLabel('deepseek', { model: own, effort: picked })).toContain(label)
      // Another model keeps the level; coming from another model never switches thinking on.
      expect(normalizeChoice('deepseek', { model: 'DeepSeek-V4.1-Flash', effort: picked }).effort).toBe(sent)
      expect(normalizeChoice('deepseek', { model: own, effort: sent }).effort).toBe('off')
    }
    expect(parseEffort('deepseek', 'medium', own)).toBeUndefined()
  })

  it('a model Tinihero knows nothing about, on the user\'s own server: three levels, and one saved while none was sent counts as Off', () => {
    const own = 'helm-custom/zz-test'
    expect(models.effortsFor('deepseek', own).map((e) => e.label)).toEqual(['Off', 'Low', 'Medium', 'High'])
    for (const old of [undefined, 'low', 'minimal', 'high']) expect(piThinkingLevel(old, own)).toBe('off')
    for (const level of ['low', 'medium', 'high']) expect(piThinkingLevel(parseEffort('deepseek', level, own), own)).toBe(level)
  })

  it('a model its maker listed after this app was made: no level is offered, and none is said to be on', () => {
    for (const id of ['moonshotai/zz-new', 'openai/zz-new', 'moonshotai-plan/zz-new']) {
      expect([models.effortsFor('deepseek', id), models.levelsUnknown('deepseek', id), models.effortName('deepseek', 'high', id), piThinkingLevel('high', id)]).toEqual([[], true, undefined, 'off'])
    }
    for (const id of ['openai/gpt-5', 'helm-custom/zz-test', models.MODELS.deepseek.defaultModel]) expect(models.levelsUnknown('deepseek', id), id).toBe(false)
  })

  it('a stored level is always read back as itself: what the /effort rows and a model change pass', () => {
    const ids = ['helm-custom/bleeding_edge', 'helm-custom/zz-test', models.MODELS.deepseek.defaultModel, ...Object.keys(PI_MODEL_FACTS)]
    const all = [...ids.map((id) => ['deepseek', id] as const), ...(['claude', 'cli'] as const).flatMap((b) => models.MODELS[b].models.map((m) => [b, m.id] as const))]
    for (const [brain, id] of all) for (const e of models.effortsFor(brain, id)) {
      expect(parseEffort(brain, e.id, id), `${id} ${e.id}`).toBe(e.id)
      expect(parseEffort(brain, e.label, id), `${id} ${e.label}`).toBe(e.id)
      expect(models.effortName(brain, e.id, id)).toBe(e.label)
    }
  })

  it('Google AI and Copilot get the nearest level below one they do not have, as the program does', () => {
    models.applyBrainSetup({ claude: { path: null, loggedIn: false, auth: 'login' }, keys: [], gate: true, pi: true, gitBash: true, subscriptions: {
      gemini: { installed: true, connected: true, models: [{ id: 'zz-1', label: 'ZZ 1', hint: '', efforts: ['low', 'medium', 'high', 'xhigh'] }] },
      copilot: { installed: true, connected: true, models: [{ id: 'zz-2', label: 'ZZ 2', hint: '', efforts: [] }] }
    } as never })
    expect(models.effortOption('cli', 'max', 'gemini/zz-1').id).toBe('xhigh')
    expect(models.effortOption('cli', undefined, 'gemini/zz-1').id).toBe('medium')
    expect(models.effortsFor('cli', 'copilot/zz-2')).toEqual([])
    models.applyBrainSetup({ claude: { path: '/x', loggedIn: true, auth: 'login' }, keys: [], gate: true, pi: true, gitBash: true })
  })

  it('/effort argument parsing: ids, labels, prefixes', () => {
    expect(parseEffort('claude', 'High')).toBe('high')
    expect(parseEffort('claude', 'extra high')).toBe('xhigh')
    expect(parseEffort('claude', 'x-high')).toBe('xhigh')
    expect(parseEffort('claude', 'ma')).toBe('max')
    expect(parseEffort('claude', 'me')).toBe('medium')
    expect(parseEffort('claude', 'm')).toBeUndefined() // medium or max: ambiguous
    expect(parseEffort('claude', 'off')).toBeUndefined()
    expect(parseEffort('deepseek', 'off')).toBe('off')
    expect(parseEffort('deepseek', 'ma')).toBe('max')
    expect(parseEffort('deepseek', 'min', 'openai/gpt-5')).toBe('minimal')
    expect(parseEffort('deepseek', '')).toBeUndefined()
  })
})

describe('Pi models Pi itself renamed (Pi 1.x catalog)', () => {
  it('a saved DeepSeek V4 Flash choice runs as deepseek-flash', async () => {
    const { currentPiModel, PROVIDERS } = await import('./providers')
    expect(currentPiModel('deepseek/deepseek-v4-flash')).toBe('deepseek/deepseek-flash')
    expect(currentPiModel('deepseek/deepseek-v4-pro')).toBe('deepseek/deepseek-v4-pro')
    expect(currentPiModel(undefined)).toBeUndefined()
    expect(normalizeChoice('deepseek', { model: 'deepseek/deepseek-v4-flash', effort: 'high' })).toEqual({ model: 'deepseek/deepseek-flash', effort: 'high' })
    // The picker offers only ids Pi 1.5.1's catalog has (checked with `pi --list-models`).
    expect(PROVIDERS.find((p) => p.id === 'deepseek')!.models.map((m) => m.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro'])
  })
})

describe('Claude Code 2.1.355 on Max', () => {
  const full = ['low', 'medium', 'high', 'xhigh', 'max']
  it.each([
    ['opus', 'Opus 5.6', full],
    ['sonnet', 'Sonnet 5.6', full],
    ['fable', 'Fable 5.2', full],
    ['haiku', 'Haiku 5.5', full],
    ['claude-opus-5-5', 'Opus 5.5', full],
    ['claude-sonnet-5-5', 'Sonnet 5.5', full],
    ['claude-fable-5-1', 'Fable 5.1', full],
    ['claude-opus-5', 'Opus 5', full],
    ['claude-sonnet-5', 'Sonnet 5', full],
    ['claude-fable-5', 'Fable 5', full],
    ['claude-opus-4-8', 'Opus 4.8', full],
    ['claude-opus-4-7', 'Opus 4.7', full],
    ['claude-opus-4-6', 'Opus 4.6', ['low', 'medium', 'high', 'max']],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5', []]
  ] as const)('%s keeps its own id, label and effort choices', (model, short, levels) => {
    expect(models.modelOption('claude', model)).toMatchObject({ id: model, short, label: `Claude ${short}`, group: 'Anthropic' })
    expect(models.effortsFor('claude', model).map((e) => e.id)).toEqual(levels)
    expect(models.retiredModelNote('claude', model)).toBeUndefined()
    for (const effort of levels) expect(claudeModelArgs({ model, effort })).toEqual(['--model', model, '--effort', effort])
  })

  it('switching models drops unsupported levels and omits the flag for Haiku 4.5', () => {
    const model = 'claude-haiku-4-5-20251001'
    expect(claudeModelArgs({ model, effort: 'max' })).toEqual(['--model', model])
    expect(pickerLabel('claude', { model })).toBe('Claude Haiku 4.5')
    expect(parseEffort('claude', 'high', model)).toBeUndefined()
    expect(claudeModelArgs({ model: 'claude-opus-4-6', effort: 'xhigh' })).toEqual(['--model', 'claude-opus-4-6', '--effort', 'high'])
    expect(normalizeChoice('claude', { model: 'opus', effort: '' }).effort).toBe('high')
  })

  it('a retired id runs the newest model of its family, with one plain line', () => {
    expect(claudeModelArgs({ model: 'claude-opus-4-1', effort: 'max' })).toEqual(['--model', 'opus', '--effort', 'max'])
    expect(normalizeChoice('claude', { model: 'claude-sonnet-4-0' }).model).toBe('sonnet')
    expect(normalizeChoice('claude', { model: 'nonsense' }).model).toBe('opus')
    expect(models.retiredModelNote('claude', 'claude-opus-4-1')).toBe('Opus 4.1 is no longer offered, so this task now uses Opus 5.6.')
    expect(models.retiredModelNote('deepseek', 'claude-opus-4-1')).toBeUndefined()
  })
})

describe('model menu by provider', () => {
  const base: BrainSetup = { claude: { path: '/c', loggedIn: true, auth: 'login' }, keys: [], gate: false, pi: true, gitBash: true }
  it('orders Anthropic, OpenAI, OpenRouter, Your own API; a provider with nothing connected gets one Connect row', () => {
    models.applyBrainSetup({ ...base, keys: ['openai'] })
    const menu = models.modelMenu(['claude', 'deepseek'])
    expect(menu.map((s) => s.group)).toEqual(['Anthropic', 'OpenAI', 'OpenRouter', 'Your own API'])
    expect(menu[0]!.rows).toHaveLength(14)
    expect(menu[1]!.rows.slice(0, 4).map((r) => r.model.id)).toEqual(['openai/gpt-6.3-astra', 'openai/gpt-6.2-sol', 'openai/gpt-6.1-terra', 'openai/gpt-6-luna'])
    expect(menu[2]!.connect?.label).toBe('Connect OpenRouter')
    expect(menu[3]!.connect?.label).toBe('Add your own API')
  })
  it('OpenRouter: free models first, marked Free, then a short newest list; the gate sits under Your own API', () => {
    const free = Array.from({ length: 10 }, (_, i) => ({ id: `lab/free-${i}:free`, name: `Free ${i}`, free: true, context: 0 }))
    const paid = Array.from({ length: 30 }, (_, i) => ({ id: `lab/paid-${i}`, name: `Paid ${i}`, free: false, context: 0 }))
    models.applyBrainSetup({ ...base, claude: { path: null, loggedIn: false, auth: 'login' }, keys: ['openrouter'], gate: true, openrouter: { models: [...free, ...paid] } })
    const menu = models.modelMenu(['deepseek'])
    expect(menu[0]!.connect?.label).toBe('Connect Anthropic')
    const or = menu.find((s) => s.group === 'OpenRouter')!
    // None of the makers Helm leads with here: a short part of the list instead, free first.
    expect(or.rows.length).toBe(10)
    expect(or.rows.every((r) => r.model.label.endsWith('(Free)') && r.model.hint.startsWith('Free'))).toBe(true)
    expect(menu.find((s) => s.group === 'Your own API')!.rows.map((r) => r.model.id)).toEqual(['DeepSeek-V4.1-Flash'])
  })
  it('OpenRouter search row: finds any model of the live list, a picked one keeps its name and its key', () => {
    const list = [
      { id: 'lab/tiny:free', name: 'Lab Tiny', free: true, context: 0 },
      ...Array.from({ length: 30 }, (_, i) => ({ id: `lab/paid-${i}`, name: `Paid ${i}`, free: false, context: 0 })),
      { id: 'far/hidden-gem', name: 'Far Hidden Gem', free: false, context: 0 }
    ]
    models.applyBrainSetup({ ...base, claude: { path: null, loggedIn: false, auth: 'login' }, keys: ['openrouter'], gate: false, openrouter: { models: list } })
    expect(models.openRouterSearchable()).toBe(true)
    // Not in the short list, found by the search (any word order, name or id).
    expect(models.modelMenu(['deepseek']).find((s) => s.group === 'OpenRouter')!.rows.some((r) => r.model.id === 'openrouter/far/hidden-gem')).toBe(false)
    expect(models.searchOpenRouter('gem hidden').map((m) => m.id)).toEqual(['openrouter/far/hidden-gem'])
    expect(models.searchOpenRouter('far/').map((m) => m.label)).toEqual(['Far Hidden Gem'])
    expect(models.searchOpenRouter('free').map((m) => m.label)).toEqual(['Lab Tiny (Free)'])
    expect(models.searchOpenRouter('paid', 5).length).toBe(5)
    expect(models.searchOpenRouter('   ')).toEqual([])
    expect(models.searchOpenRouter('nothing-like-this')).toEqual([])
    // The model in use is listed even when it is not in the short list, and only then.
    const listed = (picked?: string) => models.listedModels('deepseek', picked).filter((m) => m.id === 'openrouter/far/hidden-gem').length
    expect([listed(), listed('openrouter/far/hidden-gem')]).toEqual([0, 1])
    expect(models.listedModels('deepseek', 'openrouter/lab/tiny:free')).toBe(models.MODELS.deepseek.models)
    // Picked from the search: the chat keeps it, the chip names it, the OpenRouter key goes with it.
    expect(normalizeChoice('deepseek', { model: 'openrouter/far/hidden-gem' }).model).toBe('openrouter/far/hidden-gem')
    expect(models.modelOption('deepseek', 'openrouter/far/hidden-gem').label).toBe('Far Hidden Gem')
    expect(models.PI_MODEL_PROVIDER.get('openrouter/far/hidden-gem')).toBe('openrouter')
    // No key: no search row.
    models.applyBrainSetup({ ...base, keys: ['openai'] })
    expect(models.openRouterSearchable()).toBe(false)
    expect(models.searchOpenRouter('gem')).toEqual([])
  })
})
