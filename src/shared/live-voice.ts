import type { AccessMode } from './engine'

export const VOICE = {
  bubble: 'live:bubble', warm: 'live:warm', mute: 'live:mute', stop: 'live:stop', end: 'live:end', status: 'live:status', toggle: 'live:toggle', changed: 'live:changed', level: 'live:level',
  failed: 'live:failed', typed: 'live:typed', context: 'live:context', init: 'voice:init', input: 'voice:input', event: 'voice:event', command: 'voice:command'
} as const

export type VoiceLevels = [number, number, number, number]
export type VoiceState = 'idle' | 'listening' | 'working' | 'speaking' | 'muted'
export interface VoiceStatus {
  state: VoiceState
  chatId?: string
  access?: AccessMode
  ready?: boolean
  capturing?: boolean
  canStop?: boolean
  minutes: number
  denied?: boolean
  notice?: string
}
export interface VoiceControls {
  mute(muted: boolean): Promise<void>
  onLevel(fn: (value: VoiceLevels) => void): () => void
  stop(): Promise<void>
  end(): Promise<void>
}
export interface ComputerTurn {
  id: string
  words: string
  spoken?: true
  steps?: string[]
  reply?: string
  question?: string
  outcome?: 'stopped' | 'failed' | 'working'
}

/** An answer in plain words that keeps every line. When it is too long each
 * line gives up its middle, so no item of a list goes missing. */
export function outline(text: string, limit: number) {
  const cut = (line: string, n: number) =>
    line.length <= n ? line : line.slice(0, Math.ceil(n * 0.6)) + ' … ' + line.slice(Math.ceil(n * 0.6) + 3 - n)
  const lines = text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '').split('\n').map(line => line.replace(/[*_`#|>]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(line => /[\p{L}\p{N}]/u.test(line))
  let cap = Math.max(0, ...lines.map(line => line.length))
  const size = () => lines.reduce((sum, line) => sum + Math.min(line.length, cap) + 1, -1)
  while (cap > 24 && size() > limit) cap = Math.floor(cap * 0.9)
  return cut(lines.map(line => cut(line, cap)).join('\n'), limit)
}

export interface VoiceOwner {
  chatId: string
  access: AccessMode
  plan?: boolean
  history?: (ComputerTurn | string)[]
  brain?: import('./engine').BrainId
  model?: string
}
export interface VoiceApi extends VoiceControls {
  bubble?(chatId: string, id: string): void
  warm(): void
  failed(chatId: string, id: string, removed?: boolean): Promise<void>
  context(owner: VoiceOwner): Promise<void>
  /** 'hide': a password, shown to nobody. 'say': fine to show. Both are answered by Live itself. */
  typed?(chatId: string, text: string): Promise<'hide' | 'say' | undefined>
  status(): Promise<VoiceStatus | null>
  toggle(request?: VoiceOwner, pressedAt?: number): Promise<void>
  onStatus(fn: (s: VoiceStatus | null) => void): () => void
}

// Private, isolated call window. No chat API, app text or provider secrets.
export const REPLY_SAMPLE_RATE = 48000
export const VOICE_MODELS = {
  voice: { provider: '11labs', model: 'eleven_v4_turbo', voiceId: 'HHgUYJWWgtxj4ev19y6l', name: 'Sineád' }
} as const

export type VoiceLanguage = 'en' | 'sk'
export type VoiceEvent =
  | { type: 'capturing' | 'connected' | 'closed' | 'failed' | 'turn-end' }
  /** pause: how long the user was silent before these words, by the sound itself. */
  | { type: 'hearing'; speechStart?: number; pause?: number }
  /** The microphone has been quiet for a moment after the latest words. */
  | { type: 'still' }
  | { type: 'level'; value: VoiceLevels }
  | { type: 'words'; role: 'user' | 'assistant'; text: string; final: boolean; language?: VoiceLanguage }
  | { type: 'playing' | 'played' | 'voiced'; id: number }
  | { type: 'position'; id: number; seconds: number }
  | { type: 'measurement'; name: 'id' | 'speech-start' | 'speech-end' | 'credits' | 'speech-error' | 'policy'; value: string | number }
export type VoiceCommand =
  | { type: 'voicing'; packets: number; pauseId?: number }
  | { type: 'close' | 'quiet' | 'activate' } | { type: 'mute'; muted: boolean; generation: number } | { type: 'finished'; id: number } | { type: 'audio'; id: number; bytes: Uint8Array }
export type VoiceInit = { active: boolean; muted: boolean; generation: number; fixture?: Uint8Array }
export interface VoiceBridge {
  init(): Promise<VoiceInit>
  input(bytes: Uint8Array, capturedAt: number, generation: number): void
  event(e: VoiceEvent): void
  listen(fn: (command: VoiceCommand) => void): void
}
