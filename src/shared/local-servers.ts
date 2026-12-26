import type { LoginId } from './subscriptions'

/** Model programs that run on this computer: where they answer, and what one said it has. No key, no cost. */
export const LOCAL_SERVERS = [
  { id: 'ollama', label: 'Ollama', address: 'http://127.0.0.1:11434' },
  { id: 'lmstudio', label: 'LM Studio', address: 'http://127.0.0.1:1234' }
] as const

/** What the welcome looks at by itself: each plan's own program, and the servers above. */
export type ScanSource = LoginId | 'local'

export type LocalServerId = (typeof LOCAL_SERVERS)[number]['id']
export const localServer = (id: string | undefined) => LOCAL_SERVERS.find((s) => s.id === id)

export interface LocalModel {
  /** The name the server knows it by ("qwen3:8b"). */
  id: string
  images?: boolean
  /** The server says it cannot use tools: it can only talk. */
  tools?: false
  /** How much it reads at once, when the server says. */
  context?: number
}

/** One that answered. `off` = the person told Tinihero to stop using it: its models are not offered. */
export interface LocalServerState {
  address: string
  models: LocalModel[]
  off?: true
}
/** Only servers that answered the last look. */
export type LocalServers = Partial<Record<LocalServerId, LocalServerState>>

/** Its models may be used: it answered, has at least one and was not switched off. */
export const localReady = (s: LocalServerState | undefined): s is LocalServerState => !!s && !s.off && s.models.length > 0
