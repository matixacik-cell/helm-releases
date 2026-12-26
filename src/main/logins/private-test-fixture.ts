import { randomUUID } from 'node:crypto'
import type { EngineEvent } from '@shared/engine'
import type { ComputerService } from '../computer/service'
import type { SpeechTargets } from '../computer/live/spoken-target'
import { LiveTrace } from '../computer/live/timing'

// Exercise the local executor as a final Live request while retaining a
// promise for tests that need to wait through a private login or form.
export async function runPrivateFixture(service: ComputerService, words: string,
  access: 'ask' | 'full', targets: SpeechTargets, emit: (event: EngineEvent) => void) {
  const chatId = 'chat'
  service.onTurnStart(chatId)
  const trace = new LiveTrace(randomUUID(), 'unknown', line => service.logPhase(line))
  trace.mark('message_sent')
  const show = (text: string) => emit({ type: 'message-done', chatId, messageId: randomUUID(), text })
  try {
    let result = await service.runPrivate(chatId, words, {
      final: true, access, targets, target: {}, history: '', trace,
      card() {}, answered() {}, event() {}
    })
    while (result?.next) {
      show(result.text)
      if (!await result.next.ready || service.cancelled(chatId)) {
        emit({ type: 'turn-done', chatId, reason: service.cancelled(chatId) ? 'cancelled' : 'complete' })
        return result
      }
      result = await result.next.go()
    }
    if (result && !service.cancelled(chatId)) show(result.text)
    if (result) emit({ type: 'turn-done', chatId, reason: result.isError ? 'error' : 'complete' })
    return result
  } finally { service.onTurnEnd(chatId) }
}
