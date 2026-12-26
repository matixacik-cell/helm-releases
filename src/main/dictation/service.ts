/**
 * Dictation in main: starts and warms the helper, relays its events, runs the smart pass behind the guard, and answers the
 * permission questions. One dictation at a time. Rules live in shared/dictation*.ts; audio never leaves the helper.
 */
import type { DictationErrorCode, DictationEvent, DictationStart, DictationStatus, Permission, SmartResult, SmartState } from '@shared/dictation'
import type { ModelKind, SpeechModelStatus } from '@shared/dictation'
import { DICTATION_LANGUAGES, NO_DICTATION } from '@shared/dictation'
import { EXAMPLES, SYSTEM_PROMPT, guardSmart, smartMaxTokens, wrapTranscript } from '@shared/dictation-smart'
import type { DictationHelper, HelperEvent } from './helper'
import type { ModelManager } from './model'

export interface DictationDeps {
  helper: DictationHelper
  emit: (e: DictationEvent) => void
  openExternal: (url: string) => Promise<void>
  enabled: () => boolean
  smartEnabled: () => boolean
  /** Tests only: a recorded file instead of the mic. */
  fixture?: string | null
  platform: NodeJS.Platform
  /** Windows: the speech model the helper loads. */
  model?: ModelManager
  /** Windows: the optional smart pass, its own process and model. */
  smartHelper?: DictationHelper
  smartModel?: ModelManager
  /** A test sink. */
  log?: (entry: Record<string, unknown>) => void
  idleMs?: number
}

const WIN_PRIVACY = 'ms-settings:privacy-microphone'
const PRIVACY_BASE = 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?'
const LEGACY = 'x-apple.systempreferences:com.apple.preference.security?'
export const privacyUrls = (what: 'mic' | 'speech'): string[] => {
  const anchor = what === 'mic' ? 'Privacy_Microphone' : 'Privacy_SpeechRecognition'
  return [PRIVACY_BASE + anchor, LEGACY + anchor]
}

const CODES: DictationErrorCode[] = ['mic-denied', 'speech-denied', 'no-microphone', 'mic-failed', 'language-unsupported', 'language-download-failed', 'recognizer-failed', 'model-missing', 'model-failed', 'unavailable']
const toCode = (err: unknown): DictationErrorCode => {
  const m = err instanceof Error ? err.message : ''
  return (CODES as string[]).includes(m) ? (m as DictationErrorCode) : 'failed'
}

export class DictationService {
  private current: string | null = null
  private avx2 = false
  private idle: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly d: DictationDeps) {
    d.helper.onEvent = (e) => this.onHelper(e)
  }

  private get win(): boolean {
    return this.d.platform === 'win32'
  }

  /** Mac and Windows have a real engine; anywhere else only a test's helper counts. */
  private get supported(): boolean {
    return this.d.platform === 'darwin' || this.win || !!process.env.HELM_DICTATION_HELPER
  }

  private get modelArgs(): { model?: string } {
    const path = this.d.model?.path
    return path ? { model: path } : {}
  }

  private get smartRunner(): DictationHelper {
    return this.d.smartHelper ?? this.d.helper
  }

  /** The smart model's file on Windows; null when there is none; undefined on the Mac, where the helper owns its model. */
  private get smartPath(): string | null | undefined {
    if (!this.win) return undefined
    return this.d.smartHelper?.available && this.avx2 ? (this.d.smartModel?.path ?? null) : null
  }

  private get smartArgs(): { model?: string } {
    return this.smartPath ? { model: this.smartPath } : {}
  }

  private get unavailableReason(): string {
    return this.d.platform === 'linux' ? 'Dictation is not available on Linux.' : 'The speech helper is missing from this build of Tinihero.'
  }

  private touch(): void {
    if (this.idle) clearTimeout(this.idle)
    // The helper (and its speech model) leaves memory when dictation goes unused.
    this.idle = setTimeout(() => {
      if (this.current) return
      void this.d.helper.stop()
      void this.d.smartHelper?.stop()
    }, this.d.idleMs ?? 5 * 60_000)
    this.idle.unref?.()
  }

  private onHelper(e: HelperEvent): void {
    const id = typeof e.id === 'string' ? e.id : ''
    this.d.log?.({ ...e, at: Date.now() })
    switch (e.event) {
      case 'started':
        return this.d.emit({ id, type: 'started' })
      case 'level':
        return this.d.emit({ id, type: 'level', v: Number(e.v) || 0 })
      case 'partial':
        return this.d.emit({ id, type: 'partial', finalized: (e.finalized as string[]) ?? [], volatile: String(e.volatile ?? '') })
      case 'preparing':
        return this.d.emit({ id, type: 'preparing', what: 'download', language: String(e.language ?? '') })
      case 'final':
        if (this.current === id) this.current = null
        this.touch()
        return this.d.emit({ id, type: 'final', segments: (e.segments as string[]) ?? [], stopMs: Number(e.stopMs) || 0 })
      case 'error': {
        if (this.current === id) this.current = null
        const code = toCode(new Error(String(e.code)))
        if (code === 'model-failed') void this.d.model?.invalidate()
        return this.d.emit({ id, type: 'error', code })
      }
    }
  }

  async status(fresh = false): Promise<DictationStatus> {
    if (!this.supported) return { ...NO_DICTATION, reason: this.unavailableReason }
    if (!this.d.helper.available) return { ...NO_DICTATION, reason: 'The speech helper is missing from this build of Tinihero.' }
    // macOS shows a new grant only to a fresh process (the same lesson as computer use). Windows reads the switch live.
    if (fresh && !this.current && !this.win) await this.d.helper.stop()
    try {
      const r = await this.d.helper.call<{ mic: Permission; speech: Permission; engine: DictationStatus['engine']; smart: SmartState; avx2?: boolean }>('perms', {}, 8000)
      this.touch()
      // Windows' smart pass needs a processor with AVX2 and its own download.
      const winSmart = this.d.smartModel && this.d.smartHelper?.available && r.avx2 ? this.d.smartModel : undefined
      this.avx2 = !!r.avx2
      const smart: SmartState = !this.win ? r.smart : !winSmart ? 'unsupported' : winSmart.path ? 'available' : 'not-ready'
      return { available: true, mic: this.d.fixture ? 'granted' : r.mic, speech: r.speech, engine: r.engine, smart, ...(this.d.model ? { model: this.d.model.status } : {}), ...(winSmart ? { smartModel: winSmart.status } : {}) }
    } catch {
      return { ...NO_DICTATION, reason: 'The speech helper did not start.' }
    }
  }

  async request(what: 'mic' | 'speech'): Promise<DictationStatus> {
    try {
      await this.d.helper.call('request', { what }, 120_000)
    } catch {
      /* the status below tells the truth */
    }
    return this.status()
  }

  async openPrivacy(what: 'mic' | 'speech'): Promise<void> {
    for (const url of this.win ? [WIN_PRIVACY] : privacyUrls(what)) {
      try {
        await this.d.openExternal(url)
        return
      } catch {
        /* the next form */
      }
    }
  }

  /** Warm the recognizer and the smart pass so the first words come sooner. */
  async warm(language: string): Promise<void> {
    if (!this.d.enabled() || !this.d.helper.available) return
    if (this.d.model && !this.d.model.path) return // nothing to load yet
    try {
      void this.d.helper.call('warm', { locale: language, ...this.modelArgs }, 60_000).catch(() => undefined)
      if (this.d.smartEnabled() && this.smartPath !== null) void this.smartRunner.call('smart-warm', { system: SYSTEM_PROMPT, examples: EXAMPLES, ...this.smartArgs }, 60_000).catch(() => undefined)
      this.touch()
    } catch {
      /* no helper: start will say so */
    }
  }

  async start(s: DictationStart): Promise<{ ok: true } | { ok: false; code: DictationErrorCode }> {
    if (!this.d.enabled()) return { ok: false, code: 'unavailable' }
    if (!this.supported) return { ok: false, code: 'unavailable' }
    if (this.d.model && !this.d.model.path) return { ok: false, code: 'model-missing' }
    const language = DICTATION_LANGUAGES.some((l) => l.id === s.language) ? s.language : 'auto'
    this.current = s.id
    try {
      await this.d.helper.call('start', { session: s.id, locale: language, hints: s.hints ?? [], ...this.modelArgs, ...(this.d.fixture ? { file: this.d.fixture, paced: true } : {}) }, 300_000)
      return { ok: true }
    } catch (err) {
      if (this.current === s.id) this.current = null
      return { ok: false, code: toCode(err) }
    }
  }

  async stop(id: string): Promise<void> {
    if (this.current !== id) return
    try {
      await this.d.helper.call('stop', { session: id }, 8000)
    } catch {
      /* the final event will not come: the renderer's timer handles it */
      if (this.current === id) this.current = null
    }
  }

  async releaseMicrophone(): Promise<void> {
    const id = this.current
    if (!id) return
    this.current = null
    this.d.emit({ id, type: 'released' })
    await this.d.helper.call('cancel', { session: id }, 5000).catch(() => this.d.helper.stop())
  }

  async cancel(id: string): Promise<void> {
    if (this.current === id) this.current = null
    await this.d.helper.call('cancel', { session: id }, 5000).catch(() => undefined)
  }

  /** The smart pass: Apple's on-device model, then the guard. Stage 1's text stays unless everything passes. */
  private manager(kind: ModelKind): ModelManager | undefined {
    return kind === 'smart' ? this.d.smartModel : this.d.model
  }

  downloadModel(kind: ModelKind): Promise<void> {
    return this.manager(kind)?.download() ?? Promise.resolve()
  }

  cancelModel(kind: ModelKind): void {
    this.manager(kind)?.cancel()
  }

  async removeModel(kind: ModelKind): Promise<SpeechModelStatus | undefined> {
    await (kind === 'smart' ? this.smartRunner : this.d.helper).stop() // it holds the file open
    await this.manager(kind)?.remove()
    return this.manager(kind)?.status
  }

  async smart(text: string, hints: string[] = []): Promise<SmartResult> {
    const t0 = Date.now()
    const log = (r: SmartResult): SmartResult => {
      this.d.log?.({ event: 'smart', ...r })
      return r
    }
    if (!this.d.smartEnabled()) return log({ ok: false, reason: 'off', ms: 0 })
    if (this.smartPath === null) return log({ ok: false, reason: 'no-model', ms: 0 })
    try {
      const r = await this.smartRunner.call<{ text: string }>('format', { system: SYSTEM_PROMPT, examples: EXAMPLES, prompt: wrapTranscript(text, hints), maxTokens: smartMaxTokens(text), ...this.smartArgs }, 15_000)
      const g = guardSmart(text, r.text)
      const ms = Date.now() - t0
      return log(g.ok ? { ok: true, text: r.text.trim(), ms } : { ok: false, reason: g.reason ?? 'guard', ms })
    } catch (err) {
      return log({ ok: false, reason: err instanceof Error ? err.message : 'failed', ms: Date.now() - t0 })
    }
  }

  async shutdown(): Promise<void> {
    if (this.idle) clearTimeout(this.idle)
    await this.d.smartHelper?.stop()
    await this.d.helper.stop()
  }
}
