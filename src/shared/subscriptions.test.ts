import { describe, expect, it } from 'vitest'
import { SUBSCRIPTIONS, fastTierFrom, fastTierOf, fastTooltip, subscriptionModels, type SubscriptionStates } from './subscriptions'

describe('ChatGPT Fast speed', () => {
  it('reads the tier from model/list (real 0.171 shapes)', () => {
    expect(fastTierFrom({ serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }] })).toEqual({ id: 'priority', speed: '2x', moreUsage: true })
    expect(fastTierFrom({ serviceTiers: [{ id: 'priority', name: 'Fast', description: '1.5x speed' }] })).toEqual({ id: 'priority', speed: '1.5x', moreUsage: false })
    expect(fastTierFrom({ serviceTiers: [{ id: 'flex', name: 'Flex', description: 'Slower, cheaper' }] })).toBeUndefined()
    expect(fastTierFrom({ serviceTiers: [] })).toBeUndefined()
    expect(fastTierFrom({})).toBeUndefined()
  })

  it('finds the chat model in the live list; other brains and unknown models get none', () => {
    const states: SubscriptionStates = {
      chatgpt: { installed: true, connected: true, models: [{ id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', hint: '', fast: { id: 'priority', speed: '2x', moreUsage: true } }, { id: 'gpt-5.5', label: 'GPT-5.5', hint: '' }] }
    }
    expect(fastTierOf(states, 'chatgpt/gpt-6.1-sol')).toEqual({ id: 'priority', speed: '2x', moreUsage: true })
    expect(fastTierOf(states, 'chatgpt/gpt-5.5')).toBeUndefined()
    expect(fastTierOf(states, 'chatgpt/nope')).toBeUndefined()
    expect(fastTierOf(states, 'opus')).toBeUndefined()
    expect(fastTierOf(undefined, 'chatgpt/gpt-6.1-sol')).toBeUndefined()
  })

  it('the tooltip says the speed and the real cost', () => {
    expect(fastTooltip({ id: 'priority', speed: '2x', moreUsage: true }, false)).toBe("Fast: answers come about 2x quicker. It uses up your ChatGPT plan's limits faster. Off: normal speed.")
    expect(fastTooltip({ id: 'priority', speed: '1.5x', moreUsage: false }, true)).toBe("Fast: answers come about 1.5x quicker. It may use up your ChatGPT plan's limits faster. On for this chat.")
  })
})

describe('live model lists replace the built-in ones', () => {
  it("a program's live list replaces Tinihero's built-in list (none of the built-in ids stay); no live list = the built-in newest", () => {
    const live: SubscriptionStates = {
      chatgpt: { installed: true, connected: true, models: [{ id: 'gpt-7-nova', label: 'GPT-7 Nova', hint: 'Newest' }, { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: 'Everyday' }] },
      gemini: { installed: true, connected: true, models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', hint: 'New' }] }
    }
    const ids = subscriptionModels(live).map((m) => m.id)
    expect(ids).toEqual(['chatgpt/gpt-7-nova', 'chatgpt/gpt-6.2-sol', 'gemini/gemini-4-neon'])
    const builtIn = SUBSCRIPTIONS.flatMap((s) => s.models.map((m) => `${s.id}/${m.id}`)).filter((id) => !ids.includes(id))
    for (const id of builtIn) expect(ids).not.toContain(id)
    // Connected, but the program gave no list: Helm's built-in newest, newest first.
    const none = subscriptionModels({ chatgpt: { installed: true, connected: true } }).map((m) => m.id)
    expect(none).toEqual(SUBSCRIPTIONS.find((s) => s.id === 'chatgpt')!.models.map((m) => `chatgpt/${m.id}`))
    expect(none[0]).toBe('chatgpt/gpt-6.3-astra')
  })

  it('every model of a long live list is there, in its order', () => {
    const models = Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, label: `M${i}`, hint: '' }))
    expect(subscriptionModels({ copilot: { installed: true, connected: true, models } }).map((m) => m.id)).toEqual(
      models.map((m) => `copilot/${m.id}`)
    )
  })
})
