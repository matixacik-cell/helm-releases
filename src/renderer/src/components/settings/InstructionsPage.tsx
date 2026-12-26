/**
 * Settings > Instructions: ~/Helm/instructions.md, the system prompt both brains
 * start every NEW chat with. Shown as cards by the file's own headings (About you, How Helm
 * talks, How Helm works, Safety, Anything else; @shared/instructions); saving
 * writes the same one file back, so the brains get exactly the same words.
 * "Edit as one file" is the old single text box. "Create with Helm" talks it
 * through in a chat (propose_instructions -> a card the user saves).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileText, LayoutList, TriangleAlert } from 'lucide-react'
import { EDITION } from '@shared/edition'
import type { InstructionsInfo } from '@shared/ipc'
import { joinInstructions, LONG_INSTRUCTIONS_TOKENS, SECTION_INFO, SECTION_KEYS, splitInstructions, type SectionKey, type Sections } from '@shared/instructions'
import { estimateTokens } from '@shared/starter-note'
import { useController } from '../../state/controller'
import { Button, Page, PathText } from './ui'
import { fileManager } from '../../lib/platform'
import { MemorySettings } from '../../features/memory/Settings'
import { AppMark } from '../ui/EditionBrand'
import { startInstructionsDraft, takeInstructionsDraft } from '../../features/instructions/draft'

type Mode = 'groups' | 'file'

const defaultLabel = `${EDITION.name}’s default`

export function InstructionsPage() {
  const ctl = useController()
  const [info, setInfo] = useState<InstructionsInfo | null>(null)
  const [mode, setMode] = useState<Mode>('groups')
  const [sections, setSections] = useState<Sections | null>(null)
  const [fileText, setFileText] = useState('')
  const [confirmReset, setConfirmReset] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = (i: InstructionsInfo, draft?: Partial<Sections> | null) => {
    setInfo(i)
    const s = { ...splitInstructions(i.text), ...(draft ?? {}) }
    setSections(s)
    setFileText(draft ? joinInstructions(i.text, s) : i.text)
  }

  useEffect(() => {
    let live = true
    // "Edit first" on the AI's card: its suggestion, unsaved.
    const draft = takeInstructionsDraft()
    void ctl.host
      .getInstructions?.()
      .then((i) => live && load(i, draft))
      .catch(() => ctl.showToast(`${EDITION.name} could not read its instructions file.`))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctl.host, ctl.showToast])

  /** What Save writes: the cards joined back into the file (or the one-file text). */
  const text = useMemo(() => (!info ? '' : mode === 'file' ? fileText : sections ? joinInstructions(info.text, sections) : info.text), [info, mode, fileText, sections])
  const dirty = !!info && text.trim() !== info.text.trim()
  const isDefault = !!info && text.trim() === info.defaultText.trim()
  const tokens = estimateTokens(text.trim())

  const switchMode = (m: Mode) => {
    if (!info || m === mode) return
    if (m === 'file') setFileText(text)
    else setSections(splitInstructions(fileText))
    setMode(m)
  }
  const save = () => void apply(() => ctl.host.saveInstructions?.(text), 'Saved. New tasks use these instructions.')

  const apply = async (call: () => Promise<InstructionsInfo> | undefined, msg: string) => {
    setBusy(true)
    try {
      const i = await call()
      if (i) {
        load(i)
        ctl.showToast(msg)
      }
    } catch (err) {
      ctl.showToast(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }
  const onSaveKey = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault()
      if (dirty) save()
    }
  }

  return (
    <Page
      title="Instructions"
      description="What both brains are told at the start of every new task, before your project's own CLAUDE.md. Keep it short: every word is sent with each task."
      action={
        <Button tone="primary" className="mt-[1px]" onClick={() => startInstructionsDraft(ctl)} data-instructions-with-helm>
          <AppMark size={15} />
          Create with {EDITION.name}
        </Button>
      }
    >
      <MemorySettings />
      <div data-setting="instructions">
        {mode === 'groups' ? (
          <div className="flex flex-col gap-[12px]" data-instructions-groups>
            {SECTION_KEYS.map((k) => (
              <SectionCard key={k} k={k} value={sections?.[k] ?? ''} disabled={!info} onChange={(v) => setSections((s) => (s ? { ...s, [k]: v } : s))} onKeyDown={onSaveKey} />
            ))}
          </div>
        ) : (
          <textarea
            aria-label={`${EDITION.name} instructions`}
            value={fileText}
            onChange={(e) => setFileText(e.target.value)}
            onKeyDown={onSaveKey}
            spellCheck={false}
            disabled={!info}
            className="selectable block h-[min(460px,56vh)] w-full resize-y rounded-[10px] border border-line2 bg-app px-[16px] py-[14px] font-mono text-[12.5px] leading-[20px] text-fg own-hover hover:border-line3 focus:border-focus"
            data-instructions-editor
          />
        )}

        {tokens > LONG_INSTRUCTIONS_TOKENS && (
          <p className="mt-[12px] flex items-center gap-[7px] text-[12.5px] text-fg2" data-instructions-long>
            <TriangleAlert size={14} strokeWidth={1.6} className="shrink-0 text-fg3" />
            Long instructions slow every task down. Around {LONG_INSTRUCTIONS_TOKENS} tokens or less works best.
          </p>
        )}

        <div className="mt-[12px] flex flex-wrap items-center gap-[8px]">
          <span className="text-[12.5px] text-fg3 tabular-nums" data-token-count>
            About {tokens.toLocaleString('en-US')} tokens
          </span>
          <span className="text-[12.5px] text-fg4">·</span>
          <span className="text-[12.5px] text-fg4">{!info ? 'Loading…' : dirty ? 'Not saved yet' : isDefault ? defaultLabel : 'Your version'}</span>
          <span className="text-[12.5px] text-fg4">·</span>
          <button
            type="button"
            onClick={() => switchMode(mode === 'groups' ? 'file' : 'groups')}
            disabled={!info}
            className="inline-flex items-center gap-[5px] rounded-[5px] px-[3px] text-[12.5px] text-fg3 hover:text-fg"
            data-instructions-mode={mode === 'groups' ? 'file' : 'groups'}
          >
            {mode === 'groups' ? <FileText size={13} strokeWidth={1.6} /> : <LayoutList size={13} strokeWidth={1.6} />}
            {mode === 'groups' ? 'Edit as one file' : 'Edit by section'}
          </button>
          <div className="ml-auto flex items-center gap-[8px]">
            {confirmReset ? (
              <>
                <span className="text-[12.5px] text-fg2">Replace your text with {defaultLabel}?</span>
                <Button tone="ghost" onClick={() => setConfirmReset(false)}>
                  Cancel
                </Button>
                <Button
                  tone="danger"
                  onClick={() => {
                    setConfirmReset(false)
                    void apply(() => ctl.host.resetInstructions?.(), `Back to ${defaultLabel} instructions.`)
                  }}
                >
                  Reset
                </Button>
              </>
            ) : (
              <Button tone="ghost" disabled={!info || busy || isDefault} onClick={() => setConfirmReset(true)}>
                Reset to default
              </Button>
            )}
            <Button tone="primary" disabled={!dirty || busy} onClick={save} data-instructions-save-page>
              Save
            </Button>
          </div>
        </div>
        {info && (
          <div className="mt-[14px] flex items-center gap-[8px] text-[12px] text-fg4">
            <span className="shrink-0">Saved in</span>
            <PathText>{info.path}</PathText>
            <button type="button" className="shrink-0 text-fg3 underline-offset-2 hover:text-fg hover:underline" onClick={() => void ctl.host.reveal?.(info.path).catch(() => undefined)}>
              Show in {fileManager()}
            </button>
          </div>
        )}
      </div>
    </Page>
  )
}

/** One group: title, a muted hint, and a plain text box that grows with its text. */
function SectionCard(props: { k: SectionKey; value: string; disabled: boolean; onChange: (v: string) => void; onKeyDown: (e: React.KeyboardEvent) => void }) {
  const { title: sectionTitle, hint: sectionHint } = SECTION_INFO[props.k]
  const title = sectionTitle.replace('Tinihero', EDITION.name)
  const hint = sectionHint
  const ta = useRef<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.max(el.scrollHeight, 66)}px`
  }, [props.value])
  return (
    <section className="rounded-[14px] border border-line2 bg-raised px-[18px] pt-[14px] pb-[12px] transition-colors duration-150 focus-within:border-line3" data-instructions-group={props.k}>
      <h2 className="text-[14px] leading-[20px] font-medium text-fg">{title}</h2>
      <p className="mt-[2px] text-[12.5px] leading-[18px] text-fg3">{hint}</p>
      <textarea
        ref={ta}
        aria-label={title}
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={props.onKeyDown}
        rows={2}
        placeholder={props.k === 'other' ? `Anything else ${EDITION.name} should always know.` : `Nothing here yet. ${hint}`}
        className="selectable mt-[10px] block w-full resize-none overflow-hidden rounded-[8px] border border-line2 bg-field px-[11px] py-[8px] text-[13.5px] leading-[21px] text-fg own-hover placeholder:text-fg4 hover:border-line3 focus:border-focus"
      />
    </section>
  )
}
