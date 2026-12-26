/**
 * "New site": a new task whose composer starts with the
 * Sites chip and the template gallery above it. A no-folder task, or the
 * workspace the user is in. Nothing is sent until the user presses Send.
 */
import { setComposerPrefill } from '../../state/composer-prefill'
import { preloadCovers } from './thumbs'
import type { Controller } from '../../state/controller'

type DraftHost = Pick<Controller, 'setUi' | 'dispatch'>

export function startSiteDraft(ctl: DraftHost): void {
  void preloadCovers('landing')
  setComposerPrefill({ text: '', attachments: [], intent: 'sites', gallery: true })
  ctl.setUi({ sidebarMode: 'all', query: '', inbox: false, page: null, pageProject: null })
  ctl.dispatch({ type: 'task/new' })
}
