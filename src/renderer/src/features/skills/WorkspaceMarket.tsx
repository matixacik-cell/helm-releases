/**
 * The skill market in the workspace look: one row of chips that jump to the sections below,
 * six skills per section with View more, a section of connectors of their own under the first one, and a skeleton while the list is read.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RiArrowDownSLine } from '@remixicon/react'
import { FEATURED_SKILLS, SKILL_CATEGORIES } from '@shared/skill-sources'
import { sortSkills, type MarketSkill } from '@shared/skill-market'
import { ChipBar, EmptyRows, SectionTitle } from './ExtensionRow'
import { SkillTile } from './SkillTile'
import type { SkillLook } from './icons'

const FIRST = 6

/** `title` = the heading, where the chip's word alone would not say what is under it. */
interface Section { id: string; label: string; title?: string; skills: MarketSkill[] }

export function WorkspaceMarket({ skills, query, looks, row, connectors }: {
  skills: MarketSkill[]
  query: string
  looks: ReadonlyMap<string, SkillLook>
  row: (s: MarketSkill) => ReactNode
  /** The Connectors section (its own title and tiles, `data-market-shelf="connectors"`), right under the first one. */
  connectors?: ReactNode
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [current, setCurrent] = useState('new')
  const root = useRef<HTMLDivElement | null>(null)
  const sections = useMemo<Section[]>(() => {
    if (query.trim()) return skills.length ? [{ id: 'all', label: 'Results', skills: sortSkills(skills, 'popular') }] : []
    const named = (names: readonly string[]) => names.map((n) => skills.find((s) => s.name === n && !s.builtIn)).filter((s): s is MarketSkill => !!s)
    return [
      { id: 'new', label: 'New & noteworthy', skills: sortSkills(skills.filter((s) => !s.builtIn), 'newest') },
      { id: 'featured', label: 'Featured', title: 'Featured skills', skills: named(FEATURED_SKILLS) },
      ...Object.entries(SKILL_CATEGORIES).map(([label, names]) => ({ id: label, label, skills: named(names) })),
      { id: 'all', label: 'All skills', skills: sortSkills(skills, 'popular') }
    ].filter((s) => s.skills.length > 0)
  }, [skills, query])
  // The chip of the section at the top of the page is the chosen one.
  useEffect(() => {
    const scroller = root.current?.closest('[data-extensions-scroll]')
    if (!scroller || query) return
    const seen = new Set<string>()
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const id = (e.target as HTMLElement).dataset.marketShelf!
        if (e.isIntersecting) seen.add(id)
        else seen.delete(id)
      }
      const top = sections.find((s) => seen.has(s.id))
      if (top) setCurrent(top.id)
    }, { root: scroller, rootMargin: '0px 0px -55% 0px' })
    for (const el of root.current!.querySelectorAll('[data-market-shelf]')) io.observe(el)
    return () => io.disconnect()
  }, [sections, query])
  const jump = (id: string) => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    root.current?.querySelector(`[data-market-shelf="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' })
  }
  if (!sections.length) return <><EmptyRows>{query ? `No skills match “${query}”.` : 'Nothing to show yet.'}</EmptyRows>{connectors}</>
  return (
    <div ref={root}>
      {!query.trim() && (
        <div className="market-chips">
          <ChipBar label="Sections" items={sections.map(({ id, label }) => ({ id, label }))} value={current} onChange={jump} />
        </div>
      )}
      {sections.map((s, i) => {
        const all = open.has(s.id) || !!query.trim()
        const rest = s.skills.slice(FIRST)
        return (
          <Fragment key={s.id}>
          <section data-market-shelf={s.id}>
            <SectionTitle>{s.title ?? s.label}</SectionTitle>
            <div data-market-rows>{(all ? s.skills : s.skills.slice(0, FIRST)).map(row)}</div>
            {!all && rest.length > 0 && (
              <button type="button" className="market-more" onClick={() => setOpen(new Set([...open, s.id]))} data-market-more>
                <span aria-hidden>{rest.slice(0, 3).map((k) => <SkillTile key={k.id} look={looks.get(k.id)!} size={20} radius={6} />)}</span>
                View more
                <RiArrowDownSLine size={14} />
              </button>
            )}
          </section>
          {i === 0 && connectors}
          </Fragment>
        )
      })}
    </div>
  )
}

/** The list's shape while it is read: chips, a title and six rows. */
export function MarketSkeleton() {
  return (
    <div className="market-skeleton" role="status" aria-label="Reading the skill market" data-market-skeleton>
      <div><i /><i /><i /></div>
      <b />
      {Array.from({ length: FIRST }, (_, i) => <p key={i}><i /><span><i /><i /></span><i /></p>)}
    </div>
  )
}
