/**
 * Workspace icons (each workspace can have its own): the glyph in the
 * sidebar, the right-click / "..." menu (Change icon, Rename, Reveal in Finder,
 * Remove from Helm) and the icon picker (tinted folders, line icons, emoji, or
 * the project's own icon). Flat: no glows, no gradients.
 */
import { useEffect, useRef, useState } from 'react'
import { Folder, FolderOpen, ImageIcon, Palette, Pencil, RotateCcw, Trash2, Users, Waypoints } from 'lucide-react'
import { ICON_COLORS, ICON_NAMES, firstGrapheme, projectIconColor, type ProjectIcon } from '@shared/project-icon'
import { useController } from '../state/controller'
import { openShareSheet } from './together/store'
import type { Project } from '../types'
import { Menu, MenuItem, MenuLabel, MenuSeparator } from './ui/Menu'
import { useOpenPage } from '../features/open'
import { cx } from './ui/cx'
import { fileManager } from '../lib/platform'
import { IconGlyph, LUCIDE } from './ui/IconGlyph'
import { hue } from '../lib/hue'

export { IconGlyph, LUCIDE }

export const QUICK_EMOJI = ['🚀', '🎮', '🛒', '🎨', '📱', '🧠', '🏠', '⚡']

/** The 16px workspace glyph. */
export function WorkspaceGlyph({ project, size = 15 }: { project: Project; size?: number }) {
  return <IconGlyph icon={project.icon} fallbackColor={project.color} size={size} />
}

/** Right-click (or "...") menu of a workspace row. */
export function WorkspaceMenu(props: {
  project: Project
  open: boolean
  point: { x: number; y: number } | null
  anchor: React.RefObject<HTMLElement | null>
  onClose: () => void
  onRename: () => void
}) {
  const ctl = useController()
  const openPage = useOpenPage()
  const [picker, setPicker] = useState(!!ctl.flags.workspacePicker)
  const { project } = props
  useEffect(() => {
    if (!props.open) setPicker(false)
  }, [props.open])
  return (
    <>
      <Menu open={props.open && !picker} onClose={props.onClose} anchor={props.anchor} point={props.point} label={`${project.name} options`} width={220}>
        <MenuItem icon={<Palette size={15} strokeWidth={1.5} />} label="Change icon…" onSelect={() => setPicker(true)} />
        <MenuItem
          icon={<Pencil size={15} strokeWidth={1.5} />}
          label="Rename"
          hint="Only the name in Tinihero"
          onSelect={() => {
            props.onClose()
            props.onRename()
          }}
        />
        <MenuItem
          icon={<FolderOpen size={15} strokeWidth={1.5} />}
          label={`Reveal in ${fileManager()}`}
          onSelect={() => {
            props.onClose()
            void ctl.host.openIn?.(project.path, 'finder').catch(() => ctl.showToast('That folder is gone.'))
          }}
        />
        <MenuItem
          icon={<Waypoints size={15} strokeWidth={1.5} />}
          label="Repo Wiki"
          onSelect={() => {
            props.onClose()
            openPage('wiki', { projectId: project.id })
          }}
        />
        <MenuItem
          icon={<Users size={15} strokeWidth={1.5} />}
          label="Work together…"
          hint="Share it with a friend"
          onSelect={() => {
            props.onClose()
            openShareSheet(project.path)
          }}
        />
        <MenuSeparator />
        <MenuItem
          danger
          icon={<Trash2 size={15} strokeWidth={1.5} />}
          label="Remove from Tinihero"
          hint="Your files stay where they are"
          onSelect={() => {
            props.onClose()
            ctl.dispatch({ type: 'project/remove', id: project.id })
            ctl.showToast(`Removed ${project.name} from Tinihero. Your files are untouched.`)
          }}
        />
      </Menu>
      <IconPicker project={project} open={props.open && picker} point={props.point} anchor={props.anchor} onClose={props.onClose} />
    </>
  )
}

/** Pick a tinted folder, a line icon, an emoji, or the project's own icon. */
export function IconPicker(props: {
  project: Project
  open: boolean
  point: { x: number; y: number } | null
  anchor: React.RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const ctl = useController()
  const { project } = props
  const [found, setFound] = useState<ProjectIcon | null | 'looking'>('looking')
  const [emoji, setEmoji] = useState('')
  const emojiInput = useRef<HTMLInputElement | null>(null)
  const current = project.icon
  const tint = current && current.kind !== 'emoji' && current.kind !== 'image' ? projectIconColor(current.color) : projectIconColor(project.color)

  useEffect(() => {
    if (!props.open) return
    setFound('looking')
    setEmoji('')
    let live = true
    if (!ctl.host.projectIcon) setFound(null)
    else
      ctl.host
        .projectIcon(project.path)
        .then((i) => live && setFound(i))
        .catch(() => live && setFound(null))
    return () => {
      live = false
    }
  }, [props.open, project.path, ctl.host])

  const set = (icon: ProjectIcon | null) => {
    ctl.dispatch({ type: 'project/set-icon', id: project.id, icon })
    props.onClose()
  }
  const same = (a: ProjectIcon | undefined, b: ProjectIcon) => JSON.stringify(a) === JSON.stringify(b)
  const swatch = 'sidebar-hover-row sidebar-hover-focus flex h-[28px] w-[28px] cursor-default items-center justify-center rounded-[6px] outline-none'

  return (
    <Menu open={props.open} onClose={props.onClose} anchor={props.anchor} point={props.point} label="Folder icon" width={312}>
      <MenuItem
        icon={found && found !== 'looking' ? <IconGlyph icon={found} fallbackColor={project.color} /> : <ImageIcon size={15} strokeWidth={1.5} />}
        label="Use project icon"
        hint={found === 'looking' ? 'Looking in the folder…' : found ? 'From the project (favicon, app icon or game)' : 'No icon found in this folder'}
        disabled={!found || found === 'looking'}
        onSelect={() => found && found !== 'looking' && set(found)}
      />
      <MenuSeparator />
      <MenuLabel>Color</MenuLabel>
      <div className="grid grid-cols-8 gap-[4px] px-[6px] pb-[6px]" data-icon-colors>
        {ICON_COLORS.map((color) => {
          const icon: ProjectIcon = { kind: 'folder', color }
          const on = same(current, icon) || (!current && color === projectIconColor(project.color))
          return (
            <div
              key={color}
              role="menuitemradio"
              aria-checked={on}
              aria-label={`Folder in ${color}`}
              tabIndex={-1}
              onClick={() => set(icon)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), set(icon))}
              className={cx(swatch, on && 'bg-ink/[0.12]')}
            >
              <Folder size={16} strokeWidth={1.6} style={hue(color)} />
            </div>
          )
        })}
      </div>
      <MenuLabel>Icon</MenuLabel>
      <div className="grid grid-cols-10 gap-[2px] px-[6px] pb-[6px]" data-icon-glyphs>
        {ICON_NAMES.map((name) => {
          const Glyph = LUCIDE[name]
          const icon: ProjectIcon = { kind: 'lucide', name, color: tint }
          const on = current?.kind === 'lucide' && current.name === name
          return (
            <div
              key={name}
              role="menuitemradio"
              aria-checked={on}
              aria-label={name.replace(/-\d$/, '').replace(/-/g, ' ')}
              tabIndex={-1}
              onClick={() => set(icon)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), set(icon))}
              className={cx(swatch, 'w-auto', on && 'bg-ink/[0.12]')}
            >
              <Glyph size={15} strokeWidth={1.6} style={hue(tint)} />
            </div>
          )
        })}
      </div>
      <MenuLabel>Emoji</MenuLabel>
      <div className="flex items-center gap-[2px] px-[6px] pb-[6px]">
        {QUICK_EMOJI.map((e) => (
          <div
            key={e}
            role="menuitemradio"
            aria-checked={current?.kind === 'emoji' && current.emoji === e}
            aria-label={`Emoji ${e}`}
            tabIndex={-1}
            onClick={() => set({ kind: 'emoji', emoji: e })}
            onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), set({ kind: 'emoji', emoji: e }))}
            className={cx(swatch, 'text-[15px]', current?.kind === 'emoji' && current.emoji === e && 'bg-ink/[0.12]')}
          >
            {e}
          </div>
        ))}
        <input
          ref={emojiInput}
          value={emoji}
          onChange={(e) => setEmoji(firstGrapheme(e.target.value.trim()))}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && emoji) set({ kind: 'emoji', emoji })
            if (e.key === 'Escape') props.onClose()
          }}
          placeholder="Any"
          aria-label="Type any emoji, then Enter"
          title="Type or paste any emoji (Ctrl+Cmd+Space opens the Mac emoji picker), then press Enter"
          className="ml-auto h-[28px] w-[52px] rounded-[6px] border border-line2 bg-app text-center text-[14px] text-fg placeholder:text-[12px] placeholder:text-fg4 focus:border-line3"
        />
      </div>
      <MenuSeparator />
      <MenuItem icon={<RotateCcw size={15} strokeWidth={1.5} />} label="Reset to the plain folder" onSelect={() => set(null)} />
    </Menu>
  )
}
