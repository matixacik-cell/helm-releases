import type { Decided } from '@shared/private-command'
import type { ComputerService, VoiceJob } from '../computer/service'

// The pilot only opens the caller's destination. It cannot supply any part
// of the fill, including the target app, by changing its reply or the page.
export async function navigate(service: ComputerService, chat: string, request: Decided, voice: VoiceJob) {
  const name = request.open
  if (!name) return
  const native = voice.targets.match(name)
  const app = native ?? voice.targets.browserName
  if (!app) return
  const goal = native ? 'Open ' + app : 'Go to ' + name +
    (request.intent.kind === 'login' ? ' sign-in page' : '') + ' in ' + app + '. Stop before entering anything in the form.'
  const result = await service.runVoice(chat, goal, app, {
    ...voice, history: '', typed: true, canDelegate: true,
    target: native ? { app, open: 'o ' + app, exact: true, appOnly: true } : { app, web: true },
    event(e) { if (e.type === 'step-finished' || e.type === 'step-started') voice.event(e) }
  })
  if (!result.isError && !result.image) return app
}
