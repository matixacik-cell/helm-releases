/**
 * Composer attachments: picked, pasted (⌘V a screenshot) or dropped files.
 * Pasted images have no path, so their bytes are saved by the main process
 * first (Helm keeps them under its own folder) and both brains get a path.
 */
import { useCallback, useEffect, useState } from 'react'
import type { HostBridge } from '../../state/controller'

export interface Attachment {
  path: string
  name: string
  image: boolean
  /** data: URL preview (images only; undefined while it loads, null = none). */
  thumb?: string | null
}

const IMAGE = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp)$/i
export const isImageName = (name: string) => IMAGE.test(name)
/** The file name of a Mac or Windows path. */
export const baseName = (p: string) => p.split(/[\\/]/).pop() || p

/** Name for a pasted screenshot ("Pasted image 23.41.07.png"), like macOS names screenshots. */
export function pastedName(file: File, now = new Date()): string {
  const ext = (/\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? `.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`).toLowerCase()
  const generic = !file.name || /^image\.(png|jpe?g|gif|webp|tiff?)$/i.test(file.name)
  if (!generic) return file.name
  const t = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('.')
  return `Pasted image ${t}${ext}`
}

function readDataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const r = new FileReader()
    r.onload = () => resolve(typeof r.result === 'string' ? r.result : null)
    r.onerror = () => resolve(null)
    r.readAsDataURL(file)
  })
}

export function useAttachments(host: HostBridge, onError: (msg: string) => void, initial?: Attachment[]) {
  const [items, setItems] = useState<Attachment[]>(initial ?? [])

  const patch = useCallback((path: string, p: Partial<Attachment>) => {
    setItems((all) => all.map((a) => (a.path === path ? { ...a, ...p } : a)))
  }, [])

  // A draft's files after a restart: the previews were not saved, make them again.
  useEffect(() => {
    for (const a of initial ?? []) {
      if (!a.image || a.thumb !== undefined) continue
      if (!host.thumbnail) {
        patch(a.path, { thumb: null })
        continue
      }
      void host
        .thumbnail(a.path)
        .then((t) => patch(a.path, { thumb: t }))
        .catch(() => patch(a.path, { thumb: null }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Files that already exist on disk (paperclip, Finder drop). */
  const addPaths = useCallback(
    (paths: string[], thumbs: Record<string, string | null> = {}) => {
      const fresh = paths.filter(Boolean)
      setItems((all) => [
        ...all,
        ...fresh
          .filter((p) => !all.some((a) => a.path === p))
          .map((p) => ({ path: p, name: baseName(p), image: isImageName(p), ...(p in thumbs ? { thumb: thumbs[p] } : {}) }))
      ])
      for (const p of fresh) {
        if (!isImageName(p) || p in thumbs) continue
        if (!host.thumbnail) {
          patch(p, { thumb: null })
          continue
        }
        void host
          .thumbnail(p)
          .then((t) => patch(p, { thumb: t }))
          .catch(() => patch(p, { thumb: null }))
      }
    },
    [host, patch]
  )

  /** Clipboard or drag-and-drop File objects. */
  const addFiles = useCallback(
    async (files: File[]) => {
      for (const file of files) {
        const real = host.pathForFile?.(file) || ''
        if (real) {
          addPaths([real])
          continue
        }
        if (!host.saveAttachment) {
          onError('Pasting files is not connected here.')
          continue
        }
        try {
          const name = pastedName(file)
          const data = new Uint8Array(await file.arrayBuffer())
          const thumb = isImageName(name) ? await readDataUrl(file) : null
          const path = await host.saveAttachment(name, data)
          addPaths([path], { [path]: thumb })
        } catch (e) {
          onError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Tinihero could not attach that.')
        }
      }
    },
    [host, addPaths, onError]
  )

  const remove = useCallback((path: string) => setItems((all) => all.filter((a) => a.path !== path)), [])
  const clear = useCallback(() => setItems([]), [])
  const replace = useCallback(
    (paths: string[]) => {
      setItems([])
      addPaths(paths)
    },
    [addPaths]
  )
  return { items, addPaths, addFiles, remove, clear, replace }
}

/** The first real folder among dropped files, with its place on disk. */
export async function firstFolder(files: File[], host: HostBridge): Promise<{ file: File; path: string } | undefined> {
  for (const file of files) {
    const path = host.pathForFile?.(file)
    if (path && (await host.pathKind?.(path).catch(() => 'missing')) === 'folder') return { file, path }
  }
  return undefined
}

/** Files in a paste or drop (nothing when it only carries text). */
export function filesOf(data: DataTransfer | null): File[] {
  if (!data) return []
  const out: File[] = []
  for (const f of Array.from(data.files ?? [])) out.push(f)
  if (out.length === 0) {
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== 'file') continue
      const f = item.getAsFile()
      if (f) out.push(f)
    }
  }
  return out
}
