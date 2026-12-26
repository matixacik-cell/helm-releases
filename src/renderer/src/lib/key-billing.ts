import { billsKey, needsOwnPick, type BrainSetup } from '@shared/providers'

/**
 * True = this pick must be kept as the user's own (`keyModel`): a model on an API key or on a maker's plan.
 * One notice about money across the picker and both settings panels. Never store a credential here.
 */
export function explainBilling(ctl: { brains: BrainSetup | null; showToast: (text: string) => void }, model: string) {
  if (!billsKey(ctl.brains, model)) return needsOwnPick(ctl.brains, model)
  try {
    if (localStorage.getItem('helm.keyBillingShown')) return true
    localStorage.setItem('helm.keyBillingShown', '1')
  } catch { /* Show the notice again if this window can't remember it. */ }
  ctl.showToast('This bills your API key, not your subscription.')
  return true
}
