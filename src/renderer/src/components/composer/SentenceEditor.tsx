/**
 * The automation fill-in sentence ("Create with Helm"):
 *   [Automation] I want an automation that runs every [interval] (on [day]) (at [time]) to [work]
 * The blanks are accent chips with a dotted underline; each opens a small menu.
 * The work menu lists the automation templates (src/shared/automations.ts, each
 * with its own icon from features/automations/icons.tsx),
 * then "Describe the work", which turns the blank into text the user types.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Clock, CalendarDays, PencilLine, Repeat, Wrench, type LucideProps } from 'lucide-react'
import { TEMPLATES, distinctIcons } from '@shared/automations'
import { INTERVALS, TIME_CHOICES, WEEKDAYS, cleanTime, needsTime, type AutomationSentence, type Interval } from '../../lib/intent'
import { ICON_COMPONENTS } from '../../features/automations/icons'
import { Menu, MenuItem, MenuLabel, MenuSeparator } from '../ui/Menu'
import { cx } from '../ui/cx'

type MenuId = 'interval' | 'day' | 'time' | 'work'

export function SentenceEditor(props: {
  value: AutomationSentence
  onChange: (next: AutomationSentence) => void
  /** Enter in the typed work: send (the composer checks every blank is filled). */
  onSubmit: () => void
  /** The Automation chip, drawn at the start of the sentence. */
  chip: ReactNode
  /** Open this menu at once (screenshots, tests). */
  openMenu?: MenuId | null
}) {
  const s = props.value
  const set = (patch: Partial<AutomationSentence>) => props.onChange({ ...s, ...patch })
  const [menu, setMenu] = useState<MenuId | null>(props.openMenu ?? null)
  const refs = {
    interval: useRef<HTMLButtonElement | null>(null),
    day: useRef<HTMLButtonElement | null>(null),
    time: useRef<HTMLButtonElement | null>(null),
    work: useRef<HTMLButtonElement | null>(null)
  }
  const describe = useRef<HTMLTextAreaElement | null>(null)
  // Each template's own icon (the Automations page's icon set; no two alike).
  const icons = useMemo(() => distinctIcons(TEMPLATES).map((i) => ICON_COMPONENTS[i]), [])
  const close = () => setMenu(null)
  /** The template list's height: what fits above the blank (the menu opens upward) minus its label and Describe row. */
  const [listMax, setListMax] = useState(360)
  useLayoutEffect(() => {
    if (menu !== 'work') return
    const top = refs.work.current?.getBoundingClientRect().top ?? 600
    setListMax(Math.max(150, Math.min(360, top - 140)))
  }, [menu])
  /** After picking how often, an empty work blank gets focus next. */
  const focusWork = () => {
    if (!s.work) setTimeout(() => refs.work.current?.focus(), 0)
  }

  // "Describe the work" puts the cursor in the new text.
  const typing = s.work?.kind === 'text'
  const wasTyping = useRef(typing)
  useEffect(() => {
    if (typing && !wasTyping.current) describe.current?.focus()
    wasTyping.current = typing
  }, [typing])

  const intervalLabel = INTERVALS.find((i) => i.id === s.interval)?.label
  const time = cleanTime(s.time) ?? s.time
  const work = s.work

  return (
    <div data-automation-sentence className="px-[13px] pt-[12px] pb-[6px] text-[14px] leading-[26px] text-fg">
      <span className="mr-[6px] inline-block align-[1px]">{props.chip}</span>
      I want an automation that runs every{' '}
      <Blank
        ref={refs.interval}
        id="interval"
        icon={Repeat}
        filled={!!intervalLabel}
        open={menu === 'interval'}
        onOpen={() => setMenu('interval')}
      >
        {intervalLabel ?? 'select interval'}
      </Blank>
      {s.interval === 'week' && (
        <>
          {' '}on{' '}
          <Blank ref={refs.day} id="day" icon={CalendarDays} filled open={menu === 'day'} onOpen={() => setMenu('day')}>
            {WEEKDAYS[s.weekday] ?? 'Monday'}
          </Blank>
        </>
      )}
      {s.interval === 'month' && ' on the 1st'}
      {needsTime(s.interval) && (
        <>
          {' '}at{' '}
          <Blank ref={refs.time} id="time" icon={Clock} filled open={menu === 'time'} onOpen={() => setMenu('time')}>
            {time}
          </Blank>
        </>
      )}{' '}
      to{' '}
      {typing ? (
        <textarea
          ref={describe}
          rows={1}
          value={work?.kind === 'text' ? work.text : ''}
          aria-label="Describe the work"
          data-describe-work
          placeholder="describe the work…"
          onChange={(e) => set({ work: { kind: 'text', text: e.target.value } })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              props.onSubmit()
              return
            }
            // Empty + Backspace / Escape: the blank comes back.
            if ((e.key === 'Backspace' || e.key === 'Escape') && !(work?.kind === 'text' && work.text)) {
              e.preventDefault()
              set({ work: null })
              requestAnimationFrame(() => refs.work.current?.focus())
            }
          }}
          className="inline-block max-w-full min-w-[230px] resize-none bg-transparent align-top text-[14px] leading-[26px] text-fg outline-none [field-sizing:content] placeholder:text-fg3"
        />
      ) : (
        <Blank ref={refs.work} id="work" icon={Wrench} filled={!!work} open={menu === 'work'} onOpen={() => setMenu('work')}>
          {work?.kind === 'template' ? work.name : 'select the work'}
        </Blank>
      )}

      <Menu open={menu === 'interval'} onClose={close} anchor={refs.interval} side="top" label="How often" width={150}>
        {INTERVALS.map((i) => (
          <MenuItem
            key={i.id}
            label={i.label}
            selected={s.interval === i.id}
            onSelect={() => {
              close()
              set({ interval: i.id as Interval })
              focusWork()
            }}
          />
        ))}
      </Menu>
      <Menu open={menu === 'day'} onClose={close} anchor={refs.day} side="top" label="Which day" width={160}>
        {/* Monday first, like a work week. */}
        {[1, 2, 3, 4, 5, 6, 0].map((d) => (
          <MenuItem
            key={d}
            label={WEEKDAYS[d]}
            selected={s.weekday === d}
            onSelect={() => {
              close()
              set({ weekday: d })
            }}
          />
        ))}
      </Menu>
      <Menu open={menu === 'time'} onClose={close} anchor={refs.time} side="top" label="What time" width={130}>
        <div className="max-h-[248px] overflow-y-auto overscroll-contain" data-time-list>
          {TIME_CHOICES.map((t) => (
            <MenuItem
              key={t}
              label={t}
              selected={time === t}
              onSelect={() => {
                close()
                set({ time: t })
              }}
            />
          ))}
        </div>
      </Menu>
      <Menu open={menu === 'work'} onClose={close} anchor={refs.work} side="top" label="What it does" width={320}>
        <MenuLabel>Templates</MenuLabel>
        {/* 8 templates can be taller than the room above the box: they scroll, Describe the work stays in view. */}
        <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: listMax }} data-template-list>
        {TEMPLATES.map((t, i) => {
          const Icon = icons[i]!
          return (
            <MenuItem
              key={t.name}
              icon={<Icon size={15} strokeWidth={1.5} />}
              label={t.name}
              hint={t.hint}
              selected={work?.kind === 'template' && work.name === t.name}
              onSelect={() => {
                close()
                set({ work: { kind: 'template', name: t.name, prompt: t.prompt } })
              }}
            />
          )
        })}
        </div>
        <MenuSeparator />
        <MenuItem
          icon={<PencilLine size={15} strokeWidth={1.5} />}
          label="Describe the work"
          hint="Type it in your own words"
          onSelect={() => {
            close()
            set({ work: { kind: 'text', text: '' } })
          }}
        />
      </Menu>
    </div>
  )
}

/** One blank: accent text with a dotted underline until it is filled. */
function Blank(props: {
  ref: React.RefObject<HTMLButtonElement | null>
  id: MenuId
  icon: ComponentType<LucideProps>
  filled: boolean
  open: boolean
  onOpen: () => void
  children: ReactNode
}) {
  const Icon = props.icon
  return (
    <button
      ref={props.ref}
      type="button"
      data-blank={props.id}
      data-filled={props.filled || undefined}
      aria-haspopup="menu"
      aria-expanded={props.open}
      onClick={props.onOpen}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          props.onOpen()
        }
      }}
      className={cx(
        'inline-flex items-baseline gap-[5px] rounded-[5px] px-[4px] align-baseline text-link outline-none',
        'focus-visible:bg-link/[0.12]'
      )}
    >
      <Icon size={14} strokeWidth={1.7} className="shrink-0 translate-y-[2px]" />
      <span className={cx(!props.filled && 'underline decoration-link/60 decoration-dotted decoration-[1.5px] underline-offset-[5px]')}>{props.children}</span>
    </button>
  )
}
