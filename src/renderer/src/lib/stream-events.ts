import type { EngineEvent } from '@shared/engine'

type TextDelta = Extract<EngineEvent, { type: 'text-delta' }>

const TEXT_UPDATE_MS = 32

/** Show the start of each message immediately, then batch its text updates. */
export function streamEvents(emit: (event: EngineEvent) => void) {
  const active = new Map<string, string>()
  let pending: TextDelta[] = []
  let timeout: ReturnType<typeof setTimeout> | undefined

  const flush = () => {
    if (timeout !== undefined) clearTimeout(timeout)
    timeout = undefined
    const queued = pending
    pending = []
    for (const event of queued) emit(event)
  }

  return {
    push(event: EngineEvent) {
      if (event.type !== 'text-delta') {
        flush()
        if (event.type === 'message-done' || event.type === 'turn-done') active.delete(event.chatId)
        emit(event)
        return
      }
      if (active.get(event.chatId) !== event.messageId) {
        flush()
        active.set(event.chatId, event.messageId)
        emit(event)
        return
      }
      const last = pending.at(-1)
      if (last?.chatId === event.chatId && last.messageId === event.messageId) {
        last.text += event.text
      } else {
        pending.push({ ...event })
      }
      timeout ??= setTimeout(flush, TEXT_UPDATE_MS)
    },
    flush
  }
}
