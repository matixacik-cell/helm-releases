/** Dictation in the composer: the contract between the helper (main) and the UI. */

export const DICTATION_IPC = {
  status: 'dictation:status',
  request: 'dictation:request',
  openPrivacy: 'dictation:open-privacy',
  warm: 'dictation:warm',
  start: 'dictation:start',
  stop: 'dictation:stop',
  cancel: 'dictation:cancel',
  smart: 'dictation:smart',
  event: 'dictation:event',
  modelDownload: 'dictation:model-download',
  modelCancel: 'dictation:model-cancel',
  modelRemove: 'dictation:model-remove',
  model: 'dictation:model'
} as const

/** Windows' speech model: Whisper "base", multilingual. The checksum is Hugging Face's own record of the file (its LFS SHA-256). */
export const SPEECH_MODEL = {
  name: 'ggml-base.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
  sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
  bytes: 147_951_465
} as const

export const SPEECH_MODEL_MB = Math.round(SPEECH_MODEL.bytes / 1_000_000)

/** Windows' smart pass (the job Apple's model does on the Mac): Qwen 2.5 1.5B from Qwen's own page. Optional and separate: nothing depends on it. */
export const SMART_MODEL = {
  name: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
  url: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf',
  sha256: '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',
  bytes: 1117320736
}

export const SMART_MODEL_LABEL = 'Qwen 2.5 (1.5B)'

export type ModelKind = 'speech' | 'smart'

export interface SpeechModelStatus {
  state: 'missing' | 'downloading' | 'verifying' | 'ready' | 'failed'
  received: number
  total: number
  error?: 'network' | 'checksum' | 'disk'
}

/** Plain words for a failed download. */
export const MODEL_ERROR_TEXT: Record<NonNullable<SpeechModelStatus['error']>, string> = {
  network: 'The download stopped. Check your connection and try again; it picks up where it left off.',
  checksum: 'The downloaded file did not match, so Tinihero threw it away. Try again.',
  disk: 'There is not enough free space on this disk.'
}

export type Permission = 'granted' | 'denied' | 'undetermined' | 'restricted' | 'not-needed'
/** Whether Apple's on-device model can do the smart pass: off = Apple Intelligence is switched off. */
export type SmartState = 'available' | 'off' | 'not-ready' | 'unsupported'

export interface DictationStatus {
  available: boolean
  reason?: string
  mic: Permission
  /** Speech Recognition is only needed on macOS before 26 (the older engine). */
  speech: Permission
  engine: 'speechanalyzer' | 'sfspeech' | 'whisper' | 'none'
  smart: SmartState
  /** Windows only: the speech model that has to be downloaded once. */
  model?: SpeechModelStatus
  /** Windows only, when this processor can run it: the optional smart pass model. */
  smartModel?: SpeechModelStatus
}

export const NO_DICTATION: DictationStatus = { available: false, mic: 'undetermined', speech: 'not-needed', engine: 'none', smart: 'unsupported' }

export type DictationEvent =
  | { id: string; type: 'released' }
  | { id: string; type: 'started' }
  | { id: string; type: 'level'; v: number }
  | { id: string; type: 'partial'; finalized: string[]; volatile: string }
  | { id: string; type: 'preparing'; what: 'download'; language: string }
  | { id: string; type: 'final'; segments: string[]; stopMs: number }
  | { id: string; type: 'error'; code: DictationErrorCode }

export type DictationErrorCode = 'mic-denied' | 'speech-denied' | 'no-microphone' | 'mic-failed' | 'language-unsupported' | 'language-download-failed' | 'recognizer-failed' | 'model-missing' | 'model-failed' | 'unavailable' | 'failed'

/** Plain words for every failure the composer can show. */
export const ERROR_TEXT: Record<DictationErrorCode, string> = {
  'mic-denied': 'Tinihero needs your microphone to hear you.',
  'speech-denied': 'Tinihero needs Speech Recognition to turn your voice into text.',
  'no-microphone': 'No microphone found. Plug one in or pick one in System Settings.',
  'mic-failed': 'The microphone did not start. Try again.',
  'language-unsupported': 'That language has no on-device speech model on this Mac.',
  'language-download-failed': 'The speech model did not download. Check your connection and try again.',
  'recognizer-failed': 'Speech recognition stopped. Try again.',
  'model-missing': 'The speech model is not on this computer yet. Download it in Settings > Dictation.',
  'model-failed': 'The speech model could not be read. Download it again in Settings > Dictation.',
  unavailable: 'Dictation is not available on this computer yet.',
  failed: 'Dictation stopped. Try again.'
}

/** Failures whose wording names the Mac. */
const WIN_ERROR_TEXT: Partial<Record<DictationErrorCode, string>> = {
  'no-microphone': 'No microphone found. Plug one in or pick one in Windows Settings > System > Sound.',
  'language-unsupported': 'The speech model does not know that language.'
}

export const errorText = (code: DictationErrorCode, win: boolean): string => (win ? (WIN_ERROR_TEXT[code] ?? ERROR_TEXT[code]) : ERROR_TEXT[code])

export interface DictationStart {
  id: string
  language: string
  /** Words to listen for (the Word list in Settings > Dictation). */
  hints?: string[]
}

/** One line of "Common word corrections": what the mic writes -> what it should be. */
export interface WordFix {
  heard: string
  write: string
}

export const MAX_WORD_FIXES = 200

/** Tidy a saved list: whole, non-empty, no duplicates of what is heard. */
export function normalizeWordFixes(v: unknown): WordFix[] {
  if (!Array.isArray(v)) return []
  const seen = new Set<string>()
  const out: WordFix[] = []
  for (const it of v) {
    const r = (it ?? {}) as Record<string, unknown>
    const heard = typeof r.heard === 'string' ? r.heard.trim().slice(0, 80) : ''
    const write = typeof r.write === 'string' ? r.write.trim().slice(0, 80) : ''
    if (!heard || !write) continue
    const key = heard.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ heard, write })
    if (out.length >= MAX_WORD_FIXES) break
  }
  return out
}

/** The words a recognizer and the smart pass should expect. */
export const correctionHints = (fixes: readonly WordFix[]): string[] => [...new Set(fixes.map((f) => f.write).filter(Boolean))]

/** The smart pass's answer: `text` only when the guard accepted it. */
export type SmartResult = { ok: true; text: string; ms: number } | { ok: false; reason: string; ms: number }

export const DICTATION_LANGUAGES: { id: string; label: string }[] = [
  { id: 'auto', label: 'Automatic' },
  { id: 'en-US', label: 'English' },
  { id: 'sk-SK', label: 'Slovak' },
  { id: 'cs-CZ', label: 'Czech' },
  { id: 'de-DE', label: 'German' },
  { id: 'es-ES', label: 'Spanish' },
  { id: 'fr-FR', label: 'French' }
]

/* -------------------------------------------------------------- the hold-to-talk key */

export interface HoldKey {
  code: string
  alt: boolean
  ctrl: boolean
  meta: boolean
  shift: boolean
}

export const MAC_HOLD_KEY: HoldKey = { code: 'Space', alt: true, ctrl: false, meta: false, shift: false }
/** Alt+Space opens the window menu on Windows. */
export const WIN_HOLD_KEY: HoldKey = { code: 'Space', alt: false, ctrl: true, meta: false, shift: false }

export const defaultHoldKey = (win: boolean): HoldKey => (win ? WIN_HOLD_KEY : MAC_HOLD_KEY)

export function isHoldKey(v: unknown): v is HoldKey {
  if (!v || typeof v !== 'object') return false
  const k = v as Record<string, unknown>
  return typeof k.code === 'string' && k.code.length > 0 && ['alt', 'ctrl', 'meta', 'shift'].every((m) => typeof k[m] === 'boolean')
}

export function sameHoldKey(a: HoldKey, b: HoldKey): boolean {
  return a.code === b.code && a.alt === b.alt && a.ctrl === b.ctrl && a.meta === b.meta && a.shift === b.shift
}

/** Why a combination cannot be the hold-to-talk key (null = it can). Helm's and macOS's own keys, and a bare modifier (Sepot uses Left Control alone). */
export function holdKeyProblem(k: HoldKey, win: boolean): string | null {
  if (/^(Control|Alt|Shift|Meta|OS|Fn)/.test(k.code)) return 'Pick a key to hold together with a modifier, such as ⌥ Space.'
  if (!k.alt && !k.ctrl && !k.meta && !k.shift) return 'Add a modifier, so normal typing never starts dictation.'
  const main = win ? k.ctrl : k.meta
  if (main && !k.alt && /^Key[A-Z]$|^Digit[0-9]$|^Comma$|^BracketLeft$|^BracketRight$/.test(k.code)) return 'Tinihero already uses that one.'
  if (main && k.shift && !k.alt && k.code === 'KeyD') return 'Tinihero already uses that one.'
  if (k.meta && k.alt && k.code.startsWith('Arrow')) return 'Tinihero already uses that one.'
  if (k.meta && k.code === 'Space' && !k.alt && !k.ctrl && !k.shift) return 'macOS uses that for Spotlight.'
  if (k.code === 'Tab' || k.code === 'Enter' || k.code === 'Escape') return 'That key is taken while you type.'
  return null
}

/** Key caps for Settings: ['⌥', 'Space'] (Mac) or ['Ctrl', 'Space']. */
export function holdKeyCaps(k: HoldKey, win: boolean): string[] {
  const caps: string[] = []
  if (k.ctrl) caps.push(win ? 'Ctrl' : '⌃')
  if (k.alt) caps.push(win ? 'Alt' : '⌥')
  if (k.shift) caps.push(win ? 'Shift' : '⇧')
  if (k.meta) caps.push(win ? 'Win' : '⌘')
  caps.push(k.code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Arrow/, ''))
  return caps
}

export function matchesHoldKey(e: { code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, k: HoldKey): boolean {
  return e.code === k.code && e.altKey === k.alt && e.ctrlKey === k.ctrl && e.metaKey === k.meta && e.shiftKey === k.shift
}
