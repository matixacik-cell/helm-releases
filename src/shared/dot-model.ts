/**
 * The model a Dot runs on: may it bill a key, and can it answer right now? One place for main,
 * the window and the tests.
 *
 * A personal API key is money, so a Dot carries its own yes for it (`Dot.keyModel`): set only when its
 * owner picked that exact model for that Dot on screen, dropped with any other change of model. A Dot
 * made or changed by another Dot never has one.
 */
import type { Dot } from './dots'
import { modelOption } from './models'
import { planChatsOnly } from './api-key-providers'
import { billsKey, brainReady, currentPiModel, planOf, type BrainSetup } from './providers'
import { DOT_NAME } from './edition'

type DotAi = Pick<Dot, 'brain' | 'model' | 'keyModel'>

/** The model this Dot may bill a key for: its own model with the owner's yes, else nothing. */
export function dotKeyModel(dot: DotAi): string | undefined {
  if (dot.brain !== 'deepseek' || !dot.model || !dot.keyModel || planOf(dot.model)) return undefined
  const model = currentPiModel(dot.model)
  return currentPiModel(dot.keyModel) === model ? model : undefined
}

/** The words for a key model nobody allowed yet (main's refusal and the Dot's panel say the same). */
export const DOT_KEY_NEEDS_PICK = `This model bills your API key. Choose it for this ${DOT_NAME.Dot} to allow that, or choose another model.`

/** A maker's monthly plan never runs a Dot, whoever picks it (the maker's own rule). */
export const dotPlanProblem = (dot: Pick<Dot, 'brain' | 'model'>): string | undefined => {
  const plan = planOf(dot.model)
  return plan && `${planChatsOnly(plan)} Choose another model for this ${DOT_NAME.Dot}.`
}

/** It has no model of its own and nothing it could fall back on: it says what it needs instead of failing. */
export const dotNeedsModel = (setup: BrainSetup | null | undefined, dot: DotAi): boolean =>
  !!setup && !dot.model && !brainReady(setup, dot.brain)

/** Why this Dot cannot answer on its model right now, in one plain line. undefined = it can (or it is not known yet). */
export function dotModelProblem(setup: BrainSetup | null | undefined, dot: DotAi): string | undefined {
  if (!setup || !dot.model) return undefined
  const plan = dotPlanProblem(dot)
  if (plan) return plan
  if (!brainReady(setup, dot.brain, dot.brain === 'deepseek' ? currentPiModel(dot.model) : dot.model)) {
    if (dot.brain === 'claude') return 'Claude is not signed in on this computer. Sign in, or choose another model.'
    if (dot.brain === 'cli') return `${modelOption('cli', dot.model).label} needs a plan that is not connected. Connect it, or choose another model.`
    return `This ${DOT_NAME.Dot}’s model is not available any more. Choose another model.`
  }
  if (dot.brain === 'deepseek' && billsKey(setup, dot.model) && !dotKeyModel(dot)) return DOT_KEY_NEEDS_PICK
  return undefined
}
