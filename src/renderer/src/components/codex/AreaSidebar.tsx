import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ListFilter, Search, X } from 'lucide-react'
import { IconButton } from '../ui/IconButton'
import { Menu, MenuItem } from '../ui/Menu'
import { cx } from '../ui/cx'
import type { FeatureKey } from '../../features/keys'

const AREAS: readonly FeatureKey[] = ['skills', 'sites', 'automations', 'together', 'friend-chat', 'knowledge']
export const hasAreaSidebar = (page: FeatureKey | null) => page === null || AREAS.includes(page)

export const SEARCH_AREA_EVENT = 'helm:search-area'

type Slots = {
  actions: HTMLDivElement | null
  body: HTMLDivElement | null
  remember: Map<string, unknown>
}

export const AreaSidebarContext = createContext<Slots | null>(null)

/** Keep navigation choices across visits. Classic keeps its own per-visit state. */
export function useAreaChoice<T>(key: string, initial: T): [T, (next: T) => void] {
  const memory = useContext(AreaSidebarContext)?.remember
  const [value, setValue] = useState(() => memory?.has(key) ? memory.get(key) as T : initial)
  return [value, (next) => {
    memory?.set(key, next)
    setValue(next)
  }]
}

export function useAreaSidebar(): boolean {
  return useContext(AreaSidebarContext)?.body != null
}

type SearchControl = { label: string; value: string; onChange: (q: string) => void }
type FilterControl = { label: string; options: { label: string; selected?: boolean; onSelect: () => void }[] }

export function AreaSidebar({ area, children, search, filter }: {
  area: string
  children: ReactNode
  search?: SearchControl
  filter?: FilterControl
}) {
  const slots = useContext(AreaSidebarContext)
  if (!slots?.actions || !slots.body) return null
  return <AreaContents slots={slots} area={area} search={search} filter={filter}>{children}</AreaContents>
}

function AreaContents({ slots, area, children, search, filter }: {
  slots: Slots
  area: string
  children: ReactNode
  search: SearchControl | undefined
  filter: FilterControl | undefined
}) {
  const [searchOpen, setSearchOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const filterRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const searchButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!search) return
    const focus = () => {
      setSearchOpen(true)
      searchRef.current?.focus()
    }
    window.addEventListener(SEARCH_AREA_EVENT, focus)
    return () => window.removeEventListener(SEARCH_AREA_EVENT, focus)
  }, [!!search])
  const closeSearch = () => {
    search?.onChange('')
    setSearchOpen(false)
    searchButton.current?.focus()
  }

  return (
    <>
      {createPortal(
        <>
          {filter && (
            <>
              <IconButton ref={filterRef} label={filter.label} aria-haspopup="menu" aria-expanded={filterOpen} active={filterOpen} onClick={() => setFilterOpen(!filterOpen)}>
                <ListFilter size={18} strokeWidth={1.5} />
              </IconButton>
              <Menu open={filterOpen} onClose={() => setFilterOpen(false)} anchor={filterRef} label={filter.label} align="end" width={236}>
                {filter.options.map((option) => (
                  <MenuItem key={option.label} label={option.label} {...(option.selected === undefined ? {} : { selected: option.selected })} onSelect={() => {
                    setFilterOpen(false)
                    option.onSelect()
                  }} />
                ))}
              </Menu>
            </>
          )}
          {search && (
            <IconButton ref={searchButton} label={search.label} active={searchOpen || !!search.value} onClick={() => {
              if (searchOpen || search.value) closeSearch()
              else setSearchOpen(true)
            }}>
              <Search size={18} strokeWidth={1.5} />
            </IconButton>
          )}
        </>,
        slots.actions!
      )}
      {createPortal(
        <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[8px] pt-[6px] pb-[10px]" data-area-sidebar={area}>
          {search && (searchOpen || search.value) && (
            <div className="mb-[8px] flex h-[36px] items-center gap-[7px] rounded-[9px] bg-pill px-[9px] focus-within:ring-1 focus-within:ring-focus">
              <Search size={16} className="shrink-0 text-fg3" />
              <input
                ref={searchRef}
                autoFocus={searchOpen}
                aria-label={search.label}
                placeholder={search.label}
                value={search.value}
                onChange={(e) => search.onChange(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') closeSearch() }}
                className="min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-fg4"
              />
              <button type="button" aria-label="Clear search" onClick={closeSearch} className="rounded-md p-1 text-fg3 hover:text-fg"><X size={15} /></button>
            </div>
          )}
          {children}
        </div>,
        slots.body!
      )}
    </>
  )
}

export function AreaSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-[14px]">
      <h2 className="px-[9px] pt-[4px] pb-[5px] text-[13px] leading-[19px] font-medium text-fg3">{title}</h2>
      {children}
    </section>
  )
}

export function AreaRow({ icon, label, selected, trailing, onClick, large = false }: {
  icon: ReactNode
  label: string
  selected?: boolean
  trailing?: ReactNode
  onClick: () => void
  large?: boolean
}) {
  return (
    <button
      type="button"
      aria-current={selected ? 'page' : undefined}
      title={label}
      onClick={onClick}
      className={cx(
        'sidebar-hover-row sidebar-hover-press no-drag flex w-full items-center gap-[8px] rounded-[8px] px-[9px] text-left outline-offset-[-2px] focus-visible:outline focus-visible:outline-focus',
        large ? 'min-h-[44px] text-[16px] font-medium' : 'min-h-[33px] text-[14px] font-medium',
        selected ? 'bg-(--dock-selected) text-fg' : 'text-fg2 hover:text-fg'
      )}
    >
      <span className="flex w-[18px] shrink-0 justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </button>
  )
}

export function AreaEmpty({ children }: { children: ReactNode }) {
  return <p className="px-[9px] py-[7px] text-[13px] leading-[18px] text-fg4">{children}</p>
}
