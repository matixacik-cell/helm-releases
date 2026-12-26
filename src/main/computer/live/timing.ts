import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const STEP_KINDS = ['click', 'double_click', 'right_click', 'type', 'key', 'scroll', 'menu', 'open_app', 'focus_app', 'wait_for', 'wait', 'drag', 'draw'] as const
export type Lane = 'direct' | 'pilot' | 'brain'
type Phase = 'gate_down' | 'backup_request' | 'recognition_ms' | 'terminal_read_ms' | 'message_sent' | 'routed' | 'model_wait_ms' | 'helper_ms' | 'capture_bytes' | 'first_action' | 'speech_started' | 'written' | 'speech_tail_ms' | 'helper_ready' | 'helper_ready_ms' | 'final_words' | 'first_token' | 'model_request' | 'model_rejected' | 'tool_start' | 'tool_end'
  | 'apps_scan' | 'route_start' | 'warm_start' | 'typed_job' | 'private_check' | 'private_result'
  // What a typed chat's step was (a wait: how long the model asked for), or how long Helm watched the window instead.
  | `did_${(typeof STEP_KINDS)[number]}` | 'watched_wait_ms' | 'page_there_ms' | 'page_wait_ms'
  | 'permissions' | 'window_check' | 'app_lookup' | 'input_control' | 'control_wait' | 'resolve_targets'
  | 'approval_wait' | 'setup_wait' | 'access_check' | 'view_wait' | 'frame_wait' | 'gesture_prepare'
  | 'progress' | 'chat_preload' | 'chat_start' | 'chat_ready' | 'privacy_check' | 'cursor_wait'
  | 'private_navigation' | 'private_fill' | 'front_app' | 'recognition_start' | 'locate_start'
  | 'raw_prefix' | 'token_prefix' | 'token_count'
  | 'prompt_tokens' | 'cached_tokens' | 'first_token_ms' | 'decision_ms' | 'native_retry'
  | 'ack_ms' | 'voice_first_token_ms' | 'partial_heard' | 'tool_call' | 'first_speech' | 'heard_to_bubble_ms' | 'first_action_from_speech_start_ms' | 'frame_age_ms' | 'see_to_click_ms'
  | 'action_sent' | 'helper_answer' | 'changes' | 'watch' | 'read_start' | 'read_end'
  | 'capture_start' | 'capture_end' | 'encode_start' | 'encode_end' | 'handover' | 'handover_unavailable' | 'broke_off' | 'second_start'
  | 'chat_request' | 'chat_process_ready' | 'chat_message_sent' | 'chat_model_stream' | 'chat_first_output' | 'chat_step'
  | 'job_ended' | 'report_request' | 'report_spoken'
  | 'ahead_request' | 'ahead_first_token' | 'ahead_ready' | 'ahead_ms' | 'turn_likely' | 'voiced_ms' | 'resume_ms'
  | 'turn_commit_ms' | 'live_capture_ms' | 'live_connect_ms'
  | 'content_wait_ms' | 'user_input_click' | 'user_input_scroll' | 'user_input_drag' | 'user_input_key'
  | 'speech_queued' | 'done_spoken' | 'cancelled' | 'fallback'

export function timingModel(model: string): string {
  return model.length <= 96 && /^[a-z0-9][a-z0-9._:-]*(?:\/[a-z0-9][a-z0-9._:-]*)*$/i.test(model) ? model : 'custom'
}

// Only generated request IDs and model slugs can enter a record. Custom endpoints,
// paths and other nonstandard identifiers never enter the file.
export class LiveTrace {
  lane: Lane = 'direct'
  pilot = 'unknown'
  delegated = false
  speechStart?: number
  prompted = false
  finalAt?: number
  private acknowledged = false

  audible() {
    this.mark('speech_started')
    if (!this.acknowledged && this.finalAt !== undefined) {
      this.acknowledged = true
      const now = Date.now()
      this.mark('ack_ms', this.lane, now, now - this.finalAt)
    }
  }
  private action = false
  private waitingForUser = false
  get needsProgress() { return !this.action && !this.waitingForUser }

  // The next mark bounds the preceding wait, including nested helper calls.
  beforeAction(phase: Phase) {
    if (!this.typed || this.action) return
    this.waitingForUser = phase === 'approval_wait' || phase === 'setup_wait'
    this.mark(phase)
  }

  private nextTool?: number
  constructor(readonly id: string, public brain: string, private readonly write: (line: string) => void,
    readonly typed = false, readonly start = Date.now()) {}

  private output = false
  firstOutput() {
    if (!this.output && this.lane === 'brain') {
      this.mark('first_token')
      this.output = true
    }
  }

  toolStart() {
    const now = Date.now()
    this.mark('model_wait_ms', this.lane, now, Math.max(0, now - (this.nextTool ?? this.start)))
    this.mark('tool_start', this.lane, now)
    return () => {
      this.nextTool = Date.now()
      this.mark('tool_end', this.lane, this.nextTool)
    }
  }

  mark(phase: Phase, lane = this.lane, at = Date.now(), duration = at - this.start) {
    if (phase === 'action_sent' && !this.action) {
      this.action = true
      this.mark('first_action', lane, at)
      if (this.speechStart !== undefined)
        this.mark('first_action_from_speech_start_ms', lane, at, Math.max(0, at - this.speechStart))
    }
    if (phase === 'handover' || phase === 'model_request') this.nextTool = at
    const model = lane === 'brain' ? this.brain : lane === 'pilot' ? this.pilot : 'none'
    const slug = timingModel(model)
    if (/^[0-9a-f-]{36}$/i.test(this.id) && Number.isSafeInteger(at) && Number.isSafeInteger(duration))
      this.write([this.id, this.typed ? 'typed' : lane, slug, phase, at, duration].join(' '))
  }
}

// One writer per profile. Coalesce bursts off the dispatch path, including rotation.
export function timingLog(dir: string) {
  const file = join(dir, 'live-timing.log')
  let rows: string[] | undefined
  let pending: string[] = []
  let writing: Promise<void> | undefined
  async function flush() {
    try {
      rows ??= (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).slice(-2000)
      while (pending.length) {
        rows = rows.concat(pending).slice(-2000)
        pending = []
        await writeFile(file, rows.join('\n') + '\n', { mode: 0o600 })
      }
    } catch { /* Diagnostics cannot stop a request. */ }
    finally { writing = undefined }
  }
  const write = (line: string) => {
    if (pending.length >= 2000) pending.shift()
    pending.push(line)
    writing ??= flush()
  }
  return Object.assign(write, { drain: () => writing })
}

// Keep timing callbacks off serialized messages.
const handovers = new WeakMap<object, LiveTrace>()
export function measureHandover(message: object, trace: LiveTrace) { handovers.set(message, trace) }
export function handoverTrace(message: object) { return handovers.get(message) }
