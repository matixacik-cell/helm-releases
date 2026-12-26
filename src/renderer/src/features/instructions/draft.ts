/**
 * Instructions with Helm:
 * `startInstructionsDraft` opens a new task with the Instructions chip and a short
 * starter; the brain asks a few questions and proposes (propose_instructions).
 * "Edit first" on its card hands the proposal to Settings > Instructions, unsaved.
 */
import type { Sections } from '@shared/instructions'
import { setComposerPrefill } from '../../state/composer-prefill'
import type { Controller } from '../../state/controller'

type DraftHost = Pick<Controller, 'setUi' | 'dispatch'>

export const INSTRUCTIONS_STARTER = 'Help me set up my instructions'

export function startInstructionsDraft(ctl: DraftHost): void {
  setComposerPrefill({ text: INSTRUCTIONS_STARTER, attachments: [], intent: 'instructions' })
  ctl.dispatch({ type: 'settings/open', page: null })
  ctl.setUi({ sidebarMode: 'all', query: '', inbox: false, page: null, pageProject: null })
  ctl.dispatch({ type: 'task/new', projectId: null })
}

/** A proposal waiting for the Instructions page (Edit first). Taken once. */
let pending: Partial<Sections> | null = null
export const setInstructionsDraft = (s: Partial<Sections>): void => void (pending = s)
export function takeInstructionsDraft(): Partial<Sections> | null {
  const p = pending
  pending = null
  return p
}
