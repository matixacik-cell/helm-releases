import { dotIdOfChat } from '@shared/dots'
import { useState } from 'react'
import { ArrowUpRight, Eye, FolderOpen } from 'lucide-react'
import { artifactExtension, artifactFormat, type ArtifactIcon, type ArtifactSet } from '@shared/artifacts'
import type { FileChange } from '@shared/engine'
import archive from '../assets/file-types/archive.svg'
import code from '../assets/file-types/code.svg'
import docx from '../assets/file-types/docx.svg'
import md from '../assets/file-types/md.svg'
import pdf from '../assets/file-types/pdf.svg'
import photo from '../assets/file-types/photo.svg'
import pptx from '../assets/file-types/pptx.svg'
import presentation from '../assets/file-types/presentation.svg'
import rtf from '../assets/file-types/rtf.svg'
import spreadsheet from '../assets/file-types/spreadsheet.svg'
import txt from '../assets/file-types/txt.svg'
import xlsx from '../assets/file-types/xlsx.svg'
import zip from '../assets/file-types/zip.svg'
import { useController } from '../state/controller'
import { IconButton } from './ui/IconButton'
import { fileManager } from '../lib/platform'

const icons = { archive, code, docx, md, pdf, photo, pptx, presentation, rtf, spreadsheet, txt, xlsx, zip } satisfies Record<ArtifactIcon, string>

export function fileUrl(absPath: string): string {
  // Windows paths (C:\\x\\y) become file:///C:/x/y.
  const path = absPath.replace(/\\/g, '/')
  return `file://${path.startsWith('/') ? '' : '/'}${path.split('/').map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')}`
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, '')} GB`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`
  return `${(bytes / 1024 ** 2).toFixed(1).replace(/\.0$/, '')} MB`
}

/** Open, Preview and Show in Finder for one file a turn made (its card, or its line in the list of the rest). */
export function useArtifact(chatId: string, dir: string, file: FileChange) {
  const { host, setUi, showToast } = useController()
  const [opening, setOpening] = useState(false)
  const format = artifactFormat(file.name)
  const request = { dir, name: file.name }

  const preview = () => {
    if (!format?.preview) return showToast('Tinihero cannot preview this file type.')
    if (format.preview === 'page' && host.openInBrowser && !dotIdOfChat(chatId)) {
      setUi({ panel: 'browser' })
      void host.openInBrowser(chatId, fileUrl(`${dir}/${file.name}`)).catch(() => showToast('The browser could not open this page.'))
    } else {
      setUi({ panel: 'artifact', artifact: request })
    }
  }

  const open = async () => {
    if (!host.artifacts) return preview()
    setOpening(true)
    try {
      if (await host.artifacts.openArtifact(request)) return
      if (format?.preview) preview()
      else showToast('There’s no app set to open this file.')
    } catch {
      showToast('This file is missing or can’t be opened.')
    } finally {
      setOpening(false)
    }
  }

  const reveal = () => void host.artifacts?.revealArtifact(request).catch(() => showToast('This file is missing.'))
  return { open, opening, preview, reveal }
}

/** Opens a set's folder with its first file selected. */
export function useArtifactSet(dir: string, set: ArtifactSet) {
  const { host, showToast } = useController()
  const [opening, setOpening] = useState(false)
  const open = async () => {
    setOpening(true)
    try {
      // The first file may be gone by now; one of the next ones shows the same folder.
      for (const { name } of set.files.slice(0, 5)) {
        if (await host.artifacts?.revealArtifact({ dir, name }).then(() => true, () => false)) return
      }
      showToast('This folder is missing or can’t be opened.')
    } finally {
      setOpening(false)
    }
  }
  return { open, opening }
}

function OpenButton({ opening, onClick }: { opening: boolean; onClick: () => void }) {
  return (
    <button type="button" className="artifact-open ml-[2px] flex h-[30px] shrink-0 items-center gap-[4px] rounded-[7px] px-[8px] text-[12px] font-medium" disabled={opening} onClick={onClick} data-artifact-open>
      Open <ArrowUpRight size={13} strokeWidth={1.75} aria-hidden />
    </button>
  )
}

const CARD = 'artifact-card flex min-h-[66px] w-full max-w-[470px] min-w-0 items-center gap-[11px] rounded-[11px] px-[10px] py-[8px]'

/** Many files of one kind in one folder: one card, its Open shows the folder. */
export function ArtifactSetCard({ dir, set, title }: { dir: string; set: ArtifactSet; title: string }) {
  const { open, opening } = useArtifactSet(dir, set)
  const icon = artifactFormat(set.files[0]!.name)!.icon
  const bytes = set.files.reduce((n, file) => n + (file.bytes ?? 0), 0)
  return (
    <div className={CARD} data-artifact-set={set.folder}>
      <img className="artifact-icon size-[40px] shrink-0" alt="" src={icons[icon]} data-artifact-icon={icon} draggable={false} />
      <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
        <span className="truncate text-[13px] leading-[17px] font-semibold text-fg" title={title}>{title}</span>
        <span className="truncate text-[11.5px] leading-[15px] text-fg3 tabular-nums">
          Folder
          {bytes > 0 && ` · ${fileSize(bytes)}`}
        </span>
      </div>
      <OpenButton opening={opening} onClick={() => void open()} />
    </div>
  )
}

export function ArtifactCard({ chatId, dir, file }: { chatId: string; dir: string; file: FileChange }) {
  const { open, opening, preview, reveal } = useArtifact(chatId, dir, file)
  const format = artifactFormat(file.name)
  if (!format) return null
  const name = file.name.split(/[/\\]/).pop() ?? file.name

  return (
    <div className={CARD} data-artifact-card={file.name}>
      <img className="artifact-icon size-[40px] shrink-0" alt="" src={icons[format.icon]} data-artifact-icon={format.icon} draggable={false} />
      <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
        <span className="truncate text-[13px] leading-[17px] font-semibold text-fg" title={file.name} data-find-text>{name}</span>
        <span className="truncate text-[11.5px] leading-[15px] text-fg3 tabular-nums">
          {artifactExtension(file.name).toUpperCase()}
          {file.bytes !== undefined && ` · ${fileSize(file.bytes)}`}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-[3px]">
        {format.preview && (
          <IconButton label="Preview" size="sm" onClick={preview} data-artifact-preview>
            <Eye size={16} strokeWidth={1.65} />
          </IconButton>
        )}
        <IconButton label={`Show in ${fileManager()}`} size="sm" onClick={reveal} data-artifact-reveal>
          <FolderOpen size={16} strokeWidth={1.65} />
        </IconButton>
        <OpenButton opening={opening} onClick={() => void open()} />
      </div>
    </div>
  )
}
