/**
 * Folders dropped on Tinihero: anywhere on the window (useFolderDropOnWindow), and Share a project's own drop zone with
 * its folder window (useFolderChooser, FolderDropFace).
 */
import { useRef, useState, type DragEvent } from 'react'
import { FolderPlus } from 'lucide-react'
import { folderFromDrop } from '../lib/add-workspace'
import { useController } from '../state/controller'
import { cx } from './ui/cx'

const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files')

export function useFolderChooser(onChoose: (path: string) => void, onMessage: (m: string | null) => void) {
  const { host, showToast } = useController()
  const [over, setOver] = useState(false)
  const dragDepth = useRef(0)
  const choosing = useRef(0)
  const picking = useRef(false)

  const browse = async () => {
    if (picking.current) return
    if (!host.openProjectFolder) {
      showToast('The folder picker is not connected yet.')
      return
    }
    picking.current = true
    const ticket = ++choosing.current
    try {
      const chosen = await host.openProjectFolder()
      if (chosen && ticket === choosing.current) onChoose(chosen)
    } catch {
      onMessage('Tinihero could not open the folder picker. Drop a folder instead.')
    } finally {
      picking.current = false
    }
  }

  const drag = {
    onDragEnter: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      dragDepth.current += 1
      onMessage(null)
      setOver(true)
    },
    onDragOver: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.stopPropagation()
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setOver(false)
    },
    onDrop: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      dragDepth.current = 0
      setOver(false)
      const paths = Array.from(e.dataTransfer.files, (f) => host.pathForFile?.(f) ?? '')
      const ticket = ++choosing.current
      void folderFromDrop(paths, (p) => host.pathKind?.(p) ?? Promise.resolve('missing')).then((r) => {
        if (ticket !== choosing.current) return
        if ('path' in r) onChoose(r.path)
        else onMessage(r.error)
      })
    }
  }
  return { over, browse, drag }
}

/** A folder dropped where nothing else takes files (the sidebar, a page) opens a new chat in it, like Choose a folder. */
export function useFolderDropOnWindow() {
  const { host, openFolder, showToast } = useController()
  // What already took the drop (a chat's message box, a page's own zone) has said so.
  const mine = (e: DragEvent) => !e.defaultPrevented && carriesFiles(e) && !document.querySelector('[aria-modal="true"]')
  return {
    onDragOver: (e: DragEvent) => {
      if (!mine(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDrop: (e: DragEvent) => {
      if (!mine(e)) return
      e.preventDefault()
      const paths = Array.from(e.dataTransfer.files, (f) => host.pathForFile?.(f) ?? '')
      void folderFromDrop(paths, (p) => host.pathKind?.(p) ?? Promise.resolve('missing')).then((r) => ('path' in r ? openFolder(r.path) : showToast(r.error)))
    }
  }
}

export function FolderDropFace({ over, label = 'Drop a project folder here' }: { over: boolean; label?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center">
      <span className={cx('grid h-[44px] w-[44px] place-items-center rounded-[11px] border bg-tile transition-[transform,border-color] duration-150 motion-reduce:transition-none', over ? '-translate-y-[3px] border-action' : 'border-line2')}>
        <FolderPlus size={21} strokeWidth={1.5} className={over ? 'text-action' : 'text-fg2'} />
      </span>
      <p className="mt-[10px] text-[14px] leading-[20px] text-fg">{label}</p>
      <button type="button" data-add-workspace-select className="mt-[12px] inline-flex h-[32px] items-center rounded-[8px] border border-line3 bg-btn px-[14px] text-[13px] font-medium text-fg">
        Select folder…
      </button>
    </div>
  )
}
