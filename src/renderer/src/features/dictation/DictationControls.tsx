/** Dictation controls shared by Code and Dots composers. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Mic, X } from 'lucide-react'
import { LookIcon, MicGlyph } from '../../components/ui/LookIcon'
import { holdKeyCaps, defaultHoldKey, MODEL_ERROR_TEXT, SPEECH_MODEL_MB, type SpeechModelStatus } from '@shared/dictation'
import { IconButton } from '../../components/ui/IconButton'
import { WordReveal } from '../../components/ui/WordReveal'
import { VoiceBars } from './VoiceBars'
import { cx } from '../../components/ui/cx'
import { isWin } from '../../lib/platform'
import type { DictationApi, DictationPrefs } from './useDictation'

/** How long "Getting ready" or "Processing" may take before it is said in words. */
const SLOW_MS = 600

/**
 * The mic, and while the user dictates the whole recorder. It never changes size: the icon fades into live bars, and
 * a tiny x on its corner cancels. What takes long is said in its tooltip.
 */
export function MicButton({ dict, prefs, reduceMotion }: { dict: DictationApi; prefs: DictationPrefs; reduceMotion: boolean }) {
  const { phase, active, note } = dict
  const waiting = phase === 'starting' || phase === 'finishing'
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(() => setSlow(true), SLOW_MS)
    return () => {
      clearTimeout(t)
      setSlow(false)
    }
  }, [waiting, phase])
  if (!dict.available && !active) return null
  const caps = holdKeyCaps(prefs.holdKey ?? defaultHoldKey(isWin()), isWin()).join(isWin() ? '+' : ' ')
  const status = note ?? (phase === 'finishing' ? 'Processing…' : phase === 'listening' ? 'Listening…' : phase === 'starting' ? 'Getting ready…' : '')
  const label = note || waiting ? status : active ? 'Listening. Click or press Enter to finish' : `Dictate, or hold ${caps} to talk`
  const live = active ? '' : undefined
  return (
    <div className="relative shrink-0" onPointerEnter={dict.warm} data-dictation-slot>
      <IconButton
        label={label}
        aria-label={active ? 'Finish dictating' : label}
        tooltipSide="top"
        tooltipPinned={note !== null || slow}
        onClick={() => {
          if (!active) return void dict.start('click')
          if (phase === 'listening') dict.stop()
          dict.focusInput()
        }}
        className="mic-button"
        data-dictation-mic
        data-phase={phase}
        data-live={live}
        data-dictation-stop={live}
      >
        <span className="mic-tint" />
        <span className="mic-glyph"><LookIcon workspace={<MicGlyph />} other={<Mic size={16} strokeWidth={1.5} />} /></span>
        <VoiceBars phase={phase} reduceMotion={reduceMotion} subscribeLevel={dict.subscribeLevel} />
      </IconButton>
      <button
        type="button"
        aria-label="Cancel dictation (Esc)"
        title="Cancel (Esc)"
        onClick={() => { dict.cancel(); dict.focusInput() }}
        className="mic-cancel absolute -top-[7px] -right-[5px] grid size-[15px] place-items-center rounded-full border border-line3 bg-pop text-fg2 after:absolute after:-inset-x-[1px] after:-top-[5px] after:-bottom-[1px] hover:text-fg"
        data-dictation-cancel
        data-live={live}
      >
        <X size={9} strokeWidth={2.4} />
      </button>
      <span role="status" className="sr-only" data-dictation-chip>{status}</span>
    </div>
  )
}

/** Over the message box: the dictated words fading in, and the ones just cancelled or tidied fading out. `className` = the box's own text style. */
export function DictationWords({ dict, text, input, className, style }: { dict: DictationApi; text: string; input: RefObject<HTMLTextAreaElement | null>; className: string; style?: CSSProperties | undefined }) {
  const words = useRef<HTMLDivElement>(null)
  // The words lie exactly over the box's own (invisible) text, also when a long dictation scrolls it.
  useLayoutEffect(() => {
    const box = input.current
    const over = words.current
    if (!box || !over) return
    const follow = () => {
      over.style.right = `${box.offsetWidth - box.clientWidth}px`
      over.scrollTop = box.scrollTop
    }
    follow()
    box.addEventListener('scroll', follow)
    return () => box.removeEventListener('scroll', follow)
  })
  const layer = cx('pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-fg', className)
  return (
    <>
      {dict.showWords && (
        <div ref={words} aria-hidden data-dictation-transcript style={style} className={layer}>
          <WordReveal text={text} animate={dict.phase !== 'starting'} corrections />
          {/* A last empty line counts, as it does in the box. */}
          {'\u200b'}
        </div>
      )}
      {dict.ghost && (
        <div aria-hidden data-dictation-ghost style={style} className={cx('dictation-fade-out', layer)}>
          <span className="invisible">{dict.ghost.before}</span>{dict.ghost.words}
        </div>
      )}
    </>
  )
}

/** Shown when macOS has not allowed the mic: one button to the right place, then it notices the switch by itself. */
const mb = (bytes: number): number => Math.round(bytes / 1_000_000)

/** The download's bar: real progress only. */
export function ModelBar({ model, className }: { model: SpeechModelStatus; className?: string }) {
  const pct = model.total > 0 ? Math.min(100, (model.received / model.total) * 100) : 0
  return (
    <span role="progressbar" aria-label="Speech model download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className={cx('block h-[4px] overflow-hidden rounded-[2px] bg-ink/[0.09]', className)} data-dictation-model-bar>
      <span className="block h-full rounded-[2px] bg-action transition-[width] duration-150 ease-out" style={{ width: `${pct}%` }} />
    </span>
  )
}

/** One sentence for where the download stands. */
export function modelSentence(m: SpeechModelStatus, offer = `About ${SPEECH_MODEL_MB} MB, downloaded once. After that your voice stays on this PC.`): string {
  if (m.state === 'failed') return MODEL_ERROR_TEXT[m.error ?? 'network']
  if (m.state === 'verifying') return 'Checking the file.'
  if (m.state === 'downloading') return `${mb(m.received)} of ${mb(m.total)} MB`
  if (m.received > 0) return `Paused at ${mb(m.received)} of ${mb(m.total)} MB.`
  return offer
}

function ModelCard({ dict }: { dict: DictationApi }) {
  const m = dict.model
  if (!m) return null
  const busy = m.state === 'downloading' || m.state === 'verifying'
  const title = busy ? 'Downloading the speech model' : m.state === 'failed' ? 'The speech model did not download' : 'Download the speech model'
  const action = m.state === 'failed' ? 'Try again' : m.received > 0 ? 'Resume' : 'Download'
  return (
    <div data-dictation-model-card data-state={m.state} className="mb-[8px] flex items-center gap-[12px] rounded-[12px] border border-line2 bg-raised px-[14px] py-[12px]">
      <span className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-[8px] border border-line2 bg-app text-fg2">
        <Mic size={16} strokeWidth={1.6} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] leading-[20px] text-fg">{title}</div>
        <div className="mt-[2px] text-[12.5px] leading-[18px] text-fg3 tabular-nums" data-dictation-model-text>
          {modelSentence(m)}
        </div>
        {busy && <ModelBar model={m} className="mt-[7px]" />}
      </div>
      {busy ? (
        <button type="button" disabled={m.state === 'verifying'} onClick={dict.cancelModel} data-dictation-model-cancel className="h-[28px] shrink-0 rounded-[8px] px-[11px] text-[12.5px] font-medium text-fg2 hover:text-fg disabled:opacity-40">
          Cancel
        </button>
      ) : (
        <>
          <button type="button" onClick={dict.dismissModelCard} className="h-[28px] shrink-0 rounded-[8px] px-[11px] text-[12.5px] font-medium text-fg2 hover:text-fg">
            Not now
          </button>
          <button type="button" onClick={dict.downloadModel} data-dictation-model-download className="h-[28px] shrink-0 rounded-[8px] bg-action px-[13px] text-[12.5px] font-semibold text-action-ink hover:bg-action-hi active:bg-press">
            {action}
          </button>
        </>
      )}
    </div>
  )
}

export function DictationCard({ dict }: { dict: DictationApi }) {
  if (dict.modelCard && !dict.card) return <ModelCard dict={dict} />
  const c = dict.card
  if (!c) return null
  const win = isWin()
  const needMic = c.mic !== 'granted' && c.mic !== 'not-needed'
  const what = needMic ? 'mic' : 'speech'
  return (
    <div data-dictation-card className="mb-[8px] flex items-center gap-[12px] rounded-[12px] border border-line2 bg-raised px-[14px] py-[12px]">
      <span className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-[8px] border border-line2 bg-app text-fg2">
        <Mic size={16} strokeWidth={1.6} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] leading-[20px] text-fg">{needMic ? 'Let Tinihero hear your microphone' : 'Let Tinihero use Speech Recognition'}</div>
        <div className="mt-[2px] text-[12.5px] leading-[18px] text-fg3">
          {win
            ? 'In Windows Settings, turn on Microphone access and “Let desktop apps access your microphone”. Dictation starts by itself. Your voice stays on this PC.'
            : 'macOS lists it as Tinihero Dictation. Switch it on and dictation starts by itself. Your voice stays on this Mac.'}
        </div>
      </div>
      <button type="button" onClick={dict.dismissCard} className="h-[28px] shrink-0 rounded-[8px] px-[11px] text-[12.5px] font-medium text-fg2 hover:text-fg">
        Not now
      </button>
      <button type="button" onClick={() => dict.openPrivacy(what)} data-dictation-open-settings className="h-[28px] shrink-0 rounded-[8px] bg-action px-[13px] text-[12.5px] font-semibold text-action-ink hover:bg-action-hi active:bg-press">
        {win ? 'Open Windows Settings' : 'Open System Settings'}
      </button>
    </div>
  )
}
