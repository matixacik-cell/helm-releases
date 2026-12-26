/**
 * Settings building blocks: a big page
 * title, a small muted section label, then one rounded card of rows (title +
 * muted description on the left, the control on the right) with dashed
 * hairlines between rows. Dropdowns are bordered buttons with a chevron.
 * No gradients, no glows, no status dots. Every color is a theme token.
 */
import { forwardRef, useRef, useState, type ButtonHTMLAttributes, type ComponentType, type InputHTMLAttributes, type ReactNode } from 'react'
import { ChevronDown, type LucideProps } from 'lucide-react'
import { cx } from '../ui/cx'
import { Menu, MenuItem } from '../ui/Menu'

export function Page(props: { title: string; description?: ReactNode; children: ReactNode; wide?: boolean; action?: ReactNode }) {
  return (
    <div className={cx('settings-page mx-auto w-full px-[32px] pt-[24px] pb-[72px]', props.wide ? 'max-w-[900px]' : 'max-w-[818px]')} data-settings-page={props.title}>
      <div data-settings-head className="flex items-start gap-[16px] px-[24px]">
        <h1 data-settings-title className="min-w-0 flex-1 font-display text-[28px] leading-[36px] font-medium tracking-[-0.015em] text-fg">{props.title}</h1>
        {props.action}
      </div>
      {props.description && <p data-settings-desc className="mt-[6px] max-w-[620px] px-[24px] text-[13px] leading-[20px] text-fg3">{props.description}</p>}
      <div data-settings-body className="mt-[24px] flex flex-col gap-[32px]">{props.children}</div>
    </div>
  )
}

export function Group(props: { title?: string; icon?: ReactNode; action?: ReactNode; footer?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="settings-group" {...(props.id ? { 'data-provider-card': props.id } : {})}>
      {(props.title || props.action) && (
        <div data-settings-group-head className="mb-[12px] flex min-h-[22px] items-end justify-between gap-[12px] px-[24px]">
          {props.title && (
            <h2 data-settings-group-title className="flex items-center gap-[8px] text-[14px] font-medium leading-[20px] text-fg3">
              {props.icon}
              {props.title}
            </h2>
          )}
          {props.action}
        </div>
      )}
      <div data-settings-card className="overflow-hidden rounded-[12px] bg-raised px-[16px] [&>*+*]:border-t [&>*+*]:border-line2">
        {props.children}
      </div>
      {props.footer && <p data-settings-footer className="mt-[10px] px-[24px] text-[12.5px] leading-[18px] text-fg4">{props.footer}</p>}
    </section>
  )
}

export function Row(props: {
  label: ReactNode
  hint?: ReactNode
  children?: ReactNode
  stack?: boolean
  id?: string
  /** The General rows: a small bordered tile with a line icon. */
  icon?: ComponentType<LucideProps>
  /** In a provider's card: the one size every way in has there (its key rows are in PasteApiKey.tsx). */
  card?: boolean
}) {
  const Icon = props.icon
  if (props.card) return (
    <div className="flex flex-wrap items-center gap-[8px] px-[16px] py-[10px] text-[13px]" data-setting={props.id}>
      <div className="min-w-[136px] flex-1">
        <span className="font-medium text-fg">{props.label}</span>
        <div className="text-[12px] leading-[17px] text-fg3">{props.hint}</div>
      </div>
      {props.children}
    </div>
  )
  return (
    <div
      className={cx('settings-row flex gap-[16px]', props.hint ? 'min-h-[72px] py-[15px]' : 'min-h-[54px] py-[12px]', props.stack ? 'flex-col items-stretch' : 'items-center')}
      data-setting={props.id}
    >
      <div className={cx('flex min-w-0 flex-1 gap-[14px]', props.stack ? '' : 'items-center')}>
        {Icon && (
          <span data-row-icon className="grid h-[32px] w-[32px] shrink-0 place-items-center self-start rounded-[8px] bg-app text-fg2">
            <Icon size={16} strokeWidth={1.5} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div data-row-label className="text-[14px] leading-[20px] text-fg">{props.label}</div>
          {props.hint && <div data-row-hint className="mt-[3px] text-[13px] leading-[19px] text-fg3">{props.hint}</div>}
        </div>
      </div>
      {props.children !== undefined && <div className={cx('flex shrink-0 items-center gap-[8px]', props.stack && 'w-full')}>{props.children}</div>}
    </div>
  )
}

/** On/off switch: the accent track with a dark knob when on, a gray track when off. */
export function Switch(props: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
      className={cx(
        'relative h-[20px] w-[34px] shrink-0 rounded-[10px] [transition:background-color_var(--control-motion)] active:[&>span]:w-[18px] disabled:opacity-45',
        props.checked ? 'bg-action hover:bg-action-hi' : 'bg-ink/[0.16] hover:bg-ink/[0.22]'
      )}
    >
      <span
        className={cx(
          'absolute top-[2px] h-[16px] w-[16px] rounded-[8px] [transition:left_var(--control-motion),width_var(--control-motion),background-color_var(--control-motion)]',
          props.checked ? 'left-[calc(100%-18px)] bg-knob' : 'left-[2px] bg-app'
        )}
      />
    </button>
  )
}

/**
 * The dropdown control: a bordered button with the value and a chevron
 * that opens a small menu of choices (checked = current).
 */
export function Select<T extends string>(props: {
  value: T
  options: readonly { id: T; label: string; hint?: string; icon?: ReactNode }[]
  onChange: (v: T) => void
  label: string
  disabled?: boolean
  /** Shown in the button before the value (the moon on "Dark"). */
  icon?: ReactNode
  width?: number
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const current = props.options.find((o) => o.id === props.value)
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={props.disabled}
        data-select={props.label}
        data-value={props.value}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          'flex h-[30px] min-w-[96px] shrink-0 items-center gap-[8px] rounded-[8px] border border-line2 bg-app pr-[9px] pl-[12px] text-[13.5px] text-fg transition-[background-color,border-color,transform] duration-150',
          'disabled:pointer-events-none disabled:opacity-45',
          open && 'border-line3'
        )}
      >
        {(props.icon ?? current?.icon) && <span className="flex shrink-0 text-fg2">{props.icon ?? current?.icon}</span>}
        <span className="min-w-0 flex-1 truncate text-left">{current?.label ?? props.value}</span>
        <ChevronDown size={14} strokeWidth={1.6} className={cx('shrink-0 text-fg3 transition-transform duration-150', open && 'rotate-180')} />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={anchor} align="end" width={props.width ?? 220} label={props.label}>
        {props.options.map((o) => (
          <MenuItem
            key={o.id}
            icon={o.icon}
            label={o.label}
            hint={o.hint}
            selected={o.id === props.value}
            onSelect={() => {
              setOpen(false)
              if (o.id !== props.value) props.onChange(o.id)
              anchor.current?.focus()
            }}
          />
        ))}
      </Menu>
    </>
  )
}

/** A row of choices (flat segmented control), for 2-3 short options. */
export function Segmented<T extends string>(props: {
  value: T
  options: readonly { id: T; label: string }[]
  onChange: (v: T) => void
  label: string
  disabled?: boolean
}) {
  return (
    <div role="radiogroup" aria-label={props.label} className={cx('flex rounded-[8px] border border-line2 bg-app p-[2px]', props.disabled && 'opacity-50')}>
      {props.options.map((o) => {
        const on = o.id === props.value
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={props.disabled}
            onClick={() => props.onChange(o.id)}
            className={cx(
              'h-[26px] rounded-[6px] px-[10px] text-[12.5px] whitespace-nowrap',
              on ? 'bg-seg-on text-fg' : 'text-fg3 hover:text-fg2'
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

type Tone = 'default' | 'primary' | 'danger' | 'ghost'
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }>(function Button(
  { tone = 'default', className, ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      type="button"
      data-area-button
      {...rest}
      className={cx(
        'inline-flex h-[30px] shrink-0 items-center justify-center gap-[6px] rounded-[8px] px-[12px] text-[13px] font-medium whitespace-nowrap disabled:pointer-events-none disabled:opacity-45',
        tone === 'primary' && 'bg-action text-action-ink hover:bg-action-hi',
        tone === 'danger' && 'border border-red/40 text-red hover:bg-red/[0.1]',
        tone === 'default' && 'bg-ink/[0.07] text-fg',
        tone === 'ghost' && 'text-fg2 hover:text-fg',
        className
      )}
    />
  )
})

export const TextField = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextField({ className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      {...rest}
      className={cx(
        'h-[30px] min-w-0 rounded-[8px] border border-line2 bg-app px-[10px] text-[13px] text-fg own-hover placeholder:text-fg4 hover:border-line3 focus:border-focus',
        className
      )}
    />
  )
})

/** A small path line with monospace text. */
export function PathText({ children }: { children: ReactNode }) {
  return <span className="truncate font-mono text-[12px] text-fg3 selectable">{children}</span>
}

/** "Ready" in muted gray, "Offline ..." in red: words, never dots. */
export function StatusText({ ok, card, children }: { ok: boolean | null; /** In a provider's card it is as big as the words around it. */ card?: boolean; children: ReactNode }) {
  if (card) return <span className={ok === false ? 'text-red' : ''}>{children}</span>
  return <span className={cx('text-[13px]', ok === null ? 'text-fg4' : ok ? 'text-fg2' : 'text-red')}>{children}</span>
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-[24px] min-w-[24px] items-center justify-center rounded-[6px] border border-line2 bg-app px-[7px] font-sans text-[12.5px] text-fg2">
      {children}
    </kbd>
  )
}
