import { beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { DOT_KEY_NEEDS_PICK, dotKeyModel, dotModelProblem } from '@shared/dot-model'
import { applyBrainSetup } from '@shared/models'
import type { BrainSetup } from '@shared/providers'
import type { DotView } from '@shared/dots'
import { choiceOf, INITIAL_STATE, newDotChat, reducer, type AppState } from '../../state/store'
import { chatAi, pickedAi } from './DotModelPicker'

const DS = 'deepseek/deepseek-v4.1-flash'
const setup = (over: Partial<BrainSetup> = {}): BrainSetup => ({
  claude: { path: '/claude', loggedIn: true, auth: 'login' }, keys: ['deepseek'], keyTails: { deepseek: '1234' },
  apiKeys: [{ provider: 'deepseek', tail: '1234', models: [{ id: DS.slice(9), label: 'DeepSeek V4.1 Flash', hint: '' }] }],
  gate: false, custom: null, pi: true, gitBash: true, ...over
} as BrainSetup)
const dot = (over: Partial<DotView> = {}): DotView => ({ id: 'zz', name: 'Scout', brain: 'claude', model: 'sonnet', effort: 'medium', dir: '/tmp/zz', ...over } as DotView)
const withChat = (v: DotView): AppState => {
  const chat = newDotChat(v)
  return { ...INITIAL_STATE, settings: DEFAULT_SETTINGS, chats: { [chat.id]: chat } }
}

describe('a Dot’s own model', () => {
  beforeAll(() => { applyBrainSetup(setup()) })

  it('changing it, or its effort, never touches the model for new chats', () => {
    const before = withChat(dot())
    // The effort picked with it comes along; without one the chat's carries over.
    const opus = reducer(before, { type: 'chat/set-model', id: 'dot_zz', brain: 'claude', model: 'opus', effort: 'high' })
    expect(choiceOf(opus, opus.chats.dot_zz!)).toMatchObject({ model: 'opus', effort: 'high' })
    expect(opus.settings.models).toEqual(before.settings.models)
    const moved = reducer(opus, { type: 'chat/set-model', id: 'dot_zz', brain: 'deepseek', model: DS })
    expect(choiceOf(moved, moved.chats.dot_zz!)).toMatchObject({ model: DS })
    expect(moved.settings.models).toEqual(before.settings.models)
    const thinking = reducer(moved, { type: 'chat/set-effort', id: 'dot_zz', effort: 'low' })
    expect(thinking.settings.models).toEqual(before.settings.models)
    // Its chat never carries the yes for a key: only main, from the Dot, does.
    expect(thinking.chats.dot_zz!.keyModel).toBeUndefined()
  })

  it('starts on the chat model without that chat’s yes for a key; a pick for this Dot is the yes', () => {
    const settings = { ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models, deepseek: { model: DS, effort: 'high', keyModel: DS } } }
    const state = { ...INITIAL_STATE, settings, draft: { ...INITIAL_STATE.draft, brain: 'deepseek' as const } }
    const from = chatAi({ state } as never)
    expect(from).toEqual({ brain: 'deepseek', model: DS, effort: 'high' })
    expect(pickedAi({ state, brains: setup() } as never, from, 'deepseek', DS).keyModel).toBe(DS)
    expect(pickedAi({ state, brains: setup() } as never, from, 'claude', 'haiku').keyModel).toBeUndefined()
  })

  it('the yes is for one model only', () => {
    expect(dotKeyModel(dot({ brain: 'deepseek', model: DS, keyModel: DS }))).toBe(DS)
    expect(dotKeyModel(dot({ brain: 'deepseek', model: DS, keyModel: 'openrouter/zz' }))).toBeUndefined()
    expect(dotKeyModel(dot({ keyModel: 'sonnet' }))).toBeUndefined()
  })

  it('says in plain words why it cannot run, and nothing when it can', () => {
    const mine = dot({ brain: 'deepseek', model: DS, keyModel: DS })
    expect(dotModelProblem(null, mine)).toBeUndefined()
    expect(dotModelProblem(setup(), mine)).toBeUndefined()
    expect(dotModelProblem(setup(), { ...mine, keyModel: undefined })).toBe(DOT_KEY_NEEDS_PICK)
    expect(dotModelProblem(setup({ keys: [], keyTails: {}, apiKeys: [] }), mine)).toMatch(/not available any more. Choose another model/)
    expect(dotModelProblem(setup({ claude: { path: '/claude', loggedIn: false, auth: 'login' } }), dot())).toMatch(/not signed in/)
    expect(dotModelProblem(setup(), dot({ brain: 'cli', model: 'chatgpt/zz-model' }))).toMatch(/plan that is not connected/)
  })
})
