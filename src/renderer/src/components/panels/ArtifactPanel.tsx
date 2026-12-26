import { lazy, Suspense, useEffect, useState } from 'react'
import type { ArtifactPath, ArtifactPreview } from '@shared/artifacts'
import { useController } from '../../state/controller'
import { cx } from '../ui/cx'

const PdfPreview = lazy(() => import('./PdfPreview'))

export function ArtifactPanel({ file }: { file: ArtifactPath }) {
  const { host } = useController()
  const [preview, setPreview] = useState<ArtifactPreview>()
  const [failed, setFailed] = useState(false)
  const files = host.artifacts

  useEffect(() => {
    let current = true
    if (!files) return
    void files.previewArtifact(file).then(
      (result) => { if (current) setPreview(result) },
      () => { if (current) setFailed(true) }
    )
    return () => { current = false }
  }, [files, file])

  if (!files || failed) return <p className="p-[16px] text-[13px] text-fg3" role="status">Tinihero couldn’t preview this file.</p>
  if (!preview) return <PreviewLoading />
  if (preview.kind === 'pdf') return <Suspense fallback={<PreviewLoading />}><PdfPreview bytes={preview.bytes} /></Suspense>
  if (preview.kind === 'sheet') return <SheetPreview sheets={preview.sheets} />
  return (
    <div className="min-h-0 flex-1 overflow-auto p-[16px]">
      {preview.kind === 'image' ? (
        <img src={preview.url} alt={file.name} className="max-w-full rounded-[7px]" />
      ) : (
        <pre className="selectable whitespace-pre-wrap [overflow-wrap:anywhere] text-[13px] leading-[1.65] text-fg2">{preview.text || 'This file is empty.'}</pre>
      )}
    </div>
  )
}

function PreviewLoading() {
  return <p className="p-[16px] text-[13px] text-fg3" role="status">Opening preview…</p>
}

function columnLabel(index: number): string {
  const letter = String.fromCharCode(65 + index % 26)
  return index < 26 ? letter : columnLabel(Math.floor(index / 26) - 1) + letter
}

function SheetPreview({ sheets }: { sheets: Extract<ArtifactPreview, { kind: 'sheet' }>['sheets'] }) {
  const [selected, setSelected] = useState(0)
  const sheet = sheets[selected]
  if (!sheet) return null
  const columns = Math.max(0, ...sheet.rows.map((row) => row.length))
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-artifact-sheet>
      {sheets.length > 1 && (
        <div className="flex shrink-0 gap-[4px] overflow-x-auto border-b border-line px-[9px] py-[6px]" aria-label="Sheets">
          {sheets.map((entry, index) => (
            <button type="button" key={index} aria-pressed={index === selected} onClick={() => setSelected(index)} className={cx('shrink-0 rounded-[5px] px-[8px] py-[4px] text-[12px]', index === selected ? 'bg-ink/[0.1] text-fg' : 'text-fg3')}>
              {entry.name}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {columns === 0 ? <p className="p-[16px] text-[13px] text-fg3">This sheet is empty.</p> : (
          <table className="selectable min-w-full border-separate border-spacing-0 text-left text-[12px] leading-[17px] tabular-nums" aria-label={sheet.name}>
            <thead className="sticky top-0 z-[1] bg-raised text-fg3">
              <tr>
                <td className="border-r border-b border-line px-[8px]" />
                {Array.from({ length: columns }, (_, index) => (
                  <th key={index} scope="col" className="min-w-[78px] border-r border-b border-line px-[9px] py-[5px] text-center font-medium">{columnLabel(index)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((row, i) => (
                <tr key={i}>
                  <th scope="row" className="w-[36px] border-r border-b border-line bg-raised px-[8px] py-[5px] text-right font-normal text-fg3">{i + 1}</th>
                  {Array.from({ length: columns }, (_, j) => (
                    <td key={j} className="max-w-[260px] border-r border-b border-line px-[9px] py-[5px] align-top whitespace-pre-wrap [overflow-wrap:anywhere]">{row[j]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
