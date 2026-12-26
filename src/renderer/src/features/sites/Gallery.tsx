/**
 * The "New site" template gallery above the composer:
 * category tabs, left/right arrows, a close x, and a row of cover cards
 * ("Name · Kind"). Hover a card = a small Preview pill; Preview = a sheet with
 * the whole page and "Use this template". Click a card = its brief goes into
 * the composer after the Sites chip. Arrow keys move along tabs and cards.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, ChevronLeft, ChevronRight, Eye, X } from 'lucide-react'
import { IconButton } from '../../components/ui/IconButton'
import { cx } from '../../components/ui/cx'
import { SITE_CATEGORIES, templatesIn, type SiteCategory, type SiteTemplate } from './templates'
import { coverOf, isDecoded, preloadCovers, preloadFull } from './thumbs'

export function SiteGallery(props: {
  onPick: (t: SiteTemplate) => void
  onClose: () => void
  /** Screenshots / tests: start on this tab, or with this template's preview open. */
  initialTab?: SiteCategory
  initialPreview?: string | null
}) {
  const [tab, setTab] = useState<SiteCategory>(props.initialTab ?? 'landing')
  const [preview, setPreview] = useState<SiteTemplate | null>(() => SITE_CATEGORIES.flatMap((c) => templatesIn(c.id)).find((t) => t.id === props.initialPreview) ?? null)
  const row = useRef<HTMLDivElement | null>(null)
  const tabsRef = useRef<HTMLDivElement | null>(null)
  const items = templatesIn(tab)

  // The next tabs' covers decode in the background, so switching tabs never shows blank cards.
  useEffect(() => {
    const t = setTimeout(() => SITE_CATEGORIES.forEach((c) => preloadCovers(c.id)), 300)
    return () => clearTimeout(t)
  }, [])
  // A new tab starts at its first card.
  useEffect(() => {
    row.current?.scrollTo({ left: 0 })
  }, [tab])

  const scrollBy = (dir: -1 | 1) => {
    const el = row.current
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.9, behavior: 'smooth' })
  }
  /** ← / → on the arrows: the cards when they overflow, else the next tab (the arrows page through the gallery). */
  const page = (dir: -1 | 1) => {
    const el = row.current
    const canScroll = el && (dir > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 4 : el.scrollLeft > 4)
    if (canScroll) return scrollBy(dir)
    const i = SITE_CATEGORIES.findIndex((c) => c.id === tab)
    const next = SITE_CATEGORIES[(i + dir + SITE_CATEGORIES.length) % SITE_CATEGORIES.length]!
    setTab(next.id)
    tabsRef.current?.querySelector<HTMLElement>(`[data-gallery-tab="${next.id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const i = SITE_CATEGORIES.findIndex((c) => c.id === tab)
    const next = SITE_CATEGORIES[(i + (e.key === 'ArrowRight' ? 1 : -1) + SITE_CATEGORIES.length) % SITE_CATEGORIES.length]!
    setTab(next.id)
    tabsRef.current?.querySelector<HTMLElement>(`[data-gallery-tab="${next.id}"]`)?.focus()
  }
  const onCardKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const cards = [...(row.current?.querySelectorAll<HTMLElement>('[data-site-template]') ?? [])]
    const next = cards[Math.max(0, Math.min(cards.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))]
    next?.focus()
    next?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }

  return (
    <section data-site-gallery aria-label="Site templates" className="mb-[10px] rounded-[12px] border border-line2 bg-raised px-[14px] pt-[10px] pb-[12px]">
      <div className="flex items-center gap-[6px]">
        <div ref={tabsRef} role="tablist" aria-label="Kinds of site" className="scroll-quiet flex min-w-0 flex-1 gap-[2px] overflow-x-auto rounded-[8px] bg-ink/[0.04] p-[2px] [scrollbar-width:none]" onKeyDown={onTabKey}>
          {SITE_CATEGORIES.map((c) => {
            const on = c.id === tab
            return (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                data-gallery-tab={c.id}
                onClick={() => setTab(c.id)}
                className={cx(
                  'inline-flex h-[28px] shrink-0 items-center rounded-[6px] px-[10px] text-[12.5px] whitespace-nowrap',
                  on ? 'border border-line2 bg-btn text-fg' : 'border border-transparent text-fg3 hover:text-fg'
                )}
              >
                {c.label}
              </button>
            )
          })}
        </div>
        <IconButton label="Previous" size="sm" onClick={() => page(-1)}>
          <ChevronLeft size={15} strokeWidth={1.6} />
        </IconButton>
        <IconButton label="Next" size="sm" onClick={() => page(1)}>
          <ChevronRight size={15} strokeWidth={1.6} />
        </IconButton>
        <IconButton label="Close templates" size="sm" onClick={props.onClose} data-gallery-close>
          <X size={15} strokeWidth={1.6} />
        </IconButton>
      </div>

      <div ref={row} role="tabpanel" aria-label={SITE_CATEGORIES.find((c) => c.id === tab)?.label} className="scroll-quiet mt-[10px] flex snap-x gap-[12px] overflow-x-auto [scrollbar-width:none]">
        {items.map((t, i) => (
          <Card key={t.id} t={t} onPick={() => props.onPick(t)} onPreview={() => setPreview(t)} onKeyDown={(e) => onCardKey(e, i)} />
        ))}
      </div>

      {preview && (
        <PreviewSheet
          t={preview}
          onClose={() => setPreview(null)}
          onUse={() => {
            setPreview(null)
            props.onPick(preview)
          }}
        />
      )}
    </section>
  )
}

function Card(props: { t: SiteTemplate; onPick: () => void; onPreview: () => void; onKeyDown: (e: React.KeyboardEvent) => void }) {
  const { t } = props
  const Icon = t.icon
  const src = coverOf(t.id)
  return (
    // One card = a button (pick) with a separate Preview button inside its corner (not nested: siblings in a group).
    <div className="group/card relative w-[calc((100%-24px)/3)] min-w-[168px] shrink-0 snap-start">
      <button
        type="button"
        data-site-template={t.id}
        onPointerEnter={() => preloadFull(t.id)}
        onClick={props.onPick}
        onKeyDown={props.onKeyDown}
        aria-label={`Use the ${t.name} template (${t.kind})`}
        className="sidebar-hover-group block w-full text-left outline-none"
      >
        <span className="sidebar-hover-row block aspect-[16/10] [--hover-layer:1] overflow-hidden rounded-[8px] border border-line2 bg-field group-active/card:scale-[0.985] group-has-[:focus-visible]/card:border-focus">
          {/* Pre-decoded covers (thumbs.ts) draw in the gallery's first frame; others decode off the main thread. */}
          {src && <img src={src} alt="" decoding={isDecoded(src) ? 'sync' : 'async'} draggable={false} className="h-full w-full object-cover object-top" />}
        </span>
        <span className="mt-[7px] flex min-w-0 items-center gap-[6px] text-[12.5px] leading-[18px]">
          <Icon size={13} strokeWidth={1.6} className="shrink-0 text-fg3" />
          <span className="truncate text-fg2 group-hover/card:text-fg">
            {t.name} <span className="text-fg3">· {t.kind}</span>
          </span>
        </span>
      </button>
      <button
        type="button"
        data-template-preview={t.id}
        onClick={props.onPreview}
        onPointerEnter={() => preloadFull(t.id)}
        onFocus={() => preloadFull(t.id)}
        className="absolute top-[8px] right-[8px] inline-flex h-[26px] items-center gap-[5px] rounded-[7px] border border-line2 bg-pop px-[9px] text-[12px] text-fg opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100"
      >
        <Eye size={13} strokeWidth={1.6} />
        Preview
      </button>
    </div>
  )
}

/** The template preview: the whole page, scrollable, plus Use this template. */
function PreviewSheet(props: { t: SiteTemplate; onClose: () => void; onUse: () => void }) {
  const { t } = props
  const src = coverOf(t.id, 'full') ?? coverOf(t.id)
  const useBtn = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    useBtn.current?.focus()
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        props.onClose()
      }
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [props])
  return createPortal(
    <div className="fade-in fixed inset-0 z-[70] flex items-center justify-center bg-shade/[0.38] p-[28px]" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div role="dialog" aria-label={`${t.name} preview`} data-template-sheet={t.id} className="pop-in flex h-full max-h-[860px] w-full max-w-[1080px] flex-col overflow-hidden rounded-[14px] border border-line3 bg-pop">
        <header className="flex shrink-0 items-center gap-[12px] border-b border-line2 py-[10px] pr-[10px] pl-[18px]">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[14px] font-medium text-fg">
              {t.name} · {t.kind}
            </h2>
            <p className="mt-[1px] truncate text-[12px] text-fg3">Template cover preview. Tinihero builds your own version from the brief.</p>
          </div>
          <button
            ref={useBtn}
            type="button"
            data-use-template
            onClick={props.onUse}
            className="inline-flex h-[30px] shrink-0 items-center gap-[6px] rounded-[8px] bg-action px-[12px] text-[13px] font-medium text-action-ink hover:bg-action-hi"
          >
            Use this template
            <ArrowRight size={14} strokeWidth={1.8} />
          </button>
          <IconButton label="Close" size="sm" onClick={props.onClose}>
            <X size={15} strokeWidth={1.5} />
          </IconButton>
        </header>
        <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto bg-app p-[18px]">
          <div className="mx-auto max-w-[960px] overflow-hidden rounded-[8px] border border-line2 bg-field">
            {src && <img src={src} alt={`${t.name} cover`} decoding="async" draggable={false} className="block h-auto w-full" />}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
