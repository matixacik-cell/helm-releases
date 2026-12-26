import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { getDocument } from 'unpdf/pdfjs'
import { IconButton } from '../ui/IconButton'

export default function PdfPreview({ bytes }: { bytes: Uint8Array }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [pdf, setPdf] = useState<Awaited<ReturnType<typeof getDocument>['promise']>>()
  const [page, setPage] = useState(1)
  const [failed, setFailed] = useState(false)
  const [readyPage, setReadyPage] = useState(0)

  useEffect(() => {
    let active = true
    const loading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, useWasm: false })
    void loading.promise.then((doc) => { if (active) setPdf(doc) }, () => { if (active) setFailed(true) })
    return () => {
      active = false
      void loading.destroy().catch(() => undefined)
    }
  }, [bytes])

  useEffect(() => {
    const target = canvas.current
    if (!pdf || !target) return
    let active = true
    let rendering: { cancel(): void } | undefined
    void (async () => {
      const current = await pdf.getPage(page)
      if (!active) return
      const natural = current.getViewport({ scale: 1 })
      const viewport = current.getViewport({ scale: Math.min(2, 1100 / Math.max(natural.width, natural.height)) })
      target.width = Math.ceil(viewport.width)
      target.height = Math.ceil(viewport.height)
      const task = current.render({ canvas: target, viewport })
      rendering = task
      await task.promise
      if (active) setReadyPage(page)
    })().catch(() => { if (active) setFailed(true) })
    return () => {
      active = false
      rendering?.cancel()
    }
  }, [pdf, page])

  if (failed) return <p className="p-[16px] text-[13px] text-fg3" role="status">Tinihero couldn’t open this PDF.</p>
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-artifact-pdf>
      {pdf && pdf.numPages > 1 && (
        <div className="flex shrink-0 items-center justify-center gap-[5px] border-b border-line py-[4px] text-[12px] text-fg3 tabular-nums">
          <IconButton label="Previous page" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></IconButton>
          <span>Page {page} of {pdf.numPages}</span>
          <IconButton label="Next page" size="sm" disabled={page === pdf.numPages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></IconButton>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto bg-ink/[0.055] p-[16px]" aria-busy={readyPage !== page}>
        {readyPage !== page && <p className="text-[13px] text-fg3" role="status">Opening page…</p>}
        <canvas ref={canvas} hidden={readyPage !== page} aria-label={`PDF page ${page}`} className="mx-auto h-auto max-w-full shadow-md" />
      </div>
    </div>
  )
}
