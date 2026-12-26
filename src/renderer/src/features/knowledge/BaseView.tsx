/**
 * One knowledge base: breadcrumb, "Add knowledge"
 * (files, a folder, a web page, a note), which workspaces it is attached to,
 * then a searchable source list grouped by folder on the left and the selected
 * source's readable text on the right (rendered or markdown source, Copy, Open).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, ChevronDown, ChevronRight, Copy, Ellipsis, FilePlus, FolderOpen, FolderPlus, Globe, Link2, MessagesSquare, Plus, Search, StickyNote, Trash2, ArrowUpRight, Pencil } from 'lucide-react'
import { formatBytes, itemCount, type AddResult, type KnowledgeBaseInfo, type KnowledgeHit, type KnowledgeSource, type SourcePreview } from '@shared/knowledge'
import { useController } from '../../state/controller'
import { useWorkspacePages } from '../PageFrame'
import { AreaEmpty, AreaRow, AreaSection, AreaSidebar, useAreaChoice, useAreaSidebar } from '../../components/codex/AreaSidebar'
import { Button } from '../../components/settings/ui'
import { Markdown, copyText } from '../../components/Markdown'
import { cx } from '../../components/ui/cx'
import { Menu, MenuItem, MenuLabel, MenuSeparator } from '../../components/ui/Menu'
import { WorkspaceGlyph } from '../../components/WorkspaceIcon'
import { knowledgeApi, samePath } from './api'
import { ConfirmDialog, NameDialog, NoteDialog, UrlDialog, errText } from './Dialog'
import { startTellHelmDraft } from './draft'
import { BaseIcon, KIND_LABEL, SourceIcon } from './icons'
import { ago, workspaceName } from './Page'

type DialogId = 'url' | 'note' | 'rename' | 'delete' | null

export function BaseView({ base, onBack }: { base: KnowledgeBaseInfo; onBack: () => void }) {
  const ctl = useController()
  const api = knowledgeApi()
  const projects = ctl.state.projects
  const codex = useAreaSidebar()
  const workspace = useWorkspacePages()
  const [query, setQuery] = useAreaChoice(`knowledge:query:${base.id}`, '')
  const [hits, setHits] = useState<KnowledgeHit[]>([])
  const [selected, setSelected] = useAreaChoice<string | null>(`knowledge:source:${base.id}`, base.sources[0]?.id ?? null)
  const [dialog, setDialog] = useState<DialogId>(null)
  const [menu, setMenu] = useState<'add' | 'ws' | 'more' | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const addRef = useRef<HTMLButtonElement | null>(null)
  const wsRef = useRef<HTMLButtonElement | null>(null)
  const moreRef = useRef<HTMLButtonElement | null>(null)

  // Full-text matches inside this base, as the user types.
  useEffect(() => {
    const q = query.trim()
    if (!q || !api) {
      setHits([])
      return
    }
    let live = true
    const t = setTimeout(() => {
      void api
        .search(q, [base.id])
        .then((h) => live && setHits(h))
        .catch(() => undefined)
    }, 160)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query, api, base.id, base.updatedAt])

  useEffect(() => {
    if (!selected || !base.sources.some((s) => s.id === selected)) setSelected(base.sources[0]?.id ?? null)
  }, [base.sources, selected])

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q ? base.sources.filter((s) => s.title.toLowerCase().includes(q) || hits.some((h) => h.sourceId === s.id)) : base.sources
    const out = new Map<string, KnowledgeSource[]>()
    for (const s of [...list].sort((a, b) => a.path.localeCompare(b.path))) {
      const g = s.group ?? (s.kind === 'web' ? 'Web pages' : s.kind === 'note' ? 'Notes' : 'Files')
      out.set(g, [...(out.get(g) ?? []), s])
    }
    return [...out.entries()].sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
  }, [base.sources, query, hits])

  const report = (r: AddResult) => {
    const parts = [`Added ${itemCount(r.added)}`]
    if (r.skipped.length) parts.push(`left out ${r.skipped.length}: ${r.skipped.slice(0, 2).join('; ')}${r.skipped.length > 2 ? '…' : ''}`)
    ctl.showToast(parts.join(' · '))
    const last = r.base.sources.at(-1)
    if (last && r.added) setSelected(last.id)
  }
  const addPaths = async (mode: 'files' | 'folder') => {
    setMenu(null)
    if (!api) return
    const paths = await api.pick(mode)
    if (!paths.length) return
    setBusy(mode === 'folder' ? 'Adding the folder…' : `Adding ${itemCount(paths.length)}…`)
    try {
      report(await api.addPaths(base.id, paths))
    } catch (e) {
      ctl.showToast(errText(e))
    } finally {
      setBusy(null)
    }
  }
  const attached = (dir: string) => base.workspaces.some((w) => samePath(w, dir))
  const wsLabel =
    base.workspaces.length === 0 ? 'No workspace' : base.workspaces.length === 1 ? workspaceName(projects, base.workspaces[0]!) : `${base.workspaces.length} workspaces`

  return (
    <div className="session-enter relative flex min-h-0 flex-1 flex-col" data-kb-base={base.name}>
      <AreaSidebar area="knowledge" search={{ label: 'Search sources', value: query, onChange: setQuery }}>
        <AreaRow icon={<BookOpen size={16} />} label="Knowledge bases" onClick={onBack} />
        {groups.map(([group, sources]) => (
          <AreaSection key={group} title={group}>
            {sources.map((source) => (
              <AreaRow key={source.id} icon={<SourceIcon kind={source.kind} size={16} />} label={source.title} selected={selected === source.id} onClick={() => setSelected(source.id)} />
            ))}
          </AreaSection>
        ))}
        {!groups.length && <AreaEmpty>{query ? 'No matching sources' : 'No sources yet'}</AreaEmpty>}
      </AreaSidebar>
      <div className="flex h-[48px] shrink-0 items-center gap-[8px] border-b border-line px-[16px]">
        <nav className="flex min-w-0 flex-1 items-center gap-[6px] text-[13px]" aria-label="Breadcrumb">
          <button type="button" onClick={onBack} className="rounded-[6px] px-[6px] py-[3px] text-fg3 hover:text-fg">
            Knowledge
          </button>
          <span className="text-fg4">/</span>
          <span className="flex min-w-0 items-center gap-[6px] text-fg">
            <BaseIcon icon={base.icon} size={14} className="shrink-0 text-fg2" />
            <span className="truncate font-medium">{base.name}</span>
          </span>
          <span className="ml-[4px] shrink-0 text-[12.5px] text-fg4 max-[620px]:hidden" data-kb-count>
            {itemCount(base.sources.length)} · {formatBytes(base.bytes)}
          </span>
        </nav>
        <button
          ref={wsRef}
          type="button"
          aria-haspopup="menu"
          onClick={() => setMenu(menu === 'ws' ? null : 'ws')}
          className={cx(
            'flex h-[28px] items-center gap-[6px] rounded-[7px] px-[8px] text-[13px] text-fg2 hover:text-fg',
            menu === 'ws' && 'text-fg'
          )}
          data-kb-workspaces
        >
          <Link2 size={14} strokeWidth={1.6} />
          <span className="max-w-[160px] truncate max-[520px]:hidden">{wsLabel}</span>
          <ChevronDown size={13} strokeWidth={1.6} className="text-fg3" />
        </button>
        <Button ref={addRef} tone="primary" onClick={() => setMenu(menu === 'add' ? null : 'add')} aria-haspopup="menu" data-kb-add>
          <Plus size={15} strokeWidth={1.8} />
          Add knowledge
        </Button>
        <button
          ref={moreRef}
          type="button"
          aria-label="More"
          onClick={() => setMenu(menu === 'more' ? null : 'more')}
          className="grid h-[28px] w-[28px] place-items-center rounded-[7px] text-fg3 hover:text-fg"
        >
          <Ellipsis size={15} strokeWidth={1.6} />
        </button>
      </div>

      <AddMenu open={menu === 'add'} anchor={addRef} onClose={() => setMenu(null)} onFiles={() => void addPaths('files')} onFolder={() => void addPaths('folder')} onUrl={() => setDialog('url')} onNote={() => setDialog('note')} onTell={() => startTellHelmDraft(ctl, base.id)} />

      <Menu open={menu === 'ws'} onClose={() => setMenu(null)} anchor={wsRef} align="end" label="Workspaces" width={280}>
        <MenuLabel>Chats in these workspaces can search it</MenuLabel>
        {projects.length === 0 && <MenuItem label="No workspaces yet" hint="Open a project folder first (⌘O)" disabled />}
        {projects.map((p) => (
          <MenuItem
            key={p.id}
            icon={<WorkspaceGlyph project={p} size={15} />}
            label={p.name}
            selected={attached(p.path)}
            onSelect={() => void api?.attachWorkspace(base.id, p.path, !attached(p.path)).catch((e: unknown) => ctl.showToast(errText(e)))}
          />
        ))}
        {base.workspaces
          .filter((w) => !projects.some((p) => samePath(p.path, w)))
          .map((w) => (
            <MenuItem key={w} label={workspaceName(projects, w)} hint={w} selected onSelect={() => void api?.attachWorkspace(base.id, w, false)} />
          ))}
      </Menu>

      <Menu open={menu === 'more'} onClose={() => setMenu(null)} anchor={moreRef} align="end" label={base.name} width={210}>
        <MenuItem
          icon={<Pencil size={14} strokeWidth={1.5} />}
          label="Rename"
          onSelect={() => {
            setMenu(null)
            setDialog('rename')
          }}
        />
        <MenuItem
          icon={<FolderOpen size={14} strokeWidth={1.5} />}
          label="Show in Finder"
          onSelect={() => {
            setMenu(null)
            void api?.reveal(base.id)
          }}
        />
        <MenuSeparator />
        <MenuItem
          icon={<Trash2 size={14} strokeWidth={1.5} />}
          label="Delete knowledge base"
          danger
          onSelect={() => {
            setMenu(null)
            setDialog('delete')
          }}
        />
      </Menu>

      {base.sources.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-[24px]">
          <div className="flex w-full max-w-[600px] flex-col items-center rounded-[14px] border border-dashed border-line3 px-[24px] py-[56px] text-center" data-kb-base-empty>
            <div className="grid h-[44px] w-[44px] place-items-center rounded-[11px] border border-line2 bg-raised text-fg2">
              <BaseIcon icon={base.icon} size={20} />
            </div>
            <h2 className="mt-[16px] text-[15px] font-semibold text-fg">Add the first knowledge</h2>
            <p className="mt-[6px] max-w-[400px] text-[13px] leading-[20px] text-fg3">
              PDF, Word, Excel, PowerPoint, Markdown, text, CSV, code and images. Tinihero keeps copies here, so your originals never change.
            </p>
            <div className="mt-[20px] flex flex-wrap justify-center gap-[8px]">
              <Button tone="primary" onClick={() => void addPaths('files')}>
                <FilePlus size={14} strokeWidth={1.7} />
                Add files
              </Button>
              <Button onClick={() => void addPaths('folder')}>
                <FolderPlus size={14} strokeWidth={1.6} />
                Add a folder
              </Button>
              <Button onClick={() => setDialog('url')}>
                <Globe size={14} strokeWidth={1.6} />
                Web page
              </Button>
              <Button onClick={() => setDialog('note')}>
                <StickyNote size={14} strokeWidth={1.6} />
                Note
              </Button>
              <Button onClick={() => startTellHelmDraft(ctl, base.id)} data-kb-tell>
                <MessagesSquare size={14} strokeWidth={1.6} />
                Tell Tinihero
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 max-[720px]:flex-col" data-page-split>
          {(!codex || !ctl.ui.sidebarOpen) && <aside className="flex w-[300px] shrink-0 flex-col border-r border-line max-[720px]:max-h-[42%] max-[720px]:w-full max-[720px]:border-r-0 max-[720px]:border-b">
            <div className="p-[10px]">
              <label className="sidebar-hover-row flex h-[30px] items-center gap-[7px] rounded-[8px] border border-line2 bg-field px-[9px] text-fg3 focus-within:border-focus">
                <Search size={13} strokeWidth={1.6} className="shrink-0" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search files"
                  aria-label="Search files"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-fg placeholder:text-fg4"
                />
              </label>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-[6px] pb-[10px]" data-kb-sources>
              {groups.length === 0 && <p className="px-[10px] py-[16px] text-[12.5px] text-fg3">Nothing matches “{query}”.</p>}
              {groups.map(([g, list]) => (
                <SourceGroup key={g} name={g} sources={list} selected={selected} onSelect={setSelected} hits={hits} />
              ))}
            </div>
          </aside>}
          <section className="flex min-w-0 flex-1 flex-col">
            {selected ? (
              <Preview base={base} sourceId={selected} onRemoved={() => setSelected(null)} />
            ) : (
              <div className="m-auto text-[13px] text-fg3">Pick a source to see it.</div>
            )}
          </section>
        </div>
      )}

      {busy && (
        <div className={cx('pointer-events-none bottom-[20px] left-1/2 z-[80] -translate-x-1/2', workspace ? 'absolute' : 'fixed')}>
          <div className="fade-up rounded-[9px] border border-line3 bg-pop px-[14px] py-[8px] text-[13px] text-fg2">{busy}</div>
        </div>
      )}
      {dialog === 'url' && (
        <UrlDialog
          onClose={() => setDialog(null)}
          onSubmit={async (url) => {
            report(await api!.addUrl(base.id, url))
          }}
        />
      )}
      {dialog === 'note' && (
        <NoteDialog
          onClose={() => setDialog(null)}
          onSubmit={async (title, text) => {
            report(await api!.addNote(base.id, title, text))
          }}
        />
      )}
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
          onConfirm={async () => {
            await api!.remove(base.id)
            onBack()
          }}
        />
      )}
    </div>
  )
}

const order = (g: string) => (g === 'Files' ? 0 : g === 'Web pages' ? 2 : g === 'Notes' ? 3 : 1)

function AddMenu(props: { open: boolean; anchor: React.RefObject<HTMLElement | null>; onClose: () => void; onFiles: () => void; onFolder: () => void; onUrl: () => void; onNote: () => void; onTell: () => void }) {
  const pick = (fn: () => void) => () => {
    props.onClose()
    fn()
  }
  return (
    <Menu open={props.open} onClose={props.onClose} anchor={props.anchor} align="end" label="Add knowledge" width={260}>
      <MenuItem icon={<FilePlus size={15} strokeWidth={1.5} />} label="Files…" hint="PDF, Word, Excel, PowerPoint, text, code, images" onSelect={pick(props.onFiles)} />
      <MenuItem icon={<FolderPlus size={15} strokeWidth={1.5} />} label="A folder…" hint="Everything readable inside (skips node_modules, .git)" onSelect={pick(props.onFolder)} />
      <MenuItem icon={<Globe size={15} strokeWidth={1.5} />} label="Web page…" hint="Saved as readable text" onSelect={pick(props.onUrl)} />
      <MenuItem icon={<StickyNote size={15} strokeWidth={1.5} />} label="Paste a note…" onSelect={pick(props.onNote)} />
      <MenuItem icon={<MessagesSquare size={15} strokeWidth={1.5} />} label="Tell Tinihero" hint="Say what you have, Tinihero saves it here" onSelect={pick(props.onTell)} />
    </Menu>
  )
}

function SourceGroup(props: { name: string; sources: KnowledgeSource[]; selected: string | null; onSelect: (id: string) => void; hits: KnowledgeHit[] }) {
  const [open, setOpen] = useState(true)
  return (
    <div className="mt-[2px]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex h-[26px] w-full items-center gap-[4px] rounded-[6px] px-[6px] text-[12px] text-fg4 hover:text-fg2"
      >
        <ChevronRight size={12} strokeWidth={1.8} className={cx('transition-transform duration-150', open && 'rotate-90')} />
        <span className="truncate">{props.name}</span>
        <span className="ml-auto tabular-nums">{props.sources.length}</span>
      </button>
      {open &&
        props.sources.map((s) => {
          const hit = props.hits.find((h) => h.sourceId === s.id)
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => props.onSelect(s.id)}
              aria-current={props.selected === s.id}
              className={cx(
                'flex w-full items-start gap-[8px] rounded-[7px] px-[8px] py-[5px] text-left',
                props.selected === s.id ? 'bg-pill text-fg' : 'text-fg2 hover:text-fg'
              )}
              data-kb-source={s.title}
            >
              <SourceIcon kind={s.kind} size={14} className="mt-[3px] shrink-0 text-fg3" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] leading-[20px]">{s.title}</span>
                {hit ? (
                  <span className="line-clamp-2 block text-[12px] leading-[17px] text-fg3">{hit.text.replace(/^#+\s*/gm, '').slice(0, 140)}</span>
                ) : (
                  s.error && <span className="block truncate text-[12px] leading-[17px] text-amber">Stored, not searchable</span>
                )}
              </span>
            </button>
          )
        })}
    </div>
  )
}

function Preview({ base, sourceId, onRemoved }: { base: KnowledgeBaseInfo; sourceId: string; onRemoved: () => void }) {
  const ctl = useController()
  const api = knowledgeApi()
  const s = base.sources.find((x) => x.id === sourceId)
  const [doc, setDoc] = useState<SourcePreview | null>(null)
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered')
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    if (!api || !s) return
    let live = true
    setDoc(null)
    void api
      .preview(base.id, s.id)
      .then((d) => live && setDoc(d))
      .catch(() => live && setDoc(null))
    return () => {
      live = false
    }
  }, [api, base.id, s?.id, s?.addedAt, s?.bytes])
  if (!s) return null
  const sub = [KIND_LABEL[s.kind], s.bytes ? formatBytes(s.bytes) : null, s.chunks ? `${s.chunks} search ${s.chunks === 1 ? 'piece' : 'pieces'}` : null, `added ${ago(s.addedAt)}`]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-kb-preview={s.title}>
      <div className="flex shrink-0 items-start gap-[10px] px-[24px] pt-[18px] pb-[12px]">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[16px] font-semibold text-fg">{s.title}</h2>
          <p className="mt-[2px] truncate text-[12.5px] text-fg3">{sub}</p>
          {s.url && (
            <button type="button" onClick={() => void ctl.host.openExternal?.(s.url!)} className="mt-[2px] block max-w-full truncate text-left text-[12.5px] text-link hover:underline">
              {s.url}
            </button>
          )}
        </div>
        {s.kind !== 'image' && (
          <div className="flex h-[28px] shrink-0 items-center rounded-[8px] border border-line2 p-[2px]" role="radiogroup" aria-label="Show">
            {(
              [
                ['rendered', 'Rendered'],
                ['source', 'Markdown']
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => setMode(m)}
                className={cx('h-[22px] rounded-[6px] px-[8px] text-[12px]', mode === m ? 'bg-seg-on text-fg' : 'text-fg3 hover:text-fg')}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <IconAction
          label="Copy text"
          onClick={() => doc && void copyText(doc.text).then((ok) => ctl.showToast(ok ? 'Copied' : 'Could not copy'))}
          disabled={!doc?.text}
        >
          <Copy size={14} strokeWidth={1.6} />
        </IconAction>
        <IconAction label="Open with its app" onClick={() => void api?.openSource(base.id, s.path)}>
          <ArrowUpRight size={15} strokeWidth={1.6} />
        </IconAction>
        <IconAction label="Remove from this knowledge base" onClick={() => setConfirm(true)}>
          <Trash2 size={14} strokeWidth={1.6} />
        </IconAction>
      </div>
      {s.error && <p className="mx-[24px] mb-[10px] rounded-[8px] border border-line2 bg-raised px-[12px] py-[8px] text-[12.5px] text-amber">{s.error}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto px-[24px] pb-[32px]" data-kb-preview-body>
        {doc === null ? null : s.kind === 'image' ? (
          <img src={fileUrl(doc.file)} alt={s.title} className="max-h-[70vh] max-w-full rounded-[8px] border border-line2" />
        ) : !doc.text ? (
          <p className="text-[13px] text-fg3">No readable text in this source.</p>
        ) : mode === 'rendered' ? (
          <div className="max-w-[760px] text-[14px]">
            <Markdown text={doc.text} />
            {doc.truncated && <p className="mt-[12px] text-[12.5px] text-fg3">Only the start is shown here. The AI can read all of it.</p>}
          </div>
        ) : (
          <pre className="selectable max-w-[860px] font-mono text-[12.5px] leading-[19px] whitespace-pre-wrap text-fg2">{doc.text}</pre>
        )}
      </div>
      {confirm && (
        <ConfirmDialog
          title={`Remove “${s.title}”?`}
          sub="Its copy in this knowledge base is deleted. The original stays where it was."
          ok="Remove"
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            await api!.removeSource(base.id, s.id)
            onRemoved()
          }}
        />
      )}
    </div>
  )
}

function IconAction(props: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      className="grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] text-fg3 hover:text-fg disabled:opacity-40"
    >
      {props.children}
    </button>
  )
}

/** A local image file as a URL the renderer may show. */
function fileUrl(path: string): string {
  const p = path.replace(/\\/g, '/')
  return `file://${p.startsWith('/') ? '' : '/'}${encodeURI(p)}`
}
