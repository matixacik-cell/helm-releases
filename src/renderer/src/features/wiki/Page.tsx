/**
 * Repo Wiki: a header "Repo Wiki / <workspace>", a
 * left column with "Search Wiki pages" and the page tree (first row: Repo
 * Wiki Overview), and on the right either the overview (generate settings,
 * status, the big Generate / Regenerate button, live progress) or one page
 * (markdown, cited files that open in Finder / Explorer, "Ask about this
 * page", "Regenerate this page").
 *
 * Route key `wiki` (features/registry.tsx): opened for a workspace from More >
 * Repo Wiki or a workspace's menu; the registry passes the workspace.
 */
import { memo, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, ChevronDown, ChevronRight, FolderOpen, FolderOutput, MessageSquareText, MoreHorizontal, PanelLeft, RotateCw, Search, Waypoints, X } from 'lucide-react'
import { BRAINS, type BrainId } from '@shared/engine'
import { pickerLabel } from '@shared/models'
import { DEFAULT_WIKI_OPTIONS, pageFile, WIKI_LANGUAGES, type WikiBrain, type WikiEstimate, type WikiLanguage, type WikiOptions, type WikiPage, type WikiSearchHit, type WikiState } from '@shared/wiki'
import { useController } from '../../state/controller'
import { setComposerPrefill } from '../../state/composer-prefill'
import { CodeBlock } from '../../components/Markdown'
import { Segmented, Select, Switch } from '../../components/settings/ui'
import { IconButton } from '../../components/ui/IconButton'
import { Menu, MenuItem, MenuSeparator } from '../../components/ui/Menu'
import { Shimmer } from '../../components/ui/Shimmer'
import { FileGlyph } from '../../components/ui/FileGlyph'
import { chromeRightEdge } from '../../components/WindowChrome'
import { cx } from '../../components/ui/cx'
import { fileManager } from '../../lib/platform'
import { ipcMessage, useWikiState, wikiApi } from './api'
import { takeFirstPage } from './route'
import { useWorkspacePages } from '../PageFrame'
import type { FeaturePageProps } from '../registry'
import { cleanFileLink, counts, filterPages, isFileLink, roughTokens, runLine, treeRows, wikiStatus, withoutTitle } from './tree'
import './wiki.css'
import { Accent } from '../../components/ui/Accent'

const OVERVIEW = '__overview'

export default function WikiPage(props: Partial<FeaturePageProps> & { dir?: string | null }) {
  const ctl = useController()
  const dir = props.dir ?? props.project?.path ?? ctl.activeProject?.path ?? null
  if (!dir) return <NoWorkspace />
  return <Wiki key={dir} dir={dir} />
}

function nameOf(dir: string): string {
  return (
    dir
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || dir
  )
}

function Wiki({ dir }: { dir: string }) {
  const ctl = useController()
  const { state, error } = useWikiState(dir)
  const [selected, setSelected] = useState<string>(() => takeFirstPage() ?? OVERVIEW)
  const [treeOpen, setTreeOpen] = useState(true)
  const workspace = useWorkspacePages()
  const name = state?.wiki?.name ?? nameOf(dir)
  const pages = state?.wiki?.pages ?? []
  const page = pages.find((p) => p.id === selected) ?? null

  // A page that vanished (regenerated with a new plan): back to the overview.
  useEffect(() => {
    if (selected !== OVERVIEW && state?.wiki && !page) setSelected(OVERVIEW)
  }, [selected, state?.wiki, page])

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-wiki={name}>
      <header className="drag caption-pad flex h-[40px] shrink-0 items-center gap-[6px] border-b border-line pr-[10px]" style={{ paddingLeft: workspace || ctl.ui.sidebarOpen ? 18 : chromeRightEdge() }}>
        <nav className="flex min-w-0 flex-1 items-center gap-[7px] text-[13.5px]" aria-label="Breadcrumb">
          <button type="button" className="no-drag shrink-0 rounded-[6px] text-fg3 [--hover-inset:-2px_-6px] hover:text-fg" onClick={() => setSelected(OVERVIEW)}>
            Repo Wiki
          </button>
          <span className="text-fg4">/</span>
          <span className="truncate font-medium text-fg">{name}</span>
        </nav>
        <IconButton label={treeOpen ? 'Hide pages' : 'Show pages'} active={!treeOpen} onClick={() => setTreeOpen((o) => !o)}>
          <PanelLeft size={16} strokeWidth={1.5} />
        </IconButton>
        <IconButton label="Close Repo Wiki" onClick={() => ctl.setUi({ page: null, pageProject: null })}>
          <X size={16} strokeWidth={1.5} />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1" data-page-split>
        {treeOpen && <PageTree dir={dir} state={state} selected={selected} onSelect={setSelected} />}
        <div className="min-w-0 flex-1 overflow-y-auto" data-wiki-main>
          {error ? (
            <p className="p-[40px] text-center text-[13px] text-red">{error}</p>
          ) : !state ? null : page ? (
            <PageView dir={dir} state={state} page={page} />
          ) : (
            <Overview dir={dir} state={state} />
          )}
        </div>
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- left column */

function PageTree(props: { dir: string; state: WikiState | null; selected: string; onSelect: (id: string) => void }) {
  const { state } = props
  const pages = state?.wiki?.pages ?? []
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<WikiSearchHit[]>([])
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const status = wikiStatus(state)
  const c = counts(state?.wiki)

  // Content search (titles match instantly; text after a short pause).
  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setHits([])
      return
    }
    const t = setTimeout(() => {
      wikiApi()
        .search(props.dir, q)
        .then(setHits, () => setHits([]))
    }, 160)
    return () => clearTimeout(t)
  }, [query, props.dir])

  const searching = query.trim().length > 0
  const found = searching
    ? filterPages(
        pages,
        query,
        hits.map((h) => h.pageId)
      )
    : []
  const rows = searching ? [] : treeRows(pages, folded)
  const statusLabel =
    status === 'running' && state?.run
      ? `${state.run.done}/${state.run.total || '…'}`
      : status === 'generated'
        ? 'Generated'
        : status === 'partial'
          ? `${c.done}/${c.total}`
          : status === 'stopped'
            ? 'Stopped'
            : 'Not generated'

  return (
    <aside className="flex w-[300px] shrink-0 flex-col border-r border-line" data-wiki-tree>
      <div className="px-[14px] pt-[14px] pb-[10px]">
        <label className="sidebar-hover-row flex h-[32px] items-center gap-[8px] rounded-[8px] border border-line2 bg-app px-[10px] focus-within:border-focus">
          <Search size={14} strokeWidth={1.6} className="shrink-0 text-fg3" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('')
            }}
            placeholder="Search Wiki pages"
            aria-label="Search Wiki pages"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-fg placeholder:text-fg4"
          />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-[10px] pb-[16px]">
        <TreeButton selected={props.selected === OVERVIEW} onClick={() => props.onSelect(OVERVIEW)} depth={0} dataId="overview-root">
          <Waypoints size={15} strokeWidth={1.5} className="shrink-0 text-fg2" />
          <span className="min-w-0 flex-1 truncate font-medium text-fg">Repo Wiki Overview</span>
          <span className="shrink-0 text-[12px] text-fg3" data-wiki-status={status}>
            {statusLabel}
          </span>
        </TreeButton>
        {!state?.wiki && status !== 'running' && <p className="px-[12px] pt-[18px] text-[13px] leading-[19px] text-fg4" data-wiki-empty>Repo Wiki has not been <Accent where="empty">generated</Accent></p>}
        {searching ? (
          found.length === 0 ? (
            <p className="px-[12px] pt-[18px] text-[13px] text-fg4">No pages match “{query.trim()}”</p>
          ) : (
            <div className="mt-[6px]" data-wiki-results>
              {found.map((p) => {
                const hit = hits.find((h) => h.pageId === p.id)
                return (
                  <TreeButton key={p.id} selected={props.selected === p.id} onClick={() => props.onSelect(p.id)} depth={0} tall dataId={p.id}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-fg">{p.title}</span>
                      {hit && <span className="mt-[2px] line-clamp-2 block text-[12px] leading-[17px] text-fg3">{hit.snippet}</span>}
                    </span>
                  </TreeButton>
                )
              })}
            </div>
          )
        ) : (
          <div className="mt-[4px]">
            {rows.map(({ page, depth, hasKids }) => (
              <TreeButton key={page.id} selected={props.selected === page.id} onClick={() => props.onSelect(page.id)} depth={depth} dataId={page.id}>
                {hasKids ? (
                  <span
                    role="button"
                    tabIndex={-1}
                    aria-label={folded.has(page.id) ? 'Unfold' : 'Fold'}
                    onClick={(e) => {
                      e.stopPropagation()
                      setFolded((f) => {
                        const n = new Set(f)
                        if (n.has(page.id)) n.delete(page.id)
                        else n.add(page.id)
                        return n
                      })
                    }}
                    className="sidebar-hover-row -ml-[4px] grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[4px] text-fg3 hover:text-fg"
                  >
                    {folded.has(page.id) ? <ChevronRight size={13} strokeWidth={1.6} /> : <ChevronDown size={13} strokeWidth={1.6} />}
                  </span>
                ) : null}
                <PageLabel page={page} />
              </TreeButton>
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}

function PageLabel({ page }: { page: WikiPage }) {
  if (page.status === 'writing') return <Shimmer text={page.title} className="min-w-0 flex-1 truncate" />
  return (
    <>
      <span className={cx('min-w-0 flex-1 truncate', page.status === 'done' ? 'text-fg' : 'text-fg4')}>{page.title}</span>
      {page.status === 'failed' && <span className="shrink-0 text-[12px] text-red">Failed</span>}
    </>
  )
}

function TreeButton(props: { selected: boolean; onClick: () => void; depth: number; children: ReactNode; tall?: boolean; dataId?: string }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      data-wiki-row={props.dataId}
      aria-current={props.selected ? 'page' : undefined}
      className={cx(
        'flex w-full items-center gap-[8px] rounded-[8px] pr-[10px] text-left text-[13.5px]',
        props.tall ? 'min-h-[34px] py-[7px]' : 'h-[34px]',
        props.selected ? 'bg-pill' : ''
      )}
      style={{ paddingLeft: 12 + props.depth * 18 }}
    >
      {props.children}
    </button>
  )
}

/* ---------------------------------------------------------------- overview */

function Overview({ dir, state }: { dir: string; state: WikiState }) {
  const ctl = useController()
  const wiki = state.wiki
  const run = state.run
  const status = wikiStatus(state)
  const c = counts(wiki)
  const [language, setLanguage] = useState<WikiLanguage>(wiki?.language ?? 'en')
  const [draftOptions, setDraftOptions] = useState<WikiOptions>(wiki?.options ?? DEFAULT_WIKI_OPTIONS)
  const options = wiki?.options ?? draftOptions
  const defaultBrain = wiki?.brain?.brain ?? ctl.state.draft.brain
  const [brain, setBrain] = useState<BrainId>(defaultBrain)
  const [estimate, setEstimate] = useState<WikiEstimate | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const moreRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (run) return
    let alive = true
    wikiApi()
      .estimate(dir)
      .then(
        (e) => alive && setEstimate(e),
        () => undefined
      )
    return () => {
      alive = false
    }
  }, [dir, run, wiki?.commit])

  const choice = ctl.state.settings.models[brain]
  const brainReq: WikiBrain = {
    brain,
    ...(choice?.model ? { model: choice.model } : {}),
    ...(choice?.effort ? { effort: choice.effort } : {})
  }

  const act = async (f: () => Promise<unknown>) => {
    setErr(null)
    setBusy(true)
    try {
      await f()
    } catch (e) {
      setErr(ipcMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const setOption = (k: keyof WikiOptions, v: boolean) => {
    if (!wiki) setDraftOptions((o) => ({ ...o, [k]: v }))
    else void act(() => wikiApi().setOptions(dir, { [k]: v }))
  }
  const generate = () => act(() => wikiApi().generate({ dir, language, options, brain: brainReq }))

  const title = wiki ? (
    <>
      Repo Wiki <Accent where="title">Overview</Accent>
    </>
  ) : (
    <>
      Generate Your <Accent where="title">Repo Wiki</Accent>
    </>
  )
  const brainOptions = BRAINS.map((b) => ({
    id: b.id,
    label: pickerLabel(b.id, ctl.state.settings.models[b.id]),
    hint: b.label
  }))

  return (
    <div className="mx-auto flex w-full max-w-[600px] flex-col items-center px-[32px] pt-[clamp(24px,6vh,72px)] pb-[64px]" data-wiki-overview>
      <HeroTile />
      <h1 className="mt-[18px] text-center font-display text-[22px] leading-[30px] font-semibold tracking-[-0.015em] text-fg">{title}</h1>
      <p className="mt-[6px] max-w-[460px] text-center text-[13px] leading-[19px] text-fg3">
        {wiki
          ? `A plain-English guide to ${wiki.name}, written from its code. Chats in this workspace can look things up in it.`
          : `Tinihero reads ${nameOf(dir)} and writes a guide to it in plain English, with a part for builders and links to the files.`}
      </p>

      {wiki ? (
        <>
          <Card name="main">
            <Line label="Language">
              <Segmented<WikiLanguage>
                label="Language"
                value={language}
                options={WIKI_LANGUAGES.map((l) => ({
                  id: l.id,
                  label: l.label
                }))}
                onChange={setLanguage}
                disabled={!!run}
              />
            </Line>
            {wiki && (
              <div className="py-[6px]">
                <Fact label="Generation Status">
                  {status === 'generated' ? (
                    <span className="flex items-center gap-[5px] text-add">
                      <Check size={14} strokeWidth={2} /> Generated
                    </span>
                  ) : status === 'running' ? (
                    <span className="text-fg2">{run?.kind === 'update' ? 'Updating' : 'Writing'}</span>
                  ) : status === 'stopped' ? (
                    <span className="text-fg2">Stopped</span>
                  ) : (
                    <span className="text-amber">Partly written</span>
                  )}
                </Fact>
                <Fact label="Wiki Files">
                  {c.done}/{c.total} Done, {c.failed} failed
                </Fact>
                {(wiki.updatedAt ?? wiki.generatedAt) && <Fact label="Update Time">{formatWhen(wiki.updatedAt ?? wiki.generatedAt!)}</Fact>}
              </div>
            )}
          </Card>
          {run ? (
            <Progress state={state} onStop={() => act(() => wikiApi().cancel(dir))} />
          ) : (
            <div className="mt-[16px] flex w-full">
              <button
                type="button"
                onClick={generate}
                disabled={busy}
                data-wiki-generate
                className={cx(
                  'flex h-[40px] flex-1 items-center justify-center bg-action text-[14px] font-medium text-action-ink hover:bg-action-hi disabled:opacity-60',
                  wiki ? 'rounded-l-[10px]' : 'rounded-[10px]'
                )}
              >
                {wiki ? 'Regenerate' : 'Generate'}
              </button>
              {wiki && (
                <>
                  <button
                    ref={moreRef}
                    type="button"
                    aria-label="More wiki actions"
                    aria-haspopup="menu"
                    aria-expanded={menu}
                    onClick={() => setMenu((m) => !m)}
                    className="flex h-[40px] w-[44px] items-center justify-center rounded-r-[10px] border-l border-action-ink/20 bg-action text-action-ink hover:bg-action-hi"
                  >
                    <MoreHorizontal size={17} strokeWidth={1.6} />
                  </button>
                  <Menu open={menu} onClose={() => setMenu(false)} anchor={moreRef} align="end" width={240} label="More wiki actions">
                    <MenuItem
                      icon={<RotateCw size={15} strokeWidth={1.5} />}
                      label="Update now"
                      hint="Only pages whose files changed"
                      disabled={!state.isRepo}
                      onSelect={() => {
                        setMenu(false)
                        void act(async () => {
                          const r = await wikiApi().update(dir)
                          ctl.showToast(r.updated.length ? `Updated ${r.updated.length} ${r.updated.length === 1 ? 'page' : 'pages'}` : (r.note ?? 'Nothing to update'))
                        })
                      }}
                    />
                    <MenuItem
                      icon={<FolderOutput size={15} strokeWidth={1.5} />}
                      label="Export to project now"
                      hint=".helm/wiki inside the project"
                      onSelect={() => {
                        setMenu(false)
                        void act(async () => {
                          await wikiApi().exportNow(dir)
                          ctl.showToast('Wiki copied to .helm/wiki')
                        })
                      }}
                    />
                    <MenuSeparator />
                    <MenuItem
                      icon={<FolderOpen size={15} strokeWidth={1.5} />}
                      label={`Show wiki in ${fileManager()}`}
                      onSelect={() => {
                        setMenu(false)
                        void act(() => wikiApi().revealWiki(dir))
                      }}
                    />
                  </Menu>
                </>
              )}
            </div>
          )}
          <p className="mt-[30px] mb-[10px] w-full px-[4px] text-[13px] text-fg3">Options</p>
          <Card name="options" tight>
            <Line label="Auto Update" hint={state.isRepo ? 'After new commits, rewrite only the pages whose files changed.' : 'Needs a git repo (this folder is not one).'}>
              <Switch label="Auto Update" checked={options.autoUpdate} onChange={(v) => setOption('autoUpdate', v)} disabled={!state.isRepo || busy} />
            </Line>
            <Line label="Auto Export" hint={`Copy the wiki into ${nameOf(dir)}/.helm/wiki after each update. This writes into your project.`}>
              <Switch label="Auto Export" checked={options.autoExport} onChange={(v) => setOption('autoExport', v)} disabled={busy} />
            </Line>
            <Line label="Citation" hint="Chats in this workspace can look things up in the wiki when they need to.">
              <Switch label="Citation" checked={options.citation} onChange={(v) => setOption('citation', v)} disabled={busy} />
            </Line>
            <Line label="Written by" hint={estimate ? estimateLine(estimate, brain) : 'Counting the project’s files…'}>
              <Select<BrainId> label="Wiki brain" value={brain} options={brainOptions} onChange={setBrain} disabled={!!run} width={260} />
            </Line>
          </Card>
        </>
      ) : (
        <>
          <Card name="main">
            <Line label="Language">
              <Segmented<WikiLanguage>
                label="Language"
                value={language}
                options={WIKI_LANGUAGES.map((l) => ({
                  id: l.id,
                  label: l.label
                }))}
                onChange={setLanguage}
                disabled={!!run}
              />
            </Line>
            <Line label="Auto Update" hint={state.isRepo ? 'After new commits, rewrite only the pages whose files changed.' : 'Needs a git repo (this folder is not one).'}>
              <Switch label="Auto Update" checked={options.autoUpdate} onChange={(v) => setOption('autoUpdate', v)} disabled={!state.isRepo || busy} />
            </Line>
            <Line label="Auto Export" hint={`Copy the wiki into ${nameOf(dir)}/.helm/wiki after each update. This writes into your project.`}>
              <Switch label="Auto Export" checked={options.autoExport} onChange={(v) => setOption('autoExport', v)} disabled={busy} />
            </Line>
            <Line label="Citation" hint="Chats in this workspace can look things up in the wiki when they need to.">
              <Switch label="Citation" checked={options.citation} onChange={(v) => setOption('citation', v)} disabled={busy} />
            </Line>
            <Line label="Written by" hint={estimate ? estimateLine(estimate, brain) : 'Counting the project’s files…'}>
              <Select<BrainId> label="Wiki brain" value={brain} options={brainOptions} onChange={setBrain} disabled={!!run} width={260} />
            </Line>
          </Card>
          {run ? (
            <Progress state={state} onStop={() => act(() => wikiApi().cancel(dir))} />
          ) : (
            <div className="mt-[16px] flex w-full">
              <button
                type="button"
                onClick={generate}
                disabled={busy}
                data-wiki-generate
                className={cx(
                  'flex h-[40px] flex-1 items-center justify-center bg-action text-[14px] font-medium text-action-ink hover:bg-action-hi disabled:opacity-60',
                  wiki ? 'rounded-l-[10px]' : 'rounded-[10px]'
                )}
              >
                {wiki ? 'Regenerate' : 'Generate'}
              </button>
              {wiki && (
                <>
                  <button
                    ref={moreRef}
                    type="button"
                    aria-label="More wiki actions"
                    aria-haspopup="menu"
                    aria-expanded={menu}
                    onClick={() => setMenu((m) => !m)}
                    className="flex h-[40px] w-[44px] items-center justify-center rounded-r-[10px] border-l border-action-ink/20 bg-action text-action-ink hover:bg-action-hi"
                  >
                    <MoreHorizontal size={17} strokeWidth={1.6} />
                  </button>
                  <Menu open={menu} onClose={() => setMenu(false)} anchor={moreRef} align="end" width={240} label="More wiki actions">
                    <MenuItem
                      icon={<RotateCw size={15} strokeWidth={1.5} />}
                      label="Update now"
                      hint="Only pages whose files changed"
                      disabled={!state.isRepo}
                      onSelect={() => {
                        setMenu(false)
                        void act(async () => {
                          const r = await wikiApi().update(dir)
                          ctl.showToast(r.updated.length ? `Updated ${r.updated.length} ${r.updated.length === 1 ? 'page' : 'pages'}` : (r.note ?? 'Nothing to update'))
                        })
                      }}
                    />
                    <MenuItem
                      icon={<FolderOutput size={15} strokeWidth={1.5} />}
                      label="Export to project now"
                      hint=".helm/wiki inside the project"
                      onSelect={() => {
                        setMenu(false)
                        void act(async () => {
                          await wikiApi().exportNow(dir)
                          ctl.showToast('Wiki copied to .helm/wiki')
                        })
                      }}
                    />
                    <MenuSeparator />
                    <MenuItem
                      icon={<FolderOpen size={15} strokeWidth={1.5} />}
                      label={`Show wiki in ${fileManager()}`}
                      onSelect={() => {
                        setMenu(false)
                        void act(() => wikiApi().revealWiki(dir))
                      }}
                    />
                  </Menu>
                </>
              )}
            </div>
          )}
        </>
      )}
      {err && <p className="mt-[12px] text-center text-[13px] text-red">{err}</p>}
      {!run && state.lastNote && (
        <p className="mt-[12px] text-center text-[12.5px] text-fg3" data-wiki-note>
          {state.lastNote}
        </p>
      )}
    </div>
  )
}

function estimateLine(e: WikiEstimate, brain: BrainId): string {
  const free = brain === 'deepseek' ? ' (free on your DeepSeek)' : ''
  return `${e.pages.length} pages from ${e.files} files · about ${roughTokens(e.tokens)} tokens${free} · ~${e.minutes} min`
}

function Progress({ state, onStop }: { state: WikiState; onStop: () => void }) {
  const run = state.run!
  const total = run.total || 0
  const pct = total ? Math.round(((run.done + run.failed) / total) * 100) : 0
  return (
    <div className="mt-[16px] w-full rounded-[12px] border border-line2 bg-raised px-[18px] py-[14px]" data-wiki-progress>
      <div className="flex items-center gap-[12px]">
        <Shimmer text={runLine(run)} className="min-w-0 flex-1 truncate text-[13.5px]" />
        <span className="shrink-0 text-[12.5px] text-fg3 tabular-nums" data-wiki-count>
          {run.done}/{total || '…'} pages
        </span>
        <button
          type="button"
          onClick={onStop}
          className="no-drag h-[28px] shrink-0 rounded-[7px] border border-line2 px-[11px] text-[12.5px] text-fg2 hover:text-fg"
        >
          Stop
        </button>
      </div>
      <div className="mt-[11px] h-[3px] overflow-hidden rounded-[2px] bg-ink/[0.08]">
        <div className="h-full rounded-[2px] bg-action transition-[width] duration-300 ease-out" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function Card({ children, name, tight }: { children: ReactNode; name: string; tight?: boolean }) {
  return (
    <div className={cx('w-full overflow-hidden rounded-[12px] border border-line2 bg-raised px-[18px] [&>*+*]:border-t [&>*+*]:border-line2', tight ? 'mt-0' : 'mt-[24px]')} data-wiki-card={name}>
      {children}
    </div>
  )
}

function Line(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[56px] items-center gap-[16px] py-[11px]">
      <div className="min-w-0 flex-1">
        <div className="text-[14px] leading-[20px] text-fg">{props.label}</div>
        {props.hint && <div className="mt-[2px] text-[12.5px] leading-[18px] text-fg3">{props.hint}</div>}
      </div>
      <div className="flex shrink-0 items-center">{props.children}</div>
    </div>
  )
}

function Fact(props: { label: string; children: ReactNode }) {
  return (
    <div className="flex h-[36px] items-center justify-between gap-[16px] text-[13.5px]">
      <span className="text-fg2">{props.label}</span>
      <span className="text-fg2 tabular-nums">{props.children}</span>
    </div>
  )
}

/** The hero: a solid tile in the middle of a faint dashed 3 x 3 grid. */
function HeroTile() {
  return (
    <div className="relative grid grid-cols-3 gap-[5px]" aria-hidden>
      {Array.from({ length: 9 }, (_, i) =>
        i === 4 ? (
          <div key={i} className="grid h-[46px] w-[46px] place-items-center rounded-[8px] border border-line3 bg-app text-fg2">
            <Waypoints size={21} strokeWidth={1.4} />
          </div>
        ) : (
          <div key={i} className={cx('h-[46px] w-[46px] rounded-[8px] border border-dashed border-line2', i % 2 === 0 && 'opacity-50')} />
        )
      )}
    </div>
  )
}

function formatWhen(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

/* ---------------------------------------------------------------- one page */

function PageView({ dir, state, page }: { dir: string; state: WikiState; page: WikiPage }) {
  const ctl = useController()
  const [md, setMd] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const busy = !!state.run

  useEffect(() => {
    let alive = true
    setErr(null)
    if (page.status !== 'done' && page.status !== 'failed') {
      setMd(null)
      return
    }
    wikiApi()
      .page(dir, page.id)
      .then(
        (t) => alive && setMd(t),
        () => alive && setMd(null)
      )
    return () => {
      alive = false
    }
  }, [dir, page.id, page.status, page.updatedAt])

  const ask = () => {
    const file = joinPath(state.folder, pageFile(page.id))
    setComposerPrefill({
      text: `About the Repo Wiki page “${page.title}”: `,
      attachments: [file]
    })
    const project = ctl.state.projects.find((p) => samePath(p.path, dir))
    ctl.setUi({ page: null, pageProject: null, inbox: false })
    ctl.dispatch({
      type: 'task/new',
      ...(project ? { projectId: project.id } : {})
    })
  }
  const regenerate = async () => {
    setErr(null)
    try {
      await wikiApi().regeneratePage(dir, page.id)
    } catch (e) {
      setErr(ipcMessage(e))
    }
  }

  return (
    <article className="mx-auto w-full max-w-[820px] px-[40px] pt-[30px] pb-[80px]" data-wiki-page={page.id}>
      <div className="flex items-start gap-[16px]">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[24px] leading-[32px] font-semibold tracking-[-0.015em] text-fg">{page.title}</h1>
          <p className="mt-[4px] text-[12.5px] text-fg3">
            {page.updatedAt ? `Written ${formatWhen(page.updatedAt)}` : 'Not written yet'}
            {page.cites.length > 0 && ` · cites ${page.cites.length} ${page.cites.length === 1 ? 'file' : 'files'}`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-[6px] pt-[2px]">
          <button type="button" onClick={ask} disabled={page.status !== 'done'} className={PILL} data-wiki-ask>
            <MessageSquareText size={14} strokeWidth={1.6} />
            Ask about this page
          </button>
          <button type="button" onClick={regenerate} disabled={busy} className={PILL} data-wiki-regenerate-page>
            <RotateCw size={14} strokeWidth={1.6} />
            Regenerate this page
          </button>
        </div>
      </div>
      {err && <p className="mt-[12px] text-[13px] text-red">{err}</p>}
      <div className="mt-[22px]">
        {page.status === 'writing' ? (
          <Shimmer text="Writing this page…" className="text-[13.5px]" />
        ) : page.status === 'planned' ? (
          <p className="text-[13.5px] text-fg3">{busy ? 'Waiting its turn…' : 'Not written yet. Regenerate this page to write it.'}</p>
        ) : page.status === 'failed' && !md ? (
          <p className="text-[13.5px] text-red">{page.error ?? 'Tinihero could not write this page.'}</p>
        ) : md !== null ? (
          <WikiMarkdown text={withoutTitle(md)} dir={dir} />
        ) : null}
      </div>
    </article>
  )
}

const PILL =
  'no-drag inline-flex h-[30px] items-center gap-[6px] rounded-[8px] border border-line2 bg-app px-[11px] text-[12.5px] text-fg2 hover:text-fg disabled:pointer-events-none disabled:opacity-45'

function joinPath(a: string, b: string): string {
  const sep = a.includes('\\') && !a.includes('/') ? '\\' : '/'
  return `${a.replace(/[\\/]+$/, '')}${sep}${sep === '\\' ? b.replace(/\//g, '\\') : b}`
}

function samePath(a: string, b: string): boolean {
  const n = (p: string) => p.replace(/[\\/]+$/, '').replace(/\\/g, '/')
  return /^[a-z]:/i.test(a) ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b)
}

/** Markdown with project file links that show the file in Finder / Explorer. */
const WikiMarkdown = memo(function WikiMarkdown({ text, dir }: { text: string; dir: string }) {
  const components = useMemo<Components>(
    () => ({
      pre({ children }) {
        const codeEl = children as ReactElement<{
          className?: string
          children?: ReactNode
        }>
        const raw = codeEl?.props?.children
        const code = (Array.isArray(raw) ? raw.join('') : String(raw ?? '')).replace(/\n$/, '')
        const lang = /language-([\w+-]+)/.exec(codeEl?.props?.className ?? '')?.[1]
        return <CodeBlock code={code} lang={lang === 'mermaid' ? 'mermaid diagram' : (lang ?? '')} />
      },
      a({ href, children }) {
        if (isFileLink(href))
          return (
            <FileCite dir={dir} path={cleanFileLink(href)}>
              {children}
            </FileCite>
          )
        return <WebLink href={href}>{children}</WebLink>
      }
    }),
    [dir]
  )
  return (
    <div className="md wiki-md selectable">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})

function WebLink({ href, children }: { href: string | undefined; children?: ReactNode }) {
  const { openLink } = useController()
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => {
        if (openLink(href)) e.preventDefault()
      }}
    >
      {children}
    </a>
  )
}

function FileCite({ dir, path, children }: { dir: string; path: string; children?: ReactNode }) {
  const { showToast } = useController()
  const name = path.split('/').pop() ?? path
  return (
    <a
      href={`#${path}`}
      className="sidebar-hover-row wiki-cite"
      data-wiki-cite={path}
      title={`Show ${path} in ${fileManager()}`}
      onClick={(e) => {
        e.preventDefault()
        wikiApi()
          .revealFile(dir, path)
          .catch((err: unknown) => showToast(ipcMessage(err)))
      }}
    >
      <FileGlyph name={name} size={12} className="wiki-cite-icon" />
      {children}
    </a>
  )
}

function NoWorkspace() {
  return (
    <div className="flex h-full flex-1 flex-col">
      <header className="drag caption-pad flex h-[40px] shrink-0 items-center border-b border-line px-[18px] text-[13.5px] text-fg3">Repo Wiki</header>
      <div className="grid flex-1 place-items-center p-[40px]">
        <div className="flex w-full max-w-[460px] flex-col items-center rounded-[14px] border border-dashed border-line3 px-[28px] py-[36px] text-center">
          <Waypoints size={22} strokeWidth={1.4} className="text-fg3" />
          <p className="mt-[12px] text-[14px] text-fg">Open a workspace first</p>
          <p className="mt-[4px] text-[13px] leading-[19px] text-fg3">The Repo Wiki is written for one project folder. Pick a workspace in the sidebar, then open its Repo Wiki.</p>
        </div>
      </div>
    </div>
  )
}
