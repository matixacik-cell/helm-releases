/**
 * "Create with Helm": a new task whose composer
 * holds the fill-in sentence "I want an automation that runs every [interval]
 * to [work]" behind the Automation chip. The brain then proposes the
 * automation with propose_automation; the user checks and saves it.
 */
import { emptySentence, type AutomationSentence } from '../../lib/intent'
import { setComposerPrefill } from '../../state/composer-prefill'
import type { Controller } from '../../state/controller'

type DraftHost = Pick<Controller, 'setUi' | 'dispatch'>

/** Open a new task with the sentence; `start` pre-fills some blanks (e.g. a picked template). */
export function startAutomationDraft(ctl: DraftHost, start: Partial<AutomationSentence> = {}): void {
  setComposerPrefill({ text: '', attachments: [], intent: 'automation', sentence: { ...emptySentence(), ...start } })
  ctl.setUi({ sidebarMode: 'all', query: '', inbox: false, page: null, pageProject: null })
  ctl.dispatch({ type: 'task/new' })
}
