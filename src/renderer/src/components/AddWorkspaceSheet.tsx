/**
 * "Add workspace": the first thing every "add a project" button opens. Drop a
 * folder anywhere on it or use Select folder (the native picker), then name it
 * and pick its icon: the project's own icon when Helm finds one (pre-selected),
 * else a suggested tinted folder; the 8 tints, the line icons in that tint, and
 * emoji. Nothing joins the sidebar until Add. Right-click > Change icon stays.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Folder, FolderOpen, X } from 'lucide-react'
import { ICON_COLORS, ICON_NAMES, firstGrapheme, type ProjectIcon } from '@shared/project-icon'
import { findWorkspace } from '../lib/add-workspace'
import { projectFromPath, useController } from '../state/controller'
import { FolderDropFace, useFolderChooser } from './FolderDrop'
import { IconGlyph, LUCIDE, QUICK_EMOJI } from './WorkspaceIcon'
import { Button, TextField } from './settings/ui'
import { cx } from './ui/cx'
import { hue } from '../lib/hue'

const same = (a: ProjectIcon | null | undefined, b: ProjectIcon) => JSON.stringify(a ?? null) === JSON.stringify(b)
/** The tile's tint before there is a folder to take a color from. */
const NO_FOLDER_COLOR = ICON_COLORS[7]

export function AddWorkspaceSheet() {
  const { ui } = useController()
  // Mounted per opening, so every opening starts clean.
  return ui.addWorkspace ? <Sheet initialPath={ui.addWorkspace.path ?? null} /> : null
}

function Sheet({ initialPath }: { initialPath: string | null }) {
  const { setUi, state, dispatch, host } = useController()
  const [path, setPath] = useState<string | null>(initialPath)
  const [name, setName] = useState(() => (initialPath ? projectFromPath(initialPath).name : ''))
  const nameEdited = useRef(false)
  const [picked, setPicked] = useState<ProjectIcon | null>(null)
  const [found, setFound] = useState<ProjectIcon | null>(null)
  const [emoji, setEmoji] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement | null>(null)
  const formRef = useRef<HTMLFormElement | null>(null)

  const existing = path ? findWorkspace(state.projects, path) : undefined
  const draft = useMemo(() => (path ? projectFromPath(path) : null), [path])
  const color = draft?.color ?? NO_FOLDER_COLOR
  const icon: ProjectIcon = picked ?? found ?? { kind: 'folder', color }

  useEffect(() => {
    if (initialPath) requestAnimationFrame(() => nameRef.current?.select())
    else formRef.current?.focus()
    // Only when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    setFound(null)
    if (!path || !host.projectIcon) return
    let live = true
    host
      .projectIcon(path)
      .then((i) => live && setFound(i))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [path, host])

  const choose = (next: string) => {
    setMessage(null)
    setPath(next)
    // Another folder's own image does not carry over; a tint or emoji the user chose does.
    setPicked((p) => (p?.kind === 'image' ? null : p))
    if (findWorkspace(state.projects, next)) return
    if (!nameEdited.current) setName(projectFromPath(next).name)
    requestAnimationFrame(() => nameRef.current?.select())
  }
  const { over, browse, drag } = useFolderChooser(choose, setMessage)

  const close = () => setUi({ addWorkspace: null })
  const add = () => {
    if (!draft) return
    dispatch({ type: 'project/add', project: { ...draft, name: name.trim() || draft.name, icon } })
    close()
  }
  const openExisting = () => {
    if (!existing) return
    setUi({ page: null, pageProject: null, inbox: false, addWorkspace: null })
    dispatch({ type: 'task/new', projectId: existing.id })
  }
  const confirm = () => (existing ? openExisting() : add())

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      } else if (e.key === 'Enter' && !e.isComposing && !e.repeat) {
        // Select folder, Change, Cancel keep their own Enter; a focused icon tile does not eat it.
        const target = e.target as HTMLElement
        if (target.tagName === 'BUTTON' && !target.hasAttribute('data-pick')) return
        e.preventDefault()
        e.stopPropagation()
        confirm()
      }
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  })

  const tint = icon.kind !== 'emoji' && icon.kind !== 'image' ? icon.color : color
  const tile = 'grid h-[34px] place-items-center rounded-[8px] transition-[background-color] duration-100 disabled:pointer-events-none'
  // Before a folder or a pick there is no choice yet: nothing lit, glyphs in the quiet text color.
  const undecided = !path && !picked
  const on = (x: ProjectIcon) => !undecided && same(icon, x)
  const glyphTint = undecided ? 'var(--color-fg3)' : tint
  const previewIcon = existing ? existing.icon : undecided ? { kind: 'folder' as const, color: glyphTint } : icon
  const previewColor = existing ? existing.color : color

  return createPortal(
    // The whole overlay takes the drop, so a near miss still lands and the window never navigates to the file.
    <div className="fixed inset-0 z-[86] flex items-center justify-center" data-add-workspace-overlay {...drag}>
      <div className="fade-in absolute inset-0 bg-shade/40" onMouseDown={close} />
      <form
        ref={formRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Add workspace"
        data-add-workspace=""
        onSubmit={(e) => {
          e.preventDefault()
          confirm()
        }}
        className="ux-sheet-in relative max-h-[calc(100vh-32px)] w-[720px] overflow-y-auto rounded-[16px] border border-line3 bg-pop p-[24px] outline-none"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[17px] leading-[24px] font-medium text-fg">Add workspace</h2>
          <button type="button" aria-label="Cancel" onClick={close} className="-mr-[4px] rounded-[7px] p-[6px] text-fg3 hover:text-fg">
            <X size={16} strokeWidth={1.6} />
          </button>
        </div>

        <div
          data-add-workspace-zone={path ? 'chosen' : 'empty'}
          data-over={over || undefined}
          onClick={path ? undefined : () => void browse()}
          className={cx(
            'mt-[16px] rounded-[12px] border bg-app transition-[height,background-color,border-color]! duration-150 ease-out motion-reduce:transition-none',
            path ? 'h-[64px]' : 'sidebar-hover-row h-[168px] cursor-pointer',
            over ? 'border-solid border-action bg-action/[0.08]' : path ? 'border-solid border-line2' : 'border-dashed border-focus'
          )}
        >
          {path ? (
            <div className="fade-in flex h-full items-center gap-[12px] px-[12px]">
              <span className="grid h-[38px] w-[38px] shrink-0 place-items-center rounded-[9px] border border-line2 bg-tile">
                <FolderOpen size={18} strokeWidth={1.6} className={over ? 'text-action' : 'text-fg2'} />
              </span>
              <p className="line-clamp-2 min-w-0 flex-1 font-mono text-[12.5px] leading-[17px] break-all text-fg2" title={path} data-add-workspace-path>
                {path}
              </p>
              <Button onClick={() => void browse()} data-add-workspace-change>
                Change
              </Button>
            </div>
          ) : (
            <FolderDropFace over={over} />
          )}
        </div>

        <div role="status" className="empty:hidden" data-add-workspace-message>
          {existing ? (
            <p className="mt-[8px] text-[12.5px] leading-[18px] text-fg3">
              This folder is already a workspace: <span className="text-fg2">{existing.name}</span>
            </p>
          ) : message ? (
            <p className="mt-[8px] text-[12.5px] leading-[18px] text-err">{message}</p>
          ) : null}
        </div>

        <fieldset disabled={!!existing} className={cx('mt-[20px] min-w-0 transition-opacity duration-150', existing && 'opacity-45')}>
          <div className="flex items-center gap-[14px]">
            <span className="grid h-[60px] w-[60px] shrink-0 place-items-center rounded-[14px] border border-line2 bg-app" data-add-workspace-preview>
              <IconGlyph icon={previewIcon} fallbackColor={previewColor} size={30} />
            </span>
            <TextField
              ref={nameRef}
              aria-label="Workspace name"
              placeholder="Workspace name"
              value={existing ? existing.name : name}
              maxLength={80}
              onChange={(e) => {
                nameEdited.current = true
                setName(e.target.value)
              }}
              className="h-[42px] flex-1 text-[15px]"
            />
          </div>

          {found && (
            <>
              <Label>From the project</Label>
              <button
                type="button"
                data-pick
                aria-pressed={on(found)}
                onClick={() => setPicked(found)}
                className={cx('flex h-[36px] w-full items-center gap-[10px] rounded-[8px] px-[10px] text-left text-[13px]', on(found) ? 'bg-ink/[0.1] text-fg' : 'text-fg2')}
                data-project-icon
              >
                <IconGlyph icon={found} fallbackColor={color} size={17} />
                Use the project’s own icon
              </button>
            </>
          )}

          <div className="flex items-start justify-between gap-[24px]">
            <div>
              <Label>Color</Label>
              <div className="grid grid-cols-8 gap-[4px]" data-icon-colors>
                {ICON_COLORS.map((c) => {
                  const x: ProjectIcon = { kind: 'folder', color: c }
                  return (
                    <button key={c} type="button" data-pick aria-label={`Folder in ${c}`} aria-pressed={on(x)} onClick={() => setPicked(x)} className={cx(tile, 'w-[34px]', on(x) ? 'bg-ink/[0.12]' : '')}>
                      <Folder size={17} strokeWidth={1.6} style={hue(c)} />
                    </button>
                  )
                })}
              </div>
            </div>
            <div>
              <Label>Emoji</Label>
              <div className="flex items-center gap-[2px]">
                {QUICK_EMOJI.map((e) => {
                  const x: ProjectIcon = { kind: 'emoji', emoji: e }
                  return (
                    <button key={e} type="button" data-pick aria-label={`Emoji ${e}`} aria-pressed={on(x)} onClick={() => setPicked(x)} className={cx(tile, 'w-[32px] text-[16px]', on(x) ? 'bg-ink/[0.12]' : '')}>
                      {e}
                    </button>
                  )
                })}
                <input
                  value={emoji}
                  onChange={(e) => {
                    const g = firstGrapheme(e.target.value.trim())
                    setEmoji(g)
                    if (g) setPicked({ kind: 'emoji', emoji: g })
                  }}
                  placeholder="Any"
                  aria-label="Type any emoji"
                  className="ml-[6px] h-[34px] w-[52px] rounded-[8px] border border-line2 bg-app text-center text-[15px] text-fg placeholder:text-[12px] placeholder:text-fg4 focus:border-line3"
                />
              </div>
            </div>
          </div>

          <Label>Icon</Label>
          <div className="grid grid-cols-20 gap-[2px]" data-icon-glyphs>
            {ICON_NAMES.map((n) => {
              const Glyph = LUCIDE[n]
              const x: ProjectIcon = { kind: 'lucide', name: n, color: tint }
              const sel = !undecided && icon.kind === 'lucide' && icon.name === n
              return (
                <button key={n} type="button" data-pick aria-label={n.replace(/-\d$/, '').replace(/-/g, ' ')} aria-pressed={sel} onClick={() => setPicked(x)} className={cx(tile, sel ? 'bg-ink/[0.12]' : '')}>
                  <Glyph size={16} strokeWidth={1.6} style={hue(glyphTint)} />
                </button>
              )
            })}
          </div>
        </fieldset>

        <div className="mt-[24px] flex justify-end gap-[8px]">
          <Button tone="ghost" onClick={close} className="h-[34px] px-[14px]">
            Cancel
          </Button>
          {existing ? (
            <Button tone="primary" type="submit" className="h-[34px] px-[18px]" data-add-workspace-open>
              Open it
            </Button>
          ) : (
            <Button tone="primary" type="submit" disabled={!path} className="h-[34px] min-w-[76px] px-[18px]" data-add-workspace-confirm>
              Add
            </Button>
          )}
        </div>
      </form>
    </div>,
    document.body
  )
}

function Label({ children }: { children: ReactNode }) {
  return <div className="mt-[18px] mb-[7px] text-[12px] text-fg4">{children}</div>
}
