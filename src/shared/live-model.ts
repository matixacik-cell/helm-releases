import type { BrainId } from './engine'
import { MODELS } from './models'
import { parseSubscriptionModel, subscriptionInfo } from './subscriptions'

type Listed = { id: string; hint: string }

// Use the same catalog as the picker, including live subscription model lists.
// Never cross provider boundaries or enable a paid speed add-on.
export function liveFastModel(brain: BrainId, selected: string, models: readonly Listed[] = MODELS[brain].models) {
  if (brain === 'claude') return 'haiku'
  if (!selected.includes('/')) return selected
  const prefix = selected.slice(0, selected.indexOf('/') + 1)
  let list = models.filter(m => m.id.startsWith(prefix))
  const sub = parseSubscriptionModel(selected)?.sub
  if (sub && (!list.length || (list.length === 1 && list[0]?.hint === 'Your ChatGPT plan'))) list = subscriptionInfo(sub)!.models.map(m => ({ ...m, id: prefix + m.id }))
  list = list.filter(m => !/sonnet|opus/i.test(m.id))
  // Someone on a free OpenRouter model is never moved to one that bills.
  if (prefix === 'openrouter/' && /[:/]free$/.test(selected)) list = list.filter(m => /[:/]free$/.test(m.id))
  const rank = (m: Listed) => {
    const label = m.id + ' ' + m.hint
    if (/quickest|fastest|luna|flash[- ]lite|nano|haiku/i.test(label)) return 3
    if (/\bfast\b|flash|\bmini\b|terra|neon|instant/i.test(label)) return 2
    return 0
  }
  return list.sort((a, b) => rank(b) - rank(a))[0]?.id ?? selected
}

export function liveChoice(brain: BrainId, model: string) {
  return { model, effort: brain === 'deepseek' ? 'off' : 'low', liveMode: 'fast' as const }
}
