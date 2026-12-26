/** The end of the welcome: the setup is saved (once), and the Hero is made if they want one. */
import { DOT_NAME } from '@shared/edition'
import { explainBilling } from '../../lib/key-billing'
import type { Controller } from '../../state/controller'
import { chatAi, pickedAi } from '../../features/dots/DotModelPicker'
import { firstHero } from '../../features/dots/store'
import { setModel } from '../settings/SettingsView'
import { heroName, type WelcomeDraft } from './draft'
import type { StartChoice } from './model'

/**
 * Main keeps one Hero per welcome (`welcome` in DotCreateInput), so a second try after a crash gets the same one back.
 * Answers its id.
 */
export async function makeHero(ctl: Controller, draft: WelcomeDraft, runsOn: StartChoice | undefined): Promise<string> {
  return firstHero(heroName(draft), { color: draft.color, shape: 'circle', body: draft.body }, runsOn && pickedAi(ctl, chatAi(ctl), runsOn.brain, runsOn.id))
}

/** Saves the name and what new chats start on, then the app is there. After the set-up chat all of it is saved already. */
export async function openApp(ctl: Controller, name: string, start: StartChoice | undefined): Promise<void> {
  const you = name.trim()
  const { settings: now } = ctl.state
  if (now.profile.onboarded) {
    if (you !== now.profile.name) ctl.dispatch({ type: 'settings/set', settings: { ...now, profile: { ...now.profile, name: you } } })
    return
  }
  const saved = await ctl.host.finishOnboarding?.(you, '')
  // The look they picked a moment ago may not be on disk yet.
  const settings = { ...(saved ?? now), appearance: now.appearance, profile: { ...(saved ?? now).profile, name: you, onboarded: true } }
  const billKey = !!start && start.brain === 'deepseek' && explainBilling(ctl, start.id)
  const general = { ...settings.general, startModel: start ? 'auto' as const : 'none' as const, ...(start ? { defaultBrain: start.brain } : {}) }
  ctl.dispatch({ type: 'settings/set', settings: start ? setModel({ ...settings, general }, start.brain, { model: start.id }, billKey) : { ...settings, general } })
  if (start) ctl.dispatch({ type: 'chat/set-brain', id: null, brain: start.brain })
}

export const COULD_NOT = `Tinihero could not make your ${DOT_NAME.Dot}. Try again.`
