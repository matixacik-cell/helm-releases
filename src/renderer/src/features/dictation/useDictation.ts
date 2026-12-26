/**
 * Dictation for one composer: the session, the words in the text box, the shortcut, the permission card.
 * Text rules are shared and pure (@shared/dictation-*). One composer owns the mic at a time, so it works per pane.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { correctionHints, defaultHoldKey, errorText, holdKeyProblem, matchesHoldKey, type DictationErrorCode, type DictationEvent, type DictationStatus, type HoldKey, type Permission, type SpeechModelStatus, type WordFix } from '@shared/dictation'
import { beginRun, caretAfterWrite, onUserEdit, writeRun, type Run } from '@shared/dictation-merge'
import { formatStage1, joinPieces, takeSendCommand } from '@shared/dictation-text'
import { smartWorthIt } from '@shared/dictation-smart'
import { boxText } from '../../components/composer/box-text'
import { isWin } from '../../lib/platform'

export type DictationPhase = 'idle' | 'starting' | 'listening' | 'finishing'

export interface DictationPrefs {
  enabled: boolean
  language: string
  autoSend: boolean
  smart: boolean
  holdKey: HoldKey | null
  corrections: WordFix[]
}

/** Words that just left the box, fading out where they were. */
export interface DictationGhost {
  before: string
  words: string
  /** The box's new text crossfades in (the smart pass). */
  swap: boolean
}

export interface DictationCardState {
  mic: Permission
  speech: Permission
}

/** The composer that last had focus: the shortcut goes there (split panes: the one the user is in). */
let activeComposer: symbol | null = null

const api = () => (typeof window !== 'undefined' ? window.helm?.dictation : undefined)

const MOUNT_STATUS_MS = 5_000
let mountStatus: { checkedAt: number; status: DictationStatus } | undefined
let mountStatusPending: Promise<DictationStatus> | undefined

/** Rapid switches share the availability probe. Starting the mic still checks permissions live. */
function composerStatus() {
  if (mountStatus && Date.now() - mountStatus.checkedAt < MOUNT_STATUS_MS) return Promise.resolve(mountStatus.status)
  if (mountStatusPending) return mountStatusPending
  const h = api()
  if (!h) return undefined
  mountStatusPending = h.status().then((status) => {
    mountStatus = { checkedAt: Date.now(), status }
    return status
  }).finally(() => { mountStatusPending = undefined })
  return mountStatusPending
}

const HOLD_TAP_MS = 180
/** .dictation-fade-out plus a frame. */
const GHOST_MS = 175
/** The last words finish their wave (WordReveal.tsx) after dictation ended. */
const SETTLE_MS = 320
const FINISH_TIMEOUT_MS = 3000
const WARM_EVERY_MS = 4 * 60_000
const say = (code: DictationErrorCode): string => errorText(code, isWin())

export function useDictation(a: {
  text: string
  setText: (v: string) => void
  ta: RefObject<HTMLTextAreaElement | null>
  prefs: DictationPrefs
  send: () => void
  toast: (message: string) => void
}) {
  const [phase, setPhase] = useState<DictationPhase>('idle')
  const [note, setNote] = useState<string | null>(null)
  const [card, setCard] = useState<DictationCardState | null>(null)
  const [status, setStatus] = useState<DictationStatus | null>(null)
  const [ghost, setGhost] = useState<DictationGhost | null>(null)
  const [settling, setSettling] = useState(false)
  const [model, setModel] = useState<SpeechModelStatus | null>(null)
  const [modelCard, setModelCard] = useState(false)
  const modelCardRef = useRef(false)
  modelCardRef.current = modelCard

  const phaseRef = useRef<DictationPhase>('idle')
  const startAttempt = useRef(0)
  const idRef = useRef<string | null>(null)
  const runRef = useRef<Run | null>(null)
  const textRef = useRef(a.text)
  textRef.current = a.text
  const pendingCaret = useRef<number | null>(null)
  const levelSubs = useRef(new Set<(v: number) => void>())
  const heldRef = useRef(false)
  const holdAt = useRef(0)
  const sendAfter = useRef(false)
  const finishTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const ghostTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const me = useRef(Symbol('composer'))
  const live = useRef({ a, phase })
  live.current = { a, phase }
  const fixes = () => live.current.a.prefs.corrections

  const subscribeLevel = useCallback((fn: (v: number) => void) => {
    levelSubs.current.add(fn)
    return () => levelSubs.current.delete(fn)
  }, [])

  const set = useCallback((p: DictationPhase) => {
    phaseRef.current = p
    setPhase(p)
  }, [])

  const fadeOut = useCallback((g: DictationGhost) => {
    if (ghostTimer.current) clearTimeout(ghostTimer.current)
    setSettling(false)
    setGhost(g)
    ghostTimer.current = setTimeout(() => setGhost(null), GHOST_MS)
  }, [])

  const settle = useCallback(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current)
    setSettling(true)
    settleTimer.current = setTimeout(() => setSettling(false), SETTLE_MS)
  }, [])

  useLayoutEffect(() => {
    if (pendingCaret.current === null) return
    const el = a.ta.current
    if (el) {
      el.setSelectionRange(pendingCaret.current, pendingCaret.current)
      // A long dictation: the newest words stay in view, as they do when the user types.
      if (pendingCaret.current === el.value.length) el.scrollTop = el.scrollHeight
    }
    pendingCaret.current = null
  })

  /** Replace the dictated region with `words`. */
  const write = useCallback((words: string, sync = false) => {
    const run = runRef.current
    if (!run) return
    const el = live.current.a.ta.current
    const before = textRef.current
    const caret = el && document.activeElement === el ? el.selectionStart : run.end
    const next = writeRun(before, run, words)
    // Only a "new line" so far: the box stays empty (boxText), and so does the region.
    const kept = boxText(next.text)
    runRef.current = kept ? next.run : { start: 0, end: 0, text: '' }
    textRef.current = kept
    pendingCaret.current = caretAfterWrite({ run, caret }, next)
    if (sync) flushSync(() => live.current.a.setText(kept))
    else live.current.a.setText(kept)
  }, [])

  const reset = useCallback(() => {
    startAttempt.current++
    if (finishTimer.current) clearTimeout(finishTimer.current)
    finishTimer.current = null
    idRef.current = null
    heldRef.current = false
    set('idle')
    setNote(null)
    for (const f of levelSubs.current) f(0)
  }, [set])

  /** Send what is in the box: the user said so, pressed Send while talking, or has it on. */
  const sendAll = useCallback((text: string) => {
    sendAfter.current = false
    runRef.current = null
    setSettling(false)
    if (text.trim() || live.current.a.text.trim()) live.current.a.send()
  }, [])

  const doStop = useCallback(() => {
    const id = idRef.current
    if (!id || phaseRef.current === 'finishing') return
    set('finishing')
    void api()?.stop(id)
    finishTimer.current = setTimeout(() => {
      if (idRef.current === id) {
        reset()
        if (sendAfter.current) sendAll('')
      }
    }, FINISH_TIMEOUT_MS)
  }, [reset, sendAll, set])

  const doCancel = useCallback(() => {
    if (phaseRef.current === 'idle') return
    const id = idRef.current
    const run = runRef.current
    if (id) {
      if (run?.text.trim()) fadeOut({ before: textRef.current.slice(0, run.start), words: textRef.current.slice(run.start, run.end), swap: false })
      write('', true)
      void api()?.cancel(id)
    }
    runRef.current = null
    reset()
  }, [fadeOut, reset, write])

  /** Send clicked while the user dictates: finish first, then send all of it. */
  const sendNow = useCallback(() => {
    if (!idRef.current) {
      doCancel()
      sendAll('')
      return
    }
    sendAfter.current = true
    doStop()
  }, [doCancel, doStop, sendAll])

  const warm = useCallback(() => {
    void api()?.warm(live.current.a.prefs.language)
  }, [])
  // Being in the message box warms the recognizer (a throttled, low-cost call): the first words then come sooner.
  const lastWarm = useRef(0)
  const warmSoon = useCallback(() => {
    if (Date.now() - lastWarm.current < WARM_EVERY_MS || !live.current.a.prefs.enabled) return
    lastWarm.current = Date.now()
    warm()
  }, [warm])

  const runSmart = useCallback(async (input: string) => {
    if (!live.current.a.prefs.smart) return
    if (!smartWorthIt(input)) return
    const h = api()
    if (!h) return
    if (status?.smart && status.smart !== 'available') return
    setNote('Tidying…')
    const result = await h.smart(input, correctionHints(fixes()))
    setNote((n) => (n === 'Tidying…' ? null : n))
    const run = runRef.current
    if (!result.ok || !run) return
    // The user edited or sent it meanwhile: the user's text wins.
    if (run.text.trim() !== input.trim() || !textRef.current.slice(run.start, run.end).includes(input.trim())) return
    fadeOut({ before: '', words: textRef.current, swap: true })
    write(result.text, true)
    runRef.current = null
  }, [fadeOut, status?.smart, write])

  // Helper events for this composer's session.
  useEffect(() => {
    const h = api()
    if (!h) return
    return h.onEvent((e: DictationEvent) => {
      if (e.id !== idRef.current) return
      switch (e.type) {
        case 'started':
          if (phaseRef.current === 'starting') set('listening')
          return
        case 'level':
          for (const f of levelSubs.current) f(e.v)
          return
        case 'preparing':
          setNote(`Getting the ${e.language} speech model ready…`)
          return
        case 'partial': {
          const raw = joinPieces(e.finalized, e.volatile)
          const lone = takeSendCommand(e.finalized, true)
          if (lone.send && !e.volatile.trim()) {
            sendAfter.current = true
            write(formatStage1(joinPieces(lone.segments), fixes()))
            doStop()
            return
          }
          write(formatStage1(raw, fixes()))
          return
        }
        case 'final': {
          const cmd = takeSendCommand(e.segments)
          const sending = cmd.send || sendAfter.current || live.current.a.prefs.autoSend
          const text = formatStage1(joinPieces(cmd.segments), fixes())
          write(text, true)
          settle()
          reset()
          lastWarm.current = 0
          warmSoon()
          if (sending) {
            sendAll(text)
            return
          }
          void runSmart(text)
          return
        }
        case 'released':
          reset()
          if (sendAfter.current) sendAll('')
          return
        case 'error':
          reset()
          live.current.a.toast(say(e.code))
          return
      }
    })
  }, [doStop, reset, runSmart, sendAll, set, settle, warmSoon, write])

  /** Permissions in order, then the session. */
  const start = useCallback(
    async (mode: 'click' | 'hold') => {
      const h = api()
      const p = live.current.a.prefs
      if (!h || !p.enabled || phaseRef.current !== 'idle') return
      const attempt = ++startAttempt.current
      setNote(null)
      setSettling(false)
      sendAfter.current = false
      heldRef.current = mode === 'hold'
      holdAt.current = Date.now()
      set('starting')
      let s = await h.status()
      if (startAttempt.current !== attempt) return
      setStatus(s)
      if (!s.available) {
        set('idle')
        live.current.a.toast(s.reason ?? say('unavailable'))
        return
      }
      if (s.mic === 'undetermined') s = await h.request('mic')
      if (startAttempt.current !== attempt) return
      if (s.speech === 'undetermined') s = await h.request('speech')
      if (startAttempt.current !== attempt) return
      setStatus(s)
      if ((s.mic !== 'granted' && s.mic !== 'not-needed') || (s.speech !== 'granted' && s.speech !== 'not-needed')) {
        set('idle')
        heldRef.current = false
        setCard({ mic: s.mic, speech: s.speech })
        return
      }
      // Windows: the speech model comes down once. The card offers it and never starts the mic by itself afterwards.
      if (s.model && s.model.state !== 'ready') {
        set('idle')
        heldRef.current = false
        setModel(s.model)
        setModelCard(true)
        return
      }
      if (mode === 'hold' && !heldRef.current) {
        set('idle')
        return
      }
      const el = live.current.a.ta.current
      runRef.current = beginRun(el?.selectionStart ?? textRef.current.length, el?.selectionEnd ?? textRef.current.length)
      const id = `d-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      idRef.current = id
      el?.focus()
      setCard(null)
      const r = await h.start({ id, language: p.language, hints: correctionHints(p.corrections) })
      if (!r.ok && idRef.current === id) {
        idRef.current = null
        reset()
        if (r.code === 'mic-denied' || r.code === 'speech-denied') setCard({ mic: s.mic, speech: s.speech })
        else if (r.code === 'model-missing') setModelCard(true)
        else live.current.a.toast(say(r.code))
      }
    },
    [reset, set]
  )

  const noteEdit = useCallback((typed: string, caret: number) => {
    const next = boxText(typed)
    const run = runRef.current
    if (run) runRef.current = onUserEdit(run, textRef.current, next, caret).run
    textRef.current = next
    setSettling(false)
  }, [])

  /** Enter stops, Esc cancels. true = handled. */
  const handleKey = useCallback(
    (e: { key: string; shiftKey: boolean; preventDefault: () => void }) => {
      if (phaseRef.current === 'idle') return false
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        doStop()
        return true
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        doCancel()
        return true
      }
      return false
    },
    [doCancel, doStop]
  )

  // Status once, so the button knows if it can exist.
  useEffect(() => {
    if (!a.prefs.enabled) return
    void composerStatus()?.then(setStatus).catch(() => undefined)
  }, [a.prefs.enabled])

  // The speech model's progress. A card this composer opened closes once the model is ready.
  useEffect(() => {
    const h = api()
    if (!h?.onModel) return
    return h.onModel((kind, m) => {
      if (kind !== 'speech') return
      setModel(m)
      if (m.state === 'ready' && modelCardRef.current) {
        setModelCard(false)
        live.current.a.toast('Speech model ready. Click the mic to talk.')
      }
    })
  }, [])

  // The focus owner (the shortcut goes to the composer the user is in).
  const markActive = useCallback(() => {
    activeComposer = me.current
    warmSoon()
  }, [warmSoon])

  // Hold-to-talk.
  useEffect(() => {
    const key = a.prefs.holdKey ?? defaultHoldKey(isWin())
    if (!a.prefs.enabled || holdKeyProblem(key, isWin())) return
    const isMine = () => {
      if (activeComposer) return activeComposer === me.current
      return document.querySelectorAll('[data-composer]').length === 1
    }
    const inOtherField = (t: EventTarget | null) => {
      const el = t as HTMLElement | null
      if (!el || el === document.body) return false
      if (el === live.current.a.ta.current) return false
      return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable || !!el.closest?.('.xterm')
    }
    // The key of a hold still down after its modifier was let go: it repeats, and a held Space typed blanks.
    let still = false
    const down = (e: KeyboardEvent) => {
      if (still && e.repeat && e.code === key.code && !matchesHoldKey(e, key)) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (matchesHoldKey(e, key) && isMine() && !inOtherField(e.target)) {
        e.preventDefault()
        e.stopPropagation()
        still = true
        if (e.repeat || phaseRef.current !== 'idle') return
        void start('hold')
        return
      }
      if (phaseRef.current !== 'idle' && !inOtherField(e.target) && e.target !== live.current.a.ta.current) {
        // The bar's other controls still work while the user talks: an open menu, or a button the user reached with Tab, gets its key.
        if (document.querySelector('[role="menu"], [role="dialog"]')) return
        const onButton = (e.target as HTMLElement | null)?.closest?.('button:focus-visible, [data-dictation-cancel]')
        if (e.key === 'Enter' && !e.shiftKey && !onButton) {
          e.preventDefault()
          e.stopPropagation()
          doStop()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          doCancel()
        }
      }
    }
    const released = (e: KeyboardEvent) => e.code === key.code || (key.alt && e.key === 'Alt') || (key.ctrl && e.key === 'Control') || (key.meta && e.key === 'Meta') || (key.shift && e.key === 'Shift')
    const up = (e: KeyboardEvent) => {
      if (e.code === key.code) still = false
      if (!heldRef.current || !released(e)) return
      heldRef.current = false
      if (phaseRef.current === 'idle') return
      if (Date.now() - holdAt.current < HOLD_TAP_MS) doCancel()
      else doStop()
    }
    const blur = () => {
      still = false
      if (!heldRef.current) return
      heldRef.current = false
      doStop()
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', blur)
    }
  }, [a.prefs.enabled, a.prefs.holdKey, doCancel, doStop, start])

  // Leaving this composer mid-dictation ends it.
  useEffect(
    () => () => {
      startAttempt.current++
      if (finishTimer.current) clearTimeout(finishTimer.current)
      if (ghostTimer.current) clearTimeout(ghostTimer.current)
      if (settleTimer.current) clearTimeout(settleTimer.current)
      const id = idRef.current
      if (id) void api()?.cancel(id)
    },
    []
  )

  // The permission card watches for the grant (macOS shows it to a fresh process), then carries on by itself.
  useEffect(() => {
    if (!card) return
    const h = api()
    if (!h) return
    const t = setInterval(() => {
      void h.status(true).then((s) => {
        setStatus(s)
        if ((s.mic === 'granted' || s.mic === 'not-needed') && (s.speech === 'granted' || s.speech === 'not-needed')) {
          setCard(null)
          void start('click')
        } else setCard({ mic: s.mic, speech: s.speech })
      })
    }, 700)
    return () => clearInterval(t)
  }, [card === null, start])

  return {
    phase,
    active: phase !== 'idle',
    /** The words are drawn over the box, fading in (also just after the end, until the last one is clear). */
    showWords: phase !== 'idle' || settling,
    note,
    card,
    ghost,
    status,
    available: a.prefs.enabled && status?.available !== false,
    stop: doStop,
    cancel: doCancel,
    sendNow,
    focusInput: () => a.ta.current?.focus(),
    start,
    noteEdit,
    handleKey,
    /** Hovering the mic warms the recognizer: throttled like warmSoon, so a hover never talks to main more than once in a while. */
    warm: warmSoon,
    markActive,
    dismissCard: () => setCard(null),
    model,
    modelCard,
    dismissModelCard: () => setModelCard(false),
    downloadModel: () => void api()?.downloadModel('speech'),
    cancelModel: () => void api()?.cancelModel('speech'),
    openPrivacy: (what: 'mic' | 'speech') => void api()?.openPrivacy(what),
    subscribeLevel
  }
}

export type DictationApi = ReturnType<typeof useDictation>
