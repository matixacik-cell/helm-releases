import { useEffect, useRef, useState } from 'react'
import { ArrowUp, AudioLines, Plus, Square, X } from 'lucide-react'
import { composerMirror, useComposerHeight } from '../../components/composer/input-height'
import { useAttachments } from '../../components/composer/attachments'
import { IconButton } from '../../components/ui/IconButton'
import { Tooltip } from '../../components/ui/Tooltip'
import { draftOf, saveDraft } from '../../state/composer-drafts'
import { useController } from '../../state/controller'
import { DictationCard, DictationWords, MicButton } from '../dictation/DictationControls'
import { useDictation } from '../dictation/useDictation'
import type { Dot } from './data'
import { useRemoteStatus } from './remote'
import { QUOTE_EVENT } from './BubbleHover'
import { DOT_NAME } from '@shared/edition'
import { looksEmpty, useBoxText } from '../../components/composer/box-text'
import { ComposerHint } from '../../components/composer/ComposerHint'

/**
 * The message box: + on the left, a hint pointing to any open card,
 * the mic for dictation and one round button in the
 * dot's colour: Send while there are words, Talk when empty.
 */
export function DesktopDotComposer({ dot, onSend, onStop, busy, remote, asking = false }: {
  dot: Dot
  onSend: (text: string, attachments?: string[]) => void
  onStop?: (() => void) | undefined
  busy: boolean
  remote: boolean
  asking?: boolean
}) {
  const { host, attachFiles, showToast, state } = useController()
  const draftKey = dot.real?.chatId ?? `dot-chat-${dot.id}`
  const [draft] = useState(() => draftOf(draftKey))
  const [text, setText] = useBoxText(draft?.text ?? '')
  const attach = useAttachments(host, showToast, draft?.files)
  const ta = useRef<HTMLTextAreaElement>(null)
  // The box: 44 pt tall (42 inside its 1 pt edge), 14.5/22 type, 28 pt round buttons 8 pt from the ends.
  const measure = useComposerHeight(ta, 42, 132)
  const inputStyle = 'px-[2px] py-[10px] text-[14.5px] leading-[22px]'
  const hint = asking ? 'Pick an answer above or type your own' : `Message ${dot.name}`
  const remoteStatus = useRemoteStatus()
  const localFiles = !remote && !(remoteStatus?.home === 'remote' && remoteStatus.state !== 'off' && remoteStatus.state !== 'not-paired')
  const prefs = state.settings.dictation
  const canSend = (!busy || !!onStop) && (text.trim().length > 0 || attach.items.length > 0)
  const send = () => {
    if (!canSend) return
    if (!localFiles && attach.items.length) {
      showToast(`Remove the attachments to send this to your ${DOT_NAME.dots} computer.`)
      return
    }
    const paths = attach.items.map((file) => file.path)
    onSend(text.trim() || 'Take a look at the attached files.', paths.length > 0 ? paths : undefined)
    setText('')
    attach.clear()
    saveDraft(draftKey, { text: '' })
  }
  const dict = useDictation({ text, setText, ta, prefs, send, toast: showToast })

  useEffect(() => {
    saveDraft(draftKey, { text, files: attach.items })
  }, [draftKey, text, attach.items])

  // Reply on a dot's message (BubbleHover): it goes in quoted, above what the user is writing.
  useEffect(() => {
    const on = (e: Event) => {
      const words = String((e as CustomEvent<string>).detail ?? '').trim()
      if (!words) return
      const quote = (words.length > 240 ? `${words.slice(0, 240).trimEnd()}…` : words).split('\n').map((l) => `> ${l}`).join('\n')
      setText((t) => `${quote}\n\n${t}`)
      requestAnimationFrame(() => {
        const el = ta.current
        if (!el) return
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      })
    }
    window.addEventListener(QUOTE_EVENT, on)
    return () => window.removeEventListener(QUOTE_EVENT, on)
  }, [])

  return (
    <>
      <DictationCard dict={dict} />
      <div className="dots-composer rounded-[22px] px-[7px] py-[1px]" data-dot-composer data-dots-desktop-composer>
        {attach.items.length > 0 && (
          <ul className="flex flex-wrap gap-[6px] px-[5px] pt-[6px] pb-[3px]" aria-label="Attachments">
            {attach.items.map((file) => (
              <li key={file.path} className="flex min-w-0 max-w-[220px] items-center gap-[5px] rounded-[7px] bg-pill px-[7px] py-[2px] text-[12px] text-fg2">
                <span className="truncate">{file.name}</span>
                <IconButton label={`Remove ${file.name}`} size="sm" onClick={() => attach.remove(file.path)}><X size={12} /></IconButton>
              </li>
            ))}
          </ul>
        )}
        <div className="flex min-w-0 items-end gap-[6px]">
          <IconButton
            label={localFiles ? 'Attach files' : `Files can only be attached to a ${DOT_NAME.dot} on this computer`}
            tooltipSide="top"
            size="sm"
            disabled={!localFiles}
            onClick={() => void attachFiles().then((paths) => { attach.addPaths(paths); ta.current?.focus() }).catch(() => showToast('Tinihero could not attach the files.'))}
            className="dots-composer-round mb-[7px] size-[28px]! rounded-full!"
          >
            <Plus size={17} strokeWidth={1.7} />
          </IconButton>
          <div className="relative min-w-0 flex-1">
            <ComposerHint text={hint} show={looksEmpty(text) && !dict.ghost} className={`${inputStyle} text-[var(--soft-dim)]`} />
            <textarea
              ref={ta}
              value={text}
              rows={1}
              aria-label={`Message ${dot.name}`}
              aria-placeholder={hint}
              onFocus={dict.markActive}
              onChange={(e) => { dict.noteEdit(e.target.value, e.target.selectionStart); setText(e.target.value) }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || dict.handleKey(e)) return
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
              }}
              className={`composer-input-height block min-h-[42px] w-full resize-none bg-transparent text-fg outline-none ${inputStyle} ${dict.showWords ? 'dictation-input' : ''} ${dict.ghost?.swap ? 'dictation-fade-in' : ''}`}
            />
            <div ref={measure} aria-hidden className={`${composerMirror} ${inputStyle}`}>{text + '\u200b'}</div>
            <DictationWords dict={dict} text={text} input={ta} className={inputStyle} />
          </div>
          {(dict.available || dict.active) && <div className="mb-[7px] flex shrink-0 text-[var(--soft-dim)]"><MicButton dict={dict} prefs={prefs} reduceMotion={state.settings.appearance.reduceMotion} /></div>}
          {onStop && (
            <IconButton label="Stop" onClick={onStop} className="mb-[7px] size-[28px]! rounded-full!">
              <Square size={10} strokeWidth={0} fill="currentColor" />
            </IconButton>
          )}
          <div className="mb-[7px] size-[28px] shrink-0">
            {canSend ? (
              <Tooltip label="Send message" side="top">
                <button
                  type="button"
                  aria-label="Send"
                  onClick={dict.active ? dict.sendNow : send}
                  className="own-hover dots-voice-button grid size-[28px] place-items-center rounded-full disabled:opacity-45"
                  data-dot-send
                  data-dots-composer-action="send"
                >
                  <ArrowUp size={16} strokeWidth={2.4} />
                </button>
              </Tooltip>
            ) : dict.available && !busy ? (
              <Tooltip label={`Talk to ${dot.name}`} side="top">
                <button
                  type="button"
                  aria-label={`Talk to ${dot.name}`}
                  onClick={() => (dict.active ? dict.stop() : void dict.start('click'))}
                  className="own-hover dots-voice-button grid size-[28px] place-items-center rounded-full"
                  data-dots-composer-action="talk"
                >
                  <AudioLines size={16} strokeWidth={2.2} />
                </button>
              </Tooltip>
            ) : (
              <button type="button" aria-label="Send" disabled className="own-hover dots-voice-button grid size-[28px] place-items-center rounded-full opacity-45" data-dot-send data-dots-composer-action="send">
                <ArrowUp size={16} strokeWidth={2.4} />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
