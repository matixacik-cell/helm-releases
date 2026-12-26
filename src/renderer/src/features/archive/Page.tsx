/**
 * Archived: the tasks the user put away (task menu > Archive). Search them, Restore one
 * (back in the sidebar exactly as it was) or Delete forever, which asks first.
 */
import { useMemo, useState } from 'react'
import { Archive, ArchiveRestore, FileText, MessagesSquare, Search, Trash2, X } from 'lucide-react'
import { useController } from '../../state/controller'
import { archivedChats } from '../../state/store'
import { timelineHas } from '../../lib/find-in-chat'
import { FeatureEmpty, FeatureShell } from '../FeatureShell'
import { FEATURE_INFO } from '../nav'
import { Button } from '../../components/settings/ui'
import { WorkspaceGlyph } from '../../components/WorkspaceIcon'
import type { Chat, Project } from '../../types'

const DAY = 86_400_000

/** "Archived today", "Archived 3 days ago", "Archived Nov 2". */
export function archivedWhen(at: number, now = Date.now()): string {
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  if (at >= midnight) return 'Archived today'
  const days = Math.ceil((midnight - at) / DAY)
  if (days === 1) return 'Archived yesterday'
  if (days < 7) return `Archived ${days} days ago`
  return `Archived ${new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
}

export default function ArchivePage() {
  const { state } = useController()
  const info = FEATURE_INFO.archive
  const [query, setQuery] = useState('')
  const all = archivedChats(state)
  const q = query.trim().toLowerCase()
  const shown = useMemo(
    () =>
      q
        ? all.filter((c) => c.title.toLowerCase().includes(q) || projectOf(state.projects, c)?.name.toLowerCase().includes(q) || timelineHas(c.timeline, q))
        : all,
    [all, q, state.projects]
  )

  return (
    <FeatureShell
      title={info.title}
      subtitle={info.subtitle}
      {...(all.length > 0
        ? {
            filters: (
              <label className="sidebar-hover-row flex h-[32px] w-[320px] max-w-full items-center gap-[8px] rounded-[8px] border border-line2 bg-app px-[10px] focus-within:border-focus">
                <Search size={14} strokeWidth={1.6} className="shrink-0 text-fg3" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && query && (e.stopPropagation(), setQuery(''))}
                  placeholder="Search archived tasks"
                  aria-label="Search archived tasks"
                  data-archive-search
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg4"
                />
                {query && (
                  <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="rounded-[4px] p-[2px] text-fg3 hover:text-fg">
                    <X size={13} />
                  </button>
                )}
              </label>
            )
          }
        : {})}
    >
      {all.length === 0 ? (
        <FeatureEmpty icon={Archive} title="Nothing archived" text="Right-click a task in the sidebar and choose Archive. It leaves the sidebar and stays here, with everything in it." />
      ) : shown.length === 0 ? (
        <div className="rounded-[14px] border border-dashed border-line3 px-[24px] py-[34px] text-center text-[13px] text-fg3">No archived task matches “{query.trim()}”.</div>
      ) : (
        <div className="overflow-hidden rounded-[14px] border border-line2 bg-raised [&>*+*]:border-t [&>*+*]:border-line" data-archive-list>
          {shown.map((c) => (
            <ArchivedRow key={c.id} chat={c} project={projectOf(state.projects, c)} />
          ))}
        </div>
      )}
    </FeatureShell>
  )
}

const projectOf = (projects: Project[], chat: Chat): Project | undefined => (chat.projectId ? projects.find((p) => p.id === chat.projectId) : undefined)

/** null = the normal buttons; 'ask' = delete for good?; 'files' = its folder holds files. */
type Confirm = null | 'ask' | 'files'

function ArchivedRow({ chat, project }: { chat: Chat; project: Project | undefined }) {
  const ctl = useController()
  const [confirm, setConfirm] = useState<Confirm>(null)
  const dir = ctl.dirOf(chat)
  const ask = () => void ctl.chatHasFiles(chat.id).then((has) => setConfirm(has ? 'files' : 'ask'))
  const messages = chat.timeline.filter((i) => i.kind === 'user').length
  return (
    <div className="sidebar-hover-row sidebar-hover-hold group flex min-h-[62px] items-center gap-[12px] px-[16px] py-[11px]" data-archived-chat={chat.id}>
      <span className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-[8px] border border-line2 bg-app text-fg3">
        {project ? <WorkspaceGlyph project={project} size={14} /> : <MessagesSquare size={14} strokeWidth={1.5} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px] leading-[20px] text-fg" title={chat.title}>
          {chat.title}
        </div>
        <div className="truncate text-[12.5px] leading-[18px] text-fg3">
          {confirm === 'files'
            ? 'This task made files. Delete them too?'
            : confirm === 'ask'
              ? 'Delete forever? This cannot be undone.'
              : `${project ? `${project.name} · ` : ''}${archivedWhen(chat.archivedAt ?? 0)} · ${messages} ${messages === 1 ? 'message' : 'messages'}`}
        </div>
      </div>
      {confirm === null ? (
        <div className="flex shrink-0 items-center gap-[6px]">
          <Button tone="default" onClick={() => (ctl.restoreChat(chat.id), ctl.showToast('Restored to the sidebar'))} data-restore>
            <ArchiveRestore size={14} strokeWidth={1.6} />
            Restore
          </Button>
          <Button tone="ghost" onClick={ask} aria-label={`Delete ${chat.title} forever`} data-delete-forever>
            <Trash2 size={14} strokeWidth={1.6} />
            Delete forever
          </Button>
        </div>
      ) : confirm === 'files' ? (
        <div className="flex shrink-0 items-center gap-[6px]">
          <Button tone="ghost" onClick={() => setConfirm(null)} data-delete-cancel>
            Cancel
          </Button>
          <Button tone="default" onClick={() => ctl.deleteChat(chat.id, { withFiles: false })} {...(dir ? { title: `They stay in ${dir}` } : {})} data-delete-keep-files>
            <FileText size={14} strokeWidth={1.6} />
            Keep files
          </Button>
          <Button tone="danger" onClick={() => ctl.deleteChat(chat.id, { withFiles: true })} data-delete-confirm>
            <Trash2 size={14} strokeWidth={1.6} />
            Delete files too
          </Button>
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-[6px]">
          <Button tone="ghost" onClick={() => setConfirm(null)} data-delete-cancel>
            Cancel
          </Button>
          <Button tone="danger" onClick={() => ctl.deleteChat(chat.id)} data-delete-confirm>
            <Trash2 size={14} strokeWidth={1.6} />
            Delete forever
          </Button>
        </div>
      )}
    </div>
  )
}
