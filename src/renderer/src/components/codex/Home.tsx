/**
 * The Codex layout's new-chat screen: Helm's mark and
 * "What should we build?" in the middle of the free space, and at the bottom the composer
 * with its location shelf on top ("This computer" + the project picker, which is Helm's
 * folder menu: no folder, one of the user's projects, or a folder on this Mac).
 */
import { EDITION } from '@shared/edition'
import { HOME_EXAMPLES, homeHint } from '../composer/ComposerHint'
import { useEffect, useRef, useState } from 'react'
import { Folder, Laptop, GitBranch, Plus, Search } from 'lucide-react'
import { useController } from '../../state/controller'
import { Composer, useWorkspaceInfo } from '../Composer'
import { useCodexWidths } from './widths'
import { SectionsHome } from './SectionsHome'
import { AppMark } from '../ui/EditionBrand'
import { Menu, MenuItem, MenuLabel, MenuSeparator } from '../ui/Menu'
import { WorkspaceGlyph } from '../WorkspaceIcon'
import { CopyChip } from '../../features/copies/Chip'
import { cx } from '../ui/cx'

export function CodexHome() {
  const { activeProject, state } = useController()
  const { sections } = useCodexWidths()
  // The sections layout: Notion AI's new-chat home (SectionsHome.tsx).
  if (sections) return <SectionsHome />
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-codex-home>
      {/* No entrance fade: New chat is one frame (the fade read as the window changing 3 times). */}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-[24px] pt-[24px]">
        <div className="mb-[24px] text-fg5" data-home-logo>
          <AppMark size={48} />
        </div>
        <h1 className="text-center text-[28px] leading-[36px] font-normal tracking-[-0.01em] text-fg">
          What should we build?
        </h1>
      </div>
      <div className="desktop-chat-column shrink-0 pb-[16px]">
        <LocationShelf />
        <Composer
          key={`draft-${activeProject?.id ?? 'none'}`}
          chatId={null}
          brain={state.draft.brain}
          access={state.draft.access}
          running={false}
          placeholder={homeHint(EDITION.name)}
          examples={HOME_EXAMPLES}
          autoFocus
        />
      </div>
    </div>
  )
}

/** The tab behind the composer: where the new chat works. */
function LocationShelf() {
  const [where, setWhere] = useState(false)
  const whereRef = useRef<HTMLButtonElement | null>(null)
  return (
    <div className="relative mx-[12px] -mb-[24px] flex h-[62px] items-start gap-[4px] rounded-t-[20px] bg-shelf px-[10px] pt-[6px]" data-location-shelf>
      <button
        ref={whereRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={where}
        onClick={() => setWhere((o) => !o)}
        className={cx('flex h-[30px] items-center gap-[8px] rounded-full px-[8px] text-[14px] text-fg', where && 'bg-ink/[0.07]')}
      >
        <Laptop size={16} strokeWidth={1.5} className="shrink-0" />
        This computer
      </button>
      <Menu open={where} onClose={() => setWhere(false)} anchor={whereRef} side="top" label="Work in" width={300}>
        <MenuLabel>Work in</MenuLabel>
        <MenuItem icon={<Laptop size={15} strokeWidth={1.5} />} label="This computer" hint="Your files and apps, on this Mac" selected onSelect={() => setWhere(false)} />
      </Menu>
      <ProjectPicker variant="shelf" />
    </div>
  )
}

/**
 * Which project the new chat starts in: in the shelf (Classic), or as the small chip under the
 * composer (the sections layout, when no workspace is picked). One menu either way.
 */
export function ProjectPicker({ variant }: { variant: 'shelf' | 'chip' }) {
  const ctl = useController()
  const { state } = ctl
  const [menu, setMenu] = useState(false)
  const [find, setFind] = useState('')
  const anchor = useRef<HTMLButtonElement | null>(null)
  const findRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (!menu) return
    setFind('')
    // After the menu put focus on its first item: typing filters the projects.
    const raf = requestAnimationFrame(() => findRef.current?.focus())
    return () => cancelAnimationFrame(raf)
  }, [menu])
  const q = find.trim().toLowerCase()
  const shown = state.projects.filter((p) => !q || p.name.toLowerCase().includes(q))
  const project = state.projects.find((p) => p.id === state.activeProjectId) ?? null
  const info = useWorkspaceInfo(project?.path)
  const chip = variant === 'chip'
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-label={project ? `Project: ${project.name}` : 'Choose project'}
        onClick={() => setMenu((o) => !o)}
        className={cx(
          'flex min-w-0 items-center rounded-full hover:text-fg',
          chip ? 'h-[26px] gap-[7px] px-[8px] text-[13px]' : 'ml-[4px] h-[30px] gap-[9px] px-[8px] text-[15px]',
          project ? (chip ? 'text-fg2' : 'text-fg') : 'text-fg4',
          menu && 'text-fg'
        )}
        data-project-chip={chip || undefined}
      >
        {project ? <WorkspaceGlyph project={project} size={chip ? 14 : 15} /> : <Folder size={chip ? 14 : 16} strokeWidth={1.5} className="shrink-0" />}
        <span className="max-w-[240px] truncate">{project ? project.name : chip ? 'No project selected' : 'Choose project'}</span>
      </button>
      {project && info?.isRepo && info.branch && (
        <span className="flex h-[30px] min-w-0 items-center gap-[6px] px-[6px] text-[14px] text-fg4" title={`Git branch: ${info.branch}`}>
          <GitBranch size={16} strokeWidth={1.5} className="shrink-0" />
          <span className="max-w-[140px] truncate">{info.branch}</span>
        </span>
      )}
      {project && (
        <span className={cx('ml-auto flex items-center', chip ? 'h-[26px] text-[13px]' : 'h-[30px] text-[14px]')}>
          <CopyChip chat={null} projectId={project.id} isRepo={!!info?.isRepo} />
        </span>
      )}
      <Menu open={menu} onClose={() => setMenu(false)} anchor={anchor} side="top" label="Choose project" width={320}>
        <label className="mx-[4px] mb-[4px] flex h-[34px] items-center gap-[8px] border-b border-line2 px-[6px] text-fg4">
          <Search size={15} strokeWidth={1.5} className="shrink-0" />
          <input
            ref={findRef}
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder="Search projects"
            aria-label="Search projects"
            className="min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-fg4"
          />
        </label>
        {!q && (
          <MenuItem
            icon={<Folder size={15} strokeWidth={1.5} />}
            label="No project"
            hint="Tinihero makes a fresh folder for this chat"
            selected={!project}
            onSelect={() => {
              setMenu(false)
              ctl.dispatch({ type: 'task/new', projectId: null })
            }}
          />
        )}
        {q && shown.length === 0 && <div className="px-[10px] py-[6px] text-[14px] text-fg4">No projects found</div>}
        {shown.map((p) => (
          <MenuItem
            key={p.id}
            icon={<WorkspaceGlyph project={p} />}
            label={p.name}
            hint={p.path}
            selected={project?.id === p.id}
            onSelect={() => {
              setMenu(false)
              ctl.dispatch({ type: 'task/new', projectId: p.id })
            }}
          />
        ))}
        <MenuSeparator />
        <MenuItem
          icon={<Plus size={15} strokeWidth={1.5} />}
          label="New project"
          onSelect={() => {
            setMenu(false)
            ctl.openAddWorkspace()
          }}
        />
      </Menu>
    </>
  )
}
