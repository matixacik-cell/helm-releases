import type { EngineEvent } from '@shared/engine'

type Overflow = Extract<EngineEvent, { type: 'error' }>
type End = Extract<EngineEvent, { type: 'turn-done' }>
type Compacted = Extract<EngineEvent, { type: 'compacted' }>

export function turnProducedOutput(event: EngineEvent): boolean {
  switch (event.type) {
    case 'tool-start': case 'tool-end': case 'approval-request': case 'approval-done':
    case 'steered': case 'text-delta': case 'message-done': case 'plan': case 'todos':
    case 'generated-image': case 'automation-proposal': case 'instructions-proposal':
      return true
    default:
      return false
  }
}

/** A single turn can recover only while no tool, approval, steer or reply has left the engine. */
export class ContextAttempt {
  phase: 'compact' | 'send' | 'fresh' = 'send'
  acted = false
  cancelled = false
  overflow?: Overflow
  end?: End
  compacted?: Compacted
  freshSession?: Extract<EngineEvent, { type: 'session' }>
  freshUsage?: Extract<EngineEvent, { type: 'usage' }>
  freshMark?: Extract<EngineEvent, { type: 'turn-mark' }>
  sessionReplaced = false

  intercept(event: EngineEvent): boolean {
    if (this.phase === 'fresh') return false
    if (this.phase === 'compact') {
      if (event.type === 'compacted') this.compacted = event
      if (event.type === 'turn-done') this.end = event
      // The user turn stays open. Internal compaction has its own lifecycle.
      return true
    }
    if (event.type === 'error') {
      if (event.contextOverflow && !event.fatal && !this.acted && !this.cancelled) {
        this.overflow = event
        return true
      }
      this.acted = true
    } else if (event.type === 'turn-done') {
      if (!this.overflow) return false
      this.end = event
      return true
    } else if (turnProducedOutput(event)) {
      this.acted = true
    }
    return false
  }
}
