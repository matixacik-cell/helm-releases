/**
 * One question with lettered choices, the question card:
 * a grey card, the question in bold, rows A, B, C... with a letter chip, "Something else" dimmer.
 * One click on a row answers (the letter keys too, when no text box has the keyboard); Done only
 * shows for "Choose all that apply" or when the user writes the user's own words. Answered, the card folds in
 * place to the question in grey over the one picked row, its chip in the dot's colour (AnswerFold).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnswerFold } from '../../components/ui/AnswerFold'
import { cx } from '../../components/ui/cx'
import { LETTERS, joinPicks, type Choice, type PickedRow } from './choices'

export interface ChoicePick {
  /** The option picked (options.length = "Something else"). */
  index: number
  /** What the user wrote: "Something else" or "Make changes". */
  text?: string
}

const editable = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))

export function ChoiceCard(props: {
  choice: Choice
  /** "2 of 5" when it is one of several. */
  step?: string
  busy?: boolean
  problem?: string
  /** Under the options, left of Done (the model picker's anchor lives here). */
  extra?: ReactNode
  onDone: (pick: ChoicePick) => void
  data?: Record<string, string>
  /** Answered: folds to this row, or to `line` when there is one. */
  answered?: PickedRow
  line?: ReactNode
}) {
  const { choice, answered } = props
  const box = useRef<HTMLDivElement | null>(null)
  const submit = (pick: ChoicePick) => {
    if (!answered && !props.busy) props.onDone(pick)
  }
  const otherIndex = choice.other ? choice.options.length : -1
  const [picked, setPicked] = useState<number | null>(choice.preselect ?? null)
  // "Choose all that apply": the rows the user ticked (Something else among them = the user's own words too).
  const [ticked, setTicked] = useState<number[]>([])
  const multi = choice.multi === true
  const isOn = (i: number) => (multi ? ticked.includes(i) : picked === i)
  const pick = (i: number) => (multi ? setTicked((t) => (t.includes(i) ? t.filter((x) => x !== i) : [...t, i].sort((a, b) => a - b))) : setPicked(i))
  const [text, setText] = useState('')
  const [full, setFull] = useState(false)
  const input = useRef<HTMLTextAreaElement | null>(null)
  const writes = multi ? ticked.includes(otherIndex) : picked === otherIndex || (picked !== null && choice.options[picked]?.act.do === 'change')
  const ready = (multi ? ticked.length > 0 : picked !== null) && (!writes || text.trim().length > 0) && !props.busy
  const done = () => {
    if (!ready) return
    // Several answers go as one, the user's own words last: told to the dot like "Something else".
    if (multi) return submit({ index: choice.options.length, text: joinPicks([...ticked.filter((i) => i !== otherIndex).map((i) => choice.options[i]!.label), ...(writes ? [text] : [])]) })
    if (picked === null) return
    submit({ index: picked, ...(writes ? { text: text.trim() } : {}) })
  }
  // The way: one click answers. Rows that need the user's words (Something else, Make changes) and
  // "Choose all that apply" still wait for Done.
  const needsWords = (i: number) => i === otherIndex || choice.options[i]?.act.do === 'change'
  const choose = (i: number) => {
    if (answered || props.busy) return
    if (multi || needsWords(i)) return pick(i)
    setPicked(i)
    submit({ index: i })
  }

  // A..Z pick (never while the user types somewhere); Enter in the card's own box finishes.
  useEffect(() => {
    if (answered || props.busy) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || editable(e.target)) return
      const i = LETTERS.indexOf(e.key.toUpperCase())
      const count = choice.options.length + (choice.other ? 1 : 0)
      if (e.key.length === 1 && i >= 0 && i < count) {
        e.preventDefault()
        if (!e.repeat) choose(i)
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (e.target !== document.body) return
        const options = box.current?.querySelectorAll<HTMLButtonElement>('[data-choice-option]')
        if (!options?.length) return
        e.preventDefault()
        options[e.key === 'ArrowDown' ? 0 : count - 1]?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [choice, answered, props.busy])
  useEffect(() => {
    if (writes && !answered) input.current?.focus()
  }, [writes])

  const chip = (i: number, on: boolean, answeredChip = false) => (
    <span
      className={cx('choice-chip grid size-[18px] shrink-0 place-items-center rounded-[4px] text-[10.5px] leading-none font-medium transition-colors duration-150', answeredChip ? 'is-answer' : on && 'is-on')}
      aria-hidden
    >
      {LETTERS[i]}
    </span>
  )

  const answerBody = (answer: PickedRow) => (
    <div className="px-[13px] pt-[11px] pb-[12px]" data-choice-body>
      <div className="choice-title-answered text-[13px] leading-[18px] font-medium" data-choice-title>{choice.title}</div>
      <div className="mt-[9px] flex items-center gap-[9px]" data-choice-picked data-answer-target>
        {chip(answer.index, true, true)}
        <span className="min-w-0 flex-1 text-[12.5px] leading-[17px] text-fg" data-choice-label>{answer.label}</span>
      </div>
    </div>
  )
  // What he picked, marked while the card closes: his row, or each one he ticked.
  const isAnswer = (i: number) => !!answered && (multi ? ticked.includes(i) : answered.index === i)

  const row = (i: number, label: string, hint?: string, muted = false) => (
    <button
      key={i}
      type="button"
      role={multi ? 'checkbox' : 'radio'}
      aria-checked={isOn(i)}
      disabled={props.busy}
      data-answer-picked={isAnswer(i) || undefined}
      onKeyDown={(e) => {
        // ArrowUp must not tell the chat the reader scrolled back.
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.stopPropagation()
          const options = box.current!.querySelectorAll<HTMLButtonElement>('[data-choice-option]')
          const count = options.length
          const next = (i + (e.key === 'ArrowDown' ? 1 : -1) + count) % count
          e.preventDefault()
          options[next]?.focus({ preventScroll: true })
        }
      }}
      onClick={() => choose(i)}
      className={cx('choice-row flex w-full items-center gap-[9px] rounded-[8px] px-[6px] py-[6px] text-left', (isOn(i) || isAnswer(i)) && 'is-on')}
      data-choice-option={i}
    >
      {chip(i, isOn(i))}
      <span className={cx('min-w-0 flex-1 text-[12.5px] leading-[17px]', muted && !isOn(i) ? 'text-[var(--soft-dim)]' : 'text-fg')} data-choice-label>{label}</span>
      {hint && <span className="shrink-0 text-[11.5px] text-[var(--soft-dim)]">{hint}</span>}
    </button>
  )

  const showDone = multi || writes
  const card = (
    <div ref={box} className="choice-card overflow-hidden rounded-[12px]" role="group" aria-label={choice.title}>
      <div className="px-[7px] pt-[11px] pb-[7px]" data-choice-body>
        <div className="flex items-baseline gap-[8px] px-[6px]">
          <div className="min-w-0 flex-1 text-[13px] leading-[18px] font-semibold text-fg" data-choice-title>{choice.title}</div>
          {props.step && <span className="shrink-0 text-[11.5px] text-[var(--soft-dim)] tabular-nums">{props.step}</span>}
        </div>
        {multi && <div className="mt-[1px] px-[6px] text-[12px] text-[var(--soft-dim)]">Choose all that apply</div>}
        {choice.preview && (
          <div className="mx-[6px] mt-[9px] rounded-[9px] bg-ink/[0.05] px-[10px] py-[8px]" data-choice-preview>
            <p className={cx('selectable text-[12.5px] leading-[18px] whitespace-pre-wrap text-fg2', !full && 'line-clamp-6')}>{choice.preview}</p>
            {!full && choice.preview.split('\n').length + choice.preview.length / 90 > 6 && (
              <button type="button" onClick={() => setFull(true)} className="mt-[4px] rounded-[6px] text-[12px] text-fg3 [--hover-inset:-2px_-6px] hover:text-fg">
                Show all
              </button>
            )}
          </div>
        )}
        <div role={multi ? 'group' : 'radiogroup'} aria-label={choice.title} className="mt-[7px] flex flex-col">
          {choice.options.map((o, i) => row(i, o.label, o.hint))}
          {choice.other && row(otherIndex, choice.otherLabel ?? 'Something else', undefined, true)}
        </div>
        {writes && (
          <textarea
            ref={input}
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                done()
              }
            }}
            placeholder={multi || picked === otherIndex ? 'Write your answer' : 'What should change?'}
            className="choice-text mx-[6px] mt-[6px] block w-[calc(100%-12px)] resize-none rounded-[9px] px-[10px] py-[8px] text-[12.5px] leading-[18px] text-fg outline-none placeholder:text-[var(--soft-dim)]"
            data-choice-text
          />
        )}
        {props.problem && <p className="mx-[6px] mt-[6px] text-[12px] leading-[17px] text-red">{props.problem}</p>}
        {(showDone || props.extra) && (
          <div className="mt-[6px] flex items-center justify-end gap-[8px] px-[6px] pb-[2px]">
            {props.extra}
            {showDone && (
              <button
                type="button"
                disabled={!ready}
                onClick={done}
                className="choice-done h-[26px] rounded-full px-[13px] text-[12px] font-medium transition-[opacity] duration-150 disabled:opacity-40"
                data-choice-done
              >
                Done
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
  return (
    <AnswerFold open={!answered} {...props.data} {...(answered && !props.line ? { 'data-choice-answered': answered.index } : {})}
      card={card}
      answer={props.line ?? (answered && (
        <div className="choice-card is-answered overflow-hidden rounded-[12px]" role="group" aria-label={`${choice.title}: ${answered.label}`} data-answer-surface>
          {answerBody(answered)}
        </div>
      ))}
    />
  )
}
