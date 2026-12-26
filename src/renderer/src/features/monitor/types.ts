/**
 * Task monitor data saved with each chat (`Chat.monitor`, localStorage with the
 * rest of the chat). Everything else the panel shows is derived from the chat's
 * timeline (see model.ts), so it survives reopening the chat.
 */
import type { TodoStatus } from '@shared/engine'

export type PlanStatus = Exclude<TodoStatus, 'removed'>

export interface PlanItem {
  id: string
  text: string
  status: PlanStatus
  /** Epoch ms it went in_progress / done (the panel shows how long a step took). */
  startedAt?: number
  doneAt?: number
}

/** "Where we left off": made once per idle chat (per number of finished turns), then cached. */
export interface Recap {
  text: string
  /** Finished turns when it was made: a new turn makes it stale. */
  turns: number
  at: number
  /** 'brain' = the chat's brain wrote it; 'answer' = taken from the last answer (no AI call). */
  by: 'brain' | 'answer'
}

/** A source the user added with "+" (told to the brain with the user's next message). */
export interface AddedSource {
  id: string
  kind: 'url' | 'file'
  /** The URL or the absolute file path. */
  value: string
  at: number
}

export interface ChatMonitor {
  plan?: PlanItem[]
  /** The message whose job last touched the plan: a later job without one does not show it as its own. */
  planJob?: string | undefined
  recap?: Recap
  sources?: AddedSource[]
  /** The panel is open on this chat (undefined = Settings > Task monitor's default). */
  open?: boolean
  /** Helm opened the panel by itself for this one job (the user's message's id). The user's own `open` always wins. */
  openedFor?: string
}
