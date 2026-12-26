/**
 * A picture the AI generated. The file stays on this computer; main turns it into a data
 * URL (the page may not load files). Click the picture (or "Open full size") to open it in
 * the chat's picture viewer; "Show in Finder" points at the file.
 */
import { useEffect, useRef, useState } from 'react'
import { FolderOpen, Image as ImageIcon, Maximize2 } from 'lucide-react'
import { loadGeneratedImage } from '../lib/generated-image'
import { fileManager } from '../lib/platform'
import { usePictureOpener } from '../features/pictures/context'
import { IconButton } from './ui/IconButton'

export function GeneratedImage({ path, pictureKey }: { path: string; pictureKey: string }) {
  const [src, setSrc] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const picture = useRef<HTMLButtonElement | null>(null)
  const open = usePictureOpener(pictureKey)
  useEffect(() => {
    let alive = true
    void loadGeneratedImage(path).then((s) => {
      if (!alive) return
      setSrc(s)
      setMissing(!s)
    })
    return () => {
      alive = false
    }
  }, [path])
  const helm = typeof window !== 'undefined' ? window.helm : undefined
  const openFull = () => {
    if (open && picture.current) open({ currentTarget: picture.current })
    else void helm?.monitor.openFile(path).catch(() => undefined)
  }
  return (
    <div className="group/gen w-full max-w-[360px]" data-generated-image-card>
      <button
        ref={picture}
        type="button"
        data-generated-image={src ? 'shown' : 'empty'}
        data-picture-key={pictureKey}
        aria-label="Generated image. Click to open it"
        disabled={!src}
        onClick={openFull}
        className="block w-full cursor-zoom-in overflow-hidden rounded-[10px] border border-line2 bg-raised text-left"
      >
        <div className="flex min-h-[120px] items-center justify-center bg-tile">
          {src ? (
            <img src={src} alt="Generated image" draggable={false} className="block max-h-[360px] w-full object-contain" />
          ) : (
            <span className="flex items-center gap-[6px] px-[12px] py-[28px] text-[12.5px] text-fg4">
              <ImageIcon size={14} strokeWidth={1.5} />
              {missing ? 'The picture file is gone' : 'Image'}
            </span>
          )}
        </div>
      </button>
      {src && helm && (
        <div className="mt-[4px] flex items-center gap-[2px] text-fg3" data-generated-image-actions>
          <IconButton label="Open full size" size="sm" tooltipSide="top" onClick={openFull}>
            <Maximize2 size={13} strokeWidth={1.6} />
          </IconButton>
          <IconButton label={`Show in ${fileManager()}`} size="sm" tooltipSide="top" onClick={() => void helm.files.reveal(path).catch(() => undefined)}>
            <FolderOpen size={13} strokeWidth={1.6} />
          </IconButton>
        </div>
      )}
    </div>
  )
}
