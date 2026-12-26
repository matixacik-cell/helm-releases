/** Renderer snapshot of the last confirmed conversation boundary before a send. */
export interface ContextRecovery {
  sessionId: string
  /** Bounded history for the replacement session. */
  note: string
  /** Characters of the normal send's old-session recap to replace. */
  replacePrefix: number
  headroom?: {
    /** Maximum tokens the history can occupy once the new prompt and a work step are reserved. */
    historyLimit: number
    canCompact: boolean
    fixed: number
  }
}

/** Match explicit input-limit errors, before adapters turn them into friendly messages. */
export function isContextOverflow(message: string): boolean {
  return /\b(?:context_length_exceeded|context_window_exceeded|prompt_too_long|input_too_long)\b|\b(?:maximum context length|context (?:window|length|limit) (?:was )?(?:exceeded|overflow)|exceed(?:s|ed)? (?:the |its |your )?(?:model['’]s )?(?:maximum )?context (?:window|length|limit)|(?:prompt|input) (?:is )?too long)\b/i.test(message)
}
