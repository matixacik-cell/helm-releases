/**
 * Sites: every web project in the user's workspaces and no-folder chats, as
 * cards. Start/Stop a dev server (free port, live log), open it in the built-in
 * browser (a preview pane on this page), in the user's own browser, or on the user's phone
 * (Wi-Fi address + QR code). Nothing is ever deployed from here.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Code2,
  ExternalLink,
  Globe,
  MoreHorizontal,
  PanelRight,
  Play,
  RefreshCw,
  ScrollText,
  Search,
  Smartphone,
  Square,
  X
} from 'lucide-react'
import { RiAddLine, RiDatabase2Line, RiGlobalLine, RiLinkM, RiRefreshLine, RiSearchLine, RiWindowLine } from '@remixicon/react'
import { DiscoveryHero, SitesArt } from '../../components/ui/DiscoveryHero'
import { useCodexWidths } from '../../components/codex/widths'
import { FRAMEWORK_LABEL, type SiteInfo, type SiteRun } from '@shared/sites'
import { useController } from '../../state/controller'
import { IconButton } from '../../components/ui/IconButton'
import { Shimmer } from '../../components/ui/Shimmer'
import { Tooltip } from '../../components/ui/Tooltip'
import { RunningGlyph } from '../../components/RunningGlyph'
import { Segmented } from '../../components/settings/ui'
import { cx } from '../../components/ui/cx'
import { useNow } from '../../lib/use-now'
import { BrowserPanel } from '../../../features/browser'
import { friendlyPath, rootLabel, shortUrl, siteRoots, sitesApi, useSitePictures, useSites, useSitesView } from './api'
import { isLive, SiteMenu, SitePageCard, SitePageRow, ViewSwitch, Wavy } from './Cards'
import { LogSheet, PhoneSheet } from './Sheets'
import { startSiteDraft } from './draft'
import { preloadCovers } from './thumbs'
import { Accent } from '../../components/ui/Accent'
import { PageBar, PageFilter, useWorkspacePages } from '../PageFrame'
import { AreaEmpty, AreaRow, AreaSection, AreaSidebar, useAreaChoice, useAreaSidebar } from '../../components/codex/AreaSidebar'
import { FeatureEmpty } from '../FeatureShell'
import { Button } from '../../components/settings/ui'
import { HelmLogo } from '../../components/ui/HelmLogo'

/** The built-in browser view the Sites page previews in (its own, not a chat's). */
export const SITES_BROWSER_ID = 'helm-sites'

type Filter = 'all' | 'running'

/** What the page is for, under its heading. */
const PURPOSE = 'See and run all your websites'

function cleanError(e: unknown): string {
  return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)
}

export default function SitesPage() {
  const ctl = useController()
  const roots = useMemo(() => siteRoots(ctl.state), [ctl.state])
  const codex = useAreaSidebar()
  const workspace = useWorkspacePages()
  const { sections } = useCodexWidths()
  const model = useSites(roots, ctl.state.settings.appearance.layout === 'codex')
  const [filter, setFilter] = useAreaChoice<Filter>('sites:filter', 'all')
  const [query, setQuery] = useAreaChoice('sites:query', '')
  const [selected, setSelected] = useAreaChoice<string | null>('sites:selected', null)
  const [view, setView] = useSitesView()
  const grid = useRef<HTMLDivElement>(null)
  const [searching, setSearching] = useState(false)
  const [logFor, setLogFor] = useState<string | null>(null)
  const [phoneFor, setPhoneFor] = useState<string | null>(null)
  const [preview, setPreview] = useAreaChoice<string | null>('sites:preview', null)
  const api = sitesApi()
  const pictures = useSitePictures(model.sites, model.runs, workspace)
  const now = useNow(workspace, 60_000)
  // The New site gallery's first covers decode while the user looks at this page: the gallery opens complete.
  useEffect(() => void preloadCovers('landing'), [])

  const running = model.sites.filter((s) => isLive(model.runs[s.id]))
  const q = query.trim().toLowerCase()
  const shown = (filter === 'running' ? running : model.sites).filter(
    (s) => !q || s.name.toLowerCase().includes(q) || s.dir.toLowerCase().includes(q) || FRAMEWORK_LABEL[s.framework].toLowerCase().includes(q)
  )
  const byId = (id: string | null) => (id ? model.sites.find((s) => s.id === id) : undefined)

  const copy = (text: string, what = 'Copied') => {
    void ctl.host.copyText?.(text)
    ctl.showToast(what)
  }

  const openPreview = async (site: SiteInfo) => {
    let run: SiteRun | null | undefined = model.runs[site.id]
    if (!run || run.status !== 'running') run = await model.start(site)
    if (!run?.url || run.status !== 'running') return void ctl.showToast(`${site.name} did not start. Open its log to see why.`)
    setPreview(site.id)
    try {
      await window.helm?.browser?.navigate(SITES_BROWSER_ID, run.url)
    } catch {
      ctl.showToast('The browser could not open that address.')
    }
  }

  const openOutside = async (site: SiteInfo) => {
    let run: SiteRun | null | undefined = model.runs[site.id]
    if (!run || run.status !== 'running') run = await model.start(site)
    if (!run?.url || run.status !== 'running') return void ctl.showToast(`${site.name} did not start. Open its log to see why.`)
    void api?.openExternal(run.url).catch((e: unknown) => ctl.showToast(cleanError(e)))
  }

  const openPhone = (site: SiteInfo) => {
    setPhoneFor(site.id)
    const run = model.runs[site.id]
    if (!(run?.status === 'running' && run.phone)) void model.start(site, true)
  }

  const newSite = () => startSiteDraft(ctl)

  const actionsOf = (site: SiteInfo) => ({
    onStart: () => void model.start(site),
    onStop: () => void model.stop(site),
    onPreview: () => void openPreview(site),
    onOutside: () => void openOutside(site),
    onPhone: () => openPhone(site),
    onLog: () => {
      model.loadLogs(site.id)
      setLogFor(site.id)
    },
    onCopy: (url: string) => copy(url, 'Address copied'),
    onReveal: () => void api?.reveal(site.dir)
  })

  const previewSite = byId(preview)
  const selectSite = (id: string) => {
    setSelected(id)
    grid.current?.querySelector(`[data-site-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' })
  }
  const filters = [
    { id: 'all', label: 'All sites', icon: Globe },
    { id: 'running', label: 'Running', icon: Play }
  ] as const

  return (
    <div className="flex h-full min-w-0 flex-1" data-page="sites">
      <AreaSidebar
        area="sites"
        search={{ label: 'Search sites', value: query, onChange: setQuery }}
        filter={{ label: 'Filter sites', options: filters.map(({ id, label }) => ({ label, selected: filter === id, onSelect: () => setFilter(id) })) }}
      >
        {filters.map(({ id, label, icon: Icon }) => (
          <AreaRow key={id} icon={<Icon size={16} />} label={label} selected={filter === id} onClick={() => setFilter(id)} />
        ))}
        <AreaSection title="Sites">
          {shown.map((site) => (
            <AreaRow
              key={site.id}
              icon={<Globe size={16} />}
              label={site.name}
              selected={selected === site.id}
              onClick={() => selectSite(site.id)}
              trailing={isLive(model.runs[site.id]) ? <span aria-label="Running" className="size-[7px] rounded-full bg-success" /> : null}
            />
          ))}
          {!shown.length && !model.loading && <AreaEmpty>{q ? 'No matching sites' : filter === 'running' ? 'No sites running' : 'No sites yet'}</AreaEmpty>}
        </AreaSection>
      </AreaSidebar>
      <div className="flex h-full min-w-0 flex-1 flex-col">
        {workspace ? (
          <PageBar caption={!previewSite}>
            {(model.sites.length > 0 || query) && (
              <label className="sidebar-hover-row ws-sites-search" title="Search sites">
                <RiSearchLine size={14} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape' || !query) return
                    e.stopPropagation()
                    setQuery('')
                  }}
                  aria-label="Search all sites"
                  placeholder="Search sites"
                />
              </label>
            )}
            <IconButton label="Look for sites again" onClick={model.refresh} data-page-icon><RiRefreshLine size={14} /></IconButton>
            <Button tone="primary" onClick={newSite} onPointerEnter={() => void preloadCovers('landing')} data-new-site>
              <RiAddLine size={16} />
              New site
            </Button>
          </PageBar>
        ) : <div className={cx('drag h-[40px] shrink-0', !previewSite && 'caption-pad')} />}
        <div className={cx('min-h-0 flex-1 overflow-y-auto', workspace && 'ws-sites-scroll scroll-quiet [scrollbar-gutter:stable]')}>
          <div data-area-column className="settings-page mx-auto w-full max-w-[1040px] px-[32px] pt-[10px] pb-[72px]">
            {workspace ? <DiscoveryHero icon={<RiWindowLine size={16} />} area="Sites" subtitle={PURPOSE} art={<SiteWindowsArt />} /> : <div className="flex items-start justify-between gap-[16px] px-[8px]">
              {sections ? (
                <div className="min-w-0 flex-1">
                  <DiscoveryHero icon={<Globe size={16} strokeWidth={1.7} />} area={filter === 'running' ? 'Running sites' : 'Sites'} subtitle={PURPOSE} art={<SitesArt />} />
                </div>
              ) : (
              <div className="min-w-0">
                <h1 className="font-display text-[24px] leading-[32px] font-medium tracking-[-0.015em] text-fg">
                  {codex ? (filter === 'running' ? 'Running sites' : 'Sites') : <Accent where="title">Sites</Accent>}
                </h1>
                <p className="mt-[6px] max-w-[620px] text-[13px] leading-[20px] text-fg3">
                  {codex ? 'Start, preview, and share your local sites.' : 'Your website projects. Start one to see it here, in your browser or on your phone.'}
                </p>
              </div>
              )}
              {/* Primary: New site opens a Helm task with the template gallery (the easy way in). */}
              <button
                type="button"
                onClick={newSite}
                onPointerEnter={() => void preloadCovers('landing')}
                data-new-site data-area-button
                className="no-drag mt-[2px] inline-flex h-[32px] shrink-0 items-center gap-[7px] rounded-[9px] bg-action px-[13px] text-[13px] font-medium text-action-ink hover:bg-action-hi active:bg-press"
              >
                <HelmLogo size={15} />
                New site
              </button>
            </div>}

            {workspace ? (
              <div className="ws-sites-tools">
                <PageFilter label="Show" value={filter} onChange={setFilter} items={[{ id: 'all', label: 'All' }, { id: 'running', label: 'Running' }]} />
                <ViewSwitch value={view} onChange={setView} />
              </div>
            ) : codex ? (
              <div className="area-toolbar">
                <label className="area-search">
                  <Search size={17} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search all sites" placeholder="Search sites" />
                </label>
                <Segmented label="Site view" value={view} onChange={setView} options={[
                  { id: 'grid', label: 'Grid' },
                  { id: 'list', label: 'List' }
                ]} />
                <SquareButton label="Look for sites again" onClick={model.refresh}><RefreshCw size={17} /></SquareButton>
              </div>
            ) : <div className={cx('mt-[26px] flex items-center justify-between gap-[12px]', !sections && 'px-[8px]')}>
              <Segmented
                label="Show"
                value={filter}
                onChange={setFilter}
                options={[
                  { id: 'all', label: `All  ${model.sites.length}` },
                  { id: 'running', label: `Running  ${running.length}` }
                ]}
              />
              <div className="flex items-center gap-[6px]">
                {searching ? (
                  <div className="pop-in flex h-[30px] w-[220px] items-center gap-[6px] rounded-[8px] border border-line2 bg-app px-[8px] focus-within:border-focus">
                    <Search size={14} strokeWidth={1.5} className="shrink-0 text-fg3" />
                    <input
                      autoFocus
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), setSearching(false))}
                      placeholder="Search sites"
                      aria-label="Search sites"
                      className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg4"
                    />
                    <button type="button" aria-label="Clear search" onClick={() => (setQuery(''), setSearching(false))} className="rounded-[5px] text-fg3 [--hover-inset:-3px] hover:text-fg">
                      <X size={13} strokeWidth={1.5} />
                    </button>
                  </div>
                ) : (
                  <SquareButton label="Search sites" onClick={() => setSearching(true)}>
                    <Search size={15} strokeWidth={1.5} />
                  </SquareButton>
                )}
                <SquareButton label="Look for sites again" onClick={model.refresh}>
                  <RefreshCw size={15} strokeWidth={1.5} />
                </SquareButton>
              </div>
            </div>}

            {model.error && <p className="mt-[16px] px-[8px] text-[13px] text-err">{model.error}</p>}

            {!model.loading && model.sites.length === 0 ? (
              codex || workspace ? (
                <FeatureEmpty icon={Globe} title="No sites yet" text="Add a project folder with a site or make one with Tinihero." action={<Button onClick={newSite}>New site</Button>} />
              ) : <Empty onNew={newSite} hasFolders={roots.length > 0} />
            ) : filter === 'running' && shown.length === 0 && !q ? (
              codex || workspace ? <FeatureEmpty icon={Play} title="No sites running" text="Pick a site to start its preview." action={<Button onClick={() => setFilter('all')}>All sites</Button>} />
                : <p className="mt-[40px] text-center text-[13px] text-fg3">Nothing is running. Press Start on a site to run it.</p>
            ) : shown.length === 0 && q ? (
              <p className="mt-[40px] text-center text-[13px] text-fg3">No site matches "{query}".</p>
            ) : workspace ? (
              <div ref={grid} className={view === 'list' ? 'ws-sites-list' : 'ws-sites-grid'} data-sites-view={view}>
                {shown.map((s) => {
                  const props = { site: s, where: rootLabel(ctl.state, s.root), run: model.runs[s.id], previewing: preview === s.id, picture: pictures[s.id], now, ...actionsOf(s) }
                  return view === 'list' ? <SitePageRow key={s.id} {...props} /> : <SitePageCard key={s.id} {...props} />
                })}
              </div>
            ) : (
              <div ref={grid} className={cx('mt-[16px] grid gap-[14px]', codex ? (view === 'list' ? 'grid-cols-1' : 'area-grid') : 'grid-cols-[repeat(auto-fill,minmax(300px,1fr))]')}>
                {shown.map((s, i) => (
                  <SiteCard
                    key={s.id}
                    index={i}
                    selected={codex && selected === s.id}
                    site={s}
                    where={rootLabel(ctl.state, s.root)}
                    run={model.runs[s.id]}
                    previewing={preview === s.id}
                    {...actionsOf(s)}
                  />
                ))}
              </div>
            )}
            {workspace && model.sites.length > 0 && <p className="ws-sites-note">Your sites run on this computer. Starting one does not put it online.</p>}
          </div>
        </div>
      </div>

      {previewSite && <PreviewPane site={previewSite} run={model.runs[previewSite.id]} onClose={() => setPreview(null)} onOutside={() => void openOutside(previewSite)} />}

      {logFor && byId(logFor) && (
        <LogSheet site={byId(logFor)!} run={model.runs[logFor]} lines={model.logs(logFor)} onClose={() => setLogFor(null)} onCopy={(t) => copy(t, 'Log copied')} />
      )}
      {phoneFor && byId(phoneFor) && <PhoneSheet site={byId(phoneFor)!} run={model.runs[phoneFor]} onClose={() => setPhoneFor(null)} onCopy={(t) => copy(t, 'Address copied')} />}
    </div>
  )
}

/** The heading's picture: two small pages, and what goes into one (an address, a link, some data). */
function SiteWindowsArt() {
  return (
    <>
      <span className="ws-sites-art" data-art="globe"><Wavy /><RiGlobalLine size={18} /></span>
      <span className="ws-sites-art" data-art="back"><i /><i /><b /><b /></span>
      <span className="ws-sites-art" data-art="front"><i /><i /><b /><b /></span>
      <span className="ws-sites-art" data-art="link"><Wavy /><RiLinkM size={18} /></span>
      <span className="ws-sites-art" data-art="data"><RiDatabase2Line size={16} /></span>
    </>
  )
}

function SquareButton(props: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip label={props.label}>
      <button
        type="button"
        aria-label={props.label}
        onClick={props.onClick}
        className="no-drag flex h-[30px] w-[30px] items-center justify-center rounded-[8px] border border-line2 text-fg2 hover:text-fg"
      >
        {props.children}
      </button>
    </Tooltip>
  )
}

function Empty({ onNew, hasFolders }: { onNew: () => void; hasFolders: boolean }) {
  return (
    <div className="mt-[16px] flex flex-col items-center rounded-[14px] border border-dashed border-line3 px-[24px] py-[56px] text-center">
      <div className="flex h-[44px] w-[44px] items-center justify-center rounded-[11px] border border-line2 bg-raised text-fg3">
        <Globe size={20} strokeWidth={1.5} />
      </div>
      <h2 className="mt-[14px] text-[14px] font-medium text-fg">No websites yet</h2>
      <p className="mt-[6px] max-w-[380px] text-[13px] leading-[20px] text-fg3">
        {hasFolders
          ? 'None of your folders has a website in it (a package.json with a dev script, or an index.html). Ask Tinihero to make one.'
          : 'Open a project folder that has a website, or ask Tinihero to make one.'}
      </p>
      <button
        type="button"
        onClick={onNew}
        className="mt-[18px] inline-flex h-[32px] items-center gap-[7px] rounded-[9px] bg-action px-[14px] text-[13px] font-medium text-action-ink hover:bg-action-hi active:bg-press"
      >
        <Code2 size={15} strokeWidth={1.75} />
        Make a site with Tinihero
      </button>
    </div>
  )
}

function Favicon({ site }: { site: SiteInfo }) {
  const [broken, setBroken] = useState(false)
  return (
    <div className="flex h-[38px] w-[38px] shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-line2 bg-tile text-fg2">
      {site.favicon && !broken ? (
        <img src={site.favicon} alt="" className="h-[22px] w-[22px] object-contain" onError={() => setBroken(true)} draggable={false} />
      ) : site.framework === 'static' ? (
        <Globe size={18} strokeWidth={1.5} />
      ) : (
        <span className="text-[14px] font-semibold text-fg2">{site.name.replace(/^@[^/]+\//, '').slice(0, 1).toUpperCase()}</span>
      )}
    </div>
  )
}

function StatusLine({ run, onPreview, onLog }: { run?: SiteRun; onPreview: () => void; onLog: () => void }) {
  const status = run?.status ?? 'stopped'
  if (status === 'running' && run?.url) {
    return (
      <span className="flex min-w-0 items-center gap-[8px] text-[12.5px] text-fg2" data-site-status="running">
        <RunningGlyph />
        <span className="shrink-0">Running on</span>
        <button type="button" onClick={onPreview} className="truncate font-mono text-[12px] text-link underline-offset-2 hover:underline" title="Open in the browser panel">
          {shortUrl(run.url)}
        </button>
        {run.phone && <span className="shrink-0 text-fg4">· Wi-Fi</span>}
      </span>
    )
  }
  if (status === 'starting' || status === 'installing') {
    return (
      <span className="text-[12.5px]" data-site-status={status}>
        <Shimmer text={status === 'installing' ? 'Installing packages…' : run?.port ? `Starting on port ${run.port}…` : 'Starting…'} className="text-fg2" />
      </span>
    )
  }
  if (status === 'failed') {
    return (
      <span className="flex min-w-0 items-center gap-[6px] text-[12.5px]" data-site-status="failed">
        <span className="truncate text-err" title={run?.error}>
          Didn't start
        </span>
        <button type="button" onClick={onLog} className="shrink-0 text-fg3 underline-offset-2 hover:text-fg hover:underline">
          Show log
        </button>
      </span>
    )
  }
  return (
    <span className="text-[12.5px] text-fg3" data-site-status="stopped">
      Stopped
    </span>
  )
}

function SiteCard(props: {
  index: number
  selected: boolean
  site: SiteInfo
  where: string
  run?: SiteRun
  previewing: boolean
  onStart: () => void
  onStop: () => void
  onPreview: () => void
  onOutside: () => void
  onPhone: () => void
  onLog: () => void
  onCopy: (url: string) => void
  onReveal: () => void
}) {
  const { site, run } = props
  const [menu, setMenu] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const status = run?.status ?? 'stopped'
  const live = isLive(run)
  return (
    <article
      className={cx(
        'group flex flex-col rounded-[14px] border bg-raised p-[16px]',
        props.previewing ? 'border-line3' : 'border-line2'
      )}
      data-site={site.name}
      data-site-id={site.id}
      data-area-card
      data-area-selected={props.selected || undefined}
      aria-label={`Site ${site.name}`}
    >
      <div className="flex items-start gap-[12px]">
        <Favicon site={site} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-[8px]">
            <h3 className="truncate text-[14px] leading-[20px] font-medium text-fg" title={site.name}>
              {site.name}
            </h3>
            <span className="shrink-0 rounded-[5px] border border-line2 px-[6px] py-[1px] text-[11px] leading-[15px] text-fg3">{FRAMEWORK_LABEL[site.framework]}</span>
          </div>
          <p className="mt-[2px] truncate text-[12px] leading-[17px] text-fg4" title={site.dir}>
            {props.where === site.dir.split(/[\\/]/).filter(Boolean).pop() ? friendlyPath(site.dir) : `${props.where} · ${friendlyPath(site.dir, 24)}`}
          </p>
        </div>
        <IconButton ref={anchor} label="More" size="sm" active={menu} onClick={() => setMenu((o) => !o)} className="-mt-[2px] -mr-[4px]">
          <MoreHorizontal size={16} strokeWidth={1.5} />
        </IconButton>
        <SiteMenu {...props} open={menu} onClose={() => setMenu(false)} anchor={anchor} />
      </div>

      <div className="mt-[14px] flex min-h-[20px] items-center">
        <StatusLine run={run} onPreview={props.onPreview} onLog={props.onLog} />
      </div>

      <div className="mt-[12px] flex items-center gap-[6px] border-t border-dashed border-line2 pt-[12px]">
        {live ? (
          <button
            type="button"
            onClick={props.onStop}
            className="inline-flex h-[28px] items-center gap-[6px] rounded-[8px] border border-line2 bg-btn px-[11px] text-[12.5px] text-fg"
          >
            <Square size={11} strokeWidth={2} className="fill-current text-fg2" />
            Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={props.onStart}
            className="inline-flex h-[28px] items-center gap-[6px] rounded-[8px] bg-action px-[11px] text-[12.5px] font-medium text-action-ink hover:bg-action-hi active:bg-press"
          >
            <Play size={11} strokeWidth={2} className="fill-current" />
            {status === 'failed' ? 'Try again' : 'Start'}
          </button>
        )}
        <div className="flex-1" />
        <IconButton label="Open in the browser panel" size="md" onClick={props.onPreview} active={props.previewing}>
          <PanelRight size={16} strokeWidth={1.5} />
        </IconButton>
        <IconButton label="Open in your browser" size="md" onClick={props.onOutside}>
          <ExternalLink size={16} strokeWidth={1.5} />
        </IconButton>
        <IconButton label="Open on your phone" size="md" onClick={props.onPhone}>
          <Smartphone size={16} strokeWidth={1.5} />
        </IconButton>
        <IconButton label="Show log" size="md" onClick={props.onLog}>
          <ScrollText size={16} strokeWidth={1.5} />
        </IconButton>
      </div>
    </article>
  )
}

const PANE_MIN = 360
/** What the list of sites keeps beside the preview. */
const PAGE_MIN = 340

/** The site's preview in the built-in browser, on the right of the page (resizable). */
function PreviewPane(props: { site: SiteInfo; run?: SiteRun; onClose: () => void; onOutside: () => void }) {
  const workspace = useWorkspacePages()
  const pane = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(() => Math.round(Math.min(640, Math.max(PANE_MIN, window.innerWidth * 0.42))))
  // Beside the task list the page is narrower than the window: the preview shares the page's own width,
  // and takes all of it when there is no room for both.
  const [room, setRoom] = useState(0)
  useLayoutEffect(() => {
    const page = pane.current?.parentElement
    if (!workspace || !page) return
    const watch = new ResizeObserver(() => setRoom(page.clientWidth))
    setRoom(page.clientWidth)
    watch.observe(page)
    return () => watch.disconnect()
  }, [workspace])
  const most = workspace && room ? room - PAGE_MIN : window.innerWidth - 560
  const shown = !workspace || !room ? width : most < PANE_MIN ? room : Math.min(width, most)
  const [drag, setDrag] = useState(false)
  const start = useRef({ x: 0, w: 0 })
  const hasBrowser = !!window.helm?.browser
  useEffect(() => {
    const on = () => setWidth((w) => Math.min(w, Math.max(PANE_MIN, window.innerWidth - 560)))
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return (
    <aside ref={pane} className="panel-in relative flex h-full shrink-0 flex-col border-l border-line2 bg-app" style={{ width: shown }} aria-label={`Preview of ${props.site.name}`}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize preview"
        className="group absolute inset-y-0 -left-[3px] z-10 w-[7px] cursor-col-resize"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          start.current = { x: e.clientX, w: shown }
          setDrag(true)
        }}
        onPointerMove={(e) => drag && setWidth(Math.max(PANE_MIN, Math.min(most, start.current.w + (start.current.x - e.clientX))))}
        onPointerUp={() => setDrag(false)}
      >
        <div className={cx('mx-auto h-full w-[2px] transition-colors duration-150', drag ? 'bg-fg3' : 'group-hover:bg-line3')} />
      </div>
      <header className="drag caption-pad flex h-[40px] shrink-0 items-center justify-between border-b border-line pr-[8px] pl-[14px]">
        <span className="flex min-w-0 items-center gap-[8px] text-[13.5px] text-fg">
          <Globe size={15} strokeWidth={1.5} className="shrink-0 text-fg2" />
          <span className="truncate">{props.site.name}</span>
        </span>
        <div className="flex items-center gap-[2px]">
          <IconButton label="Open in your browser" size="sm" onClick={props.onOutside}>
            <ExternalLink size={14} strokeWidth={1.5} />
          </IconButton>
          <IconButton label="Close preview" size="sm" onClick={props.onClose}>
            <X size={15} strokeWidth={1.5} />
          </IconButton>
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {hasBrowser ? (
          <BrowserPanel chatId={SITES_BROWSER_ID} />
        ) : (
          <div className="flex flex-1 items-center justify-center text-[13px] text-fg3">{props.run?.url ? shortUrl(props.run.url) : 'Not running'}</div>
        )}
      </div>
    </aside>
  )
}
