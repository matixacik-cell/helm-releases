/**
 * Attachment previews: 56px image tiles (pasted screenshots) and small file
 * chips, each with an x to remove it before sending. Also used read-only
 * inside the user's chat bubble.
 */
import { useEffect, useState } from 'react'
import { FileText, X } from 'lucide-react'
import { useController } from '../../state/controller'
import { cx } from '../ui/cx'
import { baseName, isImageName, type Attachment } from './attachments'
import { usePictureOpener } from '../../features/pictures/context'
import { pictureKey } from '../../features/pictures/chat-pictures'

/** `itemId`: the sent message these belong to (its pictures open in the chat's picture viewer). */
export function AttachmentTiles({ items, onRemove, className, itemId }: { items: Attachment[]; onRemove?: (path: string) => void; className?: string; itemId?: string }) {
  if (items.length === 0) return null
  return (
    <div className={cx('flex flex-wrap items-end gap-[8px]', className)} data-attachments>
      {items.map((a) =>
        a.image && a.thumb !== null ? (
          itemId && !onRemove ? <SentImageTile key={a.path} a={a} itemId={itemId} /> : <ImageTile key={a.path} a={a} onRemove={onRemove} />
        ) : (
          <FileChip key={a.path} a={a} onRemove={onRemove} />
        )
      )}
    </div>
  )
}

function RemoveButton({ name, onClick, tile }: { name: string; onClick: () => void; tile?: boolean }) {
  return (
    <button
      type="button"
      aria-label={`Remove ${name}`}
      onClick={onClick}
      className={cx(
        'flex items-center justify-center text-fg2 hover:text-fg',
        tile
          ? 'absolute top-[3px] right-[3px] h-[18px] w-[18px] rounded-[5px] border border-ink/[0.10] bg-app/90 opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
          : 'rounded-[5px] p-[2px] text-fg3'
      )}
    >
      <X size={tile ? 11 : 12} strokeWidth={2} />
    </button>
  )
}

function ImageTile({ a, onRemove }: { a: Attachment; onRemove?: ((path: string) => void) | undefined }) {
  return (
    <span className="group relative block h-[56px] w-[56px] shrink-0 overflow-hidden rounded-[8px] border border-line2 bg-raised" title={a.name} data-attachment-image={a.name}>
      {a.thumb ? <img src={a.thumb} alt={a.name} className="h-full w-full object-cover" draggable={false} /> : <span className="block h-full w-full bg-tile" />}
      {onRemove && <RemoveButton name={a.name} tile onClick={() => onRemove(a.path)} />}
    </span>
  )
}

/** A picture in a sent message: a button that opens the chat's picture viewer (a plain tile outside a chat). */
function SentImageTile({ a, itemId }: { a: Attachment; itemId: string }) {
  const key = pictureKey.attachment(itemId, a.path)
  const open = usePictureOpener(key)
  if (!open || !a.thumb) return <ImageTile a={a} onRemove={undefined} />
  return (
    <button
      type="button"
      onClick={open}
      aria-label={`Open ${a.name}`}
      title={a.name}
      data-attachment-image={a.name}
      data-picture-key={key}
      className="block h-[56px] w-[56px] shrink-0 cursor-zoom-in overflow-hidden rounded-[8px] border border-line2 bg-raised"
    >
      <img src={a.thumb} alt={a.name} className="h-full w-full object-cover" draggable={false} />
    </button>
  )
}

function FileChip({ a, onRemove }: { a: Attachment; onRemove?: ((path: string) => void) | undefined }) {
  return (
    <span className="inline-flex h-[28px] max-w-[260px] items-center gap-[6px] rounded-[6px] border border-line2 bg-raised pr-[3px] pl-[8px] text-[12.5px] text-fg" data-attachment-file={a.name}>
      <FileText size={13} strokeWidth={1.5} className="shrink-0 text-fg2" />
      <span className="truncate" title={a.path}>
        {a.name}
      </span>
      {onRemove ? <RemoveButton name={a.name} onClick={() => onRemove(a.path)} /> : <span className="w-[4px]" />}
    </span>
  )
}

/** Read-only tiles for paths already sent (chat bubble, queue rows): loads image previews. */
export function SentAttachments({ paths, className, itemId }: { paths: string[]; className?: string; itemId?: string }) {
  const { host } = useController()
  const [thumbs, setThumbs] = useState<Record<string, string | null>>({})
  useEffect(() => {
    let live = true
    for (const p of paths) {
      if (!isImageName(p)) continue
      if (!host.thumbnail) {
        setThumbs((t) => ({ ...t, [p]: null }))
        continue
      }
      void host
        .thumbnail(p)
        .then((t) => live && setThumbs((all) => ({ ...all, [p]: t })))
        .catch(() => live && setThumbs((all) => ({ ...all, [p]: null })))
    }
    return () => {
      live = false
    }
  }, [paths, host])
  const items: Attachment[] = paths.map((p) => ({ path: p, name: baseName(p), image: isImageName(p), ...(p in thumbs ? { thumb: thumbs[p] } : {}) }))
  return <AttachmentTiles items={items} {...(className ? { className } : {})} {...(itemId ? { itemId } : {})} />
}
