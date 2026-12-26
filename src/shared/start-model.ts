/**
 * What new chats start on for someone who never chose: a model they really connected,
 * never one that only looks like theirs. `HelmSettings.general.startModel` remembers how the start came about:
 *   'none'   = nothing was connected yet: the first thing that is becomes the start.
 *   'auto'   = Tinihero took it from what was connected; it moves only when it is gone and something new comes.
 *   'picked' = the person chose it, or a profile from before this had it: never changed here.
 * Pure data, used by the setup, the store and their tests.
 */
import { LEAD_MAKERS } from './api-key-providers'

import type { BrainId } from './engine'
import { MODELS } from './models'
import { pickerTabs, type PickerRow } from './model-picker'
import { localServer } from './local-servers'
import { CHAT_ONLY_HINT } from './openrouter'
import { anyBrainReady, brainReady, currentPiModel, piModelProvider, piModels, type BrainSetup } from './providers'

export type StartModel = 'none' | 'auto' | 'picked'

export interface StartRow {
  /** The connection it runs on (a maker's key and its login are two). */
  source: string
  row: PickerRow
}

/**
 * Every model that runs now, the one to start on first: the makers the app leads with, the user's own server,
 * ChatGPT, a signed-in Claude (on its usual default), then anything else, a model on this computer last. Needs `applyBrainSetup(setup)` first.
 */
export function startRows(setup: BrainSetup | null): StartRow[] {
  if (!setup) return []
  const all = pickerTabs(setup, ['claude', 'deepseek', 'cli']).filter((t) => t.connected).flatMap((t) =>
    t.rows.filter((r) => !r.model.older).map((row) => ({ maker: t.provider.id, source: `${t.provider.id}:${row.brain}`, row })))
  const rank = ({ maker, row }: (typeof all)[number]) => {
    // Free, but far smaller than what a login or a key gives: it leads only when it is all there is.
    if (localServer(row.model.id.split('/')[0])) return 14
    const lead = (LEAD_MAKERS as readonly string[]).indexOf(maker)
    return lead >= 0 ? lead : maker === 'custom' ? 10 : maker === 'openai' && row.brain === 'cli' ? 11 : row.brain === 'claude' ? 12 : 13
  }
  const later = ({ row }: (typeof all)[number]) =>
    row.model.hint === CHAT_ONLY_HINT || (row.brain === 'claude' && row.model.id !== MODELS.claude.defaultModel) ? 1 : 0
  return all.map((x, i) => ({ x, i })).sort((a, b) => rank(a.x) - rank(b.x) || later(a.x) - later(b.x) || a.i - b.i).map(({ x }) => ({ source: x.source, row: x.row }))
}

/** Its key, login or server is there. A model a maker stopped listing still counts: that is not a lost connection. */
export function modelConnected(setup: BrainSetup, brain: BrainId, model: string): boolean {
  if (brainReady(setup, brain, model)) return true
  const provider = brain === 'deepseek' ? piModelProvider(currentPiModel(model)) : undefined
  return !!provider && piModels(setup).some((m) => m.provider === provider)
}

/**
 * Nothing is connected, so no model may be shown as if it were his. A model that did work and whose program or
 * login is only missing for a moment is not "nothing": it stays, and says Offline.
 */
export function nothingConnected(setup: BrainSetup | null, start: StartModel | undefined, brain: BrainId): boolean {

  // Before the first check of this session: what the last one knew.
  if (!setup) return start === 'none'
  if (anyBrainReady(setup) || setup.keys.length > 0 || setup.gate) return false
  // A key does not go missing by itself: he removed it.
  if (start === 'none' || brain === 'deepseek') return true
  if (start !== 'auto') return false
  return brain === 'claude' ? !!setup.claude.path : Object.values(setup.subscriptions ?? {}).some((s) => s.installed)
}
