/**
 * A small centered dialog (flat card on a dimmed window, no blur), plus the
 * three dialogs of the Knowledge page: create a base, add a web page, paste a note.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { KNOWLEDGE_ICONS, type KnowledgeIcon } from '@shared/knowledge'
import { Button, TextField } from '../../components/settings/ui'
import { cx } from '../../components/ui/cx'
import { BaseIcon } from './icons'

export function Dialog(props: { title: string; sub?: ReactNode; onClose: () => void; children: ReactNode; width?: number; label?: string }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        props.onClose()
      }
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [props])
  return (
    <div className="fade-in fixed inset-0 z-[90] flex items-center justify-center bg-shade/[0.38] p-[16px]" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={props.label ?? props.title}
        className="pop-in w-full rounded-[12px] border border-line3 bg-pop px-[20px] pt-[18px] pb-[16px]"
        style={{ maxWidth: props.width ?? 440 }}
        data-knowledge-dialog
      >
        <h2 className="text-[15px] font-semibold text-fg">{props.title}</h2>
        {props.sub && <p className="mt-[4px] text-[13px] leading-[19px] text-fg3">{props.sub}</p>}
        <div className="mt-[14px]">{props.children}</div>
      </div>
    </div>
  )
}

function Actions(props: { busy: boolean; ok: string; disabled?: boolean; onCancel: () => void; error?: string | null }) {
  return (
    <>
      {props.error && (
        <p className="mt-[10px] text-[12.5px] leading-[18px] text-red" role="alert">
          {props.error}
        </p>
      )}
      <div className="mt-[16px] flex justify-end gap-[8px]">
        <Button tone="ghost" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button tone="primary" type="submit" disabled={props.busy || props.disabled}>
          {props.busy ? 'Working…' : props.ok}
        </Button>
      </div>
    </>
  )
}

const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

/** Create (or rename) a knowledge base: name + icon. */
export function NameDialog(props: {
  title: string
  ok: string
  initialName?: string
  initialIcon?: KnowledgeIcon
  onClose: () => void
  onSubmit: (name: string, icon: KnowledgeIcon) => Promise<void>
}) {
  const [name, setName] = useState(props.initialName ?? '')
  const [icon, setIcon] = useState<KnowledgeIcon>(props.initialIcon ?? 'book')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement | null>(null)
  useEffect(() => input.current?.focus(), [])
  return (
    <Dialog title={props.title} sub="One knowledge base per product, project or topic keeps answers easy to check." onClose={props.onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          setError(null)
          props
            .onSubmit(name, icon)
            .then(props.onClose)
            .catch((err: unknown) => setError(errText(err)))
            .finally(() => setBusy(false))
        }}
      >
        <label className="block text-[12.5px] text-fg3" htmlFor="kb-name">
          Name
        </label>
        <TextField id="kb-name" ref={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Bakery handbook" className="mt-[6px] w-full" maxLength={80} />
        <div className="mt-[14px] text-[12.5px] text-fg3">Icon</div>
        <div className="mt-[6px] flex flex-wrap gap-[6px]" role="radiogroup" aria-label="Icon">
          {KNOWLEDGE_ICONS.map((i) => (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={icon === i}
              aria-label={i}
              onClick={() => setIcon(i)}
              className={cx(
                'grid h-[32px] w-[32px] place-items-center rounded-[8px] border',
                icon === i ? 'border-focus bg-ink/[0.08] text-fg' : 'border-line2 text-fg2 hover:text-fg'
              )}
            >
              <BaseIcon icon={i} size={16} />
            </button>
          ))}
        </div>
        <Actions busy={busy} ok={props.ok} disabled={!name.trim()} onCancel={props.onClose} error={error} />
      </form>
    </Dialog>
  )
}

export function UrlDialog(props: { onClose: () => void; onSubmit: (url: string) => Promise<void> }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Dialog title="Add a web page" sub="Tinihero saves the page's readable text (no menus or ads) so the AI can search it, even offline." onClose={props.onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          setError(null)
          props
            .onSubmit(url)
            .then(props.onClose)
            .catch((err: unknown) => setError(errText(err)))
            .finally(() => setBusy(false))
        }}
      >
        <TextField autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/guide" className="w-full" aria-label="Web address" />
        <Actions busy={busy} ok="Add page" disabled={!url.trim()} onCancel={props.onClose} error={error} />
      </form>
    </Dialog>
  )
}

export function NoteDialog(props: { onClose: () => void; onSubmit: (title: string, text: string) => Promise<void> }) {
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Dialog title="Paste a note" sub="Saved as a markdown file in the knowledge base." onClose={props.onClose} width={520}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          setError(null)
          props
            .onSubmit(title, text)
            .then(props.onClose)
            .catch((err: unknown) => setError(errText(err)))
            .finally(() => setBusy(false))
        }}
      >
        <TextField autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" className="w-full" aria-label="Note title" />
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste or type the note…"
          aria-label="Note text"
          rows={9}
          className="mt-[8px] block w-full resize-y rounded-[8px] border border-line2 bg-app px-[10px] py-[8px] text-[13px] leading-[20px] text-fg own-hover placeholder:text-fg4 hover:border-line3 focus:border-focus"
        />
        <Actions busy={busy} ok="Save note" disabled={!text.trim()} onCancel={props.onClose} error={error} />
      </form>
    </Dialog>
  )
}

export function ConfirmDialog(props: { title: string; sub: ReactNode; ok: string; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Dialog title={props.title} sub={props.sub} onClose={props.onClose}>
      {error && <p className="text-[12.5px] text-red">{error}</p>}
      <div className="flex justify-end gap-[8px]">
        <Button tone="ghost" onClick={props.onClose}>
          Cancel
        </Button>
        <Button
          tone="danger"
          autoFocus
          disabled={busy}
          onClick={() => {
            setBusy(true)
            props
              .onConfirm()
              .then(props.onClose)
              .catch((err: unknown) => setError(errText(err)))
              .finally(() => setBusy(false))
          }}
        >
          {props.ok}
        </Button>
      </div>
    </Dialog>
  )
}

export { errText }
