/**
 * Knowledge: the main-area page (our words and
 * accent). A big two-line title, a filters row, then a card per knowledge base
 * (name, icon, items, size, the workspaces it is attached to, when it changed)
 * or the dashed empty state with one Create button. A card opens the base.
 */
import { useMemo, useRef, useState } from 'react'
import { BookOpen, ChevronDown, Ellipsis, FolderOpen, LayoutGrid, List, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { FileText, Link2, NotebookPen } from 'lucide-react'
import { useCodexWidths } from '../../components/codex/widths'
import { DiscoveryHero, Tile } from '../../components/ui/DiscoveryHero'
import { formatBytes, itemCount, type KnowledgeBaseInfo } from '@shared/knowledge'
import { useController } from '../../state/controller'
import type { Project } from '../../types'
import { Button } from '../../components/settings/ui'
import { cx } from '../../components/ui/cx'
import { Menu, MenuItem, MenuSeparator } from '../../components/ui/Menu'
import { WorkspaceGlyph } from '../../components/WorkspaceIcon'
import { FolderGlyph } from '../../components/ui/FolderGlyph'
import { knowledgeApi, samePath, useKnowledgeBases } from './api'
import { BaseView } from './BaseView'
import { ConfirmDialog, NameDialog } from './Dialog'
import { BaseIcon } from './icons'
import { AreaEmpty, AreaRow, AreaSection, AreaSidebar, useAreaChoice, useAreaSidebar } from '../../components/codex/AreaSidebar'
import { FeatureEmpty } from '../FeatureShell'
import { PageBar, PageTitle, useWorkspacePages } from '../PageFrame'
import { Accent } from '../../components/ui/Accent'

/** "just now", "5 min ago", "3 h ago", "Yesterday", "Nov 2". */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, (now - at) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`
  if (s < 2 * 86_400) return 'Yesterday'
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

type Filter = 'all' | 'none' | string

export function workspaceName(projects: readonly Project[], dir: string): string {
  return projects.find((p) => samePath(p.path, dir))?.name ?? dir.split(/[\\/]/).filter(Boolean).pop() ?? dir
}

export default function KnowledgePage() {
  const ctl = useController()
  const projects = ctl.state.projects
  const bases = useKnowledgeBases()
  const codex = useAreaSidebar()
  const workspace = useWorkspacePages()
  const { sections } = useCodexWidths()
  const [open, setOpen] = useAreaChoice<string | null>('knowledge:base', null)
  const [query, setQuery] = useAreaChoice('knowledge:query', '')
  const [filter, setFilter] = useAreaChoice<Filter>('knowledge:filter', 'all')
  const [view, setView] = useAreaChoice<'grid' | 'list'>('knowledge:view', 'grid')
  const [creating, setCreating] = useState(false)
  const [filterMenu, setFilterMenu] = useState(false)
  const filterRef = useRef<HTMLButtonElement | null>(null)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (bases ?? []).filter((b) => {
      if (q && !b.name.toLowerCase().includes(q) && !b.sources.some((s) => s.title.toLowerCase().includes(q))) return false
      if (filter === 'none') return b.workspaces.length === 0
      if (filter !== 'all') return b.workspaces.some((w) => samePath(w, filter))
      return true
    })
  }, [bases, query, filter])

  const base = open ? bases?.find((b) => b.id === open) : undefined
  if (open && base) return <BaseView key={base.id} base={base} onBack={() => setOpen(null)} />

  const filterLabel = filter === 'all' ? 'All workspaces' : filter === 'none' ? 'Not attached' : workspaceName(projects, filter)
  const api = knowledgeApi()

  const filters = [
    { id: 'all', label: 'All bases' },
    { id: 'none', label: 'Not attached' },
    ...projects.map((p) => ({ id: p.path, label: p.name }))
  ]
  const filterOptions = filters.map(({ id, label }) => ({ label, selected: id === filter, onSelect: () => setFilter(id) }))
  return (
    <>
    <AreaSidebar
      area="knowledge"
      search={{ label: 'Search knowledge', value: query, onChange: setQuery }}
      filter={{ label: 'Filter knowledge', options: filterOptions }}
    >
      {filters.slice(0, 2).map(({ id, label }) => (
        <AreaRow key={id} icon={<BookOpen size={16} />} label={label} selected={id === filter} onClick={() => setFilter(id)} />
      ))}
      {projects.length > 0 && (
        <AreaSection title="Workspaces">
          {projects.map((p) => <AreaRow key={p.id} icon={<WorkspaceGlyph project={p} size={16} />} label={p.name} selected={samePath(p.path, filter)} onClick={() => setFilter(p.path)} />)}
        </AreaSection>
      )}
      <AreaSection title="Knowledge bases">
        {shown.map((b) => <AreaRow key={b.id} icon={<BaseIcon icon={b.icon} size={16} />} label={b.name} onClick={() => setOpen(b.id)} />)}
        {bases && !shown.length && <AreaEmpty>{bases.length ? 'No matching bases' : 'No knowledge bases yet'}</AreaEmpty>}
      </AreaSection>
    </AreaSidebar>
    {workspace ? (
      <PageBar>
        {bases && (
          <Button tone="primary" onClick={() => setCreating(true)} disabled={!api} data-kb-create>
            <Plus size={14} strokeWidth={1.8} />
            Create
          </Button>
        )}
      </PageBar>
    ) : codex && (
      <div className={cx('drag caption-pad h-[40px] shrink-0', sections && 'flex items-center justify-end pt-[10px] pr-[22px]')}>
        {sections && bases && (
          <Button tone="primary" onClick={() => setCreating(true)} disabled={!api} className="no-drag" data-kb-create>
            <Plus size={15} strokeWidth={1.8} />
            Create
          </Button>
        )}
      </div>
    )}
    <div className={cx('session-enter min-h-0 flex-1 overflow-y-auto', workspace ? '[scrollbar-gutter:stable]' : '[scrollbar-gutter:stable_both-edges]')} data-knowledge-page>
      <div data-area-column className={cx('mx-auto w-full max-w-[1040px] px-[32px] pb-[56px] max-[640px]:px-[16px]', sections ? 'pt-[10px]' : 'pt-[48px]')}>
        {workspace ? <PageTitle title="Knowledge" text="Notes, files and links Tinihero looks up while it works." /> : <header className={sections ? 'flex items-start gap-[12px]' : 'flex items-end gap-[16px]'}>
          {sections ? (
            <div className="min-w-0 flex-1">
              <DiscoveryHero icon={<BookOpen size={16} strokeWidth={1.7} />} area="Knowledge" subtitle="Notes, files and links Tinihero looks up while it works" art={<KnowledgeArt />} />
            </div>
          ) : (
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-[28px] leading-[36px] font-semibold tracking-[-0.02em] text-fg">
              {codex ? 'Knowledge' : <>Give your AI a <Accent where="title">library</Accent></>}
            </h1>
            <p className={codex ? "area-subtitle" : "font-display text-[28px] leading-[36px] tracking-[-0.02em] text-fg3"}>{codex ? 'Keep the notes, files, and links Tinihero can look up while it works.' : 'it looks things up only when it needs to'}</p>
          </div>
          )}
          {bases && !sections && (codex || bases.length > 0) && (
            <Button tone="primary" onClick={() => setCreating(true)} disabled={!api} className="mb-[4px]" data-kb-create>
              <Plus size={15} strokeWidth={1.8} />
              Create
            </Button>
          )}
        </header>}

        <div className={workspace ? 'ws-page-tools ws-page-tools-packed' : codex ? "area-toolbar" : "mt-[28px] flex flex-wrap items-center gap-[8px]"}>
          <label className={codex ? "area-search" : "sidebar-hover-row flex h-[32px] min-w-[220px] flex-1 basis-[260px] items-center gap-[8px] rounded-[8px] border border-line2 bg-field px-[10px] text-fg3 focus-within:border-focus sm:max-w-[320px]"}>
            <Search size={14} strokeWidth={1.6} className="shrink-0" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search knowledge bases"
              aria-label="Search knowledge bases"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-fg placeholder:text-fg4"
            />
          </label>
          <button
            ref={filterRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={filterMenu}
            onClick={() => setFilterMenu((v) => !v)}
            className={cx(
              'flex h-[32px] items-center gap-[7px] rounded-[8px] border border-line2 px-[10px] text-[13px] text-fg2 hover:text-fg',
              filterMenu && 'border-line3 bg-ink/[0.05] text-fg'
            )}
            data-kb-filter
          >
            <FolderOpen size={14} strokeWidth={1.5} />
            <span className="max-w-[180px] truncate">{filterLabel}</span>
            <ChevronDown size={13} strokeWidth={1.6} className="text-fg3" />
          </button>
          <div className="ml-auto flex h-[32px] items-center rounded-[8px] border border-line2 p-[2px]" role="radiogroup" aria-label="View">
            {(
              [
                ['grid', 'Grid view', LayoutGrid],
                ['list', 'List view', List]
              ] as const
            ).map(([v, label, I]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={view === v}
                aria-label={label}
                title={label}
                onClick={() => setView(v)}
                className={cx(
                  'grid h-[26px] w-[30px] place-items-center rounded-[6px]',
                  view === v ? 'bg-seg-on text-fg' : 'text-fg3 hover:text-fg'
                )}
              >
                <I size={14} strokeWidth={1.6} />
              </button>
            ))}
          </div>
        </div>

        <Menu open={filterMenu} onClose={() => setFilterMenu(false)} anchor={filterRef} label="Workspaces" width={240}>
          {(['all', 'none'] as const).map((f) => (
            <MenuItem
              key={f}
              label={f === 'all' ? 'All workspaces' : 'Not attached to a workspace'}
              selected={filter === f}
              onSelect={() => {
                setFilter(f)
                setFilterMenu(false)
              }}
            />
          ))}
          {projects.length > 0 && <MenuSeparator />}
          {projects.map((p) => (
            <MenuItem
              key={p.id}
              icon={<WorkspaceGlyph project={p} size={15} />}
              label={p.name}
              selected={filter !== 'all' && filter !== 'none' && samePath(filter, p.path)}
              onSelect={() => {
                setFilter(p.path)
                setFilterMenu(false)
              }}
            />
          ))}
        </Menu>

        <div className={workspace ? 'flex flex-1 flex-col' : 'mt-[20px]'}>
          {bases === null ? null : bases.length === 0 ? (
            codex || workspace ? <FeatureEmpty icon={BookOpen} title="Start a knowledge base" text="Add a note, file, or link for Tinihero to use in your chats." action={<Button tone="primary" onClick={() => setCreating(true)} disabled={!api}>Create a knowledge base</Button>} />
              : <EmptyState onCreate={() => setCreating(true)} disabled={!api} />
          ) : shown.length === 0 ? (
            <p className="py-[48px] text-center text-[13px] text-fg3">No knowledge base matches. Try other words or All workspaces.</p>
          ) : (
            <div className={cx(view === 'grid' ? (codex || workspace ? 'area-grid' : 'grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-[12px]') : 'flex flex-col gap-[6px]')} data-kb-list={view}>
              {shown.map((b) => (
                <BaseCard key={b.id} base={b} projects={projects} row={view === 'list'} onOpen={() => setOpen(b.id)} />
              ))}
            </div>
          )}
        </div>
      </div>

      {creating && (
        <NameDialog
          title="Create a knowledge base"
          ok="Create"
          onClose={() => setCreating(false)}
          onSubmit={async (name, icon) => {
            const b = await knowledgeApi()!.create(name, icon)
            setCreating(false)
            setOpen(b.id)
          }}
        />
      )}
    </div>
    </>
  )
}

function EmptyState({ onCreate, disabled }: { onCreate: () => void; disabled: boolean }) {
  return (
    <div className="flex flex-col items-center rounded-[14px] border border-dashed border-line3 px-[24px] py-[72px] text-center" data-kb-empty>
      <div className="grid h-[44px] w-[44px] place-items-center rounded-[11px] border border-line2 bg-raised text-fg2">
        <BaseIcon icon="library" size={20} />
      </div>
      <h2 className="mt-[16px] text-[15px] font-semibold text-fg">No knowledge bases yet</h2>
      <p className="mt-[6px] max-w-[400px] text-[13px] leading-[20px] text-fg3">
        Add documents, folders, web pages or notes. Attach a knowledge base to a workspace or a chat, and the AI searches it whenever it needs to.
      </p>
      <Button tone="primary" onClick={onCreate} disabled={disabled} className="mt-[20px]" data-kb-create>
        <Plus size={15} strokeWidth={1.8} />
        Create
      </Button>
    </div>
  )
}

function BaseCard({ base, projects, row, onOpen }: { base: KnowledgeBaseInfo; projects: readonly Project[]; row: boolean; onOpen: () => void }) {
  const [menu, setMenu] = useState(false)
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null)
  const more = useRef<HTMLButtonElement | null>(null)
  const api = knowledgeApi()
  const ws = base.workspaces.map((w) => ({ dir: w, name: workspaceName(projects, w), project: projects.find((p) => samePath(p.path, w)) }))
  const stats = `${itemCount(base.sources.length)} · ${formatBytes(base.bytes)}`

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            onOpen()
          }
        }}
        className={cx(
          'sidebar-hover-row sidebar-hover-hold group cursor-default rounded-[12px] border border-line2 bg-raised text-left outline-none focus-visible:border-focus',
          row ? 'flex items-center gap-[12px] px-[14px] py-[10px]' : 'flex flex-col px-[16px] pt-[16px] pb-[14px]'
        )}
        data-kb-card={base.name}
        data-area-card
      >
        <div className={cx('flex min-w-0 items-center gap-[11px]', row && 'flex-1')}>
          <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[9px] border border-line2 bg-app text-fg2">
            <BaseIcon icon={base.icon} size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-medium text-fg">{base.name}</div>
            <div className="mt-[1px] text-[12.5px] text-fg3">{stats}</div>
          </div>
        </div>
        <div className={cx('flex min-w-0 flex-wrap items-center gap-[5px]', row ? 'w-[260px] shrink-0 max-[760px]:hidden' : 'mt-[14px] min-h-[24px]')}>
          {ws.length === 0 ? (
            <span className="text-[12.5px] text-fg4">Not attached to a workspace</span>
          ) : (
            ws.slice(0, 3).map((w) => (
              <span key={w.dir} className="inline-flex h-[22px] max-w-[160px] items-center gap-[5px] rounded-[6px] bg-ink/[0.05] px-[7px] text-[12px] text-fg2" title={w.dir}>
                {w.project ? <WorkspaceGlyph project={w.project} size={13} /> : <FolderGlyph color="var(--color-fg3)" size={13} />}
                <span className="truncate">{w.name}</span>
              </span>
            ))
          )}
          {ws.length > 3 && <span className="text-[12px] text-fg3">+{ws.length - 3}</span>}
        </div>
        <div className={cx('flex items-center text-[12px] text-fg4', row ? 'w-[110px] shrink-0 justify-end max-[560px]:hidden' : 'mt-[12px] border-t border-line pt-[10px]')}>
          Updated {ago(base.updatedAt)}
        </div>
        <button
          ref={more}
          type="button"
          aria-label={`More for ${base.name}`}
          onClick={(e) => {
            e.stopPropagation()
            setMenu((v) => !v)
          }}
          className={cx(
            'grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[7px] text-fg3 hover:text-fg',
            row ? '' : 'absolute top-[12px] right-[12px]',
            menu ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
          )}
        >
          <Ellipsis size={15} strokeWidth={1.6} />
        </button>
      </div>
      <Menu open={menu} onClose={() => setMenu(false)} anchor={more} align="end" label={base.name} width={210}>
        <MenuItem
          icon={<Pencil size={14} strokeWidth={1.5} />}
          label="Rename"
          onSelect={() => {
            setMenu(false)
            setDialog('rename')
          }}
        />
        <MenuItem
          icon={<FolderOpen size={14} strokeWidth={1.5} />}
          label="Show in Finder"
          onSelect={() => {
            setMenu(false)
            void api?.reveal(base.id)
          }}
        />
        <MenuSeparator />
        <MenuItem
          icon={<Trash2 size={14} strokeWidth={1.5} />}
          label="Delete"
          danger
          onSelect={() => {
            setMenu(false)
            setDialog('delete')
          }}
        />
      </Menu>
      {dialog === 'rename' && (
        <NameDialog
          title="Rename knowledge base"
          ok="Save"
          initialName={base.name}
          initialIcon={base.icon}
          onClose={() => setDialog(null)}
          onSubmit={async (name, icon) => {
            await api!.update(base.id, { name, icon })
          }}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title={`Delete “${base.name}”?`}
          sub="Its copies of your files, pages and notes are deleted. The original files you added from stay where they are."
          ok="Delete"
          onClose={() => setDialog(null)}
          onConfirm={() => api!.remove(base.id)}
        />
      )}
    </>
  )
}

/** The Discovery header's cluster: the kinds of things a knowledge base holds. */
function KnowledgeArt() {
  const items: [typeof FileText, number, number, number][] = [[FileText, 10, 30, -6], [Link2, 68, 4, 4], [NotebookPen, 126, 38, -3], [FolderOpen, 178, 8, 6]]
  return (
    <>
      {items.map(([Icon, x, y, r], i) => (
        <Tile key={i} x={x} y={y} r={r}>
          <Icon size={20} strokeWidth={1.5} className="text-fg2" />
        </Tile>
      ))}
    </>
  )
}
