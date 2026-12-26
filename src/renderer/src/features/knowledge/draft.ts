/**
 * "Tell Helm": a new task with this base attached from the start and the Tell
 * Helm chip. Nothing is sent until the person types; the chip adds one hidden
 * line naming the base (lib/intent.ts).
 */
import { setComposerPrefill } from '../../state/composer-prefill'
import type { Controller } from '../../state/controller'
import { setDraftBases } from './api'

type DraftHost = Pick<Controller, 'setUi' | 'dispatch'>

export function startTellHelmDraft(ctl: DraftHost, baseId: string): void {
  setDraftBases([baseId])
  setComposerPrefill({ text: '', attachments: [], intent: 'knowledge' })
  ctl.setUi({ sidebarMode: 'all', query: '', inbox: false, page: null, pageProject: null })
  ctl.dispatch({ type: 'task/new' })
}
