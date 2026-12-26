/**
 * The Bot Marketplace: Helm's own ready-made dots, a featured row
 * of four, category chips with counts, search, and one section per home category in two columns, each bot with Add.
 * Add makes the dot (its job and playbook from @shared/bot-market) and opens its chat, where it asks its first
 * getting-started question; a bot already in the sidebar shows Open.
 *
 * The page grows with the window (on the user's big screen it looked small): one factor `--s` from the page's own
 * width scales type, cards, faces and spacing (1 at a 1440 window, about 1.55 at 2560).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import { MARKET_BOTS, MARKET_CATEGORIES, searchMarket, type MarketBot, type MarketCategory } from '@shared/bot-market'
import { EDITION, DOT_NAME } from '@shared/edition'
import { blobColor } from '@shared/blob'
import { Blob } from '../../components/dots/Blob'
import { cx } from '../../components/ui/cx'
import { useHoverLook } from './hover-look'
import { openDotsView, openNewDot, useDots } from './store'
import { useTakeOn } from './take-on'

type Filter = MarketCategory | 'all'

/** The page's scale from its width: 1 up to about 1100 px, then growing to 1.55 at about 2230 px. Pure. */
export function marketScale(width: number): number {
  return Math.min(1.55, Math.max(1, 1 + ((width - 1100) / 1120) * 0.55))
}

function useScale() {
  const ref = useRef<HTMLDivElement>(null)
  const [s, setS] = useState(1)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setS(Math.round(marketScale(el.clientWidth) * 100) / 100)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return { ref, s }
}

export function BotMarket() {
  const { dots } = useDots()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const { adding, takeOn, menu } = useTakeOn()
  const { ref, s } = useScale()
  const found = useMemo(() => searchMarket(query, filter), [query, filter])
  const browsing = filter === 'all' && !query.trim()
  const count = (c: MarketCategory) => MARKET_BOTS.filter((b) => b.categories.includes(c)).length
  const mine = (bot: MarketBot) => dots.find((d) => d.market === bot.id)

  const act = (bot: MarketBot, button: HTMLButtonElement) => {
    const have = mine(bot)
    if (have) return openDotsView({ kind: 'chat', id: have.id, panel: null })
    takeOn(bot, button)
  }
  const button = (bot: MarketBot, primary?: boolean) => (
    <AddButton bot={bot} have={!!mine(bot)} busy={adding === bot.id} primary={primary} onClick={(button) => act(bot, button)} />
  )

  return (
    <div ref={ref} className="scroll-quiet h-full overflow-y-auto [scrollbar-gutter:stable]" style={{ ['--s' as string]: s }} data-bot-market data-scale={s}>
      {menu}
      <div className="market-page mx-auto w-full">
        <header>
          <h1 className="market-title">Bot Marketplace</h1>
          <p className="market-lede market-dim">Ready-made {DOT_NAME.Dots} from {EDITION.name}. Add one and it asks what you need before it starts.</p>
        </header>

        <div className="market-toolbar flex items-center" data-market-toolbar>
          <ChipRow>
            <Chip on={filter === 'all'} onClick={() => setFilter('all')} label="All" count={MARKET_BOTS.length} />
            {MARKET_CATEGORIES.filter((c) => count(c.id) > 0).map((c) => (
              <Chip key={c.id} on={filter === c.id} onClick={() => setFilter(c.id)} label={c.label} count={count(c.id)} />
            ))}
          </ChipRow>
          <label className="market-search flex shrink-0 items-center rounded-full">
            <Search aria-hidden className="market-dim market-icon shrink-0" strokeWidth={1.8} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search bots" aria-label="Search bots" className="market-text min-w-0 flex-1 bg-transparent outline-none" />
            {query && (
              <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="market-dim grid place-items-center rounded-full">
                <X className="market-icon" strokeWidth={2} />
              </button>
            )}
          </label>
        </div>

        {browsing ? (
          <>
            <Section title="Featured">
              <div className="market-featured grid grid-cols-4" data-market-featured>
                {MARKET_BOTS.filter((b) => b.featured).map((bot) => (
                  <FeaturedCard key={bot.id} bot={bot} size={Math.round(100 * s)} action={button(bot, true)} />
                ))}
              </div>
            </Section>
            {MARKET_CATEGORIES.map((c) => {
              // Each bot once, in its home category; the chip shows every bot that fits.
              const bots = MARKET_BOTS.filter((b) => b.categories[0] === c.id)
              return (
                <Section key={c.id} title={c.label} count={count(c.id)} onAll={count(c.id) > bots.length ? () => setFilter(c.id) : undefined}>
                  <BotList bots={bots} size={Math.round(50 * s)} action={button} />
                </Section>
              )
            })}
          </>
        ) : found.length ? (
          <Section title={query.trim() ? `Bots for “${query.trim()}”` : MARKET_CATEGORIES.find((c) => c.id === filter)!.label} count={found.length}>
            <BotList bots={found} size={Math.round(50 * s)} action={button} />
          </Section>
        ) : (
          <div className="market-empty flex flex-col items-center text-center" data-market-empty>
            <p className="market-text market-empty-title">No ready-made bot does that yet.</p>
            <p className="market-dim market-small">Make your own: tell it the job and it sets itself up.</p>
            <button type="button" onClick={openNewDot} className="market-add is-primary sidebar-hover-row rounded-full">New {DOT_NAME.dot}</button>
          </div>
        )}
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- pieces */

/**
 * The chips on one line, never wrapped: the row scrolls sideways with no
 * scrollbar, fades where it is cut, and a small round arrow at that end scrolls it.
 */
function ChipRow({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState({ left: false, right: false })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const left = el.scrollLeft > 1
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    for (const c of Array.from(el.children)) ro.observe(c)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
  }, [])
  const scroll = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * Math.max(120, ref.current.clientWidth * 0.6), behavior: 'smooth' })
  return (
    <div className="market-chips-wrap relative min-w-0 flex-1" data-market-chips data-more={[more.left && 'left', more.right && 'right'].filter(Boolean).join(' ')}>
      <div ref={ref} className={cx('market-chips flex items-center', more.left && 'fade-left', more.right && 'fade-right')} role="tablist" aria-label="Categories">
        {children}
      </div>
      {more.left && (
        <button type="button" aria-label="Scroll categories left" onClick={() => scroll(-1)} className="market-arrow is-left sidebar-hover-row grid place-items-center rounded-full" data-market-arrow="left">
          <ChevronLeft className="market-icon" strokeWidth={2} />
        </button>
      )}
      {more.right && (
        <button type="button" aria-label="Scroll categories right" onClick={() => scroll(1)} className="market-arrow is-right sidebar-hover-row grid place-items-center rounded-full" data-market-arrow="right">
          <ChevronRight className="market-icon" strokeWidth={2} />
        </button>
      )}
    </div>
  )
}

function Chip({ on, onClick, label, count }: { on: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      // A chip half under the fade comes fully into view when picked.
      onClick={(e) => { e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); onClick() }}
      className={cx('market-chip sidebar-hover-row flex items-center rounded-full', on && 'is-on')} data-market-chip={label}>
      {label}
      <span className="market-chip-count">{count}</span>
    </button>
  )
}

function Section({ title, count, onAll, children }: { title: string; count?: number; onAll?: () => void; children: ReactNode }) {
  return (
    <section className="market-section" aria-label={title} data-market-section={title}>
      <div className="market-section-head flex items-baseline justify-between">
        <h2 className="market-text">
          <span className="market-section-title">{title}</span>
          {count !== undefined && <span className="market-dim market-count">{count}</span>}
        </h2>
        {onAll && <button type="button" onClick={onAll} className="market-link market-small">Show all</button>}
      </div>
      {children}
    </section>
  )
}

function AddButton({ bot, have, busy, primary, onClick }: { bot: MarketBot; have: boolean; busy: boolean; primary?: boolean; onClick: (button: HTMLButtonElement) => void }) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick(e.currentTarget) }}
      disabled={busy}
      aria-label={have ? `Open ${bot.name}` : `Add ${bot.name}`}
      className={cx('market-add sidebar-hover-row flex shrink-0 items-center justify-center rounded-full', primary && !have && 'is-primary', have && 'is-open')}
      data-market-add={bot.id}
    >
      {have ? 'Open' : busy ? 'Adding' : 'Add'}
    </button>
  )
}

/** The featured card: the bot big on a soft tint of its own colour. It reacts like a pinned bot in the Dots list
 *  (DotsSidebar.tsx PinnedDot): the fill, and the bot looks at the pointer anywhere on the card. */
function FeaturedCard({ bot, size, action }: { bot: MarketBot; size: number; action: ReactNode }) {
  const look = useHoverLook()
  return (
    <article className="market-card sidebar-hover-row flex flex-col" data-market-card={bot.id} onPointerEnter={look.onPointerEnter} onPointerMove={look.onPointerMove} onPointerLeave={look.onPointerLeave}>
      <div className="market-stage grid place-items-center" style={{ ['--bot' as string]: blobColor(bot.look.color) }}>
        <Blob color={bot.look.color} shape={bot.look.body} size={size} seed={bot.id} looking={look.looking} pointer={look.pointer} />
      </div>
      {/* A narrow card puts Add under the name instead of squeezing it to "Lead Fin…" (test.100 sweep). */}
      <div className="market-card-foot flex flex-wrap items-center gap-y-[10px]">
        <div className="min-w-[132px] flex-1">
          <h3 className="market-name truncate">{bot.name}</h3>
          <p className="market-dim market-small">{bot.role}</p>
        </div>
        {action}
      </div>
    </article>
  )
}

function BotList({ bots, size, action }: { bots: MarketBot[]; size: number; action: (bot: MarketBot) => ReactNode }) {
  return (
    <div className="market-list grid grid-cols-2">
      {bots.map((bot) => <BotRow key={bot.id} bot={bot} size={size} action={action(bot)} />)}
    </div>
  )
}

/** A bot in a section. It reacts like a bot's row in the Dots list (DotsSidebar.tsx DotRow): the fill, and the bot
 *  looks at the pointer while it is on its face. */
function BotRow({ bot, size, action }: { bot: MarketBot; size: number; action: ReactNode }) {
  const look = useHoverLook()
  return (
    <article className="market-row sidebar-hover-row flex" data-market-row={bot.id}>
      <div className="flex shrink-0 self-start" onPointerEnter={look.onPointerEnter} onPointerMove={look.onPointerMove} onPointerLeave={look.onPointerLeave} data-market-face>
        <Blob color={bot.look.color} shape={bot.look.body} size={size} seed={bot.id} looking={look.looking} pointer={look.pointer} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between">
          <div className="min-w-0">
            <h3 className="market-name truncate">{bot.name}</h3>
            <p className="market-dim market-small">{bot.role}</p>
          </div>
          {action}
        </div>
        <p className="market-body line-clamp-2">{bot.tagline}</p>
      </div>
    </article>
  )
}
