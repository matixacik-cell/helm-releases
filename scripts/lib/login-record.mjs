// Exercise the actual renderer persistence boundary without an Electron window.
import { applyEvent } from '../../src/renderer/src/lib/timeline.ts'
import { savedChat } from '../../src/renderer/src/lib/saved-chat.ts'

export function loginRecord(events) {
  const initial = { id: 'chat', title: 'Private fill', timeline: [], projectId: null, brain: 'deepseek', access: 'full', running: true }
  const chat = events.reduce((c, event) => applyEvent(c, event), initial)
  return JSON.stringify({ timeline: chat.timeline, record: savedChat(chat) })
}
