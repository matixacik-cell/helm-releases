/**
 * Extensions > Connectors (MCP servers), as a list:
 *   Browse    = "Featured" (Helm's picks) then "All connectors" (Featured + GitHub's MCP registry) with
 *               category chips and Popular | Newest. A row opens the short card before installing.
 *   Installed = what Helm added + what Claude Code already has (+ this folder's .mcp.json), each with
 *               on/off, Check, its tool count and a ... menu (Sign in again, Open source, Remove).
 * In the workspace look both are one page (`layout="page"`): Featured as Discover's tiles, the user's own
 * connectors, then All connectors. Discover shows `layout="shelf"`: a few Featured ones, nothing else.
 * The page shell owns the header (search, Installed, refresh, Add connector) and talks to this tab
 * through `header.ts`. Rules: the screen never gets a definition or a
 * secret; a folder's servers start only on a click; Helm never installs Node, uv or Docker.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RiAddLine, RiArrowDownSLine, RiArrowRightSLine } from '@remixicon/react'
import { Check, ExternalLink, KeyRound, LogIn, MoreHorizontal, Plus, RotateCw, Trash2 } from 'lucide-react'
import { connectorTotals, isConnectorOn, projectChanged, setConnectorOn, toolsLabel, type ConnectorInfo, type MarketView } from '@shared/connectors'
import { CONNECTOR_CATEGORIES, FEATURED } from '@shared/mcp-featured'
import { missingProgramLine, PROGRAM_NEEDS, type MarketEntry } from '@shared/mcp-market'
import { useController } from '../../state/controller'
import { useSettings } from '../../components/settings/SettingsView'
import { Button, Switch } from '../../components/settings/ui'
import { LookIcon } from '../../components/ui/LookIcon'
import { Menu, MenuItem, MenuSeparator } from '../../components/ui/Menu'
import { RunningCircle } from '../../components/ui/RunningCircle'
import { cx } from '../../components/ui/cx'
import { distinctIcons, type Icon } from '../../lib/distinct-icons'
import { thisComputer } from '../../lib/platform'
import { canCheck, connectorKey, connectorsApi, refreshRegistry, useConnectors, useMarket } from './api'
import { CustomSheet } from './CustomSheet'
import { browseLists, entryState, inClaudeCode, shortProgram, updatedLabel, type ConnectorSort } from './custom'
import { EntrySheet } from './EntrySheet'
import { ExtensionRow } from '../skills/ExtensionRow'
import { setConnectorsInstalled, useConnectorsHeader } from './header'
import { ConnectorGlyph, connectorIcons } from './icons'
import { EntryTile, ExtRow, ListTitle, ROW_TILE, RowList } from './rows'
import { takeRequestedView, useRequestedView } from './route'
import { hasMark, Tile, useEntryLogo } from './tiles'

const PAGE = 40
/** Featured tiles before View more, like Discover's sections. */
const FIRST = 6
/** Helm's own picks are known at once; GitHub's list and what this computer has follow from main. */
const EARLY: MarketView = { featured: [...FEATURED], registry: { entries: [], fetchedAt: null, problem: null, skipped: 0 }, gh: false, programs: { npx: true, uvx: true, docker: true } }

type Sheet = { kind: 'entry'; id: string } | { kind: 'custom' } | null

interface DotsCatalog {
  query: string
  add: number
  assigned?: { name: string; apps: readonly string[] }
}

export default function ConnectorsTab(props: { category?: string; onCategory?: (value: string) => void; dots?: DotsCatalog; layout?: 'page' | 'shelf'; onSeeAll?: () => void }) {
  const { dots, layout } = props
  const shelf = layout === 'shelf'
  const ctl = useController()
  const [s, update] = useSettings()
  const dir = dots ? undefined : ctl.selectedChat ? ctl.dirOf(ctl.selectedChat) : (ctl.activeProject?.path ?? undefined)
  const { list, checking, check, reload } = useConnectors(dir)
  const { market: loaded, refreshing } = useMarket(!shelf)
  const market = loaded ?? (layout ? EARLY : null)
  const extensionsHeader = useConnectorsHeader()
  const header = dots ? { query: dots.query, add: dots.add, refresh: 0, installed: false } : extensionsHeader
  const requested = useRequestedView()
  const [sheet, setSheet] = useState<Sheet>(null)
  const [signing, setSigning] = useState<ReadonlySet<string>>(new Set())
  const [signError, setSignError] = useState<Record<string, string>>({})

  // /mcp asks for Installed ("yours"); anything else for Browse.
  useEffect(() => {
    if (dots || shelf) return
    const v = takeRequestedView()
    if (v) setConnectorsInstalled(v === 'yours')
  }, [requested, dots, shelf])
  // The header's refresh and Add connector.
  const seen = useRef({ refresh: header.refresh, add: header.add })
  useEffect(() => {
    if (header.refresh !== seen.current.refresh) {
      void reload()
      void refreshRegistry()
    }
    if (header.add !== seen.current.add) setSheet({ kind: 'custom' })
    seen.current = { refresh: header.refresh, add: header.add }
  }, [header.refresh, header.add, reload])

  const helm = list?.helm ?? []
  const entries = useMemo(() => [...(market?.featured ?? []), ...(market?.registry.entries ?? [])], [market])
  const icons = useMemo(() => {
    const full = browseLists(market, '')
    return entryIcons(full.featured, full.all.filter((e) => !e.featured))
  }, [market])
  const openEntry = sheet?.kind === 'entry' ? (entries.find((e) => e.id === sheet.id) ?? null) : null

  const turnOn = (name: string, on: boolean) => {
    if (!dots) update((x) => ({ ...x, connectors: setConnectorOn(x.connectors, { scope: 'helm', name }, dir, on) }))
  }
  const toggle = (c: ConnectorInfo, on: boolean) => {
    update((x) => ({ ...x, connectors: setConnectorOn(x.connectors, c, dir, on) }))
    if (projectChanged(s.connectors, c, dir)) {
      void reload()
      return
    }
    if (on && !c.check && canCheck(c) && (!c.helm || c.helm.signedIn)) void check(c)
  }
  const signIn = async (name: string) => {
    const a = connectorsApi()
    if (!a || signing.has(name)) return
    setSigning((cur) => new Set([...cur, name]))
    setSignError(({ [name]: _gone, ...rest }) => rest)
    const r = await a.signIn(name).catch(() => ({ ok: false as const, detail: 'The sign-in did not work. Try again.' }))
    setSigning((cur) => {
      const next = new Set(cur)
      next.delete(name)
      return next
    })
    await reload()
    if (r.ok) {
      ctl.showToast(dots ? r.detail : `${r.detail} New tasks can use it.`)
      void check({ scope: 'helm', name })
    } else if (!('cancelled' in r && r.cancelled)) setSignError((cur) => ({ ...cur, [name]: r.detail }))
  }
  const remove = async (c: ConnectorInfo) => {
    const ok = await connectorsApi()?.remove(c.name).catch(() => false)
    turnOn(c.name, false)
    await reload()
    ctl.showToast(ok ? `Removed ${c.helm?.title ?? c.name}, and what it kept private.` : 'Tinihero could not remove it.')
  }
  const actions: RowActions = {
    isOn: (c) => isConnectorOn(s.connectors, c, dir),
    changed: (c) => projectChanged(s.connectors, c, dir),
    toggle,
    check: (c) => void check(c),
    signIn: (name) => void signIn(name),
    cancelSignIn: (name) => void connectorsApi()?.cancelSignIn(name),
    remove: (c) => void remove(c),
    openSource: (url) => void ctl.host.openExternal?.(url),
    open: (id) => setSheet({ kind: 'entry', id })
  }

  const mine = () => (
    <InstalledView
      query={header.query}
      dir={dir}
      list={list}
      entries={entries}
      checking={checking}
      signing={signing}
      signError={signError}
      totals={connectorTotals(list, s.connectors)}
      actions={actions}
      {...(layout ? {} : { onBrowse: () => setConnectorsInstalled(false) })}
    />
  )
  const browse = { market, query: header.query, helm, list, signing, icons, actions }

  return (
    // Everything clickable shows a pointer here.
    <div
      className="flex flex-col [&_[role=button]]:cursor-pointer [&_button:not(:disabled)]:cursor-pointer"
      {...(shelf ? { 'data-connectors-shelf': true } : { 'data-connectors-tab': true, 'data-connectors-view': layout ?? (header.installed ? 'yours' : 'browse') })}
    >
      {shelf ? (
        <FeaturedTiles {...browse} title="Connectors" onSeeAll={props.onSeeAll} />
      ) : layout ? (
        <BrowseView {...props} {...browse} refreshing={refreshing}>{mine()}</BrowseView>
      ) : header.installed ? (
        mine()
      ) : (
        <BrowseView {...props} {...browse} refreshing={refreshing} />
      )}

      {openEntry && (
        <EntrySheet
          key={openEntry.id}
          entry={openEntry}
          icon={icons.get(openEntry.id)}
          gh={market?.gh ?? false}
          programs={market?.programs ?? { npx: true, uvx: true, docker: true }}
          helm={helm}
          signing={signing}
          signError={signError}
          onClose={() => setSheet(null)}
          onInstalled={async (name, signInNext) => {
            turnOn(name, true)
            await reload()
            if (signInNext) void signIn(name)
            else {
              ctl.showToast(dots ? `Added ${openEntry.title}.` : `Added ${openEntry.title}. New tasks can use it.`)
              void check({ scope: 'helm', name })
            }
          }}
          onSignIn={(name) => void signIn(name)}
          onCancelSignIn={(name) => void connectorsApi()?.cancelSignIn(name)}
          onSaveKeys={async (name, values) => {
            const ok = await connectorsApi()?.setKeys(name, values).catch(() => false)
            await reload()
            ctl.showToast(ok ? 'Saved. Tinihero keeps it private and will not show it again.' : 'Tinihero could not save it.')
            if (ok) void check({ scope: 'helm', name })
          }}
        />
      )}
      {sheet?.kind === 'custom' && (
        <CustomSheet
          onClose={() => setSheet(null)}
          onAdded={async (names) => {
            for (const n of names) turnOn(n, true)
            await reload()
            setSheet(null)
            if (!dots) setConnectorsInstalled(true)
            ctl.showToast(names.length === 1 ? `Added ${names[0]}. New tasks can use it.` : `Added ${names.length} connectors. New tasks can use them.`)
            for (const n of names) void check({ scope: 'helm', name: n })
          }}
        />
      )}
    </div>
  )
}

interface RowActions {
  isOn: (c: ConnectorInfo) => boolean
  changed: (c: ConnectorInfo) => boolean
  toggle: (c: ConnectorInfo, on: boolean) => void
  check: (c: ConnectorInfo) => void
  signIn: (name: string) => void
  cancelSignIn: (name: string) => void
  remove: (c: ConnectorInfo) => void
  openSource: (url: string) => void
  open: (id: string) => void
}

/**
 * Icons where there is no logo: a fitting lucide icon, never repeated within Featured or within each
 * page of All (there are more registry servers than icons). Logo tiles are not counted.
 */
function entryIcons(featured: readonly MarketEntry[], rest: readonly MarketEntry[]): Map<string, Icon> {
  const map = new Map<string, Icon>()
  const pick = (list: readonly MarketEntry[]) => {
    const plain = list.filter((e) => !hasMark(e.brand) && !e.icon && e.publisherKind !== 'person')
    distinctIcons(plain.map((e) => `${e.title} ${e.description}`)).forEach((icon, i) => map.set(plain[i]!.id, icon))
  }
  pick(featured)
  for (let i = 0; i < rest.length; i += PAGE) pick(rest.slice(i, i + PAGE))
  return map
}

// ---- Browse ---------------------------------------------------------------

interface BrowseProps {
  list: ReturnType<typeof useConnectors>['list']
  market: MarketView | null
  query: string
  helm: ConnectorInfo[]
  signing: ReadonlySet<string>
  icons: Map<string, Icon>
  actions: RowActions
}

/**
 * Helm's picks as Discover's own tiles: six, then the rest on a click (Connectors page) or the way to
 * that page (Discover, `onSeeAll`). A search shows every match.
 */
function FeaturedTiles({ title, onSeeAll, ...props }: BrowseProps & { title: string; onSeeAll?: () => void }) {
  const [open, setOpen] = useState(false)
  const { featured } = browseLists(props.market, props.query)
  const all = !!props.query.trim() || (open && !onSeeAll)
  const rest = featured.slice(FIRST)
  if (!featured.length) return null
  return (
    <section data-market-shelf={onSeeAll ? 'connectors' : undefined} data-market-section="featured">
      <ListTitle>{title}</ListTitle>
      <div data-market-rows>
        {(all ? featured : featured.slice(0, FIRST)).map((e) => (
          <MarketRow key={e.id} entry={e} icon={props.icons.get(e.id)} helm={props.helm} user={props.list?.user ?? []} signing={props.signing} actions={props.actions} tile />
        ))}
      </div>
      {!all && rest.length > 0 && (
        <button type="button" className="market-more" onClick={onSeeAll ?? (() => setOpen(true))} data-market-more>
          <span aria-hidden>{rest.slice(0, 3).map((e) => <EntryTile key={e.id} entry={e} icon={props.icons.get(e.id)} size={20} radius={6} />)}</span>
          {onSeeAll ? 'See all connectors' : 'View more'}
          {onSeeAll ? <RiArrowRightSLine size={14} /> : <RiArrowDownSLine size={14} />}
        </button>
      )}
    </section>
  )
}

function BrowseView(props: BrowseProps & {
  category?: string
  onCategory?: (value: string) => void
  dots?: DotsCatalog
  refreshing: boolean
  /** The user's own connectors, between Featured and All (the workspace look's one page). */
  children?: ReactNode
}) {
  const page = props.children !== undefined
  const { market } = props
  const [localChip, setLocalChip] = useState('all')
  const chip = props.category ?? localChip
  const setChip = props.onCategory ?? setLocalChip
  const [sort, setSort] = useState<ConnectorSort>('popular')
  const [shown, setShown] = useState(PAGE)
  const { featured, all } = useMemo(() => browseLists(market, props.query, { chip, sort }), [market, props.query, chip, sort])
  useEffect(() => setShown(PAGE), [props.query, chip, sort])
  const registry = market?.registry
  const row = (e: MarketEntry) => <MarketRow key={e.id} entry={e} icon={props.icons.get(e.id)} helm={props.helm} user={page ? (props.list?.user ?? []) : undefined} signing={props.signing} actions={props.actions} dots={!!props.dots} />
  const filters = (
    <div data-list-inset="true" className="mb-[10px] flex flex-wrap items-center gap-[6px] px-[14px]">
      {[{ id: 'all', label: 'All' }, { id: 'featured', label: 'Featured' }, ...CONNECTOR_CATEGORIES].map((c) => (
        <button
          key={c.id}
          type="button"
          aria-pressed={chip === c.id}
          onClick={() => setChip(c.id)}
          data-market-chip={c.id}
          className={cx(
            'h-[30px] rounded-[8px] px-[11px] text-[13px] whitespace-nowrap',
            chip === c.id ? 'bg-ink/[0.08] text-fg' : 'text-fg3 hover:text-fg2'
          )}
        >
          {c.label}
        </button>
      ))}
      <div role="radiogroup" aria-label="Order" className="ml-auto flex rounded-[9px] border border-line2 bg-app p-[2px]">
        {(['popular', 'newest'] as const).map((o) => (
          <button
            key={o}
            type="button"
            role="radio"
            aria-checked={sort === o}
            onClick={() => setSort(o)}
            data-market-sort={o}
            className={cx('h-[26px] rounded-[7px] px-[12px] text-[12.5px]', sort === o ? 'bg-seg-on text-fg' : 'text-fg3 hover:text-fg2')}
          >
            {o === 'popular' ? 'Popular' : 'Newest'}
          </button>
        ))}
      </div>
    </div>
  )
  if (!market && !props.dots) return <div className="h-[200px]" />
  return (
    <div data-connectors-browse>
      {props.dots && filters}
      {page && !props.query && <FeaturedTiles {...props} title="Featured" />}
      {!page && featured.length > 0 && !props.query && (props.dots ? chip === 'all' : props.category === undefined || chip === 'all') && (
        <section data-market-section="featured">
          <ListTitle>{props.dots ? 'Recommended' : 'Featured'}</ListTitle>
          {props.dots ? <div className="grid gap-[2px] @md:grid-cols-2">{featured.slice(0, 6).map(row)}</div> : <RowList>{featured.slice(0, 6).map(row)}</RowList>}
        </section>
      )}
      {props.children}
      {props.dots && <ThisMac list={props.list} assigned={props.dots.assigned} query={props.query} />}
      <section data-market-section="all">
        <ListTitle>All connectors</ListTitle>
        {!props.dots && filters}
        <p data-list-inset="true" className="mb-[6px] px-[14px] text-[12px] text-fg4" data-registry-note>
          Tinihero’s picks, then GitHub’s MCP Registry. {updatedLabel(registry?.fetchedAt ?? null)}.{props.refreshing ? ' Refreshing…' : ''}
          {registry?.problem ? ` ${registry.problem}` : ''}
        </p>
        {all.length === 0 ? (
          <p data-list-inset="box" className="mx-[14px] rounded-[14px] border border-dashed border-line3 px-[24px] py-[36px] text-center text-[13px] text-fg3">
            {props.query ? `Nothing matches “${props.query}”.` : props.refreshing ? 'Loading GitHub’s list…' : props.dots ? 'No connectors in this category.' : 'Nothing here yet. Press refresh to load GitHub’s list.'}
          </p>
        ) : (
          <>
            <RowList>{all.slice(0, shown).map(row)}</RowList>
            {all.length > shown && (
              <div className="mt-[12px] flex justify-center">
                <Button tone="ghost" onClick={() => setShown((n) => n + PAGE)} data-registry-more>
                  Show {Math.min(PAGE, all.length - shown)} more
                </Button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}

function ThisMac({ list, assigned, query }: {
  list: ReturnType<typeof useConnectors>['list']
  assigned: DotsCatalog['assigned']
  query: string
}) {
  const local = [...(list?.helm ?? []), ...(list?.user ?? [])]
  const words = query.trim().toLowerCase()
  const matching = local.filter((app) => (app.helm?.title ?? app.name).toLowerCase().includes(words))
  const icons = connectorIcons(matching)

  return (
    <section data-dots-connected-local>
      <ListTitle>{thisComputer()}</ListTitle>
      {assigned && assigned.apps.length > 0 && (
        <p className="mb-[8px] px-[14px] text-[13px] text-fg3">{assigned.name} uses {assigned.apps.join(', ')}.</p>
      )}
      {matching.length ? (
        <div className="grid gap-[2px] @md:grid-cols-2">
          {matching.map((app) => (
            <div key={connectorKey(app)} className="flex min-w-0 items-center gap-[10px] rounded-[9px] bg-ink/[0.035] px-[14px] py-[8px]">
              <span className="grid size-[28px] shrink-0 place-items-center rounded-[7px] bg-app" aria-hidden>
                <ConnectorGlyph connector={app} icons={icons} size={16} />
              </span>
              <span className="min-w-0 flex-1 truncate text-[14px]">{app.helm?.title ?? app.name}</span>
              <span className="shrink-0 text-[12px] text-fg3">{app.helm?.signedIn === false ? 'Sign-in needed' : 'Added'}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="px-[14px] text-[13px] text-fg3">{!list ? 'Loading apps…' : words ? 'No matching apps here.' : 'Add an app from the catalog or add a custom connector.'}</p>
      )}
    </section>
  )
}

function MarketRow({ entry, icon, helm, user, signing, actions, dots, tile }: {
  entry: MarketEntry
  icon?: Icon
  helm: ConnectorInfo[]
  /** Claude Code's own: one of these shows as added too. Given = the workspace look, with Discover's own row. */
  user?: ConnectorInfo[]
  signing: ReadonlySet<string>
  actions: RowActions
  dots?: boolean
  /** A Featured tile: an added one shows only its check; its switch and menu are in the user's own list. */
  tile?: boolean
}) {
  const { state, installed } = entryState(entry, helm, signing)
  const claude = state === 'add' && !!user && inClaudeCode(entry, user)
  const update = !!installed && !!entry.program && installed.helm?.version !== entry.program.version
  const row = {
    tile: <EntryTile entry={entry} icon={icon} />,
    verified: entry.featured,
    description: entry.description,
    onOpen: () => actions.open(entry.id)
  }
  const data = { 'data-market-card': entry.id, 'data-market-state': claude ? 'added' : state }
  const right = (
    <>
      {update && (
        <button type="button" onClick={() => actions.open(entry.id)} className="h-[28px] rounded-[8px] bg-ink/[0.08] px-[12px] text-[13px] font-medium text-fg" data-market-update>
          Update
        </button>
      )}
      {state === 'add' && !claude && (
        <button
          type="button"
          aria-label={`${dots ? 'Connect' : 'Add'} ${entry.title}`}
          onClick={() => actions.open(entry.id)}
          className={cx('grid h-[30px] place-items-center rounded-[8px] border border-line2 text-fg2 hover:text-fg', !dots && 'w-[30px]')}
          data-market-add
          data-row-add={dots ? undefined : true}
        >
          {dots ? <span className="px-[8px] text-[12px]">Connect</span> : <LookIcon workspace={<RiAddLine size={16} />} other={<Plus size={17} strokeWidth={1.6} />} />}
        </button>
      )}
      {state === 'sign-in' && installed && (
        <button type="button" onClick={() => actions.signIn(installed.name)} className="h-[28px] rounded-[8px] border border-line3 px-[12px] text-[13px] text-fg">
          Sign in
        </button>
      )}
      {state === 'signing-in' && <RunningCircle />}
      {(state === 'added' || claude) && <span title={claude ? 'Added in Claude Code' : 'Added'} className={cx(user && 'grid w-[28px] place-items-center')}><Check size={16} strokeWidth={1.8} className="text-success" aria-label="Added" /></span>}
      {!dots && !tile && (state === 'added' || state === 'sign-in') && installed && (
        <>
          <RowMenu connector={installed} entry={entry} actions={actions} />
          <Switch label={`Use ${entry.title}`} checked={actions.isOn(installed)} onChange={(v) => actions.toggle(installed, v)} />
        </>
      )}
    </>
  )
  return user ? <ExtensionRow {...row} name={entry.title} rowProps={data} right={right} /> : <ExtRow {...row} title={entry.title} data={data} right={right} />
}

/** The ... menu of an installed connector. */
function RowMenu({ connector: c, entry, actions }: { connector: ConnectorInfo; entry: MarketEntry | null; actions: RowActions }) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement | null>(null)
  const title = c.helm?.title ?? c.name
  const run = (f: () => void) => () => {
    setOpen(false)
    f()
  }
  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label={`More for ${title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="grid h-[30px] w-[30px] place-items-center rounded-[8px] border border-line2 text-fg2 hover:text-fg aria-expanded:border-line3 aria-expanded:bg-ink/[0.08]"
        data-connector-more={c.name}
      >
        <MoreHorizontal size={17} strokeWidth={1.6} />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} align="end" width={220} label={`${title} menu`}>
        <MenuItem icon={<RotateCw size={15} strokeWidth={1.5} />} label="Check" hint={toolsLabel(c.check?.tools) ?? undefined} disabled={actions.changed(c) || !canCheck(c) || (!!c.helm && !c.helm.signedIn)} onSelect={run(() => actions.check(c))} />
        {c.helm?.auth === 'oauth' && <MenuItem icon={<LogIn size={15} strokeWidth={1.5} />} label={c.helm.signedIn ? 'Sign in again' : 'Sign in'} onSelect={run(() => actions.signIn(c.name))} />}
        {entry && (entry.keys?.length ?? 0) > 0 && <MenuItem icon={<KeyRound size={15} strokeWidth={1.5} />} label="Change a key" onSelect={run(() => actions.open(entry.id))} />}
        {entry?.source && <MenuItem icon={<ExternalLink size={15} strokeWidth={1.5} />} label="Open source" onSelect={run(() => actions.openSource(entry.source))} />}
        {c.helm && (
          <>
            <MenuSeparator />
            <MenuItem icon={<Trash2 size={15} strokeWidth={1.5} />} label="Remove" danger onSelect={run(() => actions.remove(c))} />
          </>
        )}
      </Menu>
    </>
  )
}

// ---- Installed ----------------------------------------------------------------

function InstalledView(props: {
  query: string
  dir: string | undefined
  list: ReturnType<typeof useConnectors>['list']
  entries: MarketEntry[]
  checking: ReadonlySet<string>
  signing: ReadonlySet<string>
  signError: Record<string, string>
  totals: { on: number; tools: number; unknown: number }
  actions: RowActions
  /** The way to Browse, where that is another view; without it an empty list takes no room. */
  onBrowse?: () => void
}) {
  const list = props.list
  const q = props.query.trim().toLowerCase()
  const match = (c: ConnectorInfo) => !q || `${c.helm?.title ?? ''} ${c.name} ${c.detail}`.toLowerCase().includes(q)
  const helm = (list?.helm ?? []).filter(match)
  const user = (list?.user ?? []).filter(match)
  const project = (list?.project ?? []).filter(match)
  const all = [...(list?.helm ?? []), ...(list?.user ?? []), ...(list?.project ?? [])]
  const icons = connectorIcons(all.filter((c) => !c.helm?.marketId))
  const folder = props.dir?.split(/[\\/]/).pop() ?? ''
  const entryOf = (c: ConnectorInfo) => (c.helm?.marketId ? (props.entries.find((e) => e.id === c.helm?.marketId) ?? null) : null)

  // Check what is already set up once (never a folder's: that runs a repo's code).
  const autoChecked = useRef(false)
  useEffect(() => {
    if (!list || autoChecked.current) return
    autoChecked.current = true
    for (const c of [...(list.helm ?? []), ...list.user]) if (!c.check && canCheck(c) && (!c.helm || c.helm.signedIn)) props.actions.check(c)
  }, [list, props.actions])

  const row = (c: ConnectorInfo) => (
    <InstalledRow
      key={connectorKey(c)}
      connector={c}
      entry={entryOf(c)}
      icon={icons.get(connectorKey(c))}
      checking={props.checking.has(connectorKey(c))}
      signing={c.scope === 'helm' && props.signing.has(c.name)}
      signError={c.scope === 'helm' ? props.signError[c.name] : undefined}
      actions={props.actions}
    />
  )
  if (!list) return <div className="h-[200px]" />
  if (!props.onBrowse && !list.problem && helm.length + user.length + project.length === 0) return null
  return (
    <div data-connectors-yours>
      <p data-list-inset="true" className={cx('px-[14px] text-[13px] leading-[19px] text-fg3', props.onBrowse ? 'mt-[6px]' : 'mt-[38px]')} data-connectors-totals>
        <span className="text-fg">{props.totals.on === 0 ? 'None on' : `${props.totals.on} on`}</span>
        {', '}
        <span className="text-fg tabular-nums" data-connectors-total>
          {toolsLabel(props.totals.tools) ?? '+0 tools'}
        </span>
        . New Claude tasks get what is on, and the AI looks up a connector’s tools only when it needs them.
      </p>

      {list.problem && (
        <p data-list-inset="true" className="mt-[12px] px-[14px] text-[13px] text-red" data-connectors-problem>
          Tinihero could not read {list.problem}. Check it for a typo, then come back here.
        </p>
      )}

      {(helm.length > 0 || props.onBrowse) && <section data-yours-group="helm">
        <ListTitle>Added in Tinihero</ListTitle>
        {helm.length === 0 ? (
          <div data-list-inset="box" className="mx-[14px] flex items-center gap-[12px] rounded-[14px] border border-dashed border-line3 px-[16px] py-[16px]">
            <p className="min-w-0 flex-1 text-[13px] text-fg3">{q ? `Nothing matches “${props.query}”.` : 'Nothing added yet. Browse Notion, GitHub, Linear and more, or add your own.'}</p>
            {!q && (
              <Button onClick={props.onBrowse} data-connectors-browse-empty>
                Browse
              </Button>
            )}
          </div>
        ) : (
          <RowList>{helm.map(row)}</RowList>
        )}
      </section>}

      {user.length > 0 && (
        <section data-yours-group="user">
          <ListTitle right={<span className="text-[12px] text-fg4">Read from your Claude Code settings, never changed</span>}>From Claude Code</ListTitle>
          <RowList>{user.map(row)}</RowList>
        </section>
      )}

      {project.length > 0 && (
        <section data-yours-group="project">
          <ListTitle>From this folder: {folder}</ListTitle>
          <RowList>{project.map(row)}</RowList>
          <p data-list-inset="true" className="mt-[6px] px-[14px] text-[12px] leading-[17px] text-fg4">
            These come from the folder’s .mcp.json and can run anything it says. Tinihero starts one only when you press Check or switch it on, so only do that for a folder you trust.
          </p>
        </section>
      )}

      <p data-list-inset="true" className="mt-[30px] px-[14px] text-[12px] leading-[17px] text-fg4" data-connectors-other-models>
        A task that is already open keeps what it started with until you pick Restart chat in its + menu. Connectors reach every model; other models load a connector's tools only when a task needs them.
      </p>
    </div>
  )
}

function statusOf(c: ConnectorInfo, checking: boolean, signing: boolean): { text: string; tone: 'ok' | 'bad' | 'plain' } {
  if (signing) return { text: 'Signing in', tone: 'plain' }
  if (checking) return { text: 'Checking', tone: 'plain' }
  if (c.helm?.missing) return { text: `Needs ${PROGRAM_NEEDS[c.helm.missing].program}`, tone: 'bad' }
  if (c.helm && !c.helm.signedIn) return { text: c.helm.auth === 'oauth' ? 'Not signed in' : 'Needs a key', tone: 'bad' }
  if (c.missingVars.length) return { text: `Needs ${c.missingVars[0]}`, tone: 'bad' }
  if (!c.check) return { text: 'Not checked', tone: 'plain' }
  if (c.check.state === 'failed') return { text: 'Not working', tone: 'bad' }
  return { text: c.check.state === 'ready' ? 'Ready' : 'Reachable', tone: c.check.state === 'ready' ? 'ok' : 'plain' }
}

function InstalledTile({ connector: c, entry, icon }: { connector: ConnectorInfo; entry: MarketEntry | null; icon?: Icon }) {
  const logo = useEntryLogo(entry)
  const brand = c.brand ?? entry?.brand ?? (!logo && entry?.publisherKind === 'person' ? 'github' : null)
  return <Tile size={ROW_TILE} brand={brand} logo={logo} fill={/^https:\/\/avatars\.githubusercontent\.com\//.test(entry?.icon ?? '')} icon={icon} hueKey={c.name} />
}

function InstalledRow(props: { connector: ConnectorInfo; entry: MarketEntry | null; icon?: Icon; checking: boolean; signing: boolean; signError?: string; actions: RowActions }) {
  const c = props.connector
  const h = c.helm
  const changed = props.actions.changed(c)
  const status = changed ? { text: 'Off', tone: 'plain' } : statusOf(c, props.checking, props.signing)
  const tools = toolsLabel(c.check?.tools)
  const problem = changed ? 'The project changed this connector, so it’s off.' :
    props.signError ??
    (h?.missing ? missingProgramLine(h.missing) : c.missingVars.length ? `Tinihero cannot see ${c.missingVars.join(', ')}, so this one stays out of chats.` : c.check && c.check.state !== 'ready' ? c.check.detail : null)
  const kind = h ? (h.via === 'gh' ? 'Uses your gh sign-in' : c.kind === 'local' ? 'Program' : 'Remote') : c.kind === 'local' ? 'Local command' : 'Remote server'
  const description = props.entry ? props.entry.description : `${kind}: ${c.kind === 'local' ? shortProgram(c.detail) : c.detail}`
  return (
    <div
      data-connector={c.name}
      data-connector-scope={c.scope}
      data-connector-state={props.checking ? 'checking' : (c.check?.state ?? 'none')}
      {...(h ? { 'data-connector-signed-in': String(h.signedIn) } : {})}
    >
      <ExtRow
        tile={<InstalledTile connector={c} entry={props.entry} icon={props.icon} />}
        title={h?.title ?? c.name}
        verified={props.entry?.featured}
        description={description}
        {...(props.entry ? { onOpen: () => props.actions.open(props.entry!.id) } : {})}
        meta={
          <span className="flex shrink-0 items-baseline gap-[8px] text-[12.5px]">
            <span className={cx(status.tone === 'ok' ? 'text-success' : status.tone === 'bad' ? 'text-red' : 'text-fg4')} data-connector-status>
              {status.text}
            </span>
            {tools && (
              <span className="text-fg4 tabular-nums" data-connector-tools>
                {tools}
              </span>
            )}
            {c.hiddenValues > 0 && !h && <span className="text-fg4">{c.hiddenValues} private {c.hiddenValues === 1 ? 'value' : 'values'} hidden</span>}
          </span>
        }
        right={
          <>
            {h?.auth === 'oauth' && !h.signedIn && !props.signing && (
              <Button tone="default" onClick={() => props.actions.signIn(c.name)} data-connector-sign-in aria-label={`Sign in to ${h.title}`}>
                Sign in
              </Button>
            )}
            {props.signing && (
              <Button tone="ghost" onClick={() => props.actions.cancelSignIn(c.name)} aria-label={`Stop signing in to ${h?.title}`}>
                <RunningCircle />
                Cancel
              </Button>
            )}
            <Button tone="ghost" disabled={changed || props.checking || !canCheck(c) || (!!h && !h.signedIn)} onClick={() => props.actions.check(c)} aria-label={`Check ${h?.title ?? c.name}`}>
              Check
            </Button>
            <RowMenu connector={c} entry={props.entry} actions={props.actions} />
            <Switch label={`Use ${h?.title ?? c.name}`} checked={props.actions.isOn(c)} onChange={(v) => props.actions.toggle(c, v)} />
          </>
        }
      />
      {problem && (
        <p data-list-inset="note" className={cx('-mt-[6px] mb-[6px] pr-[14px] pl-[86px] text-[12px] leading-[17px]', status.tone === 'bad' || props.signError ? 'text-red' : 'text-fg3')} data-connector-note>
          {problem}
        </p>
      )}
    </div>
  )
}
