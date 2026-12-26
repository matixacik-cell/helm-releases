/**
 * Extensions brings installed plugin skills, the skill catalog and Connectors into one page.
 * Skills shows the market list (MarketList: Featured, then All skills); Installed
 * shows what you have (InstalledList). Rows and tiles are shared with the Connectors tab (ExtensionRow,
 * SkillTile, header-state). The tab lives in features/connectors/route.ts (`useExtensionsTab`).
 */
import { DATA_NAME } from '@shared/edition'
import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react'
import { Check, FolderOpen, LayoutGrid, Link2, Plug, Puzzle, RotateCw, Search, Tag, X, type LucideIcon } from 'lucide-react'
import { SKILL_CATEGORIES } from '@shared/skill-sources'
import { CONNECTOR_CATEGORIES } from '@shared/mcp-featured'
import { AreaEmpty, AreaRow, AreaSection, AreaSidebar, useAreaChoice, useAreaSidebar } from '../../components/codex/AreaSidebar'
import { DEFAULT_MARKET_MODE, type MarketMode, type MarketSkill } from '@shared/skill-market'
import { useController } from '../../state/controller'
import { Button, TextField } from '../../components/settings/ui'
import { Menu, MenuSeparator } from '../../components/ui/Menu'
import { Accent } from '../../components/ui/Accent'
import { cx } from '../../components/ui/cx'
import { Tooltip } from '../../components/ui/Tooltip'
import { ConnectorsArt, DiscoveryHero, SkillsArt } from '../../components/ui/DiscoveryHero'
import { useCodexWidths } from '../../components/codex/widths'
import { isMac } from '../../lib/platform'
import { useExtensionsTab, type ExtensionsTab } from '../connectors/route'
// The Connectors tab (fm/helm-mcp-tab).
import ConnectorsTab from '../connectors/ConnectorsTab'
import { requestAddConnector, requestConnectorsRefresh, setConnectorsInstalled, setConnectorsQuery, useConnectorsHeader } from '../connectors/header'
import { setEnabled, skillCards } from './groups'
import { MarketList } from './MarketList'
import { cardLooks, InstalledList } from './InstalledList'
import { SkillSheet } from './InstalledSheet'
import { ModeOption } from './Browse'
import { useInstalledSkills, useMarketCatalog } from './market-api'
import { WorkspaceNav, type Mine } from './WorkspaceNav'
import { LookIcon } from '../../components/ui/LookIcon'
import { workspaceLook } from '../../lib/workspace-look'
import { RiLeafLine, RiRefreshLine, RiSearchLine } from '@remixicon/react'
import { runExtensionsAction, setExtensionsInstalled, setExtensionsQuery, useExtensionsAction, useExtensionsInstalled, useExtensionsQuery } from './header-state'

const TABS = [
  { id: 'plugins', label: 'Plugins', icon: Puzzle },
  { id: 'skills', label: 'Skills', icon: LayoutGrid },
  { id: 'mcp', label: 'Connectors', icon: Plug }
] satisfies { id: ExtensionsTab; label: string; icon: LucideIcon }[]

/** What the header lists after "With" in the workspace look. */
const SKILL_PHRASES = ['Office productivity', 'Websites and design', 'Coding'] as const

export default function ExtensionsPage() {
  const ctl = useController()
  const { state, dispatch } = ctl
  const codex = useAreaSidebar()
  const { sections } = useCodexWidths()
  const [tab, setTab] = useExtensionsTab()
  const pluginsTab = tab === 'plugins'
  const skillsTab = tab !== 'mcp'
  const skillInstalled = useExtensionsInstalled('skills')
  const mcpHeader = useConnectorsHeader()
  const setInstalled = (t: ExtensionsTab, on: boolean) => {
    if (t === 'mcp') setConnectorsInstalled(on)
    if (t === 'skills') setExtensionsInstalled(t, on)
  }
  const [skillCategory, setSkillCategory] = useAreaChoice('extensions:skillCategory', 'all')
  const [connectorCategory, setConnectorCategory] = useAreaChoice('extensions:connectorCategory', 'all')
  const query = useExtensionsQuery()
  const workspace = workspaceLook(state.settings.appearance)
  // In the workspace look Connectors is one page: what to add, what the user has, the whole list.
  const connectorsPage = workspace && !skillsTab
  const installedView = pluginsTab || (skillsTab ? skillInstalled : connectorsPage || mcpHeader.installed)
  const [commandsOnly, setCommandsOnly] = useState(false)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [marketOpen, setMarketOpen] = useState<string | null>(null)
  const [extra, setExtra] = useState<MarketSkill[]>([])
  useEffect(() => ctl.refreshCommands(), [ctl.refreshCommands])
  const market = useInstalledSkills(ctl.refreshCommands)
  const installed = market.installed?.skills ?? []
  const { refresh, catalog } = useMarketCatalog()
  const scroller = useRef<HTMLDivElement | null>(null)
  // One scroll area for every tab and view: switching changes only the list inside, from the top.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
  }, [tab, installedView])
  const cards = useMemo(() => skillCards(ctl.commands, state.settings.commands), [ctl.commands, state.settings.commands])
  const looks = useMemo(() => cardLooks(cards), [cards])
  const open = cards.find((c) => c.key === openKey) ?? null
  const view = !skillsTab ? 'mcp' : installedView ? 'installed' : 'market'

  const closeSheets = () => {
    setOpenKey(null)
    setMarketOpen(null)
  }
  const refreshSkills = useCallback(() => {
    ctl.refreshCommands()
    void refresh()
  }, [ctl, refresh])
  useExtensionsAction('skills', 'refresh', refreshSkills)
  // The Connectors tab listens on its own header store (features/connectors/header.ts): pass this header's
  // search, Installed, Refresh and Add connector on, and take back the tab's own Installed switch.
  useExtensionsAction('mcp', 'add', requestAddConnector)
  useExtensionsAction('mcp', 'refresh', requestConnectorsRefresh)
  useEffect(() => setConnectorsQuery(query), [query])

  const categories = [
    { id: 'all', label: 'All categories' },
    { id: 'featured', label: 'Featured' },
    ...(skillsTab ? Object.keys(SKILL_CATEGORIES).map((label) => ({ id: label, label })) : CONNECTOR_CATEGORIES)
  ]
  const category = skillsTab ? skillCategory : connectorCategory
  const setCategory = skillsTab ? setSkillCategory : setConnectorCategory
  const showTab = (next: ExtensionsTab) => {
    closeSheets()
    setCommandsOnly(false)
    setTab(next)
    setInstalled(next, false)
  }
  const showInstalled = () => {
    closeSheets()
    setInstalled(tab, true)
  }
  const chosen: Mine | null = !installedView ? null : pluginsTab ? 'plugins' : !skillsTab ? 'connectors' : commandsOnly ? 'commands' : 'skills'
  const showMine = (what: Mine) => {
    const next: ExtensionsTab = what === 'plugins' ? 'plugins' : what === 'connectors' ? 'mcp' : 'skills'
    closeSheets()
    setCommandsOnly(what === 'commands')
    setTab(next)
    setInstalled(next, true)
  }
  const installedSkills = cards.filter((card) => card.kind === 'skill' && (!pluginsTab || card.source) && (!query || [card.title, card.description, card.source ?? ''].some((text) => text.toLowerCase().includes(query.trim().toLowerCase()))))

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col" data-skills-page data-tab={tab} data-view={view === 'installed' ? 'yours' : view === 'market' ? 'browse' : 'mcp'}>
      <AreaSidebar
        area="extensions"
        {...(!workspace ? { search: { label: 'Search extensions', value: query, onChange: setExtensionsQuery } } : {})}
        {...(!pluginsTab && !workspace ? { filter: {
          label: 'Filter extensions',
          options: installedView
            ? [{ label: 'Browse', onSelect: () => showTab(tab) }, { label: 'Installed', selected: true, onSelect: showInstalled }]
            : categories.map(({ id, label }) => ({ label, selected: category === id, onSelect: () => setCategory(id) }))
        } } : {})}
      >
        {workspace ? (
          <WorkspaceNav
            cards={cards}
            installed={installed}
            looks={looks}
            chosen={chosen}
            openKey={openKey}
            onDiscover={() => showTab('skills')}
            onMine={showMine}
            onSkill={(key) => (showMine('skills'), setOpenKey(key))}
          />
        ) : <>
        {TABS.map(({ id, label, icon: Icon }) => (
          <AreaRow key={id} icon={<Icon size={16} />} label={label} selected={tab === id && (pluginsTab || !installedView)} onClick={() => showTab(id)} />
        ))}
        {!pluginsTab && <AreaRow icon={<Check size={17} />} label="Installed" selected={installedView} onClick={showInstalled} />}
        {installedView ? skillsTab && (
          <AreaSection title="Installed skills">
            {installedSkills.map((card) => (
              <AreaRow key={card.key} icon={<LayoutGrid size={15} />} label={card.title} selected={openKey === card.key} onClick={() => setOpenKey(card.key)} />
            ))}
            {!installedSkills.length && <AreaEmpty>{query ? 'No matching skills' : 'No skills installed'}</AreaEmpty>}
          </AreaSection>
        ) : (
          <AreaSection title="Categories">
            {categories.map(({ id, label }) => <AreaRow key={id} icon={<Tag size={15} />} label={label} selected={id === category} onClick={() => setCategory(id)} />)}
          </AreaSection>
        )}
        </>}
      </AreaSidebar>
      <header className="drag flex h-[60px] shrink-0 items-center gap-[10px] pr-[22px] pl-[40px]" data-extensions-header data-area-header={codex || undefined}>
        {!sections && codex && !pluginsTab ? <div className="min-w-0">
          <h1 className="area-title">{installedView ? (skillsTab ? 'Installed skills' : 'Installed connectors') : skillsTab ? 'Skills' : 'Connectors'}</h1>
          <p className="area-subtitle">{skillsTab ? 'Give Tinihero instructions for a specific kind of work.' : 'Connect Tinihero to the tools and services you use.'}</p>
        </div> : <ExtensionsTabs tab={tab} onTab={(t) => (closeSheets(), setCommandsOnly(false), setTab(t))} />}
        <div className="flex-1" />
        <div className="no-drag flex items-center gap-[6px]">
          {tab === 'skills' && catalog?.refreshing && !workspace && (
            <span className="mr-[2px] text-[12.5px] text-fg3" data-extensions-updating>
              Updating…
            </span>
          )}
          <Tooltip label={pluginsTab ? 'Reload plugin skills' : skillsTab ? 'Check GitHub for new skills' : 'Check the connectors again'}>
            <button
              type="button"
              aria-label="Refresh"
              onClick={() => pluginsTab ? ctl.refreshCommands() : runExtensionsAction(tab, 'refresh')}
              data-extensions-action="refresh"
              className="grid h-[34px] w-[34px] cursor-pointer place-items-center rounded-[9px] border border-line2 bg-raised text-fg2 hover:text-fg"
            >
              {workspace
                ? <RiRefreshLine size={14} className={cx(skillsTab && (!catalog || catalog.refreshing) && !installedView && 'opacity-40')} />
                : <RotateCw size={15} strokeWidth={1.8} className={cx(skillsTab && catalog?.refreshing && 'opacity-60')} />}
            </button>
          </Tooltip>
          <SearchBox tab={tab} value={query} onChange={setExtensionsQuery} />
          {!pluginsTab && !workspace && <button
            type="button"
            aria-pressed={installedView}
            onClick={() => (closeSheets(), setInstalled(tab, !installedView))}
            data-extensions-installed
            className={cx('h-[34px] cursor-pointer rounded-[9px] border px-[14px] text-[14px] font-medium text-fg', installedView ? 'border-line3 bg-ink/[0.14]' : 'border-line2 bg-raised')}
          >
            {sections && skillsTab && cards.length > 0 ? <>Installed <span className="ml-[3px] text-fg3 tabular-nums">{cards.length}</span></> : 'Installed'}
          </button>}
          {pluginsTab ? null : skillsTab ? (
            <AddSkill
              onFound={(found) => {
                setExtra(found)
                setExtensionsInstalled('skills', false)
                setOpenKey(null)
                setMarketOpen(found[0]!.id)
              }}
              onInstalled={() => setExtensionsInstalled('skills', true)}
            />
          ) : (
            <AddButton label="Add connector" onClick={() => runExtensionsAction('mcp', 'add')} />
          )}
        </div>
      </header>
      <div ref={scroller} className="scroll-quiet min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]" data-extensions-scroll>
        {/* The ONE column for every tab: width, side padding and top offset are set here only. */}
        <div className="mx-auto w-full max-w-[1000px] px-[26px] pt-[8px] pb-[72px]" data-extensions-column data-area-column>
          {sections && (!installedView || connectorsPage) && (
            skillsTab
              ? <DiscoveryHero icon={workspace ? <RiLeafLine size={16} /> : <LayoutGrid size={16} strokeWidth={1.7} />} area={workspace ? 'Tinihero Skills' : 'Skills'} {...(workspace ? { subtitle: 'With', phrases: SKILL_PHRASES } : { subtitle: 'Teach Tinihero a kind of work: design, documents, research, code' })} art={<SkillsArt />} />
              : <DiscoveryHero icon={<Plug size={16} strokeWidth={1.7} />} area="Connectors" {...(workspace ? { subtitle: 'With the tools and services you use', underlined: 'tools and services' } : { subtitle: 'Connect Tinihero to the tools and services you use' })} art={<ConnectorsArt />} />
          )}
          {view === 'mcp' ? (
            <div data-mcp-tab className="[&>.settings-page]:max-w-none [&>.settings-page]:px-0 [&>.settings-page]:pt-0">
              <ConnectorsTab {...(workspace ? { layout: 'page' as const } : {})} {...(codex && !workspace ? { category: connectorCategory, onCategory: setConnectorCategory } : {})} />
            </div>
          ) : view === 'installed' ? (
            <InstalledList key={chosen ?? ''} start={commandsOnly ? 'commands' : 'all'} cards={cards} looks={looks} query={query} openKey={openKey} onOpen={setOpenKey} onlyPlugins={pluginsTab} />
          ) : (
            <MarketList query={query} openId={marketOpen} onOpen={setMarketOpen} extra={extra} {...(workspace ? { connectors: <ConnectorsTab layout="shelf" onSeeAll={() => showMine('connectors')} /> } : {})} {...(codex && !workspace ? { category: skillCategory, onCategory: setSkillCategory } : {})} />
          )}
        </div>
      </div>
      {view === 'installed' && (
        <SkillSheet
          card={open}
          market={open?.market ? installed.find((k) => k.name === open.name) : undefined}
          look={open ? looks.get(open.key) : undefined}
          onClose={() => setOpenKey(null)}
          onEnable={(c, on) => dispatch({ type: 'settings/set', settings: setEnabled(state.settings, c, on) })}
        />
      )}
    </div>
  )
}

/** Skills | Connectors: a real segmented control (Popular | Newest's look, a size larger), arrows move between them. */
function ExtensionsTabs({ tab, onTab }: { tab: ExtensionsTab; onTab: (t: ExtensionsTab) => void }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  const move = (from: ExtensionsTab, dir: 1 | -1) => {
    const i = TABS.findIndex((t) => t.id === from)
    const next = TABS[(i + dir + TABS.length) % TABS.length]!
    onTab(next.id)
    refs.current[next.id]?.focus()
  }
  return (
    <div role="tablist" aria-label="Extensions" className="no-drag flex items-center gap-[4px] rounded-[12px] bg-ink/[0.05] p-[3px]" data-extensions-tabs>
      {TABS.map((t) => {
        const on = t.id === tab
        const I = t.icon
        return (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el
            }}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            data-extensions-tab={t.id}
            onClick={() => onTab(t.id)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') (e.preventDefault(), move(t.id, 1))
              if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') (e.preventDefault(), move(t.id, -1))
            }}
            className={cx(
              'flex h-[34px] items-center gap-[7px] rounded-[9px] border border-transparent px-[14px] text-[14px] font-medium outline-none focus-visible:ring-1 focus-visible:ring-focus',
              on ? 'bg-(--item-selected)' : 'cursor-pointer opacity-65 hover:opacity-100',
              t.id === 'skills' ? 'text-accent-a' : 'text-tile-blue'
            )}
          >
            <I size={15} strokeWidth={1.9} />
            {/* Each tab keeps its own color: Skills the accent blue, Connectors blue. */}
            {t.id === 'skills' ? <Accent where="title">{t.label}</Accent> : t.label}
          </button>
        )
      })}
    </div>
  )
}

/** A real search field, always there (⌘F / Ctrl+F jumps into it). Escape clears it. */
function SearchBox({ tab, value, onChange }: { tab: ExtensionsTab; value: string; onChange: (v: string) => void }) {
  const input = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || !(isMac() ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return
      e.preventDefault()
      e.stopPropagation()
      input.current?.focus()
      input.current?.select()
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [])
  const label = tab === 'plugins' ? 'Search plugins' : tab === 'skills' ? 'Search skills' : 'Search connectors'
  return (
    <label className="sidebar-hover-row flex h-[34px] w-[240px] cursor-text items-center gap-[8px] rounded-[9px] border border-line2 bg-raised px-[10px] focus-within:border-focus" data-extensions-search>
      <LookIcon workspace={<RiSearchLine size={14} className="shrink-0" />} other={<Search size={14} strokeWidth={1.8} className="shrink-0 text-fg3" />} />
      <input
        ref={input}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !value) return
          e.stopPropagation()
          onChange('')
        }}
        placeholder={label}
        aria-label={label}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-fg placeholder:text-fg4"
      />
      {value ? (
        <button type="button" aria-label="Clear search" onClick={() => onChange('')} className="cursor-pointer rounded-[4px] p-[2px] text-fg3 hover:text-fg">
          <X size={13} />
        </button>
      ) : (
        <span className="shrink-0 text-[11.5px] text-fg4">{isMac() ? '⌘F' : 'Ctrl+F'}</span>
      )}
    </label>
  )
}

function AddButton({ label, onClick, btnRef, expanded }: { label: string; onClick: () => void; btnRef?: Ref<HTMLButtonElement>; expanded?: boolean }) {
  return (
    <button
      ref={btnRef}
      type="button"
      onClick={onClick}
      aria-haspopup={expanded === undefined ? undefined : 'dialog'}
      aria-expanded={expanded}
      data-extensions-add
      className="h-[34px] cursor-pointer rounded-[9px] bg-action px-[15px] text-[14px] font-medium text-action-ink hover:bg-action-hi"
    >
      {label}
    </button>
  )
}

const cleanError = (err: unknown, fallback: string) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : fallback)

/** Add skill: from a GitHub link (opens the install card) or from a folder on this computer. */
function AddSkill({ onFound, onInstalled }: { onFound: (skills: MarketSkill[]) => void; onInstalled: () => void }) {
  const ctl = useController()
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<MarketSkill[]>([])
  const [mode, setMode] = useState<MarketMode>(DEFAULT_MARKET_MODE)
  const btn = useRef<HTMLButtonElement | null>(null)
  const input = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (!open) return
    setFound([])
    requestAnimationFrame(() => input.current?.focus())
  }, [open])
  const lookup = async () => {
    if (!link.trim()) return
    setBusy(true)
    try {
      const list = await window.helm.skillMarket.lookup(link.trim())
      if (list.length === 1) {
        setOpen(false)
        setLink('')
        onFound(list)
      } else setFound(list)
    } catch (err) {
      ctl.showToast(cleanError(err, 'Tinihero could not read that link.'))
    } finally {
      setBusy(false)
    }
  }
  const fromFolder = async () => {
    try {
      const s = await window.helm.skillMarket.installFolder({ mode })
      if (!s) return
      setOpen(false)
      ctl.refreshCommands()
      ctl.showToast(`Added /${s.name} from the folder.`)
      onInstalled()
    } catch (err) {
      ctl.showToast(cleanError(err, 'Tinihero could not add that folder.'))
    }
  }
  return (
    <>
      <AddButton label="Add skill" onClick={() => setOpen((o) => !o)} btnRef={btn} expanded={open} />
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} align="end" width={360} label="Add skill">
        <div className="p-[8px]" data-add-skill>
          <div className="text-[13px] font-medium text-fg">From a GitHub link</div>
          <p className="mt-[2px] mb-[8px] text-[12px] leading-[17px] text-fg3">A repo, or a folder with a SKILL.md. You see what it does before anything is installed.</p>
          <form
            className="flex gap-[6px]"
            onSubmit={(e) => {
              e.preventDefault()
              void lookup()
            }}
          >
            <TextField ref={input} value={link} onChange={(e) => setLink(e.target.value)} placeholder="github.com/owner/repo/tree/main/skills/name" aria-label="GitHub link" className="flex-1" />
            <Button tone="primary" type="submit" disabled={!link.trim() || busy} data-add-skill-find>
              <Link2 size={13} strokeWidth={1.8} />
              {busy ? 'Reading…' : 'Find'}
            </Button>
          </form>
          {found.length > 1 && (
            <div className="mt-[8px] max-h-[200px] overflow-y-auto rounded-[8px] border border-line2" data-add-skill-found>
              {found.map((s) => (
                <button key={s.id} type="button" onClick={() => (setOpen(false), setLink(''), onFound([s, ...found.filter((x) => x !== s)]))} className="block w-full rounded-[7px] px-[10px] py-[7px] text-left">
                  <span className="block truncate text-[13px] text-fg">{s.name}</span>
                  <span className="block truncate text-[12px] text-fg3">{s.description}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <MenuSeparator />
        <div className="p-[8px]">
          <div className="text-[13px] font-medium text-fg">From a folder on this computer</div>
          <p className="mt-[2px] mb-[8px] text-[12px] leading-[17px] text-fg3">Tinihero copies it into ~/{DATA_NAME}/Skills. How should chats use it?</p>
          <div role="radiogroup" aria-label="How should chats use it?" className="flex flex-col gap-[6px]">
            <ModeOption value="when-picked" current={mode} onPick={setMode} title="Only when I pick it" text="From the / menu when you want it. Chats stay lean." />
            <ModeOption value="every-chat" current={mode} onPick={setMode} title="Use in every chat" text="The AI hears about it in every chat." />
          </div>
          <Button className="mt-[8px] w-full justify-center" onClick={() => void fromFolder()} data-add-skill-folder>
            <FolderOpen size={14} strokeWidth={1.6} />
            Choose a folder…
          </Button>
        </div>
      </Menu>
    </>
  )
}
