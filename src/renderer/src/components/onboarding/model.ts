/**
 * What the welcome starts with: the model of new chats, and the one the Hero runs on. They are the same, except when
 * the first is a maker's monthly plan: those may never run a Hero (the maker's own rule, shared/dot-model.ts), so it
 * takes the next one that may, or none yet.
 */
import { startRows } from '@shared/start-model'
import { dotPlanProblem } from '@shared/dot-model'
import type { BrainId } from '@shared/engine'
import type { BrainSetup } from '@shared/providers'

export interface StartChoice { id: string; brain: BrainId; label: string }

export function startChoices(brains: BrainSetup | null): StartChoice[] {
  return startRows(brains).map(({ row }) => ({ id: row.model.id, brain: row.brain, label: row.model.label }))
}
const mayRunHero = (c: StartChoice): boolean => !dotPlanProblem({ brain: c.brain, model: c.id })

export function startPicks(choices: StartChoice[]): { chat: StartChoice | undefined; hero: StartChoice | undefined } {
  const chat = choices[0]
  return { chat, hero: chat && mayRunHero(chat) ? chat : choices.find(mayRunHero) }
}
